/**
 * The Redis Cluster Monitor's feature: the neutral procedures of `SqlMonitoringFeature` on
 * `RedisMonitor`. The entry (`sqlMonitoringEntry`) checks the provider's feature first, and bounds
 * each call with its 5-second deadline.
 *
 * Kill answers to the profile as ClickHouse's does: a read-only profile is refused before any
 * command, and a write-protected one needs the user's confirm. The log row names the client id,
 * the action and the outcome, never a command's arguments.
 */

import type { RedisKillInput } from '@shared/providers/monitor/monitorWireRedis';
import { TRPCError } from '@trpc/server';
import type { SqlMonitoringFeature } from '../../../monitoring/sqlMonitoringFeature';
import { logger } from '../../../platform/logger';
import type { RedisConnections } from '../client/redisConnections';
import type { RedisTarget } from '../client/redisEndpoint';
import { type RedisKillOutcome, RedisMonitor } from './redisMonitor';

export interface RedisMonitoringDeps {
  connections: Pick<RedisConnections, 'read'>;
  targetOf(connectionId: string): Promise<RedisTarget>;
  runProfileOf(
    connectionId: string
  ): Promise<{ name: string; target: RedisTarget; writeProtection: boolean }>;
}

export const READ_ONLY_KILL_TEXT =
  'This connection is read-only. Kill needs a connection that may write.';

const DENIED_KILL_TEXT =
  'The connected user cannot kill clients. It needs the +client|kill command, and +client|list to find the client.';

export const OWN_CLIENT_TEXT =
  "This is one of Monghoul's own connections, such as the Cluster Monitor's; it is not killed.";

const KILL_INPUT_TEXT = 'A Redis client is killed by its id and its address.';

function answerOf(
  outcome: RedisKillOutcome,
  connectionName: string
): { outcome: 'requested' | 'ended' } {
  switch (outcome.kind) {
    case 'requested':
    case 'ended':
      return { outcome: outcome.kind };
    case 'own':
      throw new TRPCError({ code: 'FORBIDDEN', message: OWN_CLIENT_TEXT });
    case 'denied':
      throw new TRPCError({ code: 'FORBIDDEN', message: DENIED_KILL_TEXT });
    case 'failed':
      throw new TRPCError({
        code: 'INTERNAL_SERVER_ERROR',
        message: `The server did not kill the client: ${outcome.message}`
      });
    case 'protected':
      // Redis write protection is one flag for the whole profile, so the words name the client's
      // database only for the reader.
      throw new TRPCError({
        code: 'FORBIDDEN',
        message: `Write protection blocked: kill client${
          outcome.database === null ? '' : ` on database ${outcome.database}`
        }. Connection "${connectionName}" is write-protected.`
      });
  }
}

export function redisMonitoringFeature(deps: RedisMonitoringDeps): SqlMonitoringFeature {
  const monitor = new RedisMonitor({ connections: deps.connections });
  return {
    snapshot: async (connectionId, _input, signal) =>
      monitor.snapshot(await deps.targetOf(connectionId), signal),
    // Redis's cards read no table statistics: the picker has nothing to list.
    databases: async () => [],
    operations: async (connectionId, input, signal) =>
      monitor.operations(await deps.targetOf(connectionId), input.minDurationSecs, signal),
    // The slow log is the third mode; its arguments are shown, never logged.
    statements: async (connectionId, _input, signal) =>
      monitor.slowLog(await deps.targetOf(connectionId), signal),
    cancelOperation: async (connectionId, input, signal) => {
      if (!('clientId' in input)) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: KILL_INPUT_TEXT });
      }
      const kill: RedisKillInput = input;
      const profile = await deps.runProfileOf(connectionId);
      if (profile.target.config.accessMode === 'read-only') {
        throw new TRPCError({ code: 'FORBIDDEN', message: READ_ONLY_KILL_TEXT });
      }
      const outcome = await monitor.kill(
        profile.target,
        { clientId: kill.clientId, addr: kill.addr },
        profile.writeProtection,
        kill.bypassWriteProtection === true,
        signal
      );
      logger.info(
        { connectionId, clientId: kill.clientId, action: 'kill', outcome: outcome.kind },
        'A Cluster Monitor kill'
      );
      return answerOf(outcome, profile.name);
    }
  };
}
