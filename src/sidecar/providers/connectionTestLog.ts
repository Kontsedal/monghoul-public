/**
 * The log row of Test Connection. Each engine's test writes one `connection.test` row through the
 * attempt recorder, with the stages its test function brackets.
 *
 * - An unsaved test has no connection and the `unsaved-test` target: the engine and the name the
 *   user typed. A saved test names its profile. Neither keeps a host, a port, a user or a path.
 * - The secret list (`connectionSecrets.ts`) holds what a driver's message can echo. The recorder
 *   hides each value.
 * - The row's operation ID is `test:` and the route's operation ID, so the Cancel the modal sends
 *   for that ID and the row name the same test.
 */
import {
  CLICKHOUSE_PROVIDER_ID,
  POSTGRESQL_PROVIDER_ID,
  REDIS_PROVIDER_ID
} from '@shared/providers/providerTypes';
import type { NetworkProfileConfig } from '@shared/providers/sql/sqlProfile';
import type { AttemptBegin, AttemptSecret, AttemptSteps } from '../operations/connectionAttempts';
import type { SSHTunnel } from '../platform/sshTunnelService';
import type { ClickhouseTarget } from './clickhouse/client/clickhouseContexts';
import { type ClickhouseTestResponse, testClickhouse } from './clickhouse/client/clickhouseTest';
import type { PostgresqlTarget } from './postgresql/client/postgresqlContexts';
import { type PostgresqlTestResponse, testPostgresql } from './postgresql/client/postgresqlTest';
import type { RedisTarget } from './redis/client/redisEndpoint';
import { type RedisTestResponse, testRedis } from './redis/client/redisTest';
import type { SqlTarget } from './sql/profile/sqlTarget';

type Secret = AttemptSecret;

/** The begin of a test's row: the user's test from the connection form, with no parent. */
export function testAttemptOf(input: {
  operationId: string;
  providerId: string;
  name: string;
  savedId: string | null;
  secrets: readonly Secret[];
}): AttemptBegin {
  return {
    operationId: `test:${input.operationId}`,
    providerId: input.providerId,
    action: 'test',
    connectionId: input.savedId,
    target:
      input.savedId === null
        ? { kind: 'unsaved-test', version: 1, providerId: input.providerId, label: input.name }
        : { kind: 'saved', version: 1, profileId: input.savedId, label: input.name },
    origin: 'user',
    source: 'connection-form',
    parentOperationId: null,
    secrets: input.secrets
  };
}

/** Runs the test of a PostgreSQL, ClickHouse or Redis target, with the row's steps. */
export function runNetworkTest(
  providerId: string,
  target: SqlTarget<NetworkProfileConfig>,
  tunnels: SSHTunnel,
  signal: AbortSignal,
  steps: AttemptSteps
): Promise<PostgresqlTestResponse | ClickhouseTestResponse | RedisTestResponse> {
  // The route built `target` from the same request whose `providerId` it passes, so the target is
  // that engine's; `providerProfilesRoutes.integration.test.ts` tests a connection of each engine.
  if (providerId === POSTGRESQL_PROVIDER_ID) {
    return testPostgresql(target as unknown as PostgresqlTarget, tunnels, signal, steps);
  }
  if (providerId === REDIS_PROVIDER_ID) {
    return testRedis(target as unknown as RedisTarget, tunnels, signal, steps);
  }
  if (providerId === CLICKHOUSE_PROVIDER_ID) {
    return testClickhouse(target as unknown as ClickhouseTarget, tunnels, signal, steps);
  }
  throw new Error(`No connection test for ${providerId}.`);
}
