import { describe, expect, it } from 'bun:test';
import { OperationsModel } from '@sidecar/operations/operationsModel';
import {
  PROVIDER_MISMATCH_TEXT,
  type QueryExecutor,
  QueryRunCoordinator,
  type QueryRunInput
} from '@sidecar/providers/run/queryRunCoordinator';

/**
 * The coordinator's registry keeps every executor by its provider and request kind, with its types
 * erased. A run's caller names the result type, so the run must answer with the result of the
 * executor its request's provider and kind select: this is the invariant `run` relies on.
 */

interface Request {
  providerId: 'test-registry';
  kind: 'native' | 'rows';
}

type Input = QueryRunInput<Request, object, { id: string; providerId: 'test-registry' }>;

function executor<T>(
  requestKind: 'rows' | undefined,
  result: T
): QueryExecutor<Request, object, { id: string }, { status: 'success'; result: T }> {
  return {
    providerId: 'test-registry',
    ...(requestKind === undefined ? {} : { requestKind }),
    describe: () => ({ title: 'Run', progress: 'Running' }),
    digest: (input) => `${input.request.kind}`,
    refuse: () => undefined,
    storesDocuments: () => false,
    execute: async () => ({ status: 'success', result }),
    logStart: (input) => ({
      providerId: 'test-registry',
      origin: input.origin,
      target: { kind: 'saved', version: 1, profileId: input.profile.id, label: 'R' }
    }),
    logFinish: async (_input, outcome, meta) => ({
      state: outcome.status,
      durationMs: meta.durationMs
    }),
    track: () => {}
  };
}

function coordinator(): QueryRunCoordinator {
  const coordinator = new QueryRunCoordinator({
    workspaceModel: { setTabExecuting: async () => {}, setTabResult: async () => true } as never,
    operationsModel: new OperationsModel()
  });
  coordinator.register(executor(undefined, { native: true }));
  coordinator.register(executor('rows', { rows: [1, 2] }));
  return coordinator;
}

function input(operationId: string, kind: Request['kind'], providerId = 'test-registry'): Input {
  return {
    operationId,
    profile: { id: 'p1', providerId: 'test-registry' },
    configRevision: 1,
    request: { providerId: providerId as 'test-registry', kind },
    origin: 'user',
    owner: { kind: 'user' },
    policy: {},
    authorization: { kind: 'user' },
    executionOptions: { resultLimit: 1, timeoutMs: 10_000 },
    publication: 'query-result'
  };
}

describe("the coordinator's executor registry", () => {
  it("answers each run with the result of its provider and kind's executor", async () => {
    const c = coordinator();
    const rows = await c.run<Request, object, { id: string }, { rows: number[] }>(
      input('op-rows', 'rows')
    );
    const native = await c.run<Request, object, { id: string }, { native: boolean }>(
      input('op-native', 'native')
    );
    expect(rows.result).toEqual({ rows: [1, 2] });
    expect(native.result).toEqual({ native: true });
  });

  it('refuses a request of a provider with no executor, and runs nothing', async () => {
    const c = coordinator();
    const outcome = await c.run(input('op-none', 'native', 'test-unknown'));
    expect(outcome).toMatchObject({ state: 'rejected', message: PROVIDER_MISMATCH_TEXT });
  });

  it('refuses a second executor for one provider and kind', () => {
    const c = coordinator();
    expect(() => c.register(executor('rows', {}))).toThrow('is already registered.');
  });
});
