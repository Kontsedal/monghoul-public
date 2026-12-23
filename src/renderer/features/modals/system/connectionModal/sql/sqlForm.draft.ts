/**
 * A SQL connection form's values and its pure rules, for every SQL engine. The controller holds
 * one draft; these functions seed it, check it, apply a pasted URL to it, and build the profile
 * input a Test or a Save sends. The engine (`SqlFormEngine`) names what differs: its TLS modes and
 * their defaults, the mode that takes a CA file, its limits and defaults, and whether the port
 * follows TLS until typed.
 *
 * The number fields are text, so a value out of range stays on screen with its error. Seconds
 * become milliseconds once, in `profileInputOf`.
 */
import type { SecretUpdate } from '@shared/providers/providerTypes';
import { SQL_RESULT_CAP } from '@shared/providers/sql/sqlLimits';
import type {
  SqlNetworkProfileInput as SqlProfileInput,
  SqlNetworkProfileView as SqlProfileView
} from '@shared/providers/sql/sqlProfile';

/** The SSH port a new tunnel starts with. */
const DEFAULT_SSH_PORT = 22;
const NUL = '\u0000';

export type SqlSecretField = 'password' | 'sshPassword';

export interface SqlDraft {
  name: string;
  color: string;
  host: string;
  port: string;
  /**
   * The user typed the port, or the URL or the profile gave one: an engine whose port follows TLS
   * (ClickHouse's 8123 and 8443) does not move it. Only such an engine's draft has the field.
   */
  portChosen?: boolean;
  database: string;
  username: string;
  /** The typed password. An empty box keeps the stored one, unless `passwordSet` is true. */
  password: string;
  /** A pasted URL gave a password, an empty one included. Typing resets it. */
  passwordSet: boolean;
  savePassword: boolean;
  tlsMode: string;
  /** The user chose the TLS mode, or the profile saved one: the mode does not follow the host. */
  tlsModeChosen: boolean;
  caPath: string;
  sshEnabled: boolean;
  sshHost: string;
  sshPort: string;
  sshUsername: string;
  sshAuthMethod: 'password' | 'privateKey';
  sshPassword: string;
  sshPrivateKeyPath: string;
  connectTimeoutSeconds: string;
  queryTimeoutSeconds: string;
  resultCap: string;
  accessMode: 'read-only' | 'read-write';
  storeResultDocs: 'on' | 'off';
  writeProtection: boolean;
  /** Run a tab opened from the tree or a favorite once on open; on by default. */
  autoRunOnOpen: boolean;
  /**
   * Stage grid edits in a draft that Apply writes; on by default. ClickHouse's edits always
   * stage (`stagesAlways`), so its draft keeps this on and its config never holds it.
   */
  stageEdits: boolean;
}

/** A pasted URL's fields, as an engine's parser gives them. */
export interface SqlUrlFields {
  host: string;
  port?: number;
  database?: string;
  username?: string;
  password?: string;
  tlsMode?: string;
  caPath?: string;
  connectTimeoutMs?: number;
}

/** The fields that can hold an error, and the tab each one is on. */
export const FIELD_TABS = {
  host: 'general',
  port: 'general',
  database: 'general',
  username: 'general',
  caPath: 'security',
  sshHost: 'security',
  sshPort: 'security',
  sshUsername: 'security',
  sshPrivateKeyPath: 'security',
  connectTimeoutSeconds: 'advanced',
  queryTimeoutSeconds: 'advanced',
  resultCap: 'advanced'
} as const;

export type SqlFormTab = 'general' | 'security' | 'advanced';
export type SqlFieldError = keyof typeof FIELD_TABS;
/** The field errors; `name` is the header's Connection Name, which is on no tab. */
export type SqlFormErrors = Partial<Record<SqlFieldError | 'name', string>>;

/** What an engine's form differs in. */
export interface SqlFormEngine {
  providerId: SqlProfileInput['providerId'];
  /** The engine's name in the form's words ("Connected: ClickHouse 26.8"). */
  displayName: string;
  defaults: {
    database: string;
    username: string;
    connectTimeoutMs: number;
    queryTimeoutMs: number;
  };
  limits: {
    port: { min: number; max: number };
    connectTimeoutMs: { min: number; max: number };
    queryTimeoutMs: { min: number; max: number };
  };
  /** The TLS mode a host starts with while the user has not chosen one. */
  tlsDefault(host: string): string;
  /** The port the form shows for a TLS mode: a fixed one, or ClickHouse's per mode. */
  portFor(tlsMode: string): number;
  /** The port follows the TLS mode until the user types one (ClickHouse). */
  portFollowsTls: boolean;
  /** The mode that takes a CA file. */
  caMode: string;
  /** The CA mode needs a file (ClickHouse's `verify-ca`); PostgreSQL's `verify-full` does not. */
  caModeNeedsFile: boolean;
  /** The error of a CA file with another mode. */
  caModeError: string;
  /**
   * A pasted URL that names no TLS: PostgreSQL's takes the host's default mode;
   * ClickHouse's `clickhouse://` with no `secure` keeps the form's mode.
   */
  urlWithoutTls: 'host-default' | 'keep';
}

/**
 * Milliseconds as the seconds a field shows: `1.5` for 1500, so a profile whose timeout is not
 * whole seconds keeps it on the next save.
 */
const seconds = (ms: number): string => String(ms / 1000);

/**
 * The values a new form starts with, or an edited profile's. `carry` is the name and color the
 * user typed before a switch of the Database type: they are the only values a switch keeps.
 */
export function seedDraft(
  engine: SqlFormEngine,
  view: SqlProfileView | undefined,
  carry?: { name: string; color: string }
): SqlDraft {
  if (view) {
    const { config, settings } = view;
    return {
      name: view.name,
      color: view.color ?? '',
      host: config.host,
      port: String(config.port),
      ...(engine.portFollowsTls
        ? { portChosen: config.port !== engine.portFor(config.tls.mode) }
        : {}),
      database: config.database,
      username: config.username,
      password: '',
      passwordSet: false,
      // The choice itself: a profile with no password keeps Save password on.
      savePassword: view.savePassword ?? view.passwordSaved,
      tlsMode: config.tls.mode,
      tlsModeChosen: true,
      caPath: config.tls.caPath ?? '',
      sshEnabled: config.ssh !== undefined,
      sshHost: config.ssh?.host ?? '',
      sshPort: String(config.ssh?.port ?? DEFAULT_SSH_PORT),
      sshUsername: config.ssh?.username ?? '',
      sshAuthMethod: config.ssh?.authMethod ?? 'password',
      sshPassword: '',
      sshPrivateKeyPath: config.ssh?.privateKeyPath ?? '',
      connectTimeoutSeconds: seconds(config.connectTimeoutMs),
      queryTimeoutSeconds: seconds(config.queryTimeoutMs),
      resultCap: String(config.resultCap),
      accessMode: config.accessMode,
      storeResultDocs: settings.storeResultDocs,
      writeProtection: settings.writeProtection,
      autoRunOnOpen: config.autoRunOnOpen !== false,
      stageEdits: !('stageEdits' in config) || config.stageEdits !== false
    };
  }
  const tlsMode = engine.tlsDefault('localhost');
  return {
    name: carry?.name ?? '',
    color: carry?.color ?? '',
    host: 'localhost',
    port: String(engine.portFor(tlsMode)),
    ...(engine.portFollowsTls ? { portChosen: false } : {}),
    database: engine.defaults.database,
    username: engine.defaults.username,
    password: '',
    passwordSet: false,
    savePassword: true,
    tlsMode,
    tlsModeChosen: false,
    caPath: '',
    sshEnabled: false,
    sshHost: '',
    sshPort: String(DEFAULT_SSH_PORT),
    sshUsername: '',
    sshAuthMethod: 'password',
    sshPassword: '',
    sshPrivateKeyPath: '',
    connectTimeoutSeconds: seconds(engine.defaults.connectTimeoutMs),
    queryTimeoutSeconds: seconds(engine.defaults.queryTimeoutMs),
    resultCap: String(SQL_RESULT_CAP.default),
    accessMode: 'read-write',
    storeResultDocs: 'on',
    writeProtection: false,
    autoRunOnOpen: true,
    stageEdits: true
  };
}

/** The port follows the TLS mode while the user has not typed one (an engine that says so). */
function withFollowedPort(engine: SqlFormEngine, draft: SqlDraft): SqlDraft {
  if (!engine.portFollowsTls || draft.portChosen) return draft;
  return { ...draft, port: String(engine.portFor(draft.tlsMode)) };
}

/**
 * The draft after a user edit. A host edit moves the TLS mode to the host's default while the
 * user has not chosen a mode; a typed password ends a pasted one; a typed port stops following
 * TLS.
 */
export function editDraft(
  engine: SqlFormEngine,
  draft: SqlDraft,
  patch: Partial<SqlDraft>
): SqlDraft {
  const next = { ...draft, ...patch };
  if (patch.tlsMode !== undefined) next.tlsModeChosen = true;
  if (patch.host !== undefined && !next.tlsModeChosen) next.tlsMode = engine.tlsDefault(next.host);
  if (patch.password !== undefined) next.passwordSet = false;
  if (engine.portFollowsTls && patch.port !== undefined) next.portChosen = true;
  return withFollowedPort(engine, next);
}

/**
 * The draft after Paste URL's Apply: each field the URL names replaces the form's value, and the
 * fields it does not name keep theirs. With no TLS mode the mode is the URL host's default, also
 * after the user or the saved profile chose another one, as a PostgreSQL URL without `sslmode`
 * gets the host-based TLS default.
 */
export function applyUrlFields(
  engine: SqlFormEngine,
  draft: SqlDraft,
  fields: SqlUrlFields
): SqlDraft {
  const next: SqlDraft = { ...draft, host: fields.host };
  if (fields.port !== undefined) {
    next.port = String(fields.port);
    if (engine.portFollowsTls) next.portChosen = true;
  } else if (engine.portFollowsTls) {
    next.portChosen = false;
  }
  if (fields.database !== undefined) next.database = fields.database;
  if (fields.username !== undefined) next.username = fields.username;
  if (fields.password !== undefined) {
    next.password = fields.password;
    next.passwordSet = true;
  }
  if (fields.tlsMode !== undefined) {
    next.tlsMode = fields.tlsMode;
    next.tlsModeChosen = true;
  } else if (engine.urlWithoutTls === 'host-default') {
    next.tlsMode = engine.tlsDefault(fields.host);
    next.tlsModeChosen = false;
  }
  if (fields.caPath !== undefined) next.caPath = fields.caPath;
  if (fields.connectTimeoutMs !== undefined) {
    next.connectTimeoutSeconds = seconds(fields.connectTimeoutMs);
  }
  return withFollowedPort(engine, next);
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

function identifierError(value: string, label: string): string | undefined {
  if (value === '') return `${label} is required.`;
  if (value.includes(NUL)) return `${label} must not contain a NUL character.`;
  return undefined;
}

/** The field errors of a draft, before any network access. Empty when it can go. */
export function validateDraft(engine: SqlFormEngine, draft: SqlDraft): SqlFormErrors {
  const errors: SqlFormErrors = {};
  const { port } = engine.limits;
  const set = (field: SqlFieldError, message: string | undefined) => {
    if (message) errors[field] = message;
  };
  // The server refuses it with its own text; the form says it before the save.
  if (draft.name.includes(NUL)) errors.name = 'Connection name must not contain a NUL character.';
  set('host', identifierError(draft.host.trim(), 'Host'));
  if (wholeNumberIn(draft.port, port.min, port.max) === undefined) {
    errors.port = `Port must be a whole number from ${port.min} to ${port.max}.`;
  }
  set('database', identifierError(draft.database, 'Database'));
  set('username', identifierError(draft.username, 'Username'));
  if (draft.caPath.includes(NUL))
    errors.caPath = 'The CA file path must not contain a NUL character.';
  else if (draft.caPath.trim() !== '' && draft.tlsMode !== engine.caMode) {
    // A CA means the CA mode. The path stays on screen, so nothing is dropped in silence.
    errors.caPath = engine.caModeError;
  } else if (
    engine.caModeNeedsFile &&
    draft.tlsMode === engine.caMode &&
    draft.caPath.trim() === ''
  ) {
    errors.caPath = 'Choose the CA file this mode checks the server against.';
  }
  if (draft.sshEnabled) {
    set('sshHost', identifierError(draft.sshHost.trim(), 'SSH host'));
    if (wholeNumberIn(draft.sshPort, port.min, port.max) === undefined) {
      errors.sshPort = `SSH port must be a whole number from ${port.min} to ${port.max}.`;
    }
    set('sshUsername', identifierError(draft.sshUsername, 'SSH username'));
    if (draft.sshAuthMethod === 'privateKey') {
      set('sshPrivateKeyPath', identifierError(draft.sshPrivateKeyPath.trim(), 'Private key file'));
    }
  }
  const range = (
    field: SqlFieldError,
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
    engine.limits.connectTimeoutMs,
    'Connect timeout'
  );
  range(
    'queryTimeoutSeconds',
    draft.queryTimeoutSeconds,
    engine.limits.queryTimeoutMs,
    'Query timeout'
  );
  if (wholeNumberIn(draft.resultCap, SQL_RESULT_CAP.min, SQL_RESULT_CAP.max) === undefined) {
    errors.resultCap = `Result cap must be a whole number from ${SQL_RESULT_CAP.min} to ${SQL_RESULT_CAP.max}.`;
  }
  return errors;
}

/** The first tab that holds an error, so a failed check shows it. */
export function tabOfErrors(errors: SqlFormErrors): SqlFormTab | undefined {
  const fields = Object.keys(errors) as SqlFieldError[];
  for (const tab of ['general', 'security', 'advanced'] as const) {
    if (fields.some((field) => FIELD_TABS[field] === tab)) return tab;
  }
  return undefined;
}

/**
 * The engine's grid edits always stage, so its form shows Stage edits on and off-limits:
 * ClickHouse writes an edit as a mutation with no transaction (clickhouse-edits).
 */
export const stagesAlways = (engine: SqlFormEngine): boolean => engine.providerId === 'clickhouse';

/** The safe configuration of a valid draft. */
export function configOf(engine: SqlFormEngine, draft: SqlDraft): SqlProfileInput['config'] {
  const caPath = draft.caPath.trim();
  return {
    version: 1,
    host: draft.host.trim(),
    port: Number(draft.port.trim()),
    database: draft.database,
    username: draft.username,
    tls:
      draft.tlsMode === engine.caMode && caPath !== ''
        ? { mode: draft.tlsMode, caPath }
        : { mode: draft.tlsMode },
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
    resultCap: Number(draft.resultCap.trim()),
    accessMode: draft.accessMode,
    // On is the default and is not stored.
    ...(draft.autoRunOnOpen ? {} : { autoRunOnOpen: false }),
    // The same for Stage edits. ClickHouse's schema refuses the key: its edits always stage.
    ...(draft.stageEdits || stagesAlways(engine) ? {} : { stageEdits: false })
  } as SqlProfileInput['config'];
}

/**
 * Each secret's intent: Clear removes it, a typed value (or a pasted one) sets it, and an empty
 * box keeps the stored one. The SSH password always persists, and only the password
 * method takes one; with SSH off the server drops a kept one.
 */
export function secretsOf(
  draft: SqlDraft,
  cleared: ReadonlySet<SqlSecretField>
): Record<SqlSecretField, SecretUpdate> {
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
export function profileInputOf(
  engine: SqlFormEngine,
  draft: SqlDraft,
  cleared: ReadonlySet<SqlSecretField>,
  name: string
): SqlProfileInput {
  return {
    providerId: engine.providerId,
    name,
    color: draft.color === '' ? null : draft.color,
    storeResultDocs: draft.storeResultDocs,
    writeProtection: { enabled: draft.writeProtection },
    savePassword: draft.savePassword,
    config: configOf(engine, draft),
    secrets: secretsOf(draft, cleared)
  } as SqlProfileInput;
}

/**
 * What a Test reads: the endpoint, the identity, the secrets, TLS, SSH and the connect timeout.
 * A test result belongs to one fingerprint; an edit that changes it hides the result.
 */
export function fingerprintOf(draft: SqlDraft, cleared: ReadonlySet<SqlSecretField>): string {
  return JSON.stringify([
    draft.host.trim(),
    draft.port.trim(),
    draft.database,
    draft.username,
    draft.password,
    draft.passwordSet,
    draft.tlsMode,
    draft.caPath.trim(),
    draft.sshEnabled,
    draft.sshHost.trim(),
    draft.sshPort.trim(),
    draft.sshUsername,
    draft.sshAuthMethod,
    draft.sshPassword,
    draft.sshPrivateKeyPath.trim(),
    draft.connectTimeoutSeconds.trim(),
    [...cleared].sort()
  ]);
}

/** The values a Database type switch discards: every field but the name and the color. */
export function engineFieldsChanged(draft: SqlDraft, seed: SqlDraft): boolean {
  const { name: _n, color: _c, ...rest } = draft;
  const { name: _sn, color: _sc, ...seeded } = seed;
  return JSON.stringify(rest) !== JSON.stringify(seeded);
}

/** True when only the name or the color changed: the save keeps the revision. */
export function displayOnly(
  draft: SqlDraft,
  seed: SqlDraft,
  cleared: ReadonlySet<SqlSecretField>
): boolean {
  return cleared.size === 0 && !engineFieldsChanged(draft, seed);
}

/**
 * A name from the endpoint for an empty Name field: `host`, then `:port` when it is not the
 * engine's port for the TLS mode, then `/database` when it is not the engine's default database,
 * with ` (2)` and up for a name that is taken.
 */
export function generateSqlName(
  engine: SqlFormEngine,
  draft: SqlDraft,
  existing: ReadonlySet<string>
): string {
  let base = draft.host.trim() || 'localhost';
  if (draft.port.trim() !== String(engine.portFor(draft.tlsMode))) base += `:${draft.port.trim()}`;
  if (draft.database !== '' && draft.database !== engine.defaults.database) {
    base += `/${draft.database}`;
  }
  let name = base;
  for (let counter = 2; existing.has(name); counter++) name = `${base} (${counter})`;
  return name;
}
