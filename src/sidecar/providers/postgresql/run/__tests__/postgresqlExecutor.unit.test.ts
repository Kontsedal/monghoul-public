import { afterEach, describe, expect, it } from 'bun:test';
import { SQL_RESULT_PAYLOAD_BYTES } from '@shared/providers/sql/sqlLimits';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { connections } from '@sidecar/platform/storage/schema';
import {
  createPostgresqlExecutor,
  type PostgresqlRunInput
} from '@sidecar/providers/postgresql/run/postgresqlExecutor';
import type { PostgresqlReadRun } from '@sidecar/providers/postgresql/run/postgresqlReads';
import { selectPostgresqlStatement } from '@sidecar/providers/postgresql/statements/postgresqlAnalysis';
import type { PostgresqlWriteRun } from '@sidecar/providers/postgresql/writes/postgresqlWrites';
import type { ProviderRunContext } from '@sidecar/providers/run/queryRunCoordinator';
import {
  postgresqlDigestTuple,
  postgresqlExecutionDigest
} from '@sidecar/providers/run/requestDigest';
import { sqlWriteEffects } from '@sidecar/providers/sql/writes/sqlWriteEffects';
import { createWriteReceipts } from '@sidecar/providers/writes/providerWriteReceiptsModel';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';

/**
 * The PostgreSQL executor with no server: its digest, its refusals, the read it asks for, its log
 * row and what it stores. `postgresqlRunsRoute.integration.test.ts` runs it over the fixture through the route.
 */

async function statementOf(text: string) {
  const selected = await selectPostgresqlStatement(text, {
    selectionStart: 0,
    selectionEnd: text.length,
    cursorOffset: 0
  });
  if (selected.state !== 'statement') throw new Error(`no statement: ${selected.reasonCode}`);
  return selected;
}

async function runInput(
  text = 'SELECT 1',
  over: Partial<PostgresqlRunInput> = {}
): Promise<PostgresqlRunInput> {
  const { statement, classification } = await statementOf(text);
  return {
    operationId: 'op-exec-1',
    tabId: 'tab-1',
    profile: {
      id: 'pg-1',
      providerId: 'postgresql',
      name: 'Shop',
      storeResultDocs: 'on',
      writeProtection: false,
      target: {
        connectionId: 'pg-1',
        revision: 4,
        config: {
          version: 1,
          host: '127.0.0.1',
          port: 5432,
          database: 'shop',
          username: 'reader',
          tls: { mode: 'disable' },
          connectTimeoutMs: 5000,
          queryTimeoutMs: 30_000,
          resultCap: 1000,
          accessMode: 'read-only'
        },
        password: 'secret',
        sshPassword: undefined
      }
    },
    configRevision: 4,
    request: {
      version: 1,
      providerId: 'postgresql',
      kind: 'sql',
      database: 'shop',
      schema: 'public',
      text,
      parameters: []
    },
    origin: 'user',
    owner: { kind: 'user' },
    authorization: { kind: 'user' },
    policy: {
      statementClass: classification.statementClass,
      mode: classification.command === 'SHOW' ? 'show' : 'cursor',
      command: classification.command,
      statement,
      logOrigin: 'user'
    },
    executionOptions: { resultLimit: 500, timeoutMs: 30_000 },
    publication: 'query-result',
    ...over
  };
}

function success(rows: string[][]): SqlResult {
  return {
    version: 1,
    providerId: 'postgresql',
    operationId: 'op-exec-1',
    requestDigest: 'd',
    status: 'success',
    executedAt: '2026-10-21T00:00:00.000Z',
    executionTimeMs: 3,
    connectionTimeMs: 1,
    resultLimit: 500,
    statementClass: 'read',
    command: 'SELECT',
    payload: {
      kind: 'tabular',
      columns: [{ name: 'n' }],
      rows,
      completeness: { reason: 'complete', continuation: null, rerunRequired: false }
    } as never
  };
}

function executor(
  answer: (run: PostgresqlReadRun) => SqlResult = () => success([['1']]),
  captured: Array<{ response: unknown; storeResultDocs: unknown }> = []
) {
  const asked: PostgresqlReadRun[] = [];
  const created = createPostgresqlExecutor({
    reads: {
      run: async (run) => {
        asked.push(run);
        return answer(run);
      }
    },
    tabResults: { setExecuting: async () => {}, setResult: async () => true },
    operationLogsModel: {
      prepareQueryResponse: async (response, storeResultDocs) => {
        captured.push({ response, storeResultDocs });
        return storeResultDocs === 'off' ? undefined : response;
      }
    }
  });
  return { executor: created, asked, captured };
}

const ctx = (signal = new AbortController().signal): ProviderRunContext => ({
  operationId: 'op-exec-1',
  signal,
  deadlineAt: 1_000_000,
  startedAt: 999_000,
  owner: { kind: 'user' },
  committing: () => {}
});

describe('the PostgreSQL digest', () => {
  it("is the architecture's array, with the executed text, the caps and the parsed class", async () => {
    const input = await runInput('SELECT 1');
    expect(
      postgresqlDigestTuple({
        connectionId: input.profile.id,
        configRevision: 4,
        request: input.request,
        resultLimit: 500,
        byteLimit: SQL_RESULT_PAYLOAD_BYTES,
        accessMode: 'read-only',
        statementClass: 'read',
        origin: 'user'
      })
    ).toEqual([
      1,
      'pg-1',
      4,
      'postgresql',
      1,
      'sql',
      'shop',
      'public',
      'SELECT 1',
      [],
      500,
      SQL_RESULT_PAYLOAD_BYTES,
      ['postgresql-v1', 'read-only', 'read'],
      'user',
      null
    ]);
  });

  it('changes with what runs, and not with the tab or the operation', async () => {
    const { executor: run } = executor();
    const base = await runInput('SELECT 1');
    const digest = run.digest(base);
    expect(run.digest({ ...base, operationId: 'op-other', tabId: 'tab-other' })).toBe(digest);
    const changed: PostgresqlRunInput[] = [
      { ...base, request: { ...base.request, text: 'SELECT 1 ' } },
      { ...base, request: { ...base.request, schema: null } },
      { ...base, request: { ...base.request, database: 'other' } },
      { ...base, configRevision: 5 },
      { ...base, executionOptions: { ...base.executionOptions, resultLimit: 501 } },
      { ...base, origin: 'mcp' },
      { ...base, policy: { ...base.policy, statementClass: 'dml' } }
    ];
    for (const input of changed) expect(run.digest(input)).not.toBe(digest);
    expect(digest).toBe(
      postgresqlExecutionDigest({
        connectionId: 'pg-1',
        configRevision: 4,
        request: base.request,
        resultLimit: 500,
        byteLimit: SQL_RESULT_PAYLOAD_BYTES,
        accessMode: 'read-only',
        statementClass: 'read',
        origin: 'user'
      })
    );
  });
});

describe('the refusals before registration', () => {
  it("runs an assistant's read and its write by the user's rules", async () => {
    const { executor: run } = executor();
    const byOwner = await runInput('SELECT 1', {
      owner: { kind: 'mcp', transportGeneration: 1, sessionId: null }
    });
    const byScope = await runInput('SELECT 1', {
      authorization: {
        kind: 'mcp',
        toolName: 'query_execute',
        scope: { connectionId: 'pg-1', database: 'shop' }
      }
    });
    for (const input of [byOwner, byScope]) expect(run.refuse(input)).toBeUndefined();
    const write = withProfile(
      await runInput('DELETE FROM t WHERE id = 1', {
        authorization: {
          kind: 'mcp',
          toolName: 'query_execute',
          scope: { connectionId: 'pg-1', database: 'shop' }
        }
      }),
      { accessMode: 'read-write' }
    );
    expect(writer().executor.refuse(write)).toBeUndefined();
    // On a read-only profile it is refused as the user's is.
    expect(
      writer().executor.refuse({
        ...write,
        profile: {
          ...write.profile,
          target: {
            ...write.profile.target,
            config: { ...write.profile.target.config, accessMode: 'read-only' }
          }
        }
      })
    ).toMatchObject({ result: { error: { code: 'WRITE_DISABLED' } } });
  });

  it("runs the user's run of a draft an assistant wrote: the origin only labels the log row", async () => {
    const { executor: run } = executor();
    const input = await runInput('SELECT 1', { origin: 'mcp' });
    expect(run.refuse(input)).toBeUndefined();
    expect(run.logStart(input).origin).toBe('user');
  });

  it("a write's log row names its command tag; a read's row has none", async () => {
    const { executor: run } = executor();
    expect(run.logStart(await runInput('DELETE FROM t WHERE id = 1')).command).toBe('DELETE');
    expect(run.logStart(await runInput('SELECT 1')).command).toBeUndefined();
  });

  it('refuses a write where writes do not run, on a read-only or a protected profile', async () => {
    const input = await runInput('DELETE FROM t WHERE id = 1');
    expect(input.policy.statementClass).toBe('dml');
    // No write executor.
    expect(executor().executor.refuse(input)).toMatchObject({
      message: 'Writes are not available for this engine.',
      result: { error: { code: 'CAPABILITY_UNAVAILABLE' }, writeOutcome: 'not-dispatched' }
    });
    const writable = withProfile(input, { accessMode: 'read-write' });
    // The fixture's profile is read-only.
    expect(writer().executor.refuse(input)).toMatchObject({
      result: { error: { code: 'WRITE_DISABLED' }, statementClass: 'dml' }
    });
    const protectedInput = {
      ...writable,
      profile: { ...writable.profile, writeProtection: true }
    };
    expect(writer().executor.refuse(protectedInput)).toMatchObject({
      message: expect.stringContaining('write-protected'),
      result: { error: { code: 'WRITE_DISABLED' } }
    });
    expect(writer().executor.refuse(writable)).toBeUndefined();
    // The route consumed the user's review: the write runs.
    expect(
      writer().executor.refuse({
        ...protectedInput,
        policy: { ...protectedInput.policy, reviewed: true }
      })
    ).toBeUndefined();
  });

  it('a destructive write with no review is refused; a reviewed one runs', async () => {
    const input = withProfile(await runInput('DELETE FROM t'), { accessMode: 'read-write' });
    const destructive = { ...input, policy: { ...input.policy, destructive: true } };
    expect(writer().executor.refuse(destructive)).toMatchObject({
      message: expect.stringContaining('Confirm it first'),
      result: { error: { code: 'STATEMENT_NOT_SUPPORTED' }, writeOutcome: 'not-dispatched' }
    });
    expect(
      writer().executor.refuse({
        ...destructive,
        policy: { ...destructive.policy, reviewed: true }
      })
    ).toBeUndefined();
  });
});

/** The input with its profile's access mode set. */
function withProfile(
  input: PostgresqlRunInput,
  config: { accessMode: 'read-only' | 'read-write' }
): PostgresqlRunInput {
  const { target } = input.profile;
  return {
    ...input,
    profile: { ...input.profile, target: { ...target, config: { ...target.config, ...config } } }
  };
}

const stores: ReturnType<typeof createTestDatabase>[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) {
    store.sqlite.close();
    cleanupTestDatabase(store.path);
  }
});

/** An executor with writes, over the real receipts model on a test store. */
function writer(
  over: {
    answer?: (run: PostgresqlWriteRun) => Promise<SqlResult>;
    revision?: () => number | null;
  } = {}
) {
  const store = createTestDatabase('pg-executor-writes');
  stores.push(store);
  const now = new Date();
  store.db
    .insert(connections)
    .values({ id: 'pg-1', name: 'pg', uri: 'mongodb://unused', createdAt: now, updatedAt: now })
    .run();
  const receipts = createWriteReceipts(store.db);
  const asked: PostgresqlWriteRun[] = [];
  const changed: SqlResult[] = [];
  const created = createPostgresqlExecutor({
    reads: { run: async () => success([]) },
    tabResults: { setExecuting: async () => {}, setResult: async () => true },
    writes: {
      run: async (run) => {
        asked.push(run);
        return (over.answer ?? committedAnswer)(run);
      }
    },
    writeReceipts: receipts,
    currentRevision: over.revision ?? (() => 4),
    afterWrite: (_input, result) => changed.push(result)
  });
  return { executor: created, receipts, asked, changed };
}

/** What the write executor answers for a committed DELETE of one row. */
async function committedAnswer(run: PostgresqlWriteRun): Promise<SqlResult> {
  run.receipt.markExecuting();
  run.receipt.markCommitPending();
  run.onCommitSent?.();
  run.receipt.settle('committed', { command: 'DELETE', affectedRows: '1' });
  return {
    version: 1,
    providerId: 'postgresql',
    operationId: run.operationId,
    requestDigest: run.requestDigest,
    status: 'success',
    executedAt: '2026-10-22T00:00:00.000Z',
    executionTimeMs: 2,
    connectionTimeMs: 1,
    resultLimit: run.resultLimit,
    statementClass: run.statementClass,
    command: 'DELETE',
    payload: { kind: 'command', command: 'DELETE', affectedRows: '1' },
    affectedRows: '1',
    writeOutcome: 'committed',
    commitAcknowledgedAt: '2026-10-22T00:00:01.000Z'
  };
}

describe('a write', () => {
  const writeInput = async () =>
    withProfile(await runInput('DELETE FROM t WHERE id = 1'), { accessMode: 'read-write' });

  it('registers its receipt, runs with its steps and Committing, and says what changed', async () => {
    const { executor: run, receipts, asked, changed } = writer();
    const input = await writeInput();
    let committing = 0;
    const outcome = await run.execute(input, { ...ctx(), committing: () => committing++ });
    expect(outcome).toMatchObject({ status: 'success', result: { writeOutcome: 'committed' } });
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({
      statementClass: 'dml',
      command: 'DELETE',
      text: input.request.text
    });
    expect(committing).toBe(1);
    expect(receipts.get('op-exec-1')).toMatchObject({
      phase: 'committed',
      requesterId: 'user',
      requestDigest: run.digest(input),
      targetConnectionId: 'pg-1',
      targetDatabase: 'shop',
      sourceTabId: 'tab-1',
      configRevision: 4,
      command: 'DELETE',
      affectedRows: '1'
    });
    expect(changed.map((r) => r.writeOutcome)).toEqual(['committed']);
    expect(run.isWrite?.(input)).toBe(true);
    expect(run.isWrite?.(await runInput('SELECT 1'))).toBe(false);
  });

  it('the final recheck refuses a deleted profile or a new revision', async () => {
    const recheck = async (revision: number | null) => {
      const { executor: run, asked } = writer({ revision: () => revision });
      await run.execute(await writeInput(), ctx());
      return asked[0]!.beforeCommit!();
    };
    expect(await recheck(4)).toBeNull();
    expect(await recheck(5)).toBe('The connection settings changed while the write ran.');
    expect(await recheck(null)).toBe('The connection was deleted while the write ran.');
  });

  it('a receipt that cannot register sends nothing; an ID with a receipt is a conflict', async () => {
    const { executor: run, receipts, asked } = writer();
    const input = await writeInput();
    receipts.register({
      operationId: 'op-exec-1',
      connectionId: 'pg-1',
      providerId: 'postgresql',
      requestDigest: 'other',
      submittedDigest: 'other',
      modifiedByUser: false,
      requesterId: 'user',
      targetConnectionId: 'pg-1',
      configRevision: 4,
      targetDatabase: 'shop',
      sourceTabId: null,
      origin: 'user'
    });
    expect(await run.execute(input, ctx())).toMatchObject({
      status: 'error',
      result: { error: { code: 'REQUEST_CONFLICT' }, writeOutcome: 'not-dispatched' }
    });
    const broken = writer();
    broken.receipts.register = () => {
      throw new Error('disk full');
    };
    expect(await broken.executor.execute(input, ctx())).toMatchObject({
      result: { error: { code: 'WRITE_NOT_RECORDED' }, writeOutcome: 'not-dispatched' }
    });
    expect(asked).toHaveLength(0);
    expect(broken.asked).toHaveLength(0);
  });

  it('a throw after COMMIT went out is unknown, from the receipt, and still invalidates', async () => {
    const {
      executor: run,
      receipts,
      changed
    } = writer({
      answer: async (write) => {
        write.receipt.markExecuting();
        write.receipt.markCommitPending();
        throw new Error('the client broke after COMMIT');
      }
    });
    const outcome = await run.execute(await writeInput(), ctx());
    expect(outcome).toMatchObject({
      status: 'unknown',
      result: {
        writeOutcome: 'unknown',
        error: { code: 'WRITE_OUTCOME_UNKNOWN', retryable: false }
      }
    });
    expect(receipts.get('op-exec-1')?.phase).toBe('unknown');
    expect(changed.map((r) => r.writeOutcome)).toEqual(['unknown']);
  });

  it('2.2.0: an unknown ANALYZE gives the effect its planned command, so the catalog stays current', async () => {
    const { executor: run, changed } = writer({
      answer: async (write) => {
        write.receipt.markExecuting();
        write.receipt.markCommitPending();
        throw new Error('the client broke after COMMIT');
      }
    });
    const input = withProfile(await runInput('ANALYZE t'), { accessMode: 'read-write' });
    const outcome = await run.execute(input, ctx());
    expect(outcome).toMatchObject({ status: 'unknown', result: { writeOutcome: 'unknown' } });
    expect(outcome.result.command).toBeUndefined();
    expect(changed.map((r) => [r.writeOutcome, r.statementClass, r.command])).toEqual([
      ['unknown', 'ddl', 'ANALYZE']
    ]);
    const events: string[] = [];
    sqlWriteEffects({
      listing: 'postgresql',
      cache: { markProfileStale: () => events.push('stale') },
      broadcast: (event) => events.push(event.type)
    })(input, changed[0]!);
    expect(events).toEqual(['providerData:changed']);
  });

  it('a rolled-back write changes nothing outside its result', async () => {
    const { executor: run, changed } = writer({
      answer: async (write) => {
        write.receipt.markExecuting();
        write.receipt.settle('rolled-back');
        return {
          ...(await committedAnswer({
            ...write,
            receipt: { ...write.receipt, settle: () => true }
          })),
          status: 'error',
          writeOutcome: 'rolled-back',
          payload: undefined,
          affectedRows: undefined,
          commitAcknowledgedAt: undefined,
          error: { code: 'DATABASE_ERROR', message: 'x', retryable: false, sqlState: '23505' }
        };
      }
    });
    expect((await run.execute(await writeInput(), ctx())).status).toBe('error');
    expect(changed).toEqual([]);
  });

  it('an ID the registry lost answers from its receipt; another input is a conflict', async () => {
    const { executor: run } = writer();
    const input = await writeInput();
    expect(run.recorded?.(input)).toBeUndefined();
    await run.execute(input, ctx());
    expect(run.recorded?.(input)).toMatchObject({
      status: 'success',
      result: {
        writeOutcome: 'committed',
        payload: { kind: 'command', command: 'DELETE', affectedRows: '1' },
        requestDigest: run.digest(input)
      }
    });
    const otherText = withProfile(await runInput('DELETE FROM t WHERE id = 2'), {
      accessMode: 'read-write'
    });
    expect(run.recorded?.(otherText)).toBe('conflict');
    expect(
      run.recorded?.({ ...input, owner: { kind: 'mcp', transportGeneration: 1, sessionId: null } })
    ).toBe('conflict');
    expect(run.recorded?.({ ...input, request: { ...input.request, database: 'other' } })).toBe(
      'conflict'
    );
  });

  it("the log row keeps a write's outcome and its count", async () => {
    const { executor: run } = writer();
    const input = await writeInput();
    const outcome = await run.execute(input, ctx());
    expect(await run.logFinish(input, outcome, { durationMs: 3, superseded: false })).toMatchObject(
      {
        state: 'success',
        writeOutcome: 'committed',
        counts: { returned: '0', affected: '1' }
      }
    );
  });
});

describe('the read it asks for', () => {
  it('passes the target, the text, the mode, the cap, the deadline and the signal', async () => {
    const { executor: run, asked } = executor();
    const signal = new AbortController().signal;
    const input = await runInput('SHOW search_path');
    const outcome = await run.execute(input, ctx(signal));
    expect(outcome.status).toBe('success');
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({
      operationId: 'op-exec-1',
      requestDigest: run.digest(input),
      database: 'shop',
      schema: 'public',
      text: 'SHOW search_path',
      mode: 'show',
      command: 'SHOW',
      resultLimit: 500,
      deadlineAt: 1_000_000
    });
    expect(asked[0]?.signal).toBe(signal);
    expect(asked[0]?.target.password).toBe('secret');
  });

  it('gives the read a version gate for the parsed statement', async () => {
    const { executor: run, asked } = executor();
    await run.execute(
      await runInput(
        'EXPLAIN MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN DELETE RETURNING t.id'
      ),
      ctx()
    );
    const gate = asked[0]?.versionGate;
    expect(gate?.(160000)).toBe('MERGE ... RETURNING needs PostgreSQL 17 or later.');
    expect(gate?.(170000)).toBeNull();
    const plain = executor();
    await plain.executor.execute(await runInput('SELECT 1'), ctx());
    expect(plain.asked[0]?.versionGate?.(150000)).toBeNull();
  });

  it("answers the read's status and its message", async () => {
    const failing = executor(() => ({
      ...success([]),
      status: 'error',
      payload: undefined,
      error: { code: 'QUERY_SYNTAX', message: 'syntax error', retryable: false, sqlState: '42601' }
    }));
    const outcome = await failing.executor.execute(await runInput(), ctx());
    expect(outcome).toMatchObject({ status: 'error', message: 'syntax error' });
  });
});

describe('the log row and the storage', () => {
  it('a success counts the rows and captures them with their columns under the settings', async () => {
    const { executor: run, captured } = executor();
    const input = await runInput();
    const end = await run.logFinish(
      input,
      { status: 'success', result: success([['1'], ['2']]) },
      { durationMs: 7, superseded: false }
    );
    expect(end).toEqual({
      state: 'success',
      durationMs: 7,
      counts: { returned: '2' },
      response: [['n'], ['1'], ['2']]
    });
    expect(captured[0]?.storeResultDocs).toBe('on');
  });

  it('a profile that keeps results off disk stores no rows in the log row or on the tab', async () => {
    const { executor: run } = executor();
    const input = await runInput();
    const off = { ...input, profile: { ...input.profile, storeResultDocs: 'off' as const } };
    const end = await run.logFinish(
      off,
      { status: 'success', result: success([['1']]) },
      { durationMs: 1, superseded: false }
    );
    expect(end).toMatchObject({ responseCapture: 'suppressed' });
    expect(end).not.toHaveProperty('response');
    expect(run.storesDocuments(off)).toBe(false);
    expect(run.storesDocuments(input)).toBe(true);
  });

  it('an error keeps its code and SQLSTATE; a stop is QUERY_CANCELLED with its reason', async () => {
    const { executor: run } = executor();
    const input = await runInput();
    const failed = await run.logFinish(
      input,
      {
        status: 'error',
        message: 'syntax error',
        result: {
          ...success([]),
          status: 'error',
          error: {
            code: 'QUERY_SYNTAX',
            message: 'syntax error',
            retryable: false,
            sqlState: '42601'
          }
        }
      },
      { durationMs: 1, superseded: false }
    );
    expect(failed).toEqual({
      state: 'error',
      durationMs: 1,
      error: { code: 'QUERY_SYNTAX', message: 'syntax error', sqlState: '42601' }
    });
    // With result data off disk, the log row keeps the code and no server message.
    const off = { ...input, profile: { ...input.profile, storeResultDocs: 'off' as const } };
    const quiet = await run.logFinish(
      off,
      {
        status: 'error',
        message: 'syntax error at "secret"',
        result: {
          ...success([]),
          status: 'error',
          error: { code: 'QUERY_SYNTAX', message: 'syntax error at "secret"', retryable: false }
        }
      },
      { durationMs: 1, superseded: false }
    );
    expect(quiet).toMatchObject({
      error: { code: 'QUERY_SYNTAX', message: 'The query failed (QUERY_SYNTAX).' }
    });
    const stopped = await run.logFinish(
      input,
      {
        status: 'cancelled',
        message: 'Operation cancelled',
        result: { ...success([]), status: 'cancelled' }
      },
      { durationMs: 2, superseded: true }
    );
    expect(stopped).toEqual({
      state: 'cancelled',
      durationMs: 2,
      error: { code: 'QUERY_CANCELLED', message: 'Operation cancelled' },
      reason: 'superseded'
    });
  });

  it('the log target is the profile and the database, or the schema when the request names one', async () => {
    const { executor: run } = executor();
    const input = await runInput();
    expect(run.logStart(input).target).toEqual({
      kind: 'saved',
      version: 1,
      profileId: 'pg-1',
      configRevision: 4,
      label: 'Shop',
      native: {
        providerId: 'postgresql',
        locator: {
          version: 1,
          providerId: 'postgresql',
          kind: 'schema',
          database: 'shop',
          schema: 'public'
        }
      }
    });
    const noSchema = { ...input, request: { ...input.request, schema: null } };
    expect(run.logStart(noSchema).target).toMatchObject({
      native: { locator: { kind: 'database', database: 'shop' } }
    });
  });
});
