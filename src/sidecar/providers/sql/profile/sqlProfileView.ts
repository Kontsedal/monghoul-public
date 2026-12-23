/**
 * The safe view of a SQL or Redis profile.
 */
import type { RedisProfileView } from '@shared/providers/redis/redisProfile';
import type { SqlProfileView } from '@shared/providers/sql/sqlProfile';
import { isFileConfig } from '@shared/providers/sqlite/sqliteConfig';
import { databasePasswordState } from '../../postgresql/contract/postgresqlSessionSecrets';
import type { SqlProfileForView } from '../../profile/providerProfilesModel';

/**
 * A SQL or Redis profile's safe view: the config, the settings and each secret's presence, with `session` for a value held
 * for this run.
 */
export function sqlView(read: SqlProfileForView): SqlProfileView | RedisProfileView {
  const { identity, config, settings, presence, savePassword } = read;
  // A value typed for this run, at this revision, stands in for no readable stored one.
  const state = databasePasswordState(
    identity.id,
    identity.configRevision,
    presence.password,
    savePassword
  );
  const { password, hasPassword } = state;
  // A SQLite file has no password, so it never asks for one.
  const credentialsRequired = isFileConfig(config) ? false : state.credentialsRequired;
  return {
    ...identity,
    providerId: read.providerId,
    availability: 'available',
    config,
    settings,
    secrets: { password, sshPassword: presence.sshPassword },
    passwordSaved: savePassword && presence.password === 'stored',
    savePassword,
    hasPassword,
    credentialsRequired
  } as SqlProfileView | RedisProfileView;
}
