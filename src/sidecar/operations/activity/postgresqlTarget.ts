/**
 * The activity target of PostgreSQL work: the saved profile by ID,
 * revision and name, and the database, or the schema when the work names one, as a locator. No
 * host, no credential and no local path.
 */
import type { SafeActivityTarget } from '@shared/activity';
import { POSTGRESQL_PROVIDER_ID } from '@shared/providers/providerTypes';

export interface PostgresqlTargetProfile {
  id: string;
  name: string;
  configRevision: number;
}

export function postgresqlTarget(
  profile: PostgresqlTargetProfile,
  database: string,
  schema: string | null
): SafeActivityTarget {
  return {
    kind: 'saved',
    version: 1,
    profileId: profile.id,
    configRevision: profile.configRevision,
    label: profile.name,
    native: {
      providerId: POSTGRESQL_PROVIDER_ID,
      locator:
        schema === null
          ? { version: 1, providerId: POSTGRESQL_PROVIDER_ID, kind: 'database', database }
          : { version: 1, providerId: POSTGRESQL_PROVIDER_ID, kind: 'schema', database, schema }
    }
  };
}
