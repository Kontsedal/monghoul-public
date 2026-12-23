import { describe, expect, it, spyOn } from 'bun:test';
import { ONLY_READS_PAGE_TEXT } from '@shared/providers/sql/sqlLimits';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { logger } from '@sidecar/platform/logger';
import {
  type ClickhouseRunInput,
  createClickhouseExecutor
} from '@sidecar/providers/clickhouse/run/clickhouseExecutor';
import type { ClickhouseReadRun } from '@sidecar/providers/clickhouse/run/clickhouseReads';
import type { ProviderRunContext } from '@sidecar/providers/run/queryRunTypes';
import { postgresqlExecutionDigest } from '@sidecar/providers/run/requestDigest';
import {
  PROTECTED_WRITE_TEXT,
  READ_ONLY_TEXT,
  UNREVIEWED_WRITE_TEXT,
  WRITES_UNAVAILABLE_TEXT
} from '@sidecar/providers/sql/writes/sqlWriteRules';
import { getTelemetry, TelemetryEvents } from '@sidecar/telemetry';

/**
 * ClickHouse's query executor: its own digest, the write refusal, the read it hands to
 * `ClickhouseReads`, and the log row's target.
 */

const input = (fields: Partial<ClickhouseRunInput['policy']> = {}): ClickhouseRunInput => ({
  operationId: 'op1',
  tabId: 't1',
  profile: {
    id: 'ch1',
    providerId: 'clickhouse',
    name: 'Analytics',
    target: {
      connectionId: 'ch1',
      revision: 2,
      config: { accessMode: 'read-write', queryTimeoutMs: 30_000 }
    } as never,
    storeResultDocs: 'on',
    writeProtection: false
  },
  configRevision: 2,
  request: {
    version: 1,
    providerId: 'clickhouse',
    kind: 'sql',
    database: 'events',
    schema: null,
    text: 'SELECT 1',
    parameters: []
  },
  origin: 'user',
  owner: { kind: 'user' },
  policy: { statementClass: 'read', command: 'SELECT', logOrigin: 'user', ...fields },
  authorization: { kind: 'user' },
  executionOptions: { resultLimit: 100, timeoutMs: 32_000 },
  publication: 'query-result'
});

const success = (run: ClickhouseReadRun): SqlResult => ({
  version: 1,
  providerId: 'clickhouse',
  operationId: run.operationId,
  requestDigest: run.requestDigest,
  status: 'success',
  executedAt: new Date().toISOString(),
  executionTimeMs: 1,
  connectionTimeMs: 1,
  resultLimit: run.resultLimit,
  statementClass: 'read',
  command: 'SELECT',
  payload: {
    kind: 'tabular',
    columns: [],
    rows: [],
    completeness: {
      rowsComplete: true,
      valuesComplete: true,
      reason: 'complete',
      continuation: null,
      rerunRequired: false
    }
  }
});

function setup() {
  const runs: ClickhouseReadRun[] = [];
  const executor = createClickhouseExecutor({
    reads: {
      run: async (run) => {
        runs.push(run);
        return success(run);
      }
    },
    tabResults: {} as never
  });
  return { executor, runs };
}

describe('the ClickHouse executor', () => {
  it('has its own digest, apart from a PostgreSQL run of the same text', () => {
    const { executor } = setup();
    const digest = executor.digest(input());
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(digest).not.toBe(
      postgresqlExecutionDigest({
        connectionId: 'ch1',
        configRevision: 2,
        request: input().request,
        resultLimit: 100,
        byteLimit: 8 * 1024 * 1024,
        accessMode: 'read-write',
        statementClass: 'read',
        origin: 'user'
      })
    );
  });

  it('a read takes a window past the first row; a write with one is refused', () => {
    const { executor } = setup();
    const paged = {
      ...input(),
      executionOptions: { resultLimit: 100, rowOffset: 100, timeoutMs: 32_000 }
    };
    expect(executor.refuse(paged)).toBeUndefined();
    const write = {
      ...input({ statementClass: 'dml', command: 'INSERT' }),
      executionOptions: paged.executionOptions
    };
    expect(executor.refuse(write)?.message).toBe(ONLY_READS_PAGE_TEXT);
    // The digest of a later window is its own, and offset 0 keeps the old one.
    expect(executor.digest(paged)).not.toBe(executor.digest(input()));
  });

  it('refuses a write by the SQL write rules, and runs a read', () => {
    const drop = { statementClass: 'ddl', command: 'DROP TABLE', destructive: true } as const;
    // No write executor: every write is refused, as in a build with no writes.
    const { executor } = setup();
    expect(executor.refuse(input())).toBeUndefined();
    const refused = executor.refuse(input(drop));
    expect(refused?.message).toBe(WRITES_UNAVAILABLE_TEXT);
    expect(refused?.result).toMatchObject({
      providerId: 'clickhouse',
      status: 'error',
      statementClass: 'ddl',
      writeOutcome: 'not-dispatched',
      error: { code: 'CAPABILITY_UNAVAILABLE' }
    });
    const writes = { run: async () => ({}) as SqlResult };
    const writeReceipts = {} as never;
    const able = createClickhouseExecutor({
      reads: { run: async (run) => success(run) },
      tabResults: {} as never,
      writes,
      writeReceipts
    });
    // An unreviewed destructive write; reviewed, it runs.
    expect(able.refuse(input(drop))?.message).toBe(UNREVIEWED_WRITE_TEXT);
    expect(able.refuse(input({ ...drop, reviewed: true }))).toBeUndefined();
    // A plain INSERT needs no review.
    expect(able.refuse(input({ statementClass: 'dml', command: 'INSERT' }))).toBeUndefined();
    // A read-only profile and a write-protected one.
    const readOnly = input({ statementClass: 'dml', command: 'INSERT' });
    (readOnly.profile.target.config as { accessMode: string }).accessMode = 'read-only';
    expect(able.refuse(readOnly)?.message).toBe(READ_ONLY_TEXT);
    const guarded = input({ statementClass: 'dml', command: 'INSERT' });
    guarded.profile.writeProtection = true;
    expect(able.refuse(guarded)?.message).toBe(PROTECTED_WRITE_TEXT);
    expect(
      able.refuse({ ...guarded, policy: { ...guarded.policy, reviewed: true } })
    ).toBeUndefined();
  });

  it('a write never marks the run committing; the send marks it sent', async () => {
    let committing = 0;
    let sent = 0;
    const runs: unknown[] = [];
    const executor = createClickhouseExecutor({
      reads: { run: async (run) => success(run) },
      tabResults: {} as never,
      writes: {
        run: async (run) => {
          runs.push(run);
          return { ...success(run as never), statementClass: 'dml', writeOutcome: 'committed' };
        }
      },
      writeReceipts: {
        register: () => ({ registered: true }),
        markExecuting: () => true,
        markCommitPending: () => true,
        settle: () => true,
        get: () => null
      } as never
    });
    const ctx = {
      operationId: 'op1',
      signal: new AbortController().signal,
      deadlineAt: Date.now() + 30_000,
      startedAt: 0,
      owner: { kind: 'user' },
      committing: () => {
        committing++;
      },
      sent: () => {
        sent++;
      }
    } as ProviderRunContext;
    await executor.execute(
      input({ statementClass: 'dml', command: 'INSERT', inParts: true, reviewed: true }),
      ctx
    );
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ inParts: true });
    // Stop stays on; a tab close or a profile change after the send waits for the answer.
    (runs[0] as { onSent: () => void }).onSent();
    expect(sent).toBe(1);
    expect(committing).toBe(0);
  });

  it('hands the read its text, database, cap, deadline and revision', async () => {
    const { executor, runs } = setup();
    const control = new AbortController();
    const ctx = {
      operationId: 'op1',
      signal: control.signal,
      deadlineAt: 123,
      startedAt: 0,
      owner: { kind: 'user' },
      committing: () => {}
    } as ProviderRunContext;
    const outcome = await executor.execute(input({ requestRevision: 7 }), ctx);
    expect(outcome.status).toBe('success');
    expect(runs[0]).toMatchObject({
      operationId: 'op1',
      database: 'events',
      text: 'SELECT 1',
      command: 'SELECT',
      resultLimit: 100,
      deadlineAt: 123,
      requestRevision: 7,
      signal: control.signal
    });
    expect(runs[0]!.requestDigest).toBe(executor.digest(input({ requestRevision: 7 })));
  });

  it("names the profile and the database in the log row's target", () => {
    const { executor } = setup();
    expect(executor.logStart(input())).toEqual({
      providerId: 'clickhouse',
      origin: 'user',
      target: {
        kind: 'saved',
        version: 1,
        profileId: 'ch1',
        configRevision: 2,
        label: 'Analytics',
        native: {
          providerId: 'clickhouse',
          locator: { version: 1, providerId: 'clickhouse', kind: 'database', database: 'events' }
        }
      },
      request: input().request
    });
    expect(executor.storesDocuments(input())).toBe(true);
  });
});

describe("the executor's read log, refusals and tracking", () => {
  const contextOf = () =>
    ({
      operationId: 'op1',
      signal: new AbortController().signal,
      deadlineAt: 123,
      startedAt: 0,
      owner: { kind: 'user' },
      committing: () => {}
    }) as ProviderRunContext;
  const failure = (run: ClickhouseReadRun): SqlResult => ({
    ...success(run),
    status: 'error',
    error: { code: 'QUERY_SYNTAX', message: 'Bad.', retryable: false, serverCode: 62 }
  });

  it('logs a failed read with its codes, and logs a successful read not at all', async () => {
    const info = spyOn(logger, 'info').mockImplementation((() => {}) as never);
    try {
      const failing = createClickhouseExecutor({
        reads: { run: async (run) => failure(run) },
        tabResults: {} as never
      });
      const outcome = await failing.execute(input(), contextOf());
      expect(outcome.status).toBe('error');
      expect(info).toHaveBeenCalledTimes(1);
      expect(info.mock.calls[0]).toEqual([
        { operationId: 'op1', connectionId: 'ch1', code: 'QUERY_SYNTAX', serverCode: 62 },
        'ClickHouse query failed'
      ]);
      info.mockClear();
      const { executor } = setup();
      expect((await executor.execute(input(), contextOf())).status).toBe('success');
      expect(info).not.toHaveBeenCalled();
    } finally {
      info.mockRestore();
    }
  });

  it('answers a refusal with no time spent', () => {
    const { executor } = setup();
    const refused = executor.refuse(input({ statementClass: 'ddl', command: 'DROP TABLE' }));
    expect(refused?.result).toMatchObject({ executionTimeMs: 0, connectionTimeMs: 0 });
  });

  it('tracks a successful read as a success', async () => {
    const tracked: Array<[string, Record<string, unknown> | undefined]> = [];
    const spy = spyOn(getTelemetry(), 'track').mockImplementation((event, properties) => {
      tracked.push([event, properties as Record<string, unknown>]);
    });
    try {
      const { executor } = setup();
      const outcome = await executor.execute(input(), contextOf());
      executor.track?.(input(), outcome, 5);
      expect(tracked).toHaveLength(1);
      expect(tracked[0]![0]).toBe(TelemetryEvents.QUERY_EXECUTED);
      expect(tracked[0]![1]).toMatchObject({ success: true, provider: 'clickhouse' });
    } finally {
      spy.mockRestore();
    }
  });
});
