import { describe, expect, it } from 'bun:test';
import { OperationsModel } from '@sidecar/operations/operationsModel';
import { QueryCancelledError, QueryTimeoutError } from '@sidecar/providers/run/abortReasons';
import type { ProviderTabResults } from '@sidecar/providers/run/providerTabResults';
import {
  type ExecutorOutcome,
  type QueryExecutor,
  QueryRunCoordinator,
  type QueryRunInput
} from '@sidecar/providers/run/queryRunCoordinator';
import type { ProviderRunContext } from '@sidecar/providers/run/queryRunTypes';

/**
 * A run its parent owns stops with the parent, for the parent's reason. A run's progress shows on
 * its operation's row and never settles it. The stop signal hears every stop but the deadline.
 */

interface Req {
  providerId: 'test-parent';
  kind: 'native';
}
interface Res {
  reason: unknown;
}

function setup(during?: (ctx: ProviderRunContext) => void) {
  const tabResults: ProviderTabResults<Res> = {
    setExecuting: async () => {},
    setResult: async () => true
  };
  const operations = new OperationsModel();
  const coordinator = new QueryRunCoordinator({
    workspaceModel: {} as never,
    operationsModel: operations
  });
  let started: () => void = () => {};
  const running = new Promise<void>((resolve) => {
    started = resolve;
  });
  const executor: QueryExecutor<Req, object, { id: string }, ExecutorOutcome<Res>> = {
    providerId: 'test-parent',
    describe: () => ({ title: 'Read', progress: 'Reading' }),
    digest: () => 'digest',
    refuse: () => undefined,
    tabResults,
    refusalResult: () => ({ reason: 'refused' }),
    failedResult: () => ({ reason: 'failed' }),
    storesDocuments: () => true,
    async execute(_input, ctx) {
      during?.(ctx);
      started();
      if (!ctx.signal.aborted) {
        await new Promise<void>((resolve) =>
          ctx.signal.addEventListener('abort', () => resolve(), { once: true })
        );
      }
      return { status: 'cancelled', message: 'stopped', result: { reason: ctx.signal.reason } };
    },
    logStart: (run) => ({
      providerId: 'test-parent',
      origin: run.origin,
      target: { kind: 'saved', version: 1, profileId: run.profile.id, label: 'Read' }
    }),
    logFinish: async (_input, outcome, { durationMs }) => ({ state: outcome.status, durationMs }),
    track: () => {}
  };
  coordinator.register(executor);
  const input = (operationId: string, parentSignal: AbortSignal, timeoutMs = 30_000) =>
    ({
      operationId,
      profile: { id: 'p', providerId: 'test-parent' } as never,
      configRevision: 1,
      request: { providerId: 'test-parent', kind: 'native' },
      origin: 'user',
      owner: { kind: 'job', operationId: 'op-parent' },
      policy: {},
      authorization: { kind: 'user' },
      executionOptions: { resultLimit: 10, timeoutMs },
      publication: 'query-result',
      parentSignal
    }) satisfies QueryRunInput<Req, object, { id: string }>;
  return { coordinator, operations, running, input };
}

describe('a run with a parent signal', () => {
  it('stops when the parent stops, with the reason of the parent', async () => {
    const { coordinator, operations, running, input } = setup();
    const parent = new AbortController();
    const run = coordinator.run<Req, object, { id: string }, Res>(input('op-child', parent.signal));
    await running;
    const reason = new QueryCancelledError('user');
    parent.abort(reason);
    const outcome = await run;
    expect(outcome.state === 'completed' && outcome.status).toBe('cancelled');
    expect(outcome.result.reason).toBe(reason);
    expect(operations.getAll().find((op) => op.id === 'op-child')?.status).not.toBe('running');
  });

  it('stops at once when the parent stopped before it started', async () => {
    const { coordinator, input } = setup();
    const parent = new AbortController();
    const reason = new QueryCancelledError('superseded');
    parent.abort(reason);
    const outcome = await coordinator.run<Req, object, { id: string }, Res>(
      input('op-late', parent.signal)
    );
    expect(outcome.result.reason).toBe(reason);
  });
});

describe("a run's progress", () => {
  it('shows on the operation row below 100, so the row stays running', async () => {
    const { coordinator, operations, running, input } = setup((ctx) => {
      ctx.progress?.(1, 3, 'Statement 2 of 3');
      ctx.progress?.(3, 3, 'Statement 3 of 3');
    });
    const parent = new AbortController();
    const run = coordinator.run<Req, object, { id: string }, Res>(input('op-steps', parent.signal));
    await running;
    const row = operations.getAll().find((op) => op.id === 'op-steps');
    expect(row).toMatchObject({
      status: 'running',
      progress: 99,
      progressDescription: 'Statement 3 of 3'
    });
    parent.abort(new QueryCancelledError('user'));
    await run;
  });
});

describe("a run's stop signal", () => {
  it('stays open at the deadline, which aborts only the run signal', async () => {
    let seen: ProviderRunContext | undefined;
    const { coordinator, input } = setup((ctx) => {
      seen = ctx;
    });
    const outcome = await coordinator.run<Req, object, { id: string }, Res>(
      input('op-deadline', new AbortController().signal, 20)
    );
    expect(outcome.result.reason).toBeInstanceOf(QueryTimeoutError);
    expect(seen?.signal.aborted).toBe(true);
    expect(seen?.stopSignal?.aborted).toBe(false);
  });

  it('aborts with the run signal on a Stop and on the parent, for the same reason', async () => {
    const seen: ProviderRunContext[] = [];
    const { coordinator, operations, running, input } = setup((ctx) => seen.push(ctx));
    const stopped = coordinator.run<Req, object, { id: string }, Res>(
      input('op-stopped', new AbortController().signal)
    );
    await running;
    operations.stop('op-stopped');
    await stopped;
    const parent = new AbortController();
    const reason = new QueryCancelledError('user');
    const child = coordinator.run<Req, object, { id: string }, Res>(
      input('op-owned', parent.signal)
    );
    parent.abort(reason);
    await child;
    const [byStop, byParent] = seen;
    expect(byStop?.stopSignal?.reason).toBeInstanceOf(QueryCancelledError);
    expect(byStop?.stopSignal?.reason).toBe(byStop?.signal.reason);
    expect(byParent?.stopSignal?.reason).toBe(reason);
    expect(byParent?.signal.reason).toBe(reason);
  });
});
