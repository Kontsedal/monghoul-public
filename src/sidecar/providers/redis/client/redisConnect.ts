/**
 * Connect for a Redis profile's root, as `sqlConnect.ts` is for a SQL root. A `PING` on the
 * generation's browse connection opens the generation, its tunnel and the browse connection, so the
 * root's status shows it connected; the idle end then closes it as it closes one a listing opened.
 * A profile that saves no password throws `PASSWORD_REQUIRED` from its target, as a SQL profile's
 * does, for the client's prompt. A failure says what Test Connection says (`redisConnectError`),
 * with the server's error as its cause.
 */
import type { ProviderProfilesService } from '../../profile/providerProfilesService';
import type { RedisConnections } from './redisConnections';
import { RedisServerError } from './redisErrors';
import { redisConnectError } from './redisTest';

export type RedisConnect = (connectionId: string, signal: AbortSignal) => Promise<void>;

export function createRedisConnect(parts: {
  profileService: Pick<ProviderProfilesService, 'redisTarget'>;
  redisConnections: Pick<RedisConnections, 'read'>;
}): RedisConnect {
  return async (connectionId, signal) => {
    const target = await parts.profileService.redisTarget(connectionId);
    try {
      await parts.redisConnections.read(
        target,
        { database: target.config.database, commands: [['PING']] },
        signal
      );
    } catch (error) {
      if (signal.aborted) throw error;
      throw new Error(redisConnectError(error, target).message, { cause: error });
    }
  };
}

/**
 * A login the server refused: WRONGPASS (a wrong password or user) or NOAUTH (no password where
 * one is needed). The route then forgets a typed password, so the next Connect asks again.
 */
export function isRedisAuthenticationFailure(error: unknown): boolean {
  // Connect words the error and keeps the server's as its cause.
  const server =
    error instanceof Error && !(error instanceof RedisServerError) ? error.cause : error;
  return (
    server instanceof RedisServerError &&
    (server.prefix === 'WRONGPASS' || server.prefix === 'NOAUTH')
  );
}
