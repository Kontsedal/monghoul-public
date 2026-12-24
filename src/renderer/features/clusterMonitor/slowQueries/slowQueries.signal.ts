/**
 * Cancel and Terminate of a PostgreSQL session, and Kill of a ClickHouse query or Redis client,
 * from the Operations view. Cancel or Kill is MongoDB's two-click kill; PostgreSQL's Terminate
 * opens the destructive confirm. A write-protected profile asks the protected confirm and sends
 * `bypassWriteProtection`, as MongoDB's kill does; the server judges the target's own database.
 * Read-only profiles, the monitor's own work and unauthorized users are refused by the server,
 * whose words are the toast. `requested` means the signal was sent; the next sample shows whether
 * it ended.
 */
import { type Ctx, createMutation } from '@kontsedal/olas-core';
import { toastFailure } from '@renderer/data/mutations';
import { adminProtection } from '@renderer/utils/writeProtection';
import type {
  MonitorSignalInput,
  MonitorSignalResult
} from '@shared/providers/monitor/monitorWire';
import type { MonitorSessionsSpec } from '../monitorModel';
import type { Operation } from './slowQueries.helpers';

export type SessionAction = MonitorSignalInput['action'];

export interface SessionSignalsCollaborators {
  connectionId: string;
  /** The engine's sessions spec: how a row is named, and the noun of the toasts. */
  sessions: MonitorSessionsSpec;
  /** The Live list's row, as the server sent it. */
  rowOf: (id: string | number) => Operation | undefined;
  /** Reads the Live list again after a signal. */
  refetch: () => void;
}

const WORDS = {
  cancel: {
    title: 'Cancel Query',
    failed: 'Failed to cancel the query',
    requested: (noun: string, id: string | number) => `Cancel requested for ${noun} ${id}`
  },
  terminate: {
    title: 'Terminate Session',
    failed: 'Failed to terminate the session',
    requested: (noun: string, id: string | number) => `Terminate requested for ${noun} ${id}`
  },
  kill: {
    // Kill stops a ClickHouse query or a Redis client: `wordsOf` puts the engine's noun here.
    title: 'Kill Query',
    failed: 'Failed to kill the query',
    requested: (noun: string, id: string | number) => `Kill requested for ${noun} ${id}`
  }
} as const;

/** The toast and confirm words of `action`, with Kill's naming the engine's noun. */
function wordsOf(action: SessionAction, noun: string) {
  const words = WORDS[action];
  return action === 'kill'
    ? { ...words, title: `Kill ${noun}`, failed: `Failed to kill the ${noun.toLowerCase()}` }
    : words;
}

/** The row's name in a toast: a pid, a query ID, or a Redis client id. */
const nameOf = (input: MonitorSignalInput): string | number =>
  'pid' in input ? input.pid : 'clientId' in input ? input.clientId : input.queryId;

/** The profile's name and write protection, from its safe view; `undefined` when it cannot be read. */
async function protectionOf(
  ctx: Ctx,
  connectionId: string
): Promise<{ name: string; writeProtection: boolean } | undefined> {
  try {
    const view = (await ctx.deps.trpc.providerProfiles.get.query({ connectionId })) as {
      name?: string;
      settings?: { writeProtection?: boolean };
    };
    return {
      name: view.name ?? 'this connection',
      writeProtection: view.settings?.writeProtection === true
    };
  } catch {
    return undefined;
  }
}

export function createSessionSignals(ctx: Ctx, collaborators: SessionSignalsCollaborators) {
  const { connectionId, sessions } = collaborators;
  const noun = sessions.noun.toLowerCase();

  const mutation = createMutation<
    MonitorSignalInput & { connectionId: string },
    MonitorSignalResult
  >(ctx, {
    id: 'monitoring.cancelOperation',
    mutate: (vars, { signal }) => ctx.deps.trpc.monitoring.cancelOperation.mutate(vars, { signal }),
    onSuccess: (result, vars) => {
      if (result.outcome === 'requested') {
        ctx.deps.toast.success(wordsOf(vars.action, sessions.noun).requested(noun, nameOf(vars)));
      } else {
        ctx.deps.toast.info(`${sessions.noun} ${nameOf(vars)} had already ended`);
      }
      collaborators.refetch();
    },
    onError: (error: unknown, vars) => {
      toastFailure(ctx.deps.toast, wordsOf(vars.action, sessions.noun).failed, error);
    }
  });

  /** The Live list's row now: what the first click of Cancel or Kill binds. */
  function rowOf(id: string | number): Operation | undefined {
    return collaborators.rowOf(id);
  }

  /**
   * Cancel, Terminate or Kill the row `id`, after the confirms it needs. `row` is the row as the
   * user saw it: Cancel passes the row of its first click, so a pid that a new session took
   * between the two clicks sends the old `backendStart`, and the server answers that the session
   * ended. Terminate reads the row once, before its confirm.
   */
  async function send(
    id: string | number,
    action: SessionAction,
    row: Operation | null = collaborators.rowOf(id) ?? null
  ): Promise<void> {
    const input = row ? sessions.signal(row, action) : null;
    if (!row || !input) {
      ctx.deps.toast.info(`${sessions.noun} ${id} is not in the list any more`);
      return;
    }
    const name = nameOf(input);
    const profile = await protectionOf(ctx, connectionId);
    const protection = profile?.writeProtection
      ? adminProtection({ name: profile.name, writeProtection: { enabled: true } }, row.namespace)
      : { bypass: undefined, confirmProps: {} };
    if (action === 'terminate' || protection.bypass) {
      const confirmed = await ctx.deps.confirm.ask({
        title: wordsOf(action, sessions.noun).title,
        message:
          action === 'terminate'
            ? `Terminate session ${name} on "${row.namespace}"? It ends the session and rolls back its open transaction. Behind a connection pooler, one session can serve several clients.`
            : action === 'kill'
              ? `Kill ${noun} ${name} on "${row.namespace}" anyway?`
              : `Cancel the query of session ${name} on "${row.namespace}" anyway?`,
        confirmLabel:
          action === 'terminate'
            ? 'Terminate Session'
            : action === 'kill'
              ? `Kill ${sessions.noun} Anyway`
              : 'Cancel Query Anyway',
        // The row action is named Cancel too, so "Cancel" on the button would be unclear.
        // Kill keeps the plain Cancel: its row action is named Kill.
        ...(action === 'terminate'
          ? { cancelLabel: 'Keep Session' }
          : action === 'cancel'
            ? { cancelLabel: 'Keep Running' }
            : {}),
        variant: 'danger',
        ...protection.confirmProps
      });
      if (!confirmed) return;
    }
    mutation
      .run({
        connectionId,
        ...input,
        ...(protection.bypass ? { bypassWriteProtection: true as const } : {})
      })
      .catch(() => {});
  }

  return { send, rowOf, isPending: mutation.isPending };
}
