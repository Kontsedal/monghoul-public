import { describe, expect, it } from 'bun:test';
import type { RunOwner } from '@shared/providers/queryRun';
import { type AttemptScope, currentAttemptScope } from '@sidecar/operations/attemptScope';
import { OperationsModel } from '@sidecar/operations/operationsModel';
import type { ProviderTabResults } from '@sidecar/providers/run/providerTabResults';
import {
  type ExecutorOutcome,
  type QueryExecutor,
  QueryRunCoordinator,
  type QueryRunInput
} from '@sidecar/providers/run/queryRunCoordinator';

/**
 * The attempt scope a run's executor sees: a connection it opens is a child of the run's log row,
 * with the row's origin and source. A run with no row gives its connection the row's parent
 * instead, so no child names a row that does not exist.
 */

interface Req {
  providerId: 'test-scope';
  kind: 'native';
}
interface Res {
  ok: boolean;
}

function setup(options: { logs?: 'none' | 'broken' } = {}) {
  const tabResults: ProviderTabResults<Res> = {
    setExecuting: async () => {},
    setResult: async () => true
  };
  const begins: string[] = [];
  const coordinator = new QueryRunCoordinator({
    workspaceModel: {} as never,
    operationsModel: new OperationsModel(),
    ...(options.logs === 'none'
      ? {}
      : {
          operationLogs: {
            begin: (input) => {
              if (options.logs === 'broken') throw new Error('disk full');
              begins.push(input.operationId);
              return { logId: `log-${input.operationId}` };
            },
            finish: async () => true
          }
        })
  });
  let seen: AttemptScope | undefined;
  const executor: QueryExecutor<Req, object, { id: string }, ExecutorOutcome<Res>> = {
    providerId: 'test-scope',
    describe: () => ({ title: 'Read', progress: 'Reading' }),
    digest: () => 'digest',
    refuse: () => undefined,
    tabResults,
    refusalResult: () => ({ ok: false }),
    failedResult: () => ({ ok: false }),
    storesDocuments: () => true,
    async execute() {
      // After an await too: the scope follows the executor's own async work.
      await Promise.resolve();
      seen = currentAttemptScope();
      return { status: 'success', result: { ok: true } };
    },
    logStart: (run) => ({
      providerId: 'test-scope',
      origin: run.origin,
      target: { kind: 'saved', version: 1, profileId: run.profile.id, label: 'Read' }
    }),
    logFinish: async (_input, outcome, { durationMs }) => ({ state: outcome.status, durationMs }),
    track: () => {}
  };
  coordinator.register(executor);
  const run = async (
    over: Partial<QueryRunInput<Req, object, { id: string }>> & { owner: RunOwner }
  ) => {
    await coordinator.run<Req, object, { id: string }, Res>({
      operationId: 'op-1',
      profile: { id: 'p', providerId: 'test-scope' } as never,
      configRevision: 1,
      request: { providerId: 'test-scope', kind: 'native' },
      origin: 'user',
      policy: {},
      authorization: { kind: 'user' },
      executionOptions: { resultLimit: 10, timeoutMs: 30_000 },
      publication: 'query-result',
      ...over
    });
    return seen;
  };
  return { run, begins };
}

describe('the attempt scope of a run', () => {
  it("a user's tab run: its own row is the parent, from the editor", async () => {
    const { run } = setup();
    expect(await run({ owner: { kind: 'user' }, tabId: 'tab-1' })).toEqual({
      parentOperationId: 'op-1',
      origin: 'user',
      source: 'editor'
    });
  });

  it("an MCP run: the row's mcp origin and the mcp source", async () => {
    const { run } = setup();
    expect(
      await run({
        owner: { kind: 'mcp', transportGeneration: 1, sessionId: null },
        origin: 'mcp',
        authorization: {
          kind: 'mcp',
          toolName: 'query_execute',
          scope: { connectionId: 'p', database: 'd' }
        }
      })
    ).toEqual({ parentOperationId: 'op-1', origin: 'mcp', source: 'mcp' });
  });

  it("a run with no row (activity 'none') gives its job's operation as the parent", async () => {
    const { run, begins } = setup();
    expect(
      await run({ owner: { kind: 'job', operationId: 'import-1' }, activity: 'none' })
    ).toEqual({ parentOperationId: 'import-1', origin: 'user', source: 'background' });
    expect(begins).toEqual([]);
  });

  it('a row that did not begin is no parent', async () => {
    const broken = setup({ logs: 'broken' });
    expect((await broken.run({ owner: { kind: 'user' } }))?.parentOperationId).toBeNull();
    const none = setup({ logs: 'none' });
    expect((await none.run({ owner: { kind: 'user' } }))?.parentOperationId).toBeNull();
  });
});
