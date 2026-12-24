/**
 * The activity target of ClickHouse work: the saved profile by ID, revision and
 * name, and the database as a locator, as PostgreSQL's is (`postgresqlTarget.ts`). No host, no
 * credential and no local path.
 */
import type { SafeActivityTarget } from '@shared/activity';
import { CLICKHOUSE_PROVIDER_ID } from '@shared/providers/providerTypes';
import type { PostgresqlTargetProfile } from './postgresqlTarget';

export function clickhouseTarget(
  profile: PostgresqlTargetProfile,
  database: string
): SafeActivityTarget {
  return {
    kind: 'saved',
    version: 1,
    profileId: profile.id,
    configRevision: profile.configRevision,
    label: profile.name,
    native: {
      providerId: CLICKHOUSE_PROVIDER_ID,
      locator: { version: 1, providerId: CLICKHOUSE_PROVIDER_ID, kind: 'database', database }
    }
  };
}
