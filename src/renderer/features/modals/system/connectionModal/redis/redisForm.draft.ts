/**
 * The Redis connection form's values and pure rules: seed, check, apply a pasted URL, and build the
 * profile input a Test or Save sends. The checks match `redisConfigSchema`, so a passing draft
 * saves. The draft keeps every TLS field in every mode, and `tlsOf` writes only what the mode uses.
 * The database is 0 to 65,535, kept as text so a bad value stays visible. The password is a secret
 * intent: Clear removes, a typed value sets, empty keeps. Seconds become milliseconds once, in
 * `redisConfigOf`.
 */
import type { SecretUpdate } from '@shared/providers/providerTypes';
import type {
  RedisConfig,
  RedisKeySeparator,
  RedisTlsMode
} from '@shared/providers/redis/redisConfig';
import {
  RD_CONNECT_TIMEOUT_MS,
  RD_DATABASE,
  RD_PORT,
  RD_QUERY_TIMEOUT_MS,
  RD_SCAN_COUNT
} from '@shared/providers/redis/redisLimits';
import type {
  RedisProfileInput,
  RedisProfileView,
  RedisSecretField
} from '@shared/providers/redis/redisProfile';
import type { RedisUrlFields } from '@shared/providers/redis/redisUrl';

const DEFAULT_SSH_PORT = 22;
const NUL = '\u0000';

export interface RedisDraft {
  name: string;
  color: string;
  host: string;
  port: string;
  /** The database index, as text. */
  database: string;
  /** Empty for the server's `default` user. */
  username: string;
  /** The typed password. An empty box keeps the stored one, unless `passwordSet` is true. */
  password: string;
  /** A pasted URL gave a password, an empty one included. Typing resets it. */
  passwordSet: boolean;
  savePassword: boolean;
  tlsMode: RedisTlsMode;
  caPath: string;
  clientCertPath: string;
  clientKeyPath: string;
  skipHostCheck: boolean;
  sshEnabled: boolean;
  sshHost: string;
  sshPort: string;
  sshUsername: string;
  sshAuthMethod: 'password' | 'privateKey';
  sshPassword: string;
  sshPrivateKeyPath: string;
  connectTimeoutSeconds: string;
  queryTimeoutSeconds: string;
  accessMode: 'read-only' | 'read-write';
  keySeparator: RedisKeySeparator;
  scanCount: string;
  databaseFilter: 'with-keys' | 'all';
  storeResultDocs: 'on' | 'off';
  writeProtection: boolean;
  /** Stage the value's edits in a draft that Apply writes; on by default. */
  stageEdits: boolean;
}

/** The fields that can hold an error, and the tab each one is on. */
export const REDIS_FIELD_TABS = {
  host: 'general',
  port: 'general',
  database: 'general',
  username: 'general',
  caPath: 'security',
  clientCertPath: 'security',
  clientKeyPath: 'security',
  sshHost: 'security',
  sshPort: 'security',
  sshUsername: 'security',
  sshPrivateKeyPath: 'security',
  connectTimeoutSeconds: 'advanced',
  queryTimeoutSeconds: 'advanced',
  scanCount: 'advanced'
} as const;

export type RedisFormTab = 'general' | 'security' | 'advanced';
export type RedisFieldError = keyof typeof REDIS_FIELD_TABS;
/** The field errors; `name` is the header's Connection Name, which is on no tab. */
export type RedisFormErrors = Partial<Record<RedisFieldError | 'name', string>>;

/** The error of a URL typed into Host: the schema refuses it, the form says why. */
export const HOST_URL_ERROR = 'Host takes a name or an address. To use a URL, choose Paste URL.';

/** The line under TLS off while the draft keeps a file or the switch. */
export const TLS_KEPT_TEXT =
  'The CA file and the client certificate stay in this form. They are not saved while TLS is off.';

/** The line under the system CAs while the draft keeps a CA file. */
export const CA_KEPT_TEXT =
  'The CA file stays in this form. It is not saved with the system CAs; the client certificate is.';

/** The note under TLS off for a host that is not this computer. */
export const PLAIN_TEXT_WARNING = 'The password and the data are not encrypted.';
/** With SSH on, the tunnel encrypts the way to the SSH server only. */
export const PLAIN_TEXT_WARNING_SSH =
  'Between the SSH server and Redis, the password and the data are not encrypted.';

const seconds = (ms: number): string => String(ms / 1000);

/** The values a new form starts with, or an edited profile's. `carry` keeps the name and color. */
export function seedRedisDraft(
  view: RedisProfileView | undefined,
  carry?: { name: string; color: string }
): RedisDraft {
  if (view) {
    const { config, settings } = view;
    return {
      name: view.name,
      color: view.color ?? '',
      host: config.host,
      port: String(config.port),
      database: String(config.database),
      username: config.username,
      password: '',
      passwordSet: false,
      // The choice itself: a profile with no password keeps Save password on.
      savePassword: view.savePassword ?? view.passwordSaved,
      tlsMode: config.tls.mode,
      caPath: config.tls.caPath ?? '',
      clientCertPath: config.tls.clientCertPath ?? '',
      clientKeyPath: config.tls.clientKeyPath ?? '',
      skipHostCheck: config.tls.skipHostCheck === true,
      sshEnabled: config.ssh !== undefined,
      sshHost: config.ssh?.host ?? '',
      sshPort: String(config.ssh?.port ?? DEFAULT_SSH_PORT),
      sshUsername: config.ssh?.username ?? '',
      sshAuthMethod: config.ssh?.authMethod ?? 'password',
      sshPassword: '',
      sshPrivateKeyPath: config.ssh?.privateKeyPath ?? '',
      connectTimeoutSeconds: seconds(config.connectTimeoutMs),
      queryTimeoutSeconds: seconds(config.queryTimeoutMs),
      accessMode: config.accessMode,
      keySeparator: config.keySeparator,
      scanCount: String(config.scanCount),
      databaseFilter: config.databaseFilter,
      storeResultDocs: settings.storeResultDocs,
      writeProtection: settings.writeProtection,
      stageEdits: config.stageEdits !== false
    };
  }
  return {
    name: carry?.name ?? '',
    color: carry?.color ?? '',
    host: 'localhost',
    port: String(RD_PORT.default),
    database: String(RD_DATABASE.default),
    username: '',
    password: '',
    passwordSet: false,
    savePassword: true,
    // Off for every host: a private-network Redis is usually plain.
    tlsMode: 'disable',
    caPath: '',
    clientCertPath: '',
    clientKeyPath: '',
    skipHostCheck: false,
    sshEnabled: false,
    sshHost: '',
    sshPort: String(DEFAULT_SSH_PORT),
    sshUsername: '',
    sshAuthMethod: 'password',
    sshPassword: '',
    sshPrivateKeyPath: '',
    connectTimeoutSeconds: seconds(RD_CONNECT_TIMEOUT_MS.default),
    queryTimeoutSeconds: seconds(RD_QUERY_TIMEOUT_MS.default),
    accessMode: 'read-write',
    keySeparator: ':',
    scanCount: String(RD_SCAN_COUNT.default),
    databaseFilter: 'with-keys',
    storeResultDocs: 'on',
    writeProtection: false,
    stageEdits: true
  };
}

/** The draft after a user edit: a typed password ends a pasted one. */
export function editRedisDraft(draft: RedisDraft, patch: Partial<RedisDraft>): RedisDraft {
  const next = { ...draft, ...patch };
  if (patch.password !== undefined) next.passwordSet = false;
  return next;
}

/** The line that says which kept TLS value the mode does not save, or null. */
export function keptTlsText(draft: RedisDraft): string | null {
  if (!keepsUnusedTls(draft)) return null;
  return draft.tlsMode === 'disable' ? TLS_KEPT_TEXT : CA_KEPT_TEXT;
}

/** Whether a TLS mode keeps a file or the switch that it does not save. */
export function keepsUnusedTls(draft: RedisDraft): boolean {
  if (draft.tlsMode === 'disable') {
    return (
      draft.caPath.trim() !== '' ||
      draft.clientCertPath.trim() !== '' ||
      draft.clientKeyPath.trim() !== '' ||
      draft.skipHostCheck
    );
  }
  return draft.tlsMode === 'verify-system' && draft.caPath.trim() !== '';
}

/** Whether a host is this computer: TLS off there sends nothing over a network. */
export function isLoopbackHost(host: string): boolean {
  const name = host.trim().toLowerCase();
  return name === 'localhost' || name === '::1' || /^127\.\d+\.\d+\.\d+$/.test(name);
}

/**
 * The draft after Paste URL's Apply: each field the URL names replaces the form's value;
 * the others keep theirs. `rediss://` keeps a TLS mode the form already has, else the system CAs;
 * `redis://` turns TLS off and keeps the files, and the note says so. A pasted password replaces
 * the stored one.
 */
export function applyRedisUrl(
  draft: RedisDraft,
  fields: RedisUrlFields
): { draft: RedisDraft; notes: string[] } {
  const next: RedisDraft = { ...draft, host: fields.host };
  const notes: string[] = [];
  if (fields.port !== undefined) next.port = String(fields.port);
  if (fields.database !== undefined) next.database = String(fields.database);
  if (fields.username !== undefined) next.username = fields.username;
  if (fields.password !== undefined) {
    next.password = fields.password;
    next.passwordSet = true;
  }
  if (fields.tlsMode === 'disable') {
    next.tlsMode = 'disable';
    if (keepsUnusedTls(next)) {
      notes.push('TLS is off. The files you chose are kept in the form and are not saved.');
    }
  } else if (draft.tlsMode === 'disable') {
    next.tlsMode = 'verify-system';
  }
  return { draft: next, notes };
}

function wholeNumberIn(text: string, min: number, max: number): number | undefined {
  if (!/^\d+$/.test(text.trim())) return undefined;
  const value = Number(text.trim());
  return value >= min && value <= max ? value : undefined;
}

/** Seconds to the millisecond, `1` or `1.5`, in the range of milliseconds `limit`. */
function secondsIn(text: string, limit: { min: number; max: number }): number | undefined {
  if (!/^\d+(\.\d{1,3})?$/.test(text.trim())) return undefined;
  const ms = Math.round(Number(text.trim()) * 1000);
  return ms >= limit.min && ms <= limit.max ? ms : undefined;
}

function requiredError(value: string, label: string): string | undefined {
  if (value === '') return `${label} is required.`;
  if (value.includes(NUL)) return `${label} must not contain a NUL character.`;
  return undefined;
}

function pathError(value: string, label: string): string | undefined {
  return value.includes(NUL) ? `${label} must not contain a NUL character.` : undefined;
}

/** The field errors of a draft, before any network access. Empty when it can go. */
export function validateRedisDraft(draft: RedisDraft): RedisFormErrors {
  const errors: RedisFormErrors = {};
  const set = (field: RedisFieldError, message: string | undefined) => {
    if (message) errors[field] = message;
  };
  if (draft.name.includes(NUL)) errors.name = 'Connection name must not contain a NUL character.';
  const host = draft.host.trim();
  // A URL in Host would save its password in plain text.
  set(
    'host',
    requiredError(host, 'Host') ?? (/:\/\/|[@/\s]/.test(host) ? HOST_URL_ERROR : undefined)
  );
  if (wholeNumberIn(draft.port, RD_PORT.min, RD_PORT.max) === undefined) {
    errors.port = `Port must be a whole number from ${RD_PORT.min} to ${RD_PORT.max}.`;
  }
  if (wholeNumberIn(draft.database, RD_DATABASE.min, RD_DATABASE.max) === undefined) {
    errors.database = `Database must be a whole number from ${RD_DATABASE.min} to ${RD_DATABASE.max}.`;
  }
  if (/\s/.test(draft.username) || draft.username.includes(NUL)) {
    errors.username = 'Username must not contain a blank or a NUL character.';
  }
  if (draft.tlsMode !== 'disable') {
    if (draft.tlsMode === 'verify-ca') {
      set('caPath', requiredError(draft.caPath.trim(), 'The CA file'));
    }
    const cert = draft.clientCertPath.trim();
    const key = draft.clientKeyPath.trim();
    set('clientCertPath', pathError(cert, 'The client certificate path'));
    set('clientKeyPath', pathError(key, 'The client key path'));
    if (cert !== '' && key === '' && !errors.clientCertPath) {
      errors.clientKeyPath = 'Choose the client key that goes with the certificate.';
    } else if (key !== '' && cert === '' && !errors.clientKeyPath) {
      errors.clientCertPath = 'Choose the client certificate that goes with the key.';
    }
  }
  if (draft.sshEnabled) {
    set('sshHost', requiredError(draft.sshHost.trim(), 'SSH host'));
    if (wholeNumberIn(draft.sshPort, RD_PORT.min, RD_PORT.max) === undefined) {
      errors.sshPort = `SSH port must be a whole number from ${RD_PORT.min} to ${RD_PORT.max}.`;
    }
    set('sshUsername', requiredError(draft.sshUsername, 'SSH username'));
    if (draft.sshAuthMethod === 'privateKey') {
      set('sshPrivateKeyPath', requiredError(draft.sshPrivateKeyPath.trim(), 'Private key file'));
    }
  }
  const range = (
    field: RedisFieldError,
    text: string,
    limit: { min: number; max: number },
    label: string
  ) => {
    if (secondsIn(text, limit) === undefined) {
      errors[field] = `${label} must be a number of seconds from ${limit.min / 1000} to ${
        limit.max / 1000
      }.`;
    }
  };
  range(
    'connectTimeoutSeconds',
    draft.connectTimeoutSeconds,
    RD_CONNECT_TIMEOUT_MS,
    'Connect timeout'
  );
  range(
    'queryTimeoutSeconds',
    draft.queryTimeoutSeconds,
    RD_QUERY_TIMEOUT_MS,
    'Command time limit'
  );
  if (wholeNumberIn(draft.scanCount, RD_SCAN_COUNT.min, RD_SCAN_COUNT.max) === undefined) {
    errors.scanCount = `Scan batch must be a whole number from ${RD_SCAN_COUNT.min} to ${RD_SCAN_COUNT.max}.`;
  }
  return errors;
}

/** The errors of the fields the draft still shows: a mode change drops the others. */
export function shownErrors(draft: RedisDraft, errors: RedisFormErrors): RedisFormErrors {
  const next = { ...errors };
  if (draft.tlsMode !== 'verify-ca') delete next.caPath;
  if (draft.tlsMode === 'disable') {
    delete next.clientCertPath;
    delete next.clientKeyPath;
  }
  if (!draft.sshEnabled) {
    delete next.sshHost;
    delete next.sshPort;
    delete next.sshUsername;
  }
  if (!draft.sshEnabled || draft.sshAuthMethod !== 'privateKey') delete next.sshPrivateKeyPath;
  return next;
}

/** The first tab that holds an error, so a failed check shows it. */
export function tabOfRedisErrors(errors: RedisFormErrors): RedisFormTab | undefined {
  const fields = Object.keys(errors).filter((key) => key !== 'name') as RedisFieldError[];
  for (const tab of ['general', 'security', 'advanced'] as const) {
    if (fields.some((field) => REDIS_FIELD_TABS[field] === tab)) return tab;
  }
  return undefined;
}

/** The TLS of a valid draft: only what the mode uses. */
export function tlsOf(draft: RedisDraft): RedisConfig['tls'] {
  if (draft.tlsMode === 'disable') return { mode: 'disable' };
  const cert = draft.clientCertPath.trim();
  const key = draft.clientKeyPath.trim();
  return {
    mode: draft.tlsMode,
    ...(draft.tlsMode === 'verify-ca' ? { caPath: draft.caPath.trim() } : {}),
    ...(cert !== '' && key !== '' ? { clientCertPath: cert, clientKeyPath: key } : {}),
    ...(draft.skipHostCheck ? { skipHostCheck: true } : {})
  };
}

/** The safe configuration of a valid draft. */
export function redisConfigOf(draft: RedisDraft): RedisConfig {
  return {
    version: 1,
    host: draft.host.trim(),
    port: Number(draft.port.trim()),
    database: Number(draft.database.trim()),
    username: draft.username,
    tls: tlsOf(draft),
    ...(draft.sshEnabled
      ? {
          ssh: {
            host: draft.sshHost.trim(),
            port: Number(draft.sshPort.trim()),
            username: draft.sshUsername,
            authMethod: draft.sshAuthMethod,
            ...(draft.sshAuthMethod === 'privateKey'
              ? { privateKeyPath: draft.sshPrivateKeyPath.trim() }
              : {})
          }
        }
      : {}),
    connectTimeoutMs: Math.round(Number(draft.connectTimeoutSeconds.trim()) * 1000),
    queryTimeoutMs: Math.round(Number(draft.queryTimeoutSeconds.trim()) * 1000),
    accessMode: draft.accessMode,
    keySeparator: draft.keySeparator,
    scanCount: Number(draft.scanCount.trim()),
    databaseFilter: draft.databaseFilter,
    // Stage edits: only an explicit off is stored.
    ...(draft.stageEdits ? {} : { stageEdits: false })
  };
}

/**
 * Each secret's intent: Clear removes it, a typed value (or a pasted one) sets it, and an empty
 * box keeps the stored one. The SSH password always persists, and only the password method takes
 * one.
 */
export function redisSecretsOf(
  draft: RedisDraft,
  cleared: ReadonlySet<RedisSecretField>
): Record<RedisSecretField, SecretUpdate> {
  const password: SecretUpdate = cleared.has('password')
    ? { action: 'clear' }
    : draft.password !== '' || draft.passwordSet
      ? { action: 'set', value: draft.password, persist: draft.savePassword }
      : { action: 'keep' };
  const sshTakesPassword = draft.sshEnabled && draft.sshAuthMethod === 'password';
  const sshPassword: SecretUpdate = cleared.has('sshPassword')
    ? { action: 'clear' }
    : sshTakesPassword && draft.sshPassword !== ''
      ? { action: 'set', value: draft.sshPassword, persist: true }
      : { action: 'keep' };
  return { password, sshPassword };
}

/** The profile input of a valid draft, for a Test or a Save. */
export function redisProfileInputOf(
  draft: RedisDraft,
  cleared: ReadonlySet<RedisSecretField>,
  name: string
): RedisProfileInput {
  return {
    providerId: 'redis',
    name,
    color: draft.color === '' ? null : draft.color,
    storeResultDocs: draft.storeResultDocs,
    writeProtection: { enabled: draft.writeProtection },
    savePassword: draft.savePassword,
    config: redisConfigOf(draft),
    secrets: redisSecretsOf(draft, cleared)
  };
}

/**
 * What a Test reads: the endpoint, the identity, the secrets, the TLS the mode uses, SSH and the
 * connect timeout. A hidden TLS field does not count.
 */
export function redisFingerprintOf(
  draft: RedisDraft,
  cleared: ReadonlySet<RedisSecretField>
): string {
  return JSON.stringify([
    draft.host.trim(),
    draft.port.trim(),
    draft.database.trim(),
    draft.username,
    draft.password,
    draft.passwordSet,
    draft.tlsMode === 'disable' ? null : tlsOf(draft),
    draft.sshEnabled,
    draft.sshHost.trim(),
    draft.sshPort.trim(),
    draft.sshUsername,
    draft.sshAuthMethod,
    draft.sshPassword,
    draft.sshPrivateKeyPath.trim(),
    draft.connectTimeoutSeconds.trim(),
    draft.accessMode,
    [...cleared].sort()
  ]);
}

/** The values a Database type switch discards: every field but the name and the color. */
export function redisEngineFieldsChanged(draft: RedisDraft, seed: RedisDraft): boolean {
  const { name: _n, color: _c, ...rest } = draft;
  const { name: _sn, color: _sc, ...seeded } = seed;
  return JSON.stringify(rest) !== JSON.stringify(seeded);
}

/** A name from the endpoint: `host`, `:port` when not 6379, `/database` when not 0, then ` (2)`. */
export function generateRedisName(draft: RedisDraft, existing: ReadonlySet<string>): string {
  let base = draft.host.trim() || 'localhost';
  if (draft.port.trim() !== String(RD_PORT.default)) base += `:${draft.port.trim()}`;
  if (draft.database.trim() !== String(RD_DATABASE.default)) base += `/${draft.database.trim()}`;
  let name = base;
  for (let counter = 2; existing.has(name); counter++) name = `${base} (${counter})`;
  return name;
}
