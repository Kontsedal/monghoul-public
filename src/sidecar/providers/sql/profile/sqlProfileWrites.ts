/**
 * A SQL profile's write rules: how a save seals its secrets and what kind of change it is. `keep`
 * keeps an envelope while its identity stays; `set` with the held value writes nothing.
 */
import type { SecretUpdate } from '@shared/providers/providerTypes';
import type {
  NetworkProfileConfig,
  ProfileConfig,
  SqlNetworkConfig,
  SqlProfileConfig
} from '@shared/providers/sql/sqlProfile';
import { isFileConfig } from '@shared/providers/sqlite/sqliteConfig';
import { authAAD, sshPasswordAAD } from '../../../connections/profileSecretAAD';
import type { SecretsContext } from '../../../platform/secrets/secrets';

/** Only `policy` and `client` raise the revision. */
export type SqlProfileChange = 'display' | 'view' | 'policy' | 'client';

/** The stored columns a save writes, in the codec's shapes. */
export interface SqlRowColumns<Config extends ProfileConfig = SqlProfileConfig> {
  name: string;
  color: string | null;
  config: Config;
  authConfig: Record<string, unknown>;
  sshConfig: Record<string, unknown> | null;
  storeResultDocs: 'on' | 'off' | null;
  writeProtection: { enabled: boolean } | null;
}

/** The text the MongoDB codec shows for a new secret it cannot seal (`assertWritableSecrets`). */
const UNWRITABLE =
  'This credential cannot be saved while the stored secrets are unreadable. Restart with your system keychain available and try again.';

/**
 * Same host, port, user and SSH hop, since a new jump host can reach another server. A TLS edit
 * keeps the password, and the form warns when the edit makes TLS weaker (`TLS_WEAKER_TEXT`).
 */
export function sameDatabaseIdentity(a: ProfileConfig, b: ProfileConfig): boolean {
  if (isFileConfig(a) || isFileConfig(b)) return false;
  return a.host === b.host && a.port === b.port && a.username === b.username && sameSshRoute(a, b);
}

/** The same SSH hop, or none on both sides. */
function sameSshRoute(
  a: SqlNetworkConfig | NetworkProfileConfig,
  b: SqlNetworkConfig | NetworkProfileConfig
): boolean {
  if (!a.ssh || !b.ssh) return !a.ssh && !b.ssh;
  return a.ssh.host === b.ssh.host && a.ssh.port === b.ssh.port;
}

/** The SSH password was typed for this SSH server and user, with the password method. */
export function sameSshIdentity(a: ProfileConfig, b: ProfileConfig): boolean {
  const x = isFileConfig(a) ? undefined : a.ssh;
  const y = isFileConfig(b) ? undefined : b.ssh;
  if (!x || !y) return !x && !y;
  return (
    x.host === y.host &&
    x.port === y.port &&
    x.username === y.username &&
    x.authMethod === y.authMethod
  );
}

/** The stored envelope when it already holds `value`, else a new one. */
function seal(value: string, stored: unknown, aad: string, secrets: SecretsContext): string {
  if (typeof stored === 'string' && stored !== '' && secrets.keepsEnvelope(stored, value, aad)) {
    return stored;
  }
  // `keepsEnvelope` is false for an empty value, so compare it here.
  if (value === '' && typeof stored === 'string' && stored !== '') {
    if (secrets.tryDecrypt(stored, aad) === '') return stored;
  }
  if (!secrets.canWriteSecrets) throw new Error(UNWRITABLE);
  return secrets.encrypt(value, aad);
}

/**
 * The configs a save writes, and the session password to hold (string), forget (`null`) or leave
 * (`undefined`). A persisted password forgets the held one.
 */
export function sealSecrets(
  id: string,
  input: {
    savePassword: boolean;
    config: ProfileConfig;
    secrets: Record<'password' | 'sshPassword', SecretUpdate>;
  },
  previous: Pick<SqlRowColumns<ProfileConfig>, 'config' | 'authConfig' | 'sshConfig'> | undefined,
  secrets: SecretsContext,
  held?: string
): Pick<SqlRowColumns, 'authConfig' | 'sshConfig'> & {
  session: string | null | undefined;
  sessionChanged: boolean;
} {
  const { password, sshPassword } = input.secrets;
  const storedPassword = previous?.authConfig['password'];
  let envelope: string | undefined;
  let session: string | null | undefined;
  if (password.action === 'set' && password.persist) {
    envelope = seal(password.value, storedPassword, authAAD('password', id), secrets);
    session = null;
  } else if (password.action === 'set') {
    session = password.value;
  } else if (password.action === 'clear') {
    session = null;
  } else if (
    previous &&
    input.savePassword &&
    typeof storedPassword === 'string' &&
    storedPassword !== '' &&
    sameDatabaseIdentity(previous.config, input.config)
  ) {
    envelope = storedPassword;
  }
  const authConfig: Record<string, unknown> = { savePassword: input.savePassword };
  if (envelope !== undefined) authConfig['password'] = envelope;

  let sshEnvelope: string | undefined;
  if (!isFileConfig(input.config) && input.config.ssh?.authMethod === 'password') {
    const storedSsh = previous?.sshConfig?.['password'];
    if (sshPassword.action === 'set') {
      sshEnvelope = seal(sshPassword.value, storedSsh, sshPasswordAAD(id), secrets);
    } else if (
      sshPassword.action === 'keep' &&
      previous &&
      typeof storedSsh === 'string' &&
      storedSsh !== '' &&
      sameSshIdentity(previous.config, input.config)
    ) {
      sshEnvelope = storedSsh;
    }
  }
  return {
    authConfig,
    sshConfig: sshEnvelope === undefined ? null : { password: sshEnvelope },
    session,
    sessionChanged:
      (typeof session === 'string' && session !== held) || (session === null && held !== undefined)
  };
}

/** A JSON value with its object keys sorted, so the key order of two writers never counts. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value === null || typeof value !== 'object') return value;
  const object = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.keys(object)
      .filter((key) => object[key] !== undefined)
      .sort()
      .map((key) => [key, canonical(object[key])])
  );
}

/** Equal JSON values, whatever the key order. */
function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(canonical(a ?? null)) === JSON.stringify(canonical(b ?? null));
}

/** Settings by meaning, so the view's values sent back are no change. */
function meaning(columns: SqlRowColumns<ProfileConfig>) {
  return {
    storeResultDocs: columns.storeResultDocs ?? 'on',
    writeProtection: columns.writeProtection?.enabled === true,
    savePassword: columns.authConfig['savePassword'] !== false,
    password: columns.authConfig['password'] ?? null,
    sshPassword: columns.sshConfig?.['password'] ?? null
  };
}

/** A file's path, or a network engine's address, user, TLS, SSH and time limits. */
function clientKeyOf(config: SqlProfileConfig): unknown {
  // A file's access mode is how the host opens it, so a change ends the hosts.
  if (isFileConfig(config)) {
    return {
      path: config.path,
      accessMode: config.accessMode,
      queryTimeoutMs: config.queryTimeoutMs
    };
  }
  return {
    host: config.host,
    port: config.port,
    database: config.database,
    username: config.username,
    tls: config.tls,
    ssh: config.ssh,
    connectTimeoutMs: config.connectTimeoutMs,
    queryTimeoutMs: config.queryTimeoutMs
  };
}

/** Policy, client and view keys, giving `policy`, `client` and `view` changes. */
export interface ProfileKeys<Config extends ProfileConfig> {
  policy(config: Config): unknown;
  client(config: Config): unknown;
  view(config: Config): unknown;
}

/** View settings by meaning; a change keeps the revision, so an open result stays editable. */
export const viewKeyOf = (config: object) => ({
  // ClickHouse's config never holds the key, so its edits read as staged.
  stageEdits: (config as { stageEdits?: boolean }).stageEdits !== false
});

/** A SQL engine's keys: the result cap, the access mode and run on open; the client key. */
export const SQL_PROFILE_KEYS: ProfileKeys<SqlProfileConfig> = {
  // Run on open, by meaning: absent and true are both on.
  policy: (config) => ({
    resultCap: config.resultCap,
    accessMode: config.accessMode,
    autoRunOnOpen: config.autoRunOnOpen !== false
  }),
  client: clientKeyOf,
  view: viewKeyOf
};

/** Empty for an identical save. A non-SQL engine passes its own `keys`. */
export function changesOf<Config extends ProfileConfig>(
  previous: SqlRowColumns<Config>,
  next: SqlRowColumns<Config>,
  sessionChanged = false,
  // A default for a generic: only a SQL engine omits `keys`, so `Config` is a SQL config then.
  keys: ProfileKeys<Config> = SQL_PROFILE_KEYS as unknown as ProfileKeys<Config>
): Set<SqlProfileChange> {
  const changes = new Set<SqlProfileChange>();
  if (previous.name !== next.name || previous.color !== next.color) {
    changes.add('display');
  }
  const a = previous.config;
  const b = next.config;
  if (!same(keys.view(a), keys.view(b))) changes.add('view');
  const was = meaning(previous);
  const is = meaning(next);
  if (
    !same(keys.policy(a), keys.policy(b)) ||
    was.storeResultDocs !== is.storeResultDocs ||
    was.writeProtection !== is.writeProtection
  ) {
    changes.add('policy');
  }
  if (
    !same(keys.client(a), keys.client(b)) ||
    was.savePassword !== is.savePassword ||
    was.password !== is.password ||
    was.sshPassword !== is.sshPassword ||
    sessionChanged
  ) {
    changes.add('client');
  }
  return changes;
}
