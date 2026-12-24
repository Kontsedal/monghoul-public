/**
 * ClickHouse's entry in the runtime's `sqlMonitoring` map.
 *
 * The monitor reads through the profile's `ClickhouseContexts`, outside its queue of four. Kill
 * answers to the profile as PostgreSQL's Cancel does: a read-only profile is refused before
 * any request, a write-protected one needs the confirm, judged on the query's own database,
 * and the monitor's own requests are never killed. The query text is shown and never
 * logged.
 */
import type { ClickhouseKillInput } from '@shared/providers/monitor/monitorWire';
import { TRPCError } from '@trpc/server';
import type { SqlMonitoringFeature } from '../../../monitoring/sqlMonitoringFeature';
import { logger } from '../../../platform/logger';
import type { ClickhouseContexts, ClickhouseTarget } from '../client/clickhouseContexts';
import {
  type ClickhouseKillOutcome,
  ClickhouseMonitor,
  type ClickhouseMonitorDeps
} from './clickhouseMonitor';
import { elsewhereKillText } from './clickhouseMonitorRows';

export interface ClickhouseMonitoringDeps {
  contexts: Pick<ClickhouseContexts, 'lease'>;
  /** The saved profile's target at its current revision. */
  targetOf(connectionId: string): Promise<ClickhouseTarget>;
  /** The profile's name, target and write protection, for Kill. */
  runProfileOf(
    connectionId: string
  ): Promise<{ name: string; target: ClickhouseTarget; writeProtection: boolean }>;
  /** The monitor's request; `sendChecked` when absent (a test passes a fake). */
  send?: ClickhouseMonitorDeps['send'];
}

/** The read-only refusal, before any request. */
export const READ_ONLY_KILL_TEXT =
  'This connection is read-only. Kill needs a connection that may write.';

/** The user may not kill the query (Code 497). */
export const DENIED_KILL_TEXT =
  "The connected user cannot kill this query. It needs the KILL QUERY grant and SELECT on system.processes to kill another user's query.";

/** The user's own `readonly = 1` (Code 497 or 164): the server lets it kill its own queries only. */
export const READONLY_USER_KILL_TEXT =
  'The connected user has readonly = 1 in its ClickHouse profile, so it can kill only its own queries.';

/** A request of the monitor itself: it is never killed. */
export const OWN_QUERY_TEXT = 'This is a request of the Cluster Monitor itself; it is not killed.';

/** The input of the neutral route is PostgreSQL's shape: a ClickHouse profile refuses it. */
const KILL_INPUT_TEXT = 'A ClickHouse query is killed by its query ID.';

function answerOf(
  outcome: ClickhouseKillOutcome,
  connectionName: string
): { outcome: 'requested' | 'ended' } {
  switch (outcome.kind) {
    case 'requested':
    case 'ended':
      return { outcome: outcome.kind };
    case 'own':
      throw new TRPCError({ code: 'FORBIDDEN', message: OWN_QUERY_TEXT });
    case 'denied':
      throw new TRPCError({ code: 'FORBIDDEN', message: DENIED_KILL_TEXT });
    case 'readonly':
      throw new TRPCError({ code: 'FORBIDDEN', message: READONLY_USER_KILL_TEXT });
    case 'elsewhere':
      throw new TRPCError({
        code: 'FORBIDDEN',
        message: elsewhereKillText(outcome.queryHost, outcome.reached)
      });
    case 'protected':
      // The words of `assertNotWriteProtected`, on the query's own database.
      throw new TRPCError({
        code: 'FORBIDDEN',
        message: `Write protection blocked: kill query on "${outcome.database}". Connection "${connectionName}" is write-protected.`
      });
  }
}

export function clickhouseMonitoringFeature(deps: ClickhouseMonitoringDeps): SqlMonitoringFeature {
  const monitor = new ClickhouseMonitor({
    contexts: deps.contexts,
    ...(deps.send ? { send: deps.send } : {})
  });
  return {
    snapshot: async (connectionId, input, signal) =>
      monitor.snapshot(await deps.targetOf(connectionId), input, signal),
    // ClickHouse's cards read no table statistics of one database: the picker has nothing to list.
    databases: async () => [],
    operations: async (connectionId, input, signal) =>
      monitor.operations(await deps.targetOf(connectionId), input, signal),
    // The query log mode is the third mode of the SQL engines; its text is never logged.
    statements: async (connectionId, input, signal) =>
      monitor.queryLog(await deps.targetOf(connectionId), input.sort, signal),
    cancelOperation: async (connectionId, input, signal) => {
      if (!('queryId' in input)) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: KILL_INPUT_TEXT });
      }
      const kill: ClickhouseKillInput = input;
      const profile = await deps.runProfileOf(connectionId);
      if (profile.target.config.accessMode === 'read-only') {
        throw new TRPCError({ code: 'FORBIDDEN', message: READ_ONLY_KILL_TEXT });
      }
      const outcome = await monitor.kill(
        profile.target,
        { queryId: kill.queryId, ...(kill.host ? { host: kill.host } : {}) },
        profile.writeProtection,
        kill.bypassWriteProtection === true,
        signal
      );
      // The query ID and the outcome, never the query text.
      logger.info(
        { connectionId, queryId: kill.queryId, action: 'kill', outcome: outcome.kind },
        'A Cluster Monitor kill'
      );
      return answerOf(outcome, profile.name);
    }
  };
}
