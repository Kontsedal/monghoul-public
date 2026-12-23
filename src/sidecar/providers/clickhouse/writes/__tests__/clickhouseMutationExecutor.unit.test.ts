import { describe, expect, it } from 'bun:test';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { buildClickhouseEditBatch } from '@sidecar/providers/clickhouse/writes/clickhouseEditStatements';
import type { ClickhouseMutationRun } from '@sidecar/providers/clickhouse/writes/clickhouseMutationApply';
import {
  type ClickhouseMutationInput,
  createClickhouseMutationExecutor
} from '@sidecar/providers/clickhouse/writes/clickhouseMutationExecutor';
import type { PreparedClickhouseBatch } from '@sidecar/providers/clickhouse/writes/clickhouseMutations';
import { describeBatchRefusals, refusalDeps } from '@tests/helpers/app/batchRefusals';
import { CAPTURE, SNAPSHOT, update, v } from '@tests/helpers/app/clickhouseGridBatch';

/**
 * The coordinator's executor of a ClickHouse grid apply, as PostgreSQL's: the refusals before a
 * run, the receipt's registration, the effects of a committed or unknown batch, the event every
 * outcome sends, and a log row with the code only.
 */

const BATCH: PreparedClickhouseBatch = (() => {
  const batch = buildClickhouseEditBatch(
    { snapshotId: 'snap', capture: CAPTURE, rowOf: SNAPSHOT.rowOf },
    { snapshotId: 'snap', changes: [update('t0', { note: v('x') })] }
  );
  return {
    previewId: 'p1',
    tabId: 'tab1',
    operationId: 'read1',
    snapshotId: 'snap',
    connectionId: 'ch1',
    revision: 3,
    database: 'shop',
    table: 'items',
    digest: batch.digest,
    expiresAt: Date.now() + 60_000,
    capture: CAPTURE,
    batch
  };
})();

const result = (fields: Partial<SqlResult>): SqlResult =>
  ({
    version: 1,
    providerId: 'clickhouse',
    operationId: 'op1',
    requestDigest: BATCH.digest,
    executedAt: new Date().toISOString(),
    executionTimeMs: 1,
    connectionTimeMs: 1,
    resultLimit: 50,
    statementClass: 'dml',
    ...fields
  }) as SqlResult;

function setup(answer: SqlResult, options: { held?: boolean } = {}) {
  const events: string[] = [];
  const runs: ClickhouseMutationRun[] = [];
  const executor = createClickhouseMutationExecutor({
    writes: {
      run: async (run) => {
        runs.push(run);
        return answer;
      }
    },
    writeReceipts: {
      register: () => ({ registered: true }) as never,
      markExecuting: () => true,
      markCommitPending: () => true,
      settle: () => true,
      get: () => null
    },
    mutations: {
      claimed: (id) => (options.held !== false && id === 'p1' ? BATCH : undefined),
      release: (id) => events.push(`release ${id}`)
    },
    snapshots: { end: (id) => events.push(`end ${id}`) },
    currentRevision: () => 3,
    afterWrite: () => events.push('afterWrite'),
    broadcast: (event) =>
      events.push(`${event.type} ${(event as { payload?: { outcome?: string } }).payload?.outcome}`)
  });
  const input = (accessMode = 'read-write'): ClickhouseMutationInput => ({
    operationId: 'op1',
    tabId: 'tab1',
    profile: {
      id: 'ch1',
      providerId: 'clickhouse',
      name: 'ch',
      storeResultDocs: 'off',
      writeProtection: false,
      target: { revision: 3, config: { accessMode, queryTimeoutMs: 1000 } }
    } as never,
    configRevision: 3,
    request: {
      version: 1,
      providerId: 'clickhouse',
      kind: 'row-changes',
      database: 'shop',
      mutationId: 'p1',
      digest: BATCH.digest
    },
    origin: 'user',
    owner: { kind: 'user' },
    policy: { snapshotId: 'snap' },
    authorization: { kind: 'user' },
    executionOptions: { resultLimit: 50, timeoutMs: 1000 },
    publication: 'mutation-receipt'
  });
  const ctx = {
    operationId: 'op1',
    signal: new AbortController().signal,
    deadlineAt: Date.now() + 1000,
    startedAt: Date.now(),
    owner: { kind: 'user' as const },
    committing: () => {}
  };
  return { executor, input, ctx, events, runs };
}

describe('the refusals before a run', () => {
  it('refuses a read-only profile and a gone preview', () => {
    const ok = result({ status: 'success', writeOutcome: 'committed' });
    const t = setup(ok);
    expect(t.executor.refuse(t.input('read-only'))?.result?.error?.code).toBe('WRITE_DISABLED');
    const gone = setup(ok, { held: false });
    expect(gone.executor.refuse(gone.input())?.result?.error?.code).toBe('PREVIEW_EXPIRED');
    expect(t.executor.refuse(t.input())).toBeUndefined();
  });
});

describe('the run', () => {
  it('ends the snapshot and invalidates after a committed batch, and logs no value', async () => {
    const t = setup(
      result({
        status: 'success',
        writeOutcome: 'committed',
        command: 'ROW CHANGES',
        affectedRows: '1',
        payload: { kind: 'command', command: 'ROW CHANGES', affectedRows: '1' }
      })
    );
    const outcome = await t.executor.execute(t.input(), t.ctx);
    expect(outcome.status).toBe('success');
    expect(t.runs[0]?.batch).toBe(BATCH);
    expect(t.events).toEqual([
      'end read1',
      'afterWrite',
      'providerMutations:complete committed',
      'release p1'
    ]);
    const log = await t.executor.logFinish(t.input(), outcome, {
      durationMs: 1,
      superseded: false
    });
    expect(log).toMatchObject({ state: 'success', responseCapture: 'suppressed' });
    expect(t.executor.logStart(t.input()).request).toMatchObject({
      text: 'ALTER TABLE `shop`.`items` UPDATE ...;'
    });
  });

  it('keeps the snapshot after a rolled-back batch, and names the code only', async () => {
    const t = setup(
      result({
        status: 'error',
        writeOutcome: 'rolled-back',
        error: { code: 'ROW_CONFLICT', message: 'value x', retryable: false }
      })
    );
    const outcome = await t.executor.execute(t.input(), t.ctx);
    expect(outcome.message).toBe('The query failed (ROW_CONFLICT).');
    expect(t.events).toEqual(['providerMutations:complete rolled-back', 'release p1']);
  });

  it('invalidates after an unknown batch', async () => {
    const t = setup(
      result({
        status: 'unknown',
        writeOutcome: 'unknown',
        error: { code: 'WRITE_OUTCOME_UNKNOWN', message: 'lost', retryable: false }
      })
    );
    await t.executor.execute(t.input(), t.ctx);
    expect(t.events).toEqual([
      'end read1',
      'afterWrite',
      'providerMutations:complete unknown',
      'release p1'
    ]);
  });
});

describeBatchRefusals({
  name: "a grid's row changes",
  providerId: 'clickhouse',
  build(stored, holds) {
    return createClickhouseMutationExecutor({
      ...refusalDeps(stored),
      mutations: {
        claimed: (id: string) => (holds && id === 'm1' ? BATCH : undefined),
        release: () => {}
      },
      snapshots: { end: () => {} },
      afterWrite: () => {},
      broadcast: () => {}
    } as never) as never;
  },
  request: {
    version: 1,
    providerId: 'clickhouse',
    kind: 'row-changes',
    database: 'shop',
    mutationId: 'm1',
    digest: 'd1'
  },
  titles: { held: 'Apply 1 change to shop.items', gone: 'Apply changes' }
});
