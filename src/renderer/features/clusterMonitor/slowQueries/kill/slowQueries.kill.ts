/**
 * The two-click kill of the operations list: MongoDB's `killOp`, or another engine's Cancel and
 * Terminate. A kill on a write-protected connection asks first.
 */
import { type Ctx, createQuery, type Signal } from '@kontsedal/olas-core';
import { trpcMutation } from '@renderer/data/mutations';
import { profilesQuery } from '@renderer/data/queries/connections/providerProfiles';
import { adminProtection } from '@renderer/utils/writeProtection';
import { splitNamespace } from '@shared/writeProtection';
import type { MonitorSessionsSpec } from '../../monitorModel';
import { KILL_CONFIRM_MS, type Operation } from '../slowQueries.helpers';
import { createSessionSignals } from '../slowQueries.signal';

export function createOperationKill(
  ctx: Ctx,
  {
    connectionId,
    sessions,
    killingOpId,
    liveRowOf,
    refetchOps
  }: {
    connectionId: string;
    /** Another engine's sessions; absent for MongoDB. */
    sessions: MonitorSessionsSpec | undefined;
    /** The operation whose first click waits for the second. */
    killingOpId: Signal<string | number | null>;
    /** The Live list's row, as the server sent it. */
    liveRowOf: (id: string | number) => Operation | undefined;
    /** Reads the Live list again; it never rejects. */
    refetchOps: () => void;
  }
) {
  /** A ref outside React is a plain `let`. Cleared at dispose. */
  let killTimer: ReturnType<typeof setTimeout> | null = null;
  /** The session row of Cancel's first click: the second click sends this pair. */
  let armedRow: Operation | undefined;

  /** The error toast is the helper's; the success toast is `onSuccess`. */
  const killMutation = trpcMutation(ctx, ctx.deps.trpc.monitoring.killOp, {
    name: 'monitoring.killOp',
    errorFallback: 'Unknown error',
    errorPrefix: 'Failed to kill operation',
    onSuccess: (_result, vars) => {
      ctx.deps.toast.success(`Killed operation ${vars.opid}`);
      refetchOps();
    }
  });

  /** The connection's write protection, for the kill's confirmation. */
  const profilesSub = createQuery(ctx, profilesQuery, { key: () => [] });

  /** A kill in protected scope asks first and carries the flag. */
  async function sendKill(opid: string | number, namespace: string): Promise<void> {
    const { dbName, collectionName } = splitNamespace(namespace);
    // The list not read yet would answer "not protected", and the sidecar would refuse the kill
    // with no confirm to ask.
    if (profilesSub.data.peek() === undefined) await profilesSub.refetch().catch(() => {});
    const protection = adminProtection(
      profilesSub.data.peek()?.find((profile) => profile.id === connectionId),
      dbName,
      collectionName
    );
    if (protection.bypass) {
      const confirmed = await ctx.deps.confirm.ask({
        title: 'Kill Operation',
        message: `Kill operation ${opid} on "${namespace}" anyway?`,
        confirmLabel: 'Kill Anyway',
        ...protection.confirmProps
      });
      if (!confirmed) return;
    }
    killMutation
      .run({ connectionId, opid, ...(protection.bypass ? { bypassWriteProtection: true } : {}) })
      .catch(() => {});
    // Two toasts per kill: this one on the click, and `Killed operation <id>` when the server
    // answers.
    ctx.deps.toast.success('Kill signal sent');
  }

  /** Another engine's Cancel and Terminate; MongoDB's kill is `sendKill`. */
  const signals = sessions
    ? createSessionSignals(ctx, {
        connectionId,
        sessions,
        rowOf: liveRowOf,
        refetch: refetchOps
      })
    : null;

  function handleKillClick(opid: string | number, namespace: string): void {
    if (killingOpId.peek() === opid) {
      /** Defensive: the arm branch already clears a pending timer. */
      if (killTimer) clearTimeout(killTimer);
      killTimer = null;
      killingOpId.set(null);
      if (signals && sessions) {
        signals.send(opid, sessions.killAction, armedRow ?? null).catch(() => {});
      } else sendKill(opid, namespace).catch(() => {});
    } else {
      if (killTimer) clearTimeout(killTimer);
      armedRow = signals?.rowOf(opid);
      killingOpId.set(opid);
      killTimer = setTimeout(() => {
        killingOpId.set(null);
        killTimer = null;
      }, KILL_CONFIRM_MS);
    }
  }

  /** Runs once, at dispose. */
  ctx.effect(() => () => {
    if (killTimer) clearTimeout(killTimer);
  });

  return {
    /** The saved profiles, which say what is write-protected. */
    profilesSub,
    killIsPending: signals ? signals.isPending : killMutation.isPending,
    handleKillClick,
    /** Terminate from the row menu; nothing for an engine with no sessions. */
    handleTerminate(opid: string | number): void {
      signals?.send(opid, 'terminate').catch(() => {});
    }
  };
}
