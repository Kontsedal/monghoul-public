/**
 * A PostgreSQL profile as `providerProfiles.get` answers it. It holds the safe configuration, the
 * common settings and each secret's presence, never a secret value.
 */
import type { SecretPresence, SecretUpdate } from '../providerTypes';
import type { PostgresqlConfig } from './postgresqlConfig';

/** The secrets of a PostgreSQL profile: the database password and the SSH password. */
export type PostgresqlSecretField = 'password' | 'sshPassword';

/** The settings every provider's profile has, as a PostgreSQL profile reads them. */
export interface PostgresqlProfileSettings {
  /** Whether the profile's query results reach disk. `connections.store_result_docs`; NULL is `on`. */
  storeResultDocs: 'on' | 'off';
  /** Whether an MCP query needs the user's approval. `connections.write_protection.enabled`. */
  writeProtection: boolean;
}

export interface PostgresqlProfileView {
  id: string;
  providerId: 'postgresql';
  availability: 'available';
  configRevision: number;
  name: string;
  color: string | null;
  config: PostgresqlConfig;
  settings: PostgresqlProfileSettings;
  secrets: Record<PostgresqlSecretField, SecretPresence>;
  /** The profile keeps its database password on disk: `auth_config.savePassword` is not false. */
  passwordSaved: boolean;
  /**
   * The profile's Save password choice itself: `passwordSaved` is true only
   * when a password is also stored, so a profile with no password would seed the box off.
   * Absent in a view built before the field existed.
   */
  savePassword?: boolean;
  /** A database password is stored, or held for this run. */
  hasPassword: boolean;
  /**
   * The profile cannot connect until the user types the database password: the profile does not
   * save it and none is held, or the stored one cannot be read in this secret state.
   */
  credentialsRequired: boolean;
}

/**
 * A PostgreSQL profile as `providerProfiles.create` and `update` take it. The
 * config has no SSH host key: a key is recorded only when the user trusts it (`trustedHostKey`).
 * Each secret is an intent: `keep` the stored one, `set` a new one (an empty value is an empty
 * password), or `clear` it. The database password's `persist` equals
 * `savePassword`; the SSH password always persists.
 */
export interface PostgresqlProfileInput {
  providerId: 'postgresql';
  name: string;
  color: string | null;
  storeResultDocs: 'on' | 'off' | null;
  writeProtection: { enabled: boolean } | null;
  savePassword: boolean;
  config: PostgresqlConfig;
  secrets: Record<PostgresqlSecretField, SecretUpdate>;
}
