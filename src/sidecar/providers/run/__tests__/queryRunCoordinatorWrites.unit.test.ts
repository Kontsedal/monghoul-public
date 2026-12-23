import { describe, expect, it } from 'bun:test';
import { OperationsModel } from '@sidecar/operations/operationsModel';
import { RequestConflictError, WRITE_BUSY_TEXT } from '@sidecar/providers/providerUnavailable';
import type { ProviderTabResults } from '@sidecar/providers/run/providerTabResults';
import {
  type ExecutorOutcome,
  type QueryExecutor,
  QueryRunCoordinator,
  type QueryRunInput
} from '@sidecar/providers/run/queryRunCoordinator';
import { rejection } from '@tests/helpers/rejection';

/**
 * The coordinator's write rules: a write owns its tab until it settles, another run there is
 * refused with `writeBusy` and touches nothing, Committing turns Cancel off, a failed publication
 * keeps a write's outcome, and an ID the registry does not know answers from the executor's durable
 * record, which runs nothing.
 */

interface WriteRequest {
  providerId: 'test-write';
  kind: 'native';
}

interface WriteResult {
  kind: 'write-result';
  outcome: string;
}

type WriteInput = QueryRunInput<WriteRequest, { write: boolean }, { id: string }>;

function harness(
  options: {
    publishFailures?: number;
    /** A read waits until `releaseRead`. */
    slowRead?: boolean;
    /** What `refuse` answers. */
    refusal?: string;
    /** The write says it went out before it waits, as a ClickHouse write does. */
    sendFirst?: boolean;
    /** The write's result waits in `setResult` until `releasePublish`. */
    slowPublish?: boolean;
  } = {}
) {
  /** The signals of the writes, to see whether a sweep aborted them. */
  const signals: AbortSignal[] = [];
  let executions = 0;
  const results: Array<{ tabId: string; result: WriteResult }> = [];
  let failures = options.publishFailures ?? 0;
  /** Resolves the write that waits; it commits once released. */
  let release: () => void = () => {};
  /** Resolves the read that waits. */
  let releaseRead: () => void = () => {};
  /** Resolves the write's publication that waits. */
  let releasePublish: () => void = () => {};
  let publishStarted: () => void = () => {};
  const publishing = new Promise<void>((resolve) => {
    publishStarted = resolve;
  });
  const tabResults: ProviderTabResults<WriteResult> = {
    setExecuting: async () => {},
    setResult: async (tabId, result) => {
      if (options.slowPublish && result.outcome === 'committed') {
        publishStarted();
        await new Promise<void>((resolve) => {
          releasePublish = resolve;
        });
      }
      if (failures > 0) {
        failures--;
        throw new Error('result store down');
      }
      results.push({ tabId, result });
      return true;
    }
  };
  const records = new Map<string, { digest: string; outcome: ExecutorOutcome<WriteResult> }>();
  const operations = new OperationsModel();
  const coordinator = new QueryRunCoordinator({
    workspaceModel: {} as never,
    operationsModel: operations
  });
  const executor: QueryExecutor<
    WriteRequest,
    { write: boolean },
    { id: string },
    ExecutorOutcome<WriteResult>
  > = {
    providerId: 'test-write',
    describe: () => ({ title: 'Write', progress: 'Writing' }),
    digest: (input) => `digest-${input.policy.write ? 'write' : 'read'}`,
    refuse: () =>
      options.refusal === undefined
        ? undefined
        : {
            message: options.refusal,
            result: { kind: 'write-result', outcome: `refused: ${options.refusal}` }
          },
    tabResults,
    refusalResult: (_input, message) => ({ kind: 'write-result', outcome: `refused: ${message}` }),
    failedResult: (_input, message) => ({ kind: 'write-result', outcome: `failed: ${message}` }),
    isWrite: (input) => input.policy.write,
    writeBusy: () => ({
      message: WRITE_BUSY_TEXT,
      result: { kind: 'write-result', outcome: 'busy' }
    }),
    recorded(input) {
      const record = records.get(input.operationId);
      if (!record) return undefined;
      return record.digest === `digest-${input.policy.write ? 'write' : 'read'}`
        ? record.outcome
        : 'conflict';
    },
    storesDocuments: () => true,
    async execute(input, ctx) {
      executions++;
      if (!input.policy.write) {
        if (options.slowRead) {
          await new Promise<void>((resolve) => {
            releaseRead = resolve;
          });
        }
        return { status: 'success', result: { kind: 'write-result', outcome: 'read' } };
      }
      signals.push(ctx.signal);
      if (options.sendFirst) ctx.sent?.();
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      // COMMIT goes out: a stop from here has no effect.
      ctx.committing();
      return { status: 'success', result: { kind: 'write-result', outcome: 'committed' } };
    },
    logStart: (run) => ({
      providerId: 'test-write',
      origin: run.origin,
      target: { kind: 'saved', version: 1, profileId: run.profile.id, label: 'Write' }
    }),
    logFinish: async (_input, outcome, { durationMs }) => ({ state: outcome.status, durationMs }),
    track: () => {}
  };
  coordinator.register(executor);
  return {
    coordinator,
    operations,
    results,
    records,
    executions: () => executions,
    signals,
    release: () => release(),
    releaseRead: () => releaseRead(),
    publishing,
    releasePublish: () => releasePublish()
  };
}

let ids = 0;
function input(write: boolean, tabId = 'tab-1'): WriteInput {
  return {
    operationId: `op-write-${++ids}`,
    tabId,
    profile: { id: 'profile-1', providerId: 'test-write' },
    configRevision: 1,
    request: { providerId: 'test-write', kind: 'native' },
    origin: 'user',
    owner: { kind: 'user' },
    policy: { write },
    authorization: { kind: 'user' },
    executionOptions: { resultLimit: 10, timeoutMs: 30_000 },
    publication: 'query-result'
  };
}

const run = (coordinator: QueryRunCoordinator, run: WriteInput) =>
  coordinator.run<WriteRequest, { write: boolean }, { id: string }, WriteResult>(run);

async function started(operations: OperationsModel, operationId: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (operations.getAll().some((op) => op.id === operationId && op.status === 'running')) return;
    await Bun.sleep(5);
  }
  throw new Error(`${operationId} never started`);
}

describe('a write owns its tab', () => {
  it('another run of the tab is refused and touches nothing; the write is not superseded', async () => {
    const { coordinator, operations, results, release } = harness();
    const write = input(true);
    const running = run(coordinator, write);
    await started(operations, write.operationId);
    expect(coordinator.writeRunning('tab-1')).toBe(true);
    expect(coordinator.writeRunning('tab-2')).toBe(false);
    const read = await run(coordinator, input(false));
    expect(read).toMatchObject({ state: 'rejected', message: WRITE_BUSY_TEXT, published: false });
    expect(results).toEqual([]);
    // Another tab runs as before.
    expect(await run(coordinator, input(false, 'tab-2'))).toMatchObject({ status: 'success' });
    release();
    expect(await running).toMatchObject({ status: 'success', published: true });
    expect(results.map((r) => r.result.outcome)).toEqual(['read', 'committed']);
    expect(coordinator.writeRunning('tab-1')).toBe(false);
    // The tab is free again.
    expect(await run(coordinator, input(false))).toMatchObject({ status: 'success' });
  });

  it('a write that went out is left to its answer by a tab close, and a Cancel still stops it', async () => {
    const { coordinator, operations, signals, release } = harness({ sendFirst: true });
    const write = input(true);
    const running = run(coordinator, write);
    await started(operations, write.operationId);
    // `ctx.sent` marked the row: the tab-close sweep passes it by.
    expect(operations.stopByTabId('tab-1')).toBe(0);
    expect(signals[0]?.aborted).toBe(false);
    release();
    expect(await running).toMatchObject({ status: 'success', published: true });

    // A requested stop still ends a write that went out.
    const second = input(true);
    const stopped = run(coordinator, second);
    await started(operations, second.operationId);
    expect(operations.requestCancel(second.operationId).stopped).toBe(true);
    expect(signals[1]?.aborted).toBe(true);
    release();
    await stopped;
  });

  it('Committing turns Cancel off: a Cancel then stops nothing', async () => {
    const { coordinator, operations, release } = harness();
    const write = input(true);
    const running = run(coordinator, write);
    await started(operations, write.operationId);
    release();
    await running;
    const row = operations.getAll().find((op) => op.id === write.operationId);
    expect(row?.cancellable).toBe(false);
  });

  it('a run sent while the write publishes is refused and leaves the tab to the write', async () => {
    const { coordinator, operations, results, release, publishing, releasePublish } = harness({
      slowPublish: true
    });
    const write = input(true);
    const running = run(coordinator, write);
    await started(operations, write.operationId);
    release();
    // The write has committed and writes its result: it no longer is the newest run of the tab.
    await publishing;
    expect(coordinator.writeRunning('tab-1')).toBe(true);
    expect(await run(coordinator, input(false))).toMatchObject({
      state: 'rejected',
      message: WRITE_BUSY_TEXT,
      published: false
    });
    releasePublish();
    expect(await running).toMatchObject({ status: 'success', published: true });
    expect(results.map((r) => r.result.outcome)).toEqual(['committed']);
  });

  it("a failed publication keeps the write's outcome", async () => {
    const { coordinator, operations, release } = harness({ publishFailures: 1 });
    const write = input(true);
    const running = run(coordinator, write);
    await started(operations, write.operationId);
    release();
    expect(await running).toMatchObject({
      status: 'success',
      result: { outcome: 'committed' }
    });
  });
});

describe('an ID the registry does not know', () => {
  it('answers from the durable record, runs nothing and publishes nothing', async () => {
    const { coordinator, records, results, executions } = harness();
    const write = input(true);
    records.set(write.operationId, {
      digest: 'digest-write',
      outcome: { status: 'unknown', result: { kind: 'write-result', outcome: 'recorded' } }
    });
    expect(await run(coordinator, write)).toMatchObject({
      state: 'completed',
      status: 'unknown',
      result: { outcome: 'recorded' },
      published: false
    });
    expect(executions()).toBe(0);
    expect(results).toEqual([]);
    // Another input under the ID is a conflict.
    expect(
      await rejection(run(coordinator, { ...write, policy: { write: false } }))
    ).toBeInstanceOf(RequestConflictError);
  });
});

describe('a grid apply', () => {
  const mutation = (tabId = 'tab-1'): WriteInput => ({
    ...input(true, tabId),
    publication: 'mutation-receipt'
  });

  it("holds its tab as a write does, and never writes the tab's result", async () => {
    const { coordinator, operations, results, release } = harness();
    const apply = mutation();
    const running = run(coordinator, apply);
    await started(operations, apply.operationId);
    expect(coordinator.writeRunning('tab-1')).toBe(true);
    expect(await run(coordinator, input(false))).toMatchObject({
      state: 'rejected',
      published: false
    });
    release();
    expect(await running).toMatchObject({
      state: 'completed',
      status: 'success',
      result: { outcome: 'committed' },
      published: false
    });
    expect(results.map((r) => r.result.outcome)).toEqual([]);
    expect(coordinator.writeRunning('tab-1')).toBe(false);
  });

  it('is refused while a run of its tab is in flight, and the refusal stays off the tab', async () => {
    const { coordinator, operations, results, release } = harness();
    const write = input(true);
    const running = run(coordinator, write);
    await started(operations, write.operationId);
    expect(await run(coordinator, mutation())).toMatchObject({
      state: 'rejected',
      message: WRITE_BUSY_TEXT,
      published: false
    });
    release();
    await running;
    expect(results.map((r) => r.result.outcome)).toEqual(['committed']);
  });

  it('is refused while a READ of its tab is in flight, and the refusal stays off the tab', async () => {
    const { coordinator, operations, results, releaseRead, executions } = harness({
      slowRead: true
    });
    const read = input(false);
    const running = run(coordinator, read);
    await started(operations, read.operationId);
    // A read is no write: only the run of the tab in flight refuses the apply.
    expect(coordinator.writeRunning('tab-1')).toBe(false);
    expect(await run(coordinator, mutation())).toMatchObject({
      state: 'rejected',
      message: WRITE_BUSY_TEXT,
      published: false
    });
    expect(executions()).toBe(1);
    releaseRead();
    expect(await running).toMatchObject({ status: 'success', published: true });
    expect(results.map((r) => r.result.outcome)).toEqual(['read']);
  });

  it('a refused apply on a free tab never writes the tab', async () => {
    const { coordinator, results, executions } = harness({ refusal: 'The review expired.' });
    expect(coordinator.writeRunning('tab-1')).toBe(false);
    expect(await run(coordinator, mutation())).toMatchObject({
      state: 'rejected',
      message: 'The review expired.',
      published: false
    });
    expect(results).toEqual([]);
    expect(executions()).toBe(0);
    // A refused read of the free tab still says why on the tab: the rule is the apply's own.
    expect(await run(coordinator, input(false))).toMatchObject({
      state: 'rejected',
      published: true
    });
    expect(results).toHaveLength(1);
  });

  it('runs on the executor of its request kind', async () => {
    const { coordinator } = harness();
    coordinator.register<
      { providerId: 'test-write'; kind: 'rows' },
      { write: boolean },
      { id: string },
      ExecutorOutcome<WriteResult>
    >({
      providerId: 'test-write',
      requestKind: 'rows',
      describe: () => ({ title: 'Rows', progress: 'Rows' }),
      digest: () => 'rows',
      refuse: () => undefined,
      storesDocuments: () => false,
      execute: async () => ({
        status: 'success',
        result: { kind: 'write-result', outcome: 'rows' }
      }),
      logStart: (run) => ({
        providerId: 'test-write',
        origin: run.origin,
        target: { kind: 'saved', version: 1, profileId: run.profile.id, label: 'Rows' }
      }),
      logFinish: async (_input, outcome, { durationMs }) => ({ state: outcome.status, durationMs }),
      track: () => {}
    });
    // A run with no tab: this executor has no tab writes.
    const { tabId: _tab, ...headless } = input(false);
    const rows = { ...headless, request: { providerId: 'test-write', kind: 'rows' } };
    expect(await run(coordinator, rows as unknown as WriteInput)).toMatchObject({
      result: { outcome: 'rows' }
    });
    expect(await run(coordinator, input(false, 'tab-4'))).toMatchObject({
      result: { outcome: 'read' }
    });
  });
});
