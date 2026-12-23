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
 * A stop that comes while a run marks its tab, before the run registers. A target change saves the
 * tab, reads the mark and stops its run: the run stops when it registers, so the tab's spinner does
 * not stay until the run ends.
 */

interface Req {
  providerId: 'test-mark';
  kind: 'native';
}
interface Res {
  stopped: boolean;
}

function setup() {
  let marked: () => void = () => {};
  const marking = new Promise<void>((resolve) => {
    marked = resolve;
  });
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tabResults: ProviderTabResults<Res> = {
    // The mark is written, and the write has not answered yet.
    setExecuting: async () => {
      marked();
      await gate;
    },
    setResult: async () => true
  };
  const coordinator = new QueryRunCoordinator({
    workspaceModel: {} as never,
    operationsModel: new OperationsModel()
  });
  const executor: QueryExecutor<Req, object, { id: string }, ExecutorOutcome<Res>> = {
    providerId: 'test-mark',
    describe: () => ({ title: 'Read', progress: 'Reading' }),
    digest: () => 'digest',
    refuse: () => undefined,
    tabResults,
    refusalResult: () => ({ stopped: false }),
    failedResult: () => ({ stopped: false }),
    storesDocuments: () => true,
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
      providerId: 'test-mark',
      origin: run.origin,
      target: { kind: 'saved', version: 1, profileId: run.profile.id, label: 'Read' }
    }),
    logFinish: async (_input, outcome, { durationMs }) => ({ state: outcome.status, durationMs }),
    track: () => {}
  };
  coordinator.register(executor);
  const input = {
    operationId: 'op-marking',
    tabId: 'tab-1',
    profile: { id: 'p', providerId: 'test-mark' } as never,
    configRevision: 1,
    request: { providerId: 'test-mark', kind: 'native' },
    origin: 'user',
    owner: { kind: 'user' },
    policy: {},
    authorization: { kind: 'user' },
    executionOptions: { resultLimit: 10, timeoutMs: 30_000 },
    publication: 'query-result'
  } satisfies QueryRunInput<Req, object, { id: string }>;
  return { coordinator, marking, release, input };
}

describe('a stop before the run registers', () => {
  it('is kept, and stops the run when it registers', async () => {
    const { coordinator, marking, release, input } = setup();
    const run = coordinator.run<Req, object, { id: string }, Res>(input);
    await marking;
    expect(coordinator.stop('op-marking')).toBe(true);
    const started = performance.now();
    release();
    const outcome = await run;
    expect(outcome.state === 'completed' && outcome.status).toBe('cancelled');
    expect(outcome.result.stopped).toBe(true);
    expect(performance.now() - started).toBeLessThan(1000);
    // The run settled: a stop of it now stops nothing.
    expect(coordinator.stop('op-marking')).toBe(false);
  });

  it('a stop of an operation that is not marking stops nothing', () => {
    const { coordinator } = setup();
    expect(coordinator.stop('op-unknown')).toBe(false);
  });
});
