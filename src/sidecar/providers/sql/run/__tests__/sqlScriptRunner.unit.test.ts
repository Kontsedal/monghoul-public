import { describe, expect, it } from 'bun:test';
import { WRITE_OUTCOME_UNKNOWN } from '@shared/providers/providerErrors';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import {
  SCRIPT_SESSION_LOST,
  SCRIPT_WRITE_UNKNOWN,
  SQL_SCRIPT_MAX_GRIDS
} from '@shared/providers/sql/sqlScript';
import { postgresqlSummaryColumn } from '@sidecar/providers/postgresql/run/postgresqlScriptExecutor';
import { QueryCancelledError, QueryTimeoutError } from '@sidecar/providers/run/abortReasons';
import type { SqlRunInput, SqlRunPlan } from '@sidecar/providers/sql/run/sqlProviders';
import { decodeSqlResult } from '@sidecar/providers/sql/run/sqlResultCodecs';
import {
  runSqlScript,
  type SqlScriptInput,
  type SqlScriptRunnerDeps,
  type SqlScriptSession
} from '@sidecar/providers/sql/run/sqlScriptRunner';

/** The run of a script's statements, with a fake coordinator run. */

const base = (operationId: string): SqlResult => ({
  version: 1,
  providerId: 'postgresql',
  operationId,
  requestDigest: 'd',
  status: 'success',
  executedAt: '2026-10-26T00:00:00.000Z',
  executionTimeMs: 2,
  connectionTimeMs: 0,
  resultLimit: 1000,
  statementClass: 'read'
});

const readOf = (operationId: string, rows: string[][]): SqlResult => ({
  ...base(operationId),
  payload: {
    kind: 'tabular',
    columns: [postgresqlSummaryColumn(0, 'v', 'text')],
    rows,
    completeness: {
      rowsComplete: true,
      valuesComplete: true,
      reason: 'complete',
      continuation: null,
      rerunRequired: false
    }
  }
});

/** What each statement text answers. */
const answers: Record<string, (id: string) => SqlResult> = {
  'SELECT 1': (id) => readOf(id, [['1']]),
  BAD: (id) => ({
    ...base(id),
    status: 'error',
    error: { code: 'QUERY_FAILED', message: 'syntax error', retryable: false }
  }),
  WRITE: (id) => ({
    ...base(id),
    statementClass: 'dml',
    command: 'UPDATE',
    affectedRows: '3',
    writeOutcome: 'committed',
    payload: { kind: 'command', command: 'UPDATE', affectedRows: '3' }
  }),
  STOPPED: (id) => ({
    ...base(id),
    status: 'cancelled',
    cancellation: { reason: 'user', confirmation: 'server-confirmed' }
  }),
  LOST: (id) => ({
    ...base(id),
    status: 'unknown',
    statementClass: 'dml',
    writeOutcome: 'unknown',
    error: { code: WRITE_OUTCOME_UNKNOWN, message: 'not confirmed', retryable: false }
  })
};

const planOf = (text: string, at: number): SqlRunPlan => ({
  text,
  sourceStartUtf16: at * 20,
  sourceEndUtf16: at * 20 + text.length,
  prefixUtf16: 0,
  facts: {
    statementClass: text === 'WRITE' || text === 'LOST' ? 'dml' : 'read',
    command: text === 'WRITE' ? 'UPDATE' : 'SELECT',
    destructive: false
  },
  ...(text === 'SELECT 1' ? { bind: [{ name: '1', typeOid: null, text: 'v' }] } : {})
});

function setup(
  texts: string[],
  options: {
    onError?: 'stop' | 'continue';
    session?: Partial<SqlScriptSession> | 'fails';
    during?: (index: number, controller: AbortController) => void;
  } = {}
) {
  const controller = new AbortController();
  const ran: SqlRunInput[] = [];
  let ended = 0;
  let next = 0;
  const reported: string[] = [];
  const deps: SqlScriptRunnerDeps = {
    providerId: 'postgresql',
    newOperationId: () => `op-step-${next++}`,
    run: async (input) => {
      ran.push(input);
      options.during?.(ran.length - 1, controller);
      const answer = answers[input.request.text] ?? answers['SELECT 1']!;
      return {
        state: 'completed',
        operationId: input.operationId,
        target: { providerId: 'postgresql', connectionId: 'p', configRevision: 1 },
        status: 'success',
        result: answer(input.operationId),
        published: false
      };
    },
    column: postgresqlSummaryColumn,
    ...(options.session === undefined
      ? {}
      : {
          open: async () => {
            if (options.session === 'fails') throw new Error('no connection');
            return {
              policy: { held: 'lease' },
              usable: () => true,
              end: async () => {
                ended++;
              },
              ...(options.session as Partial<SqlScriptSession>)
            };
          }
        })
  };
  const input: SqlScriptInput = {
    operationId: 'op-script',
    tabId: 'tab-1',
    profile: {
      id: 'p',
      providerId: 'postgresql',
      name: 'pg',
      writeProtection: false,
      storeResultDocs: 'on',
      target: {
        connectionId: 'p',
        revision: 1,
        config: { resultCap: 1000, queryTimeoutMs: 30_000, accessMode: 'read-write' }
      }
    },
    configRevision: 1,
    request: {
      version: 1,
      providerId: 'postgresql',
      kind: 'script',
      database: 'shop',
      schema: null,
      text: texts.join(';\n'),
      parameters: []
    },
    origin: 'user',
    owner: { kind: 'user' },
    authorization: { kind: 'user' },
    policy: {
      steps: texts.map((text, at) => ({ plan: planOf(text, at), policy: { step: at } })),
      onError: options.onError ?? 'stop',
      logOrigin: 'user',
      statementClass: 'dml',
      destructive: false,
      reviewed: false,
      requestRevision: 4,
      requestedResultLimit: null,
      stepTimeoutMs: 5000,
      sourceStartUtf16: 0,
      sourceEndUtf16: 100
    },
    executionOptions: { resultLimit: 1000, timeoutMs: 60_000 },
    publication: 'query-result'
  };
  const run = () =>
    runSqlScript(
      deps,
      input,
      {
        operationId: 'op-script',
        signal: controller.signal,
        deadlineAt: Date.now() + 60_000,
        startedAt: Date.now(),
        owner: { kind: 'user' },
        committing: () => {},
        progress: (done, total, text) => {
          reported.push(`${done}/${total} ${text}`);
        }
      },
      'script-digest'
    );
  return { run, ran, controller, ended: () => ended, reported };
}

const statuses = (result: SqlResult) => result.script?.steps.map((step) => step.status);

describe('runSqlScript', () => {
  it('runs each statement in order as a run of its own in the session, and sums them up', async () => {
    let resets = 0;
    const { run, ran, ended } = setup(['SELECT 1', 'WRITE'], {
      session: {
        reset: async () => {
          resets++;
        }
      }
    });
    const result = await run();
    // The session's settings go back after each statement.
    expect(resets).toBe(2);
    expect(ran.map((one) => one.operationId)).toEqual(['op-step-0', 'op-step-1']);
    expect(ran[0]?.tabId).toBeUndefined();
    expect(ran[0]).toMatchObject({
      owner: { kind: 'job', operationId: 'op-script' },
      request: { kind: 'sql', text: 'SELECT 1', parameters: [{ name: '1', text: 'v' }] },
      policy: { step: 0, held: 'lease', requestedResultLimit: null },
      executionOptions: { timeoutMs: 5000 }
    });
    expect(ran[0]?.parentSignal).toBeDefined();
    expect(ended()).toBe(1);
    expect(result.status).toBe('success');
    expect(result.script?.steps).toEqual([
      expect.objectContaining({ index: 0, status: 'success', rowCount: 1, result: 0 }),
      expect.objectContaining({
        index: 1,
        command: 'UPDATE',
        affectedRows: '3',
        writeOutcome: 'committed'
      })
    ]);
    expect(result.script?.results.map((one) => one.operationId)).toEqual(['op-step-0']);
    expect(result.payload?.kind === 'tabular' && result.payload.rows).toEqual([
      ['1', 'SELECT', 'success', '1', '2', null],
      ['2', 'UPDATE', 'success', '3', '2', null]
    ]);
    expect(result).toMatchObject({ requestRevision: 4, statement: { sourceStartUtf16: 0 } });
    // The summary is a valid PostgreSQL result, as the tab stores it.
    expect(decodeSqlResult(result)).toEqual(result as never);
  });

  it('reports its progress before each statement it runs, and not for a skipped one', async () => {
    const { run, reported } = setup(['SELECT 1', 'BAD', 'SELECT 1']);
    await run();
    expect(reported).toEqual(['0/3 Statement 1 of 3', '1/3 Statement 2 of 3']);
  });

  it('stops at the first error and skips the rest, and names the statement', async () => {
    const { run, ran, ended } = setup(['SELECT 1', 'BAD', 'SELECT 1'], { session: {} });
    const result = await run();
    expect(ran).toHaveLength(2);
    expect(statuses(result)).toEqual(['success', 'error', 'skipped']);
    expect(result.error).toEqual({
      code: 'QUERY_FAILED',
      message: 'Statement 2 of the script: syntax error',
      retryable: false
    });
    expect(ended()).toBe(1);
    expect(decodeSqlResult(result)).toEqual(result as never);
  });

  it('goes on after an error when asked, but never after a write that is not known', async () => {
    const goes = await setup(['BAD', 'SELECT 1'], { onError: 'continue' }).run();
    expect(statuses(goes)).toEqual(['error', 'success']);
    expect(goes.status).toBe('error');
    const lost = await setup(['LOST', 'SELECT 1'], { onError: 'continue' }).run();
    expect(statuses(lost)).toEqual(['unknown', 'skipped']);
    expect(lost.error?.code).toBe(SCRIPT_WRITE_UNKNOWN);
    expect(lost.status).toBe('error');
    expect(decodeSqlResult(lost)).toEqual(lost as never);
  });

  it("a Stop skips the statements after the running one; the time limit is the script's error", async () => {
    const stopped = await setup(['SELECT 1', 'SELECT 1', 'SELECT 1'], {
      during: (index, controller) => {
        if (index === 1) controller.abort(new Error('stop'));
      }
    }).run();
    expect(statuses(stopped)).toEqual(['success', 'success', 'skipped']);
    expect(stopped.status).toBe('cancelled');
    // A cancelled result has its cancellation and no error, so it decodes.
    expect(stopped.cancellation).toEqual({ reason: 'user', confirmation: 'not-dispatched' });
    expect(stopped.error).toBeUndefined();
    expect(decodeSqlResult(stopped)).toEqual(stopped as never);
    const late = await setup(['SELECT 1', 'SELECT 1'], {
      during: (index, controller) => {
        if (index === 0) controller.abort(new QueryTimeoutError(120_000));
      }
    }).run();
    expect(late.error).toEqual({
      code: 'QUERY_TIMEOUT',
      message: 'The script passed its time limit of 2 minutes.',
      retryable: true
    });
    expect(decodeSqlResult(late)).toEqual(late as never);
  });

  it('stops when the session is no longer usable, and when it does not open', async () => {
    let clean = true;
    const dirty = setup(['SELECT 1', 'SELECT 1'], {
      session: { usable: () => clean },
      during: () => {
        clean = false;
      }
    });
    const lostSession = await dirty.run();
    expect(statuses(lostSession)).toEqual(['success', 'skipped']);
    // A script that did not finish is never a success.
    expect(lostSession.status).toBe('error');
    expect(lostSession.error?.code).toBe(SCRIPT_SESSION_LOST);
    expect(lostSession.error?.message).toMatch(/^Statement 1 of the script left its connection/);
    expect(decodeSqlResult(lostSession)).toEqual(lostSession as never);
    const closed = await setup(['SELECT 1'], { session: 'fails' }).run();
    expect(statuses(closed)).toEqual(['skipped']);
    expect(closed.error?.message).toBe('no connection');
    expect(decodeSqlResult(closed)).toEqual(closed as never);
  });

  it('keeps at most the most grids, and the later statements keep their counts', async () => {
    const texts = Array.from({ length: SQL_SCRIPT_MAX_GRIDS + 2 }, () => 'SELECT 1');
    const result = await setup(texts).run();
    expect(result.script?.results).toHaveLength(SQL_SCRIPT_MAX_GRIDS);
    const last = result.script?.steps.at(-1);
    expect(last?.result).toBeUndefined();
    expect(last?.rowCount).toBe(1);
  });

  it('an unknown write says so before an earlier error, a stop or the time limit', async () => {
    const after = await setup(['BAD', 'LOST'], { onError: 'continue' }).run();
    expect(statuses(after)).toEqual(['error', 'unknown']);
    expect(after.error).toEqual({
      code: SCRIPT_WRITE_UNKNOWN,
      message: 'Statement 2 of the script: not confirmed',
      retryable: false
    });
    expect(decodeSqlResult(after)).toEqual(after as never);
    const timedOut = await setup(['LOST', 'SELECT 1'], {
      during: (index, controller) => {
        if (index === 0) controller.abort(new QueryTimeoutError(60_000));
      }
    }).run();
    expect(timedOut.error?.code).toBe(SCRIPT_WRITE_UNKNOWN);
    expect(decodeSqlResult(timedOut)).toEqual(timedOut as never);
  });

  it("a stopped statement's confirmation and the stop's reason reach the summary", async () => {
    const stopped = await setup(['SELECT 1', 'STOPPED', 'SELECT 1'], {
      during: (index, controller) => {
        if (index === 1) controller.abort(new QueryCancelledError('superseded'));
      }
    }).run();
    expect(stopped.cancellation).toEqual({
      reason: 'superseded',
      confirmation: 'server-confirmed'
    });
    expect(decodeSqlResult(stopped)).toEqual(stopped as never);
    // A stop while the session opens: nothing was sent, and no error.
    const early = setup(['SELECT 1'], { session: 'fails' });
    early.controller.abort(new QueryCancelledError('user'));
    const none = await early.run();
    expect(none).toMatchObject({
      status: 'cancelled',
      cancellation: { reason: 'user', confirmation: 'not-dispatched' }
    });
    expect(none.error).toBeUndefined();
    expect(decodeSqlResult(none)).toEqual(none as never);
  });
});
