import { describe, expect, it } from 'bun:test';
import { OperationsModel } from '@sidecar/operations/operationsModel';
import type { ProviderTabResults } from '@sidecar/providers/run/providerTabResults';
import {
  type ExecutorOutcome,
  type QueryExecutor,
  QueryRunCoordinator,
  type QueryRunInput
} from '@sidecar/providers/run/queryRunCoordinator';

/**
 * The toolbar's Stop is `tab.stopOperation` -> `coordinator.stop` -> `operationsModel.stop`, which
 * does not read `cancellable`. After `ctx.committing()` a Stop must do nothing, and the committed
 * write's operation row must not read as cancelled.
 */

interface Req {
  providerId: 'test-write';
  kind: 'native';
}
interface Res {
  kind: 'r';
  outcome: string;
}

describe('a Stop after COMMIT went out', () => {
  it('stops nothing and leaves the operation row as the outcome says', async () => {
    let release: () => void = () => {};
    let committingCalled: () => void = () => {};
    const committed = new Promise<void>((resolve) => {
      committingCalled = resolve;
    });
    const tabResults: ProviderTabResults<Res> = {
      setExecuting: async () => {},
      setResult: async () => true
    };
    const operations = new OperationsModel();
    const coordinator = new QueryRunCoordinator({
      workspaceModel: {} as never,
      operationsModel: operations
    });
    let aborted = false;
    const executor: QueryExecutor<Req, object, { id: string }, ExecutorOutcome<Res>> = {
      providerId: 'test-write',
      describe: () => ({ title: 'Write', progress: 'Writing' }),
      digest: () => 'digest',
      refuse: () => undefined,
      tabResults,
      refusalResult: () => ({ kind: 'r', outcome: 'refused' }),
      failedResult: () => ({ kind: 'r', outcome: 'failed' }),
      isWrite: () => true,
      storesDocuments: () => true,
      async execute(_input, ctx) {
        ctx.signal.addEventListener('abort', () => {
          aborted = true;
        });
        ctx.committing();
        committingCalled();
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return { status: 'success', result: { kind: 'r', outcome: 'committed' } };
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
    const input: QueryRunInput<Req, object, { id: string }> = {
      operationId: 'op-stop-after-commit',
      tabId: 'tab-1',
      profile: { id: 'p', providerId: 'test-write' } as never,
      configRevision: 1,
      request: { providerId: 'test-write', kind: 'native' },
      origin: 'user',
      owner: { kind: 'user' },
      policy: {},
      authorization: { kind: 'user' },
      executionOptions: { resultLimit: 10, timeoutMs: 30_000 },
      publication: 'query-result'
    };
    const running = coordinator.run<Req, object, { id: string }, Res>(input);
    await committed;
    const stopped = coordinator.stop(input.operationId);
    release();
    const outcome = await running;
    const row = operations.getAll().find((op) => op.id === input.operationId);
    expect({
      stopped,
      aborted,
      outcome: (outcome as any).status,
      row: row?.status
    }).toEqual({ stopped: false, aborted: false, outcome: 'success', row: 'completed' });
  });

  it('a Stop while the verdict is being published, or a second Stop, changes nothing and throws nothing', async () => {
    let storeResult: () => void = () => {};
    let publishing: () => void = () => {};
    const reachedPublish = new Promise<void>((resolve) => {
      publishing = resolve;
    });
    const operations = new OperationsModel();
    const coordinator = new QueryRunCoordinator({
      workspaceModel: {} as never,
      operationsModel: operations
    });
    let aborted = false;
    const executor: QueryExecutor<Req, object, { id: string }, ExecutorOutcome<Res>> = {
      providerId: 'test-write',
      describe: () => ({ title: 'Read', progress: 'Reading' }),
      digest: () => 'digest',
      refuse: () => undefined,
      tabResults: {
        setExecuting: async () => {},
        // The result store is held: the run is past its verdict and publishing.
        setResult: async () => {
          publishing();
          await new Promise<void>((resolve) => {
            storeResult = resolve;
          });
          return true;
        }
      },
      refusalResult: () => ({ kind: 'r', outcome: 'refused' }),
      failedResult: () => ({ kind: 'r', outcome: 'failed' }),
      isWrite: () => false,
      storesDocuments: () => true,
      async execute(_input, ctx) {
        ctx.signal.addEventListener('abort', () => {
          aborted = true;
        });
        return { status: 'success', result: { kind: 'r', outcome: 'read' } };
      },
      logStart: (run) => ({
        providerId: 'test-write',
        origin: run.origin,
        target: { kind: 'saved', version: 1, profileId: run.profile.id, label: 'Read' }
      }),
      logFinish: async (_input, outcome, { durationMs }) => ({ state: outcome.status, durationMs }),
      track: () => {}
    };
    coordinator.register(executor);
    const running = coordinator.run<Req, object, { id: string }, Res>({
      operationId: 'op-stop-while-publishing',
      tabId: 'tab-1',
      profile: { id: 'p', providerId: 'test-write' } as never,
      configRevision: 1,
      request: { providerId: 'test-write', kind: 'native' },
      origin: 'user',
      owner: { kind: 'user' },
      policy: {},
      authorization: { kind: 'user' },
      executionOptions: { resultLimit: 10, timeoutMs: 30_000 },
      publication: 'query-result'
    });
    await reachedPublish;
    const stops = [
      coordinator.stop('op-stop-while-publishing'),
      coordinator.stop('op-stop-while-publishing')
    ];
    storeResult();
    const outcome = await running;
    expect({ stops, aborted, outcome: (outcome as any).status }).toEqual({
      stops: [false, false],
      aborted: false,
      outcome: 'success'
    });
  });
});
