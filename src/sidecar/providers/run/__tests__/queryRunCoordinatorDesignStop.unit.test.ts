import { describe, expect, it } from 'bun:test';
import type { TableDesign } from '@shared/providers/sql/tableDesign/tableDesign.types';
import { OperationsModel } from '@sidecar/operations/operationsModel';
import { postgresqlRequestSchema } from '@sidecar/providers/postgresql/contract/postgresqlRequestSchema';
import {
  type ExecutorOutcome,
  type QueryExecutor,
  QueryRunCoordinator,
  type QueryRunInput
} from '@sidecar/providers/run/queryRunCoordinator';
import {
  createSqlProviders,
  type SqlProviderAdapter,
  type SqlRun,
  type SqlRunInput,
  type SqlRunPlan,
  type SqlRunProfile
} from '@sidecar/providers/sql/run/sqlProviders';
import { WriteReviews } from '@sidecar/providers/writes/writeReviews';
import { createProviderActionsRouter } from '@sidecar/query/actions/providerActions';
import { createCallerFactory } from '@sidecar/trpc';

/**
 * A table dialog's Stop before its run registers. `executeDesign` plans the design and asks the
 * server about the user before it runs it, and over a slow link a Stop can come in that time,
 * find no run, and be lost. The route expects its run, so the Stop is kept: in the planning gap
 * the route answers `cancelled` and runs nothing, and in the admission gap the run stops when it
 * registers, as a tab's run does. When the route ends, nothing is kept.
 */

interface Req {
  providerId: 'test-design';
  kind: 'native';
}
interface Res {
  stopped: boolean;
}

function coordinatorWithExecutor() {
  const coordinator = new QueryRunCoordinator({
    workspaceModel: {} as never,
    operationsModel: new OperationsModel()
  });
  const executor: QueryExecutor<Req, object, { id: string }, ExecutorOutcome<Res>> = {
    providerId: 'test-design',
    describe: () => ({ title: 'Analyze', progress: 'Analyzing' }),
    digest: () => 'digest',
    refuse: () => undefined,
    refusalResult: () => ({ stopped: false }),
    failedResult: () => ({ stopped: false }),
    storesDocuments: () => false,
    async execute(_input, ctx) {
      // A run nobody stops ends on its own, after a time no stopped run waits for.
      if (!ctx.signal.aborted) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 2000);
          ctx.signal.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              resolve();
            },
            { once: true }
          );
        });
      }
      return ctx.signal.aborted
        ? { status: 'cancelled', message: 'stopped', result: { stopped: true } }
        : { status: 'success', result: { stopped: false } };
    },
    logStart: (run) => ({
      providerId: 'test-design',
      origin: run.origin,
      target: { kind: 'saved', version: 1, profileId: run.profile.id, label: 'Analyze' }
    }),
    logFinish: async (_input, outcome, { durationMs }) => ({ state: outcome.status, durationMs }),
    track: () => {}
  };
  coordinator.register(executor);
  // A run with no tab, as a design's run is.
  const input = {
    operationId: 'op-design',
    profile: { id: 'p', providerId: 'test-design' } as never,
    configRevision: 1,
    request: { providerId: 'test-design', kind: 'native' },
    origin: 'user',
    owner: { kind: 'user' },
    policy: {},
    authorization: { kind: 'user' },
    executionOptions: { resultLimit: 10, timeoutMs: 30_000 },
    publication: 'query-result'
  } satisfies QueryRunInput<Req, object, { id: string }>;
  return { coordinator, input };
}

describe('a stop of a run with no tab before it registers', () => {
  it('is kept for an expected run, and stops the run when it registers', async () => {
    const { coordinator, input } = coordinatorWithExecutor();
    coordinator.earlyStops.expect('op-design');
    expect(coordinator.stop('op-design')).toBe(true);
    const started = performance.now();
    const outcome = await coordinator.run<Req, object, { id: string }, Res>(input);
    expect(outcome.state === 'completed' && outcome.status).toBe('cancelled');
    expect(outcome.result.stopped).toBe(true);
    expect(performance.now() - started).toBeLessThan(1000);
    // The run registered and took the stop: nothing stays kept.
    expect(coordinator.earlyStops.has('op-design')).toBe(false);
    expect(coordinator.stop('op-design')).toBe(false);
  });

  it('is not kept for a run nobody expects', () => {
    const { coordinator } = coordinatorWithExecutor();
    expect(coordinator.stop('op-design')).toBe(false);
    expect(coordinator.earlyStops.has('op-design')).toBe(false);
  });
});

const TARGET = { providerId: 'postgresql', database: 'shop', schema: 'public' } as const;
const DESIGN: TableDesign = { action: 'analyze', target: { ...TARGET, table: 'orders' } };

const PROFILE: SqlRunProfile = {
  id: 'pg-1',
  providerId: 'postgresql',
  name: 'Shop',
  target: {
    connectionId: 'pg-1',
    revision: 7,
    config: { resultCap: 1000, queryTimeoutMs: 30_000, accessMode: 'read-write' }
  },
  writeProtection: false
};

/** The route over a fake plan and run, with the real coordinator's stop and early stops. */
function designRoute() {
  const { coordinator } = coordinatorWithExecutor();
  const runs: SqlRunInput[] = [];
  // The server check of the user, which a test holds open as a slow link does.
  let precheckHeld: Promise<void> = Promise.resolve();
  let precheckEntered: () => void = () => {};
  const run: SqlRun = {
    plan: async (source): Promise<SqlRunPlan> => ({
      text: source,
      sourceStartUtf16: 0,
      sourceEndUtf16: source.length,
      prefixUtf16: 0,
      facts: { statementClass: 'ddl', command: 'ANALYZE', destructive: false }
    }),
    policyOf: () => ({ mode: 'cursor' }),
    reasons: () => [],
    profile: async () => PROFILE,
    run: async (input) => {
      runs.push(input);
      return {
        state: 'completed',
        operationId: input.operationId,
        target: {},
        status: 'success',
        result: { operationId: input.operationId },
        published: true
      } as never;
    }
  };
  const adapter: SqlProviderAdapter = {
    providerId: 'postgresql',
    displayName: 'PostgreSQL',
    requestSchema: postgresqlRequestSchema,
    run,
    actions: {
      target: () => {
        throw new Error('no tree action here');
      },
      designPrecheck: async () => {
        precheckEntered();
        await precheckHeld;
      }
    }
  };
  const actions = createCallerFactory(
    createProviderActionsRouter({
      workspaceModel: {} as never,
      providerOf: async () => 'postgresql' as const,
      sqlProviders: createSqlProviders([adapter]),
      writeReviews: new WriteReviews(),
      stopRun: (operationId) => coordinator.stop(operationId),
      earlyStops: coordinator.earlyStops
    })
  )({});
  /** Holds the next server check open until `release` runs; `entered` resolves when it starts. */
  function holdPrecheck() {
    let release: () => void = () => {};
    precheckHeld = new Promise<void>((resolve) => {
      release = resolve;
    });
    const entered = new Promise<void>((resolve) => {
      precheckEntered = resolve;
    });
    return { release, entered };
  }
  return { actions, runs, holdPrecheck, coordinator };
}

describe('executeDesign: a Stop while the route plans the design', () => {
  it('answers stopped, runs nothing, and the run ends cancelled', async () => {
    const { actions, runs, holdPrecheck } = designRoute();
    const { token } = await actions.prepareDesign({ connectionId: 'pg-1', design: DESIGN });
    const precheck = holdPrecheck();
    const running = actions.executeDesign({
      connectionId: 'pg-1',
      design: DESIGN,
      operationId: 'op-1',
      writeReviewToken: token
    });
    await precheck.entered;
    expect(await actions.stopDesign({ operationId: 'op-1' })).toEqual({ stopped: true });
    precheck.release();
    expect(await running).toEqual({ operationId: 'op-1', status: 'cancelled' });
    expect(runs).toHaveLength(0);
  });

  it('keeps nothing after the route ends: a later Stop answers false', async () => {
    const { actions, runs, coordinator } = designRoute();
    const { token } = await actions.prepareDesign({ connectionId: 'pg-1', design: DESIGN });
    const answer = await actions.executeDesign({
      connectionId: 'pg-1',
      design: DESIGN,
      operationId: 'op-2',
      writeReviewToken: token
    });
    expect(answer.status).toBe('success');
    expect(runs).toHaveLength(1);
    expect(await actions.stopDesign({ operationId: 'op-2' })).toEqual({ stopped: false });
    expect(coordinator.earlyStops.has('op-2')).toBe(false);
  });

  it('answers cancelled for a Stop in the planning gap, before the token is checked', async () => {
    const { actions, holdPrecheck, coordinator } = designRoute();
    const precheck = holdPrecheck();
    // A token the route never issued: the client would ask a new review, and the Stop must win.
    const running = actions.executeDesign({
      connectionId: 'pg-1',
      design: DESIGN,
      operationId: 'op-3',
      writeReviewToken: '00000000-0000-4000-8000-000000000000'
    });
    await precheck.entered;
    expect(await actions.stopDesign({ operationId: 'op-3' })).toEqual({ stopped: true });
    precheck.release();
    expect((await running).status).toBe('cancelled');
    expect(coordinator.earlyStops.has('op-3')).toBe(false);
    expect(await actions.stopDesign({ operationId: 'op-3' })).toEqual({ stopped: false });
  });

  it('keeps nothing after a route that failed in its planning', async () => {
    const { actions, holdPrecheck, coordinator } = designRoute();
    const precheck = holdPrecheck();
    const running = actions
      .executeDesign({
        connectionId: 'pg-1',
        design: {
          action: 'analyze',
          target: { providerId: 'clickhouse', database: 'shop', table: 'orders' }
        },
        operationId: 'op-4',
        writeReviewToken: '00000000-0000-4000-8000-000000000000'
      })
      .catch((error: Error) => error.message);
    // The design is for another engine: the route throws before the server check.
    expect(await running).toBe('This change is for another kind of database.');
    precheck.release();
    expect(coordinator.earlyStops.has('op-4')).toBe(false);
    expect(await actions.stopDesign({ operationId: 'op-4' })).toEqual({ stopped: false });
  });

  it('a Stop of a design that never started answers false', async () => {
    const { actions } = designRoute();
    expect(await actions.stopDesign({ operationId: 'op-none' })).toEqual({ stopped: false });
  });
});
