/**
 * The form's Test. A result belongs to the draft fingerprint it captured, so an edit to a field it
 * reads shows `idle` again. One Test runs at a time and blocks a Save; Cancel and a close stop the
 * server operation.
 */
import { type Ctx, computed, type ReadSignal, signal } from '@kontsedal/olas-core';
import type { createConnectionModalHostKey } from '../connectionModal.hostKey';
import type { createConnectionModalWrites } from '../connectionModal.writes';
import {
  fingerprintOf,
  profileInputOf,
  type SqlDraft,
  type SqlFormEngine,
  type SqlSecretField
} from './sqlForm.draft';
import type { SqlTestState } from './sqlForm.types';

interface SqlFormTestInputs {
  engine: SqlFormEngine;
  draft: ReadSignal<SqlDraft>;
  /** The stored secrets the user cleared. */
  cleared: ReadSignal<ReadonlySet<SqlSecretField>>;
  /** A running Save, which blocks a Test. */
  saving: ReadSignal<boolean>;
  /** Clears the last form error and checks the draft; false when no Test can run. */
  canStart: () => boolean;
  hostKey: ReturnType<typeof createConnectionModalHostKey>;
  writes: ReturnType<typeof createConnectionModalWrites>;
}

export function createSqlFormTest(ctx: Ctx, inputs: SqlFormTestInputs) {
  const { engine, draft, cleared, saving, canStart, hostKey, writes } = inputs;

  const test = signal<SqlTestState>({ status: 'idle' });
  /** The draft's current fingerprint: a test result shows only while it matches. */
  const fingerprint = computed(() => fingerprintOf(draft.value, cleared.value));
  const testState = computed<SqlTestState>(() => {
    const state = test.value;
    if (state.status === 'idle' || state.status === 'testing') return state;
    return state.fingerprint === fingerprint.value ? state : { status: 'idle' };
  });

  /** The running Test, so Cancel and a late answer know which one is current. Not rendered. */
  let running: { operationId: string | null } | null = null;
  const isLoading = computed(() => test.value.status === 'testing' || saving.value);

  async function testConnection(): Promise<void> {
    if (isLoading.peek() || !canStart()) return;
    const tested = draft.peek();
    const testedFingerprint = fingerprintOf(tested, cleared.peek());
    const input = profileInputOf(engine, tested, cleared.peek(), tested.name.trim());
    const attempt: { operationId: string | null } = { operationId: null };
    running = attempt;
    test.set({ status: 'testing', fingerprint: testedFingerprint });
    try {
      // The route answers every network engine; Redis's database is its index.
      let answer: { serverVersion?: string; database?: string | number } | undefined;
      const trusted = await hostKey.withTrust(
        async () => {
          const operationId = crypto.randomUUID();
          attempt.operationId = operationId;
          answer = (await writes.testConnection.run({ operationId, profile: input })) ?? undefined;
        },
        // A Cancel during the trust question ends the attempt: no second test runs.
        () => running === attempt
      );
      if (running !== attempt) return;
      test.set(
        trusted
          ? {
              status: 'succeeded',
              fingerprint: testedFingerprint,
              serverVersion: answer?.serverVersion ?? '',
              database: answer?.database === undefined ? tested.database : String(answer.database)
            }
          : { status: 'idle' }
      );
    } catch (error) {
      if (running !== attempt) return;
      test.set({
        status: 'failed',
        fingerprint: testedFingerprint,
        message: error instanceof Error ? error.message : 'The test failed.'
      });
    } finally {
      if (running === attempt) running = null;
    }
  }

  // A close while a Test runs stops the server's operation too. The client's
  // own mutations end with the controller, so the call goes to the route itself.
  ctx.onDispose(() => {
    const attempt = running;
    running = null;
    if (attempt?.operationId) {
      void ctx.deps.trpc.operations.cancelTask
        .mutate({ operationId: attempt.operationId })
        .catch(() => {});
    }
  });

  /** Stops the running Test on the server; the draft stays as it is. */
  function cancelTest(): void {
    const attempt = running;
    const state = test.peek();
    if (!attempt || state.status !== 'testing') return;
    running = null;
    if (attempt.operationId) {
      void writes.cancelTask.run({ operationId: attempt.operationId }).catch(() => {});
    }
    test.set({ status: 'cancelled', fingerprint: state.fingerprint });
  }

  function resetTest(): void {
    test.set({ status: 'idle' });
  }

  return { isLoading, testState, testConnection, cancelTest, resetTest };
}
