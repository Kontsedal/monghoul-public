/**
 * PostgreSQL's entry in the runtime's `sqlMonitoring` map.
 *
 * The monitor samples on the metadata clients of `PostgresqlContexts`. It keeps its version probe
 * and slow sections until the profile's generation closes (a disconnect, a delete, an edit of the
 * client). It lives in the adapters' folder: only `providerRuntime.ts` and `providerProfiles.ts`
 * import this folder from outside (`acquisitionAudit.unit.test.ts`).
 */
import type { PostgresqlSignalInput } from '@shared/providers/monitor/monitorWire';
import { TRPCError } from '@trpc/server';
import type { SqlMonitoringFeature } from '../../../monitoring/sqlMonitoringFeature';
import { logger } from '../../../platform/logger';
import type { PostgresqlContexts, PostgresqlTarget } from '../client/postgresqlContexts';
import { PostgresqlMonitor } from './postgresqlMonitor';
import type { SessionSignalOutcome } from './postgresqlMonitorSignal';

export interface PostgresqlMonitoringDeps {
  contexts: Pick<PostgresqlContexts, 'withMetadataClient' | 'onGenerationClose'>;
  /** The saved profile's target at its current revision. */
  targetOf(connectionId: string): Promise<PostgresqlTarget>;
  /** The profile's name, target and write protection, for Cancel and Terminate. */
  runProfileOf(
    connectionId: string
  ): Promise<{ name: string; target: PostgresqlTarget; writeProtection: boolean }>;
}

/** The read-only refusal, before any statement. */
export const READ_ONLY_SIGNAL_TEXT =
  'This connection is read-only. Cancel and Terminate need a connection that may write.';

/** The role may not signal the session. */
export function deniedSignalText(pid: number): string {
  return `The connected role cannot signal session ${pid}. It needs pg_signal_backend or must own the session, and only a superuser can signal a superuser's session.`;
}

/** The input of the neutral route is ClickHouse's shape: a PostgreSQL profile refuses it. */
const SIGNAL_INPUT_TEXT = 'A PostgreSQL session is cancelled by its pid and its start.';

/** A session of the monitor itself: it never signals one. */
export const OWN_SESSION_TEXT =
  'This is a session of the Cluster Monitor itself; it is not signalled.';

const VERB = { cancel: 'cancel query', terminate: 'terminate session' } as const;

/** A refused outcome as the error the renderer shows; the other two as the answer. */
function answerOf(
  outcome: SessionSignalOutcome,
  input: PostgresqlSignalInput,
  connectionName: string
): { outcome: 'requested' | 'ended' } {
  switch (outcome.kind) {
    case 'requested':
    case 'ended':
      return { outcome: outcome.kind };
    case 'own':
      throw new TRPCError({ code: 'FORBIDDEN', message: OWN_SESSION_TEXT });
    case 'denied':
      throw new TRPCError({ code: 'FORBIDDEN', message: deniedSignalText(input.pid) });
    case 'protected':
      // The words of `assertNotWriteProtected`, on the session's own database.
      throw new TRPCError({
        code: 'FORBIDDEN',
        message: `Write protection blocked: ${VERB[input.action]} on "${outcome.database}". Connection "${connectionName}" is write-protected.`
      });
  }
}

export function postgresqlMonitoringFeature(deps: PostgresqlMonitoringDeps): SqlMonitoringFeature {
  const monitor = new PostgresqlMonitor({ contexts: deps.contexts });
  deps.contexts.onGenerationClose((connectionId) => monitor.forget(connectionId));
  return {
    snapshot: async (connectionId, input, signal) =>
      monitor.snapshot(await deps.targetOf(connectionId), input, signal),
    databases: async (connectionId, signal) =>
      monitor.databases(await deps.targetOf(connectionId), signal),
    operations: async (connectionId, input, signal) =>
      monitor.operations(await deps.targetOf(connectionId), input, signal),
    // The text is shown, never logged: nothing here logs the list.
    statements: async (connectionId, input, signal) =>
      monitor.statements(await deps.targetOf(connectionId), input, signal),
    cancelOperation: async (connectionId, input, signal) => {
      // ClickHouse's Kill names a query; a PostgreSQL session is a pid and its start.
      if (!('pid' in input)) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: SIGNAL_INPUT_TEXT });
      }
      const profile = await deps.runProfileOf(connectionId);
      if (profile.target.config.accessMode === 'read-only') {
        throw new TRPCError({ code: 'FORBIDDEN', message: READ_ONLY_SIGNAL_TEXT });
      }
      const outcome = await monitor.sessionSignal(
        profile.target,
        { pid: input.pid, backendStart: input.backendStart, action: input.action },
        profile.writeProtection,
        input.bypassWriteProtection === true,
        signal
      );
      // The pid and the outcome, never the query text.
      logger.info(
        { connectionId, pid: input.pid, action: input.action, outcome: outcome.kind },
        'A Cluster Monitor signal'
      );
      return answerOf(outcome, input, profile.name);
    }
  };
}
