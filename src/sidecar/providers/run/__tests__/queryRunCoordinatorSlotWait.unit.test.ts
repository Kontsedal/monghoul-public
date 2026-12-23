import { describe, expect, it } from 'bun:test';
import type { OperationInfo } from '@shared/operations';
import { OperationsModel } from '@sidecar/operations/operationsModel';
import { subscribe } from '@sidecar/platform/eventBus';
import { PostgresqlAdmission } from '@sidecar/providers/postgresql/client/postgresqlAdmission';
import type { ProviderTabResults } from '@sidecar/providers/run/providerTabResults';
import {
  type ExecutorOutcome,
  type QueryExecutor,
  QueryRunCoordinator,
  type QueryRunInput
} from '@sidecar/providers/run/queryRunCoordinator';

/**
 * A run that waits for an admission slot says so on its operation row, at once, and the row text
 * from before comes back when it takes the slot. The queue here is the real PostgreSQL admission
 * with one permit a profile; ClickHouse's queue reports the same way
 * (`clickhouseContexts.unit.test.ts`).
 */

interface Req {
  providerId: 'test-slot';
  kind: 'native' | 'script';
}
interface Res {
  ok: boolean;
}
type Input = QueryRunInput<Req, object, { id: string }>;

function setup() {
  const admission = new PostgresqlAdmission({ perProfile: 1 });
  const tabResults: ProviderTabResults<Res> = {
    setExecuting: async () => {},
    setResult: async () => true
  };
  const operations = new OperationsModel();
  const coordinator = new QueryRunCoordinator({
    workspaceModel: {} as never,
    operationsModel: operations
  });
  /** The release of each run's permit, by operation ID, once it has one. */
  const permits = new Map<string, () => void>();
  const executor: QueryExecutor<Req, object, { id: string }, ExecutorOutcome<Res>> = {
    providerId: 'test-slot',
    describe: () => ({ title: 'Read', progress: 'Reading' }),
    digest: (input) => `digest-${input.operationId}`,
    refuse: () => undefined,
    tabResults,
    refusalResult: () => ({ ok: false }),
    failedResult: () => ({ ok: false }),
    storesDocuments: () => true,
    async execute(_input, ctx) {
      let permit: { release(): void };
      try {
        permit = await admission.admit('profile-1', ctx.signal);
      } catch {
        return { status: 'cancelled', message: 'stopped', result: { ok: false } };
      }
      // The run holds its permit until the case releases it.
      await new Promise<void>((resolve) => permits.set(ctx.operationId, resolve));
      permit.release();
      return { status: 'success', result: { ok: true } };
    },
    logStart: (run) => ({
      providerId: 'test-slot',
      origin: run.origin,
      target: { kind: 'saved', version: 1, profileId: run.profile.id, label: 'Read' }
    }),
    logFinish: async (_input, outcome, { durationMs }) => ({ state: outcome.status, durationMs }),
    track: () => {}
  };
  coordinator.register(executor);
  const row = (operationId: string) => operations.getAll().find((op) => op.id === operationId);
  return { coordinator, operations, permits, admission, row };
}

function input(operationId: string, extra: Partial<Input> = {}): Input {
  return {
    operationId,
    profile: { id: 'profile-1', providerId: 'test-slot' },
    configRevision: 1,
    request: { providerId: 'test-slot', kind: 'native' },
    origin: 'user',
    owner: { kind: 'user' },
    policy: {},
    authorization: { kind: 'user' },
    executionOptions: { resultLimit: 10, timeoutMs: 30_000 },
    publication: 'query-result',
    ...extra
  };
}

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 1));
  expect(check()).toBe(true);
}

describe('OperationsModel.setWaitingForSlot', () => {
  it('keeps a progress text that comes during the wait for the end of the wait', () => {
    const operations = new OperationsModel();
    operations.register('op-row', () => {}, { kind: 'query', title: 'Script', quiet: true });
    operations.setWaitingForSlot('op-row', true);
    operations.updateProgress('op-row', 50, 'Statement 2 of 4');
    const waiting = operations.getAll()[0];
    expect(waiting).toMatchObject({
      waitingForSlot: true,
      progressDescription: 'Waiting for a slot'
    });
    expect(waiting?.progress).toBe(50);
    operations.setWaitingForSlot('op-row', false);
    expect(operations.getAll()[0]?.progressDescription).toBe('Statement 2 of 4');
    expect(operations.getAll()[0]).not.toHaveProperty('waitingForSlot');
  });

  it('a settled row drops the mark', () => {
    const operations = new OperationsModel();
    operations.register('op-done', () => {}, { kind: 'query', title: 'Read', quiet: true });
    operations.setWaitingForSlot('op-done', true);
    operations.markAsFailed('op-done', 'gone');
    expect(operations.getAll()[0]).not.toHaveProperty('waitingForSlot');
    // A late end of the wait does not bring the old text back over the verdict.
    operations.setWaitingForSlot('op-done', false);
    expect(operations.getAll()[0]?.progressDescription).toBe('Failed: gone');
  });
});

describe('a run that waits for an admission slot', () => {
  it('says Waiting for a slot at once, and its own text again once it takes one', async () => {
    const { coordinator, permits, admission, row } = setup();
    const updates: OperationInfo[] = [];
    const unsubscribe = subscribe((event) => {
      if (event.type === 'operation:updated') {
        updates.push((event.payload as { operation: OperationInfo }).operation);
      }
    });
    try {
      const first = coordinator.run(input('op-first'));
      await until(() => permits.has('op-first'));
      expect(row('op-first')).not.toHaveProperty('waitingForSlot');

      const second = coordinator.run(input('op-second'));
      await until(() => admission.queued('profile-1') === 1);
      expect(row('op-second')).toMatchObject({
        status: 'running',
        waitingForSlot: true,
        progressDescription: 'Waiting for a slot'
      });
      // The update went out with no throttle wait.
      expect(updates.at(-1)).toMatchObject({ id: 'op-second', waitingForSlot: true });

      permits.get('op-first')?.();
      await first;
      await until(() => permits.has('op-second'));
      const admitted = row('op-second');
      expect(admitted).not.toHaveProperty('waitingForSlot');
      expect(admitted?.progressDescription).toBe('Reading');
      expect(updates.at(-1)).toMatchObject({ id: 'op-second', progressDescription: 'Reading' });
      permits.get('op-second')?.();
      await second;
    } finally {
      unsubscribe();
    }
  });

  it('a stop while it waits leaves the queue, and the row says the stop, not the wait', async () => {
    const { coordinator, permits, admission, row } = setup();
    const first = coordinator.run(input('op-holder'));
    await until(() => permits.has('op-holder'));
    const second = coordinator.run(input('op-queued'));
    await until(() => admission.queued('profile-1') === 1);
    coordinator.stop('op-queued');
    await second;
    expect(admission.queued('profile-1')).toBe(0);
    const stopped = row('op-queued');
    expect(stopped).toMatchObject({
      status: 'cancelled',
      progressDescription: 'Cancelled by user'
    });
    expect(stopped).not.toHaveProperty('waitingForSlot');
    permits.get('op-holder')?.();
    await first;
  });

  it("a run its parent owns shows its wait on the parent's row too", async () => {
    const { coordinator, permits, row } = setup();
    // The parent is a script: it takes no permit, and the tab reads its row.
    let parentSignal: AbortSignal | undefined;
    let endParent: () => void = () => {};
    coordinator.register<Req, object, { id: string }, ExecutorOutcome<Res>>({
      providerId: 'test-slot',
      requestKind: 'script',
      describe: () => ({ title: 'Script', progress: 'Statement 2 of 3' }),
      digest: (run) => `digest-${run.operationId}`,
      refuse: () => undefined,
      refusalResult: () => ({ ok: false }),
      failedResult: () => ({ ok: false }),
      storesDocuments: () => true,
      async execute(_input, ctx) {
        parentSignal = ctx.signal;
        await new Promise<void>((resolve) => {
          endParent = resolve;
        });
        return { status: 'success', result: { ok: true } };
      },
      logStart: (run) => ({
        providerId: 'test-slot',
        origin: run.origin,
        target: { kind: 'saved', version: 1, profileId: run.profile.id, label: 'Script' }
      }),
      logFinish: async (_input, outcome, { durationMs }) => ({ state: outcome.status, durationMs }),
      track: () => {}
    });
    const busy = coordinator.run(input('op-busy'));
    await until(() => permits.has('op-busy'));
    const script = coordinator.run(
      input('op-script', { request: { providerId: 'test-slot', kind: 'script' } })
    );
    await until(() => parentSignal !== undefined);

    const statement = coordinator.run(input('op-statement', { parentSignal }));
    await until(() => row('op-script')?.waitingForSlot === true);
    expect(row('op-script')?.progressDescription).toBe('Waiting for a slot');
    expect(row('op-statement')?.waitingForSlot).toBe(true);

    permits.get('op-busy')?.();
    await busy;
    await until(() => permits.has('op-statement'));
    expect(row('op-script')).not.toHaveProperty('waitingForSlot');
    expect(row('op-script')?.progressDescription).toBe('Statement 2 of 3');
    permits.get('op-statement')?.();
    await statement;
    endParent();
    await script;
  });
});
