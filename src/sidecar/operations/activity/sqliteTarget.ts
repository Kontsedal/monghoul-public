/**
 * The activity target of SQLite work: the saved profile by ID, revision
 * and name. It has no native locator: a SQLite profile has one main file and no database level,
 * and the row never holds the file's path.
 */
import type { SafeActivityTarget } from '@shared/activity';
import type { PostgresqlTargetProfile } from './postgresqlTarget';

export function sqliteActivityTarget(profile: PostgresqlTargetProfile): SafeActivityTarget {
  return {
    kind: 'saved',
    version: 1,
    profileId: profile.id,
    configRevision: profile.configRevision,
    label: profile.name
  };
}
