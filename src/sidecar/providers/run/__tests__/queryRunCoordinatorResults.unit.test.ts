import { describe, expect, it } from 'bun:test';
import { OperationsModel } from '@sidecar/operations/operationsModel';
import { QueryCancelledError } from '@sidecar/providers/run/abortReasons';
import type { ProviderTabResults } from '@sidecar/providers/run/providerTabResults';
import {
  type ExecutorOutcome,
  type QueryExecutor,
  QueryRunCoordinator,
  type QueryRunInput
} from '@sidecar/providers/run/queryRunCoordinator';

/**
 * The coordinator with a provider that has its own result type: the executor's tab writes, its
 * refusal result and its failure result replace the MongoDB query tab's, and the abort names why
 * the run stopped. The workspace model's MongoDB writes throw here, so a case fails when the
 * coordinator calls them for this provider.
 */

interface ListRequest {
  providerId: 'test-list';
  kind: 'native';
}

interface ListResult {
  kind: 'list-result';
  items?: string[];
  error?: string;
  stopReason?: string;
}

type ListInput = QueryRunInput<ListRequest, Record<string, never>, { id: string }>;

interface Writes {
  executing: Array<{ tabId: string; operationId: string }>;
  results: Array<{ tabId: string; result: ListResult; operationId: string }>;
}

function harness(
  options: {
    refuse?: boolean;
    throws?: boolean;
    /** The tab result write throws this many times, then works. */
    publishFailures?: number;
    /** The run ends at once with a write outcome nobody knows. */
    unknownOutcome?: boolean;
  } = {}
) {
  let executions = 0;
  const writes: Writes = { executing: [], results: [] };
  let failures = options.publishFailures ?? 0;
  const tabResults: ProviderTabResults<ListResult> = {
    setExecuting: async (tabId, operationId) => {
      writes.executing.push({ tabId, operationId });
    },
    setResult: async (tabId, result, { operationId }) => {
      if (failures > 0) {
        failures--;
        throw new Error('result store down');
      }
      writes.results.push({ tabId, result, operationId });
      return true;
    }
  };
  const operations = new OperationsModel();
  const coordinator = new QueryRunCoordinator({
    workspaceModel: {
      setTabExecuting: async () => {
        throw new Error('a MongoDB tab write for another provider');
      },
      setTabResult: async () => {
        throw new Error('a MongoDB tab write for another provider');
      }
    } as never,
    operationsModel: operations
  });
  const executor: QueryExecutor<
    ListRequest,
    Record<string, never>,
    { id: string },
    ExecutorOutcome<ListResult>
  > = {
    providerId: 'test-list',
    describe: () => ({ title: 'List', progress: 'Listing' }),
    digest: (input) => `digest-${input.tabId ?? 'none'}`,
    refuse: () => (options.refuse ? { message: 'refused here' } : undefined),
    tabResults,
    refusalResult: (_input, message) => ({ kind: 'list-result', error: `refusal: ${message}` }),
    failedResult: (_input, message) => ({ kind: 'list-result', error: `failed: ${message}` }),
    storesDocuments: () => true,
    async execute(_input, ctx) {
      executions++;
      if (options.throws) throw new Error('the executor broke its contract');
      if (options.unknownOutcome) {
        return {
          status: 'unknown',
          message:
            'The commit was not confirmed, so the write may be saved. Check the database before you run it again.',
          result: { kind: 'list-result', error: 'unknown' }
        };
      }
      // The run waits for its stop; the result says why it stopped.
      await new Promise<void>((resolve) => {
        if (ctx.signal.aborted) resolve();
        ctx.signal.addEventListener('abort', () => resolve(), { once: true });
      });
      const reason = ctx.signal.reason;
      return {
        status: 'cancelled',
        message: 'stopped',
        result: {
          kind: 'list-result',
          stopReason: reason instanceof QueryCancelledError ? reason.stopReason : 'other'
        }
      };
    },
    logStart: (run) => ({
      providerId: 'test-list',
      origin: run.origin,
      target: { kind: 'saved', version: 1, profileId: run.profile.id, label: 'List' }
    }),
    logFinish: async (_input, outcome, { durationMs }) => ({ state: outcome.status, durationMs }),
    track: () => {}
  };
  coordinator.register(executor);
  return { coordinator, operations, writes, executions: () => executions };
}

let ids = 0;
function input(tabId = 'tab-1'): ListInput {
  return {
    operationId: `op-list-${++ids}`,
    tabId,
    profile: { id: 'profile-1', providerId: 'test-list' },
    configRevision: 1,
    request: { providerId: 'test-list', kind: 'native' },
    origin: 'user',
    owner: { kind: 'user' },
    policy: {},
    authorization: { kind: 'user' },
    executionOptions: { resultLimit: 10, timeoutMs: 30_000 },
    publication: 'query-result'
  };
}

/** A run of this provider, with its result type. */
function runList(coordinator: QueryRunCoordinator, run: ListInput) {
  return coordinator.run<ListRequest, Record<string, never>, { id: string }, ListResult>(run);
}

/** Waits until the operation is registered, so a stop reaches its stop function. */
async function registered(operations: OperationsModel, operationId: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (operations.getAll().some((op) => op.id === operationId && op.status === 'running')) return;
    await Bun.sleep(5);
  }
  throw new Error(`${operationId} never registered`);
}

describe("a provider's own result type", () => {
  it("the mark and the result go through the executor's tab writes", async () => {
    const { coordinator, operations, writes } = harness();
    const run = input();
    const running = runList(coordinator, run);
    await registered(operations, run.operationId);
    expect(writes.executing).toEqual([{ tabId: 'tab-1', operationId: run.operationId }]);
    coordinator.stop(run.operationId);
    const outcome = await running;
    expect(outcome).toMatchObject({ state: 'completed', status: 'cancelled', published: true });
    expect(outcome.result.kind).toBe('list-result');
    expect(writes.results).toEqual([
      {
        tabId: 'tab-1',
        result: { kind: 'list-result', stopReason: 'user' },
        operationId: run.operationId
      }
    ]);
  });

  it("a refusal with no result of its own gets the executor's refusal result, on the tab", async () => {
    const { coordinator, writes } = harness({ refuse: true });
    const outcome = await runList(coordinator, input());
    expect(outcome).toMatchObject({ state: 'rejected', published: true });
    expect(outcome.result).toEqual({ kind: 'list-result', error: 'refusal: refused here' });
    expect(writes.results.map((write) => write.result)).toEqual([outcome.result]);
  });

  it("an executor that throws settles with the executor's failure result", async () => {
    const { coordinator, writes } = harness({ throws: true });
    const outcome = await runList(coordinator, input());
    expect(outcome).toMatchObject({ state: 'completed', status: 'error' });
    expect(outcome.result).toEqual({
      kind: 'list-result',
      error: 'failed: the executor broke its contract'
    });
    expect(writes.results.map((write) => write.result)).toEqual([outcome.result]);
  });

  it("a publication that fails settles once with the executor's failure result", async () => {
    const { coordinator, operations, writes } = harness({ publishFailures: 1 });
    const run = input();
    const running = runList(coordinator, run);
    await registered(operations, run.operationId);
    coordinator.stop(run.operationId);
    const outcome = await running;
    // The tab was released before the write that failed, so the failure is the caller's only.
    expect(outcome).toMatchObject({ state: 'completed', status: 'error', published: false });
    expect(outcome.result).toEqual({ kind: 'list-result', error: 'failed: result store down' });
    expect(writes.results).toEqual([]);
    expect(operations.getAll().find((op) => op.id === run.operationId)?.status).not.toBe('running');
  });
});

describe('the abort names why the run stopped', () => {
  it('a stop for a profile edit is profile-change', async () => {
    const { coordinator, operations, writes } = harness();
    const run = input();
    const running = runList(coordinator, run);
    await registered(operations, run.operationId);
    operations.stopProfileWork('profile-1', 'profile-changed');
    await running;
    expect(writes.results[0]?.result.stopReason).toBe('profile-change');
  });

  it('a stricter protection is profile-change too', async () => {
    const { coordinator, operations, writes } = harness();
    const run = input();
    const running = runList(coordinator, run);
    await registered(operations, run.operationId);
    operations.stop(run.operationId, 'protection-changed');
    await running;
    expect(writes.results[0]?.result.stopReason).toBe('profile-change');
  });

  it('a newer run of the tab stops the older one as superseded', async () => {
    const { coordinator, operations } = harness();
    const older = input('tab-2');
    const newer = input('tab-2');
    const first = runList(coordinator, older);
    await registered(operations, older.operationId);
    const second = runList(coordinator, newer);
    const settled = await first;
    expect(settled.result).toMatchObject({ stopReason: 'superseded' });
    expect(settled.published).toBe(false);
    // The older run's operation row says why it stopped.
    expect(operations.getAll().find((op) => op.id === older.operationId)).toMatchObject({
      status: 'cancelled',
      progressDescription: 'Replaced by a newer run'
    });
    coordinator.stop(newer.operationId);
    expect((await second).result).toMatchObject({ stopReason: 'user' });
    expect(operations.getAll().find((op) => op.id === newer.operationId)).toMatchObject({
      progressDescription: 'Cancelled by user'
    });
  });

  it('the shutdown is shutdown', async () => {
    const { coordinator, operations } = harness();
    const run = input();
    const running = runList(coordinator, run);
    await registered(operations, run.operationId);
    operations.stopAll();
    expect((await running).result).toMatchObject({ stopReason: 'shutdown' });
  });
});

describe('a write outcome nobody knows', () => {
  it('settles as unknown, is published, is no success, and its ID never runs again', async () => {
    const { coordinator, operations, writes, executions } = harness({ unknownOutcome: true });
    const run = input();
    const outcome = await runList(coordinator, run);
    expect(outcome).toMatchObject({ state: 'completed', status: 'unknown', published: true });
    expect(writes.results.map((write) => write.result)).toEqual([outcome.result]);
    const status = operations.getAll().find((op) => op.id === run.operationId)?.status;
    expect(status).not.toBe('completed');
    expect(status).not.toBe('running');
    // The same ID and request answer the kept outcome: nothing runs a second time.
    expect(await runList(coordinator, run)).toMatchObject({ status: 'unknown' });
    expect(executions()).toBe(1);
  });
});
