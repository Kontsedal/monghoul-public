import { describe, expect, it } from 'bun:test';
import { OperationsModel } from '@sidecar/operations/operationsModel';
import type { ProviderTabResults } from '@sidecar/providers/run/providerTabResults';
import {
  type ExecutorOutcome,
  type ProviderRunContext,
  type QueryExecutor,
  QueryRunCoordinator,
  type QueryRunInput
} from '@sidecar/providers/run/queryRunCoordinator';

/**
 * Where a run's stop, its tab ownership and its publication meet. Each is tested alone elsewhere;
 * these cases are the orders in which they interact.
 */

interface Req {
  providerId: 'cross';
  kind: 'native';
}
type Res = { outcome: string };
type Outcome = ExecutorOutcome<Res>;

interface Setup {
  /** The executor's work; it gets the context and answers its verdict. */
  run: (ctx: ProviderRunContext, operationId: string) => Promise<Outcome>;
  setResult?: ProviderTabResults<Res>['setResult'];
  isWrite?: boolean;
  wrote?: boolean;
}

function harness(setup: Setup) {
  const operations = new OperationsModel();
  /** What the log owner was told, in order. */
  const logged: string[] = [];
  const coordinator = new QueryRunCoordinator({
    workspaceModel: {} as never,
    operationsModel: operations,
    operationLogs: {
      begin: (row) => {
        logged.push(`begin ${row.operationId}`);
        return { logId: `log-${row.operationId}` };
      },
      finish: async (operationId, row) => {
        logged.push(`finish ${operationId} ${row.state}`);
        return true;
      },
      markWriteSent: (operationId) => {
        logged.push(`write sent ${operationId}`);
      }
    }
  });
  const executor: QueryExecutor<Req, object, { id: string }, Outcome> = {
    providerId: 'cross',
    describe: () => ({ title: 'Run', progress: 'Running' }),
    digest: (input) => input.operationId,
    refuse: () => undefined,
    tabResults: { setExecuting: async () => {}, setResult: setup.setResult ?? (async () => true) },
    refusalResult: (_input, message) => ({ outcome: `refused: ${message}` }),
    failedResult: (_input, message) => ({ outcome: `failed: ${message}` }),
    writeBusy: () => ({ message: 'busy', result: { outcome: 'busy' } }),
    ...(setup.isWrite ? { isWrite: () => true } : {}),
    ...(setup.wrote ? { wrote: () => true } : {}),
    storesDocuments: () => false,
    execute: (input, ctx) => setup.run(ctx, input.operationId),
    logStart: (run) => ({
      providerId: 'cross',
      origin: run.origin,
      target: { kind: 'saved', version: 1, profileId: 'p', label: 'Run' }
    }),
    logFinish: async (_input, outcome, { durationMs }) => ({ state: outcome.status, durationMs }),
    track: () => {}
  };
  coordinator.register(executor);
  const input = (operationId: string): QueryRunInput<Req, object, { id: string }> => ({
    operationId,
    tabId: 'tab-1',
    profile: { id: 'p', providerId: 'cross' } as never,
    configRevision: 1,
    request: { providerId: 'cross', kind: 'native' },
    origin: 'user',
    owner: { kind: 'user' },
    policy: {},
    authorization: { kind: 'user' },
    executionOptions: { resultLimit: 10, timeoutMs: 30_000 },
    publication: 'query-result'
  });
  const row = (operationId: string) =>
    operations.getAll().find((op) => op.id === operationId)?.status;
  return { coordinator, input, row, logged };
}

/** A promise and the function that settles it. */
function gate<T = void>() {
  let open: (value: T) => void = () => {};
  const promise = new Promise<T>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

describe('a stop while the result is stored', () => {
  it('stops nothing, and the run ends as its verdict says', async () => {
    const storing = gate();
    const stored = gate<boolean>();
    const { coordinator, input, row } = harness({
      run: async () => ({ status: 'success', result: { outcome: 'ran' } }),
      setResult: async () => {
        storing.open();
        return stored.promise;
      }
    });
    const running = coordinator.run(input('op-stop-storing'));
    await storing.promise;
    const stopped = coordinator.stop('op-stop-storing');
    stored.open(true);
    const outcome = await running;
    expect({ stopped, status: outcome.state === 'completed' && outcome.status }).toEqual({
      stopped: false,
      status: 'success'
    });
    expect(row('op-stop-storing')).toBe('completed');
  });
});

describe('a newer run while a run writes', () => {
  it('is refused once the run says it sent a write, and the write runs to its end', async () => {
    const wrote = gate();
    const finish = gate();
    let aborted = false;
    const { coordinator, input } = harness({
      run: async (ctx, operationId) => {
        if (operationId === 'op-newer') return { status: 'success', result: { outcome: 'newer' } };
        ctx.signal.addEventListener('abort', () => {
          aborted = true;
        });
        ctx.writing?.();
        wrote.open();
        await finish.promise;
        return { status: 'success', result: { outcome: 'wrote' } };
      }
    });
    const older = coordinator.run(input('op-older'));
    await wrote.promise;
    const newer = await coordinator.run(input('op-newer'));
    finish.open();
    const done = await older;
    expect(newer).toMatchObject({ state: 'rejected', message: 'busy' });
    expect({ aborted, status: done.state === 'completed' && done.status }).toEqual({
      aborted: false,
      status: 'success'
    });
  });

  it('still supersedes a run that has sent no write', async () => {
    const started = gate();
    const { coordinator, input } = harness({
      run: async (ctx, operationId) => {
        if (operationId === 'op-newer-read') {
          return { status: 'success', result: { outcome: 'newer' } };
        }
        started.open();
        await new Promise((resolve) => ctx.signal.addEventListener('abort', resolve));
        return { status: 'cancelled', result: { outcome: 'stopped' } };
      }
    });
    const older = coordinator.run(input('op-older-read'));
    await started.promise;
    const newer = await coordinator.run(input('op-newer-read'));
    expect(newer).toMatchObject({ state: 'completed', status: 'success' });
    expect(await older).toMatchObject({ state: 'completed', status: 'cancelled' });
  });
});

describe('a result that cannot be stored', () => {
  const storeDown = async (): Promise<boolean> => {
    throw new Error('result store down');
  };

  it('keeps an unknown verdict unknown', async () => {
    const { coordinator, input } = harness({
      run: async () => ({
        status: 'unknown',
        message: 'The commit was not confirmed.',
        result: { outcome: 'unknown' }
      }),
      setResult: storeDown
    });
    const outcome = await coordinator.run(input('op-unknown-lost'));
    expect(outcome).toMatchObject({
      state: 'completed',
      status: 'unknown',
      verdict: 'unknown',
      published: false,
      publication: { published: false, failure: { step: 'tab-result' } }
    });
  });

  it('keeps the success of a run that may have written, and says the result was not stored', async () => {
    const { coordinator, input } = harness({
      run: async () => ({ status: 'success', result: { outcome: 'wrote' } }),
      setResult: storeDown,
      wrote: true
    });
    const outcome = await coordinator.run(input('op-wrote-lost'));
    expect(outcome).toMatchObject({
      status: 'success',
      verdict: 'success',
      result: { outcome: 'wrote' },
      publication: { failure: { message: 'result store down' } }
    });
  });

  it('reports a read whose result was lost as failed, and keeps its verdict', async () => {
    const { coordinator, input } = harness({
      run: async () => ({ status: 'success', result: { outcome: 'read' } }),
      setResult: storeDown
    });
    const outcome = await coordinator.run(input('op-read-lost'));
    expect(outcome).toMatchObject({
      status: 'error',
      verdict: 'success',
      result: { outcome: 'failed: result store down' }
    });
  });
});

describe('a run that sent a write and then lost its reply', () => {
  it('marks its log row before the write goes out, once, and ends it unknown', async () => {
    const { coordinator, input, logged } = harness({
      run: async (ctx, operationId) => {
        ctx.writing?.();
        logged.push(`sending ${operationId}`);
        ctx.writing?.();
        return {
          status: 'unknown',
          message: 'The connection closed before the server answered.',
          result: { outcome: 'lost' }
        };
      },
      wrote: true
    });
    const outcome = await coordinator.run(input('op-lost'));
    expect(outcome).toMatchObject({ status: 'unknown', verdict: 'unknown' });
    // The mark is what the startup sweep reads if the app stops before the row ends.
    expect(logged).toEqual([
      'begin op-lost',
      'write sent op-lost',
      'sending op-lost',
      'finish op-lost unknown'
    ]);
  });
});
