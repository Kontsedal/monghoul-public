/**
 * Connect for a SQL profile's root, as a MongoDB connection has Connect and Disconnect in its
 * menu. It opens what the engine's first
 * read opens, then gives it back, so the generation is online and the root shows connected: a
 * PostgreSQL metadata client on the profile's database, ClickHouse's first request with its probe,
 * or a SQLite host process with the file open. The generation's own status event tells the tree.
 *
 * A missing typed password is the target's `PasswordRequiredError`, and an untrusted SSH host key
 * is the tunnel's error; the router's middleware words both for the client's prompts. A SQL root
 * goes offline again after its engine's idle time with no request, as after a listing (60 s).
 */
import { SQLITE_PROVIDER_ID } from '@shared/providers/providerTypes';
import type { SqlProfileProviderId } from '@shared/providers/sql/sqlProfile';
import type { ClickhouseContexts } from '../../clickhouse/client/clickhouseContexts';
import { CLICKHOUSE_CODES, ClickhouseServerError } from '../../clickhouse/client/clickhouseErrors';
import type { PostgresqlContexts } from '../../postgresql/client/postgresqlContexts';
import type { ProviderProfilesService } from '../../profile/providerProfilesService';
import type { SqliteContexts } from '../../sqlite/host/sqliteContexts';

/** Opens and gives back one client of a SQL profile; it throws what the first read would throw. */
export type SqlConnect = (
  providerId: SqlProfileProviderId,
  connectionId: string,
  signal: AbortSignal
) => Promise<void>;

export function createSqlConnect(parts: {
  profileService: Pick<
    ProviderProfilesService,
    'postgresqlTarget' | 'clickhouseTarget' | 'sqliteTarget'
  >;
  postgresqlContexts: Pick<PostgresqlContexts, 'withMetadataClient'>;
  clickhouseContexts: Pick<ClickhouseContexts, 'lease'>;
  sqliteContexts: Pick<SqliteContexts, 'lease'>;
}): SqlConnect {
  return async (providerId, connectionId, signal) => {
    if (providerId === SQLITE_PROVIDER_ID) {
      const lease = await parts.sqliteContexts.lease(
        await parts.profileService.sqliteTarget(connectionId),
        signal
      );
      lease.release();
      return;
    }
    if (providerId === 'clickhouse') {
      const lease = await parts.clickhouseContexts.lease(
        await parts.profileService.clickhouseTarget(connectionId),
        signal
      );
      lease.release();
      return;
    }
    const target = await parts.profileService.postgresqlTarget(connectionId);
    await parts.postgresqlContexts.withMetadataClient(
      target,
      target.config.database,
      signal,
      async () => undefined
    );
  };
}

/** PostgreSQL's `invalid_password`: the server checked the password and refused it. */
const INVALID_PASSWORD = '28P01';

/**
 * Whether the server refused the password: PostgreSQL's `28P01`, or ClickHouse's code 516. A typed
 * password the server refused is forgotten, so the next try asks again (the MongoDB rule).
 * Another class 28 code, such as `28000` for a `pg_hba.conf` line that rejects the host,
 * never checked the password: the password stays and the server's error shows.
 */
export function isSqlPasswordRefusal(error: unknown): boolean {
  if (error instanceof ClickhouseServerError)
    return error.code === CLICKHOUSE_CODES.AUTHENTICATION_FAILED;
  return (error as { code?: unknown } | null)?.code === INVALID_PASSWORD;
}
