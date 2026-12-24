/**
 * The stage and the safe code of a failed connection attempt, from the error's own code.
 * The drivers hide their TCP, TLS and authentication timings, so a row names
 * the stage the error says and stores no timing for it. Each engine has a table here, and the
 * tables are data with a test for each entry.
 *
 * The walk reads the error and its `cause` chain, the outer error first: a wrapper such as
 * `SSH tunnel creation failed` names the tunnel before its inner DNS error can name the target's
 * host. No entry matches: `connectionFailureOf` answers null, and the recorder uses the stage of
 * the step that failed, or `unknown`.
 */
import type { ConnectionStage } from '@shared/activity';
import { CONNECTION_REFUSED } from '@shared/providers/providerErrors';

/** A failure's stage, a code of `[A-Z0-9_]`, and PostgreSQL's SQLSTATE when it has one. */
export interface ConnectionFailure {
  stage: ConnectionStage;
  code: string;
  sqlState?: string;
}

type Entry = readonly [ConnectionStage, string];

/** The code an error with no entry gets. */
export const CONNECT_FAILED = 'CONNECT_FAILED';

/** Node's socket and DNS codes. */
export const NODE_CODES: Record<string, Entry> = {
  ENOTFOUND: ['resolving', 'HOST_NOT_FOUND'],
  EAI_AGAIN: ['resolving', 'HOST_NOT_FOUND'],
  ECONNREFUSED: ['tcp', CONNECTION_REFUSED],
  ETIMEDOUT: ['tcp', 'TIMED_OUT'],
  ECONNRESET: ['tcp', 'CONNECTION_RESET'],
  EHOSTUNREACH: ['tcp', 'HOST_UNREACHABLE'],
  ENETUNREACH: ['tcp', 'HOST_UNREACHABLE']
};

/**
 * Bun's own fetch codes, which ClickHouse's transport sees. Bun 1.4.2 names a closed port
 * `ConnectionRefused`; Bun 1.4.3 and later, 1.5.0 included, name it `ECONNREFUSED`.
 */
export const BUN_FETCH_CODES: Record<string, Entry> = {
  ConnectionRefused: ['tcp', CONNECTION_REFUSED]
};

/** Node's and OpenSSL's TLS codes: a refused certificate, a bad host name, a failed handshake. */
const TLS_CODE =
  /^(ERR_TLS_\w+|ERR_SSL_\w+|CERT_\w+|UNABLE_TO_\w+|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|HOSTNAME_MISMATCH|EPROTO)$/;

/**
 * A TLS failure in a message's words: TLS turned on against a
 * plain server resets the socket before the handshake, so its code says `ECONNRESET`. A CA file
 * that cannot be read is a TLS failure too.
 */
const TLS_MESSAGE =
  /before secure TLS connection|wrong version number|tlsv1 alert|SSL routines|Cannot read the CA file/i;

/** The SSH host key refusals: the tunnel stopped before authentication. */
const HOST_KEY_ERRORS = new Set([
  'HostKeyUntrustedError',
  'HostKeyChangedError',
  'HostKeyServerChangedError'
]);

/** PostgreSQL's SQLSTATE codes of a failed connect. */
export const POSTGRESQL_STATES: Record<string, Entry> = {
  '28P01': ['auth', 'AUTH_FAILED'],
  '28000': ['auth', 'AUTH_FAILED'],
  '3D000': ['select-target', 'DATABASE_NOT_FOUND'],
  '53300': ['connect', 'TOO_MANY_CONNECTIONS'],
  '57P03': ['connect', 'SERVER_NOT_READY']
};

/** ClickHouse's server codes of a failed connect (`ErrorCodes`). */
export const CLICKHOUSE_SERVER_CODES: Record<number, Entry> = {
  516: ['auth', 'AUTH_FAILED'],
  192: ['auth', 'AUTH_FAILED'],
  81: ['select-target', 'DATABASE_NOT_FOUND']
};

/** ClickHouse's transport reasons (`ClickhouseTransportError`); `network` reads the Node code. */
export const CLICKHOUSE_TRANSPORT: Record<string, Entry> = {
  tls: ['tls', 'TLS_FAILED'],
  timeout: ['tcp', 'TIMED_OUT'],
  network: ['tcp', CONNECT_FAILED]
};

/** Redis's error reply prefixes of a refused login. */
export const REDIS_PREFIXES: Record<string, Entry> = {
  WRONGPASS: ['auth', 'AUTH_FAILED'],
  NOAUTH: ['auth', 'AUTH_FAILED']
};

/** Redis's connection failures (`RedisConnectionError`); `connect` reads the Node code. */
export const REDIS_FAILURES: Record<string, Entry> = {
  tls: ['tls', 'TLS_FAILED'],
  timeout: ['tcp', 'TIMED_OUT'],
  connect: ['tcp', CONNECT_FAILED],
  protocol: ['connect', 'PROTOCOL_ERROR'],
  limit: ['connect', 'PROTOCOL_ERROR'],
  closed: ['connect', 'CONNECTION_CLOSED']
};

/** MongoDB driver errors by name. A server error is read by its code instead. */
export const MONGODB_NAMES: Record<string, Entry> = {
  MongoNetworkTimeoutError: ['tcp', 'TIMED_OUT'],
  MongoServerSelectionError: ['connect', 'TIMED_OUT']
};

/** The MongoDB server's code of a refused login. */
const MONGODB_AUTH_FAILED = 18;

type ErrorFields = Error & {
  code?: unknown;
  prefix?: unknown;
  failure?: unknown;
  reason?: unknown;
  codeName?: unknown;
};

const SAFE_CODE = /^[A-Z0-9_]{1,64}$/;
const NODE_CODE_IN_TEXT = new RegExp(`\\b(${Object.keys(NODE_CODES).join('|')})\\b`);

const failure = ([stage, code]: Entry, sqlState?: string): ConnectionFailure => ({
  stage,
  code,
  ...(sqlState === undefined ? {} : { sqlState })
});

/** The error and its causes, the outer first, at most eight deep. */
function chainOf(error: unknown): ErrorFields[] {
  const chain: ErrorFields[] = [];
  let next: unknown = error;
  while (next instanceof Error && chain.length < 8 && !chain.includes(next as ErrorFields)) {
    chain.push(next as ErrorFields);
    next = (next as { cause?: unknown }).cause;
  }
  return chain;
}

/** The Node code a message names, such as `connect ECONNREFUSED`. */
function nodeCodeInText(message: string): Entry | undefined {
  const match = NODE_CODE_IN_TEXT.exec(message);
  return match ? NODE_CODES[match[1] as string] : undefined;
}

/** The rules every engine shares: SSH, a missing password, Node's own codes. */
function commonEntry(error: ErrorFields): Entry | undefined {
  if (HOST_KEY_ERRORS.has(error.name)) return ['tunnel', 'SSH_HOST_KEY'];
  if (error.message.startsWith('SSH tunnel creation failed'))
    return ['tunnel', 'SSH_TUNNEL_FAILED'];
  if (error.name === 'PasswordRequiredError') return ['auth', 'PASSWORD_REQUIRED'];
  if (error.name === 'OidcSignInRequiredError') return ['auth', 'OIDC_SIGN_IN_REQUIRED'];
  if (error.name === 'OidcSignInError') return ['auth', 'OIDC_SIGN_IN_FAILED'];
  if (typeof error.code !== 'string') return undefined;
  if (TLS_CODE.test(error.code)) return ['tls', 'TLS_FAILED'];
  return NODE_CODES[error.code] ?? BUN_FETCH_CODES[error.code];
}

function postgresqlFailure(error: ErrorFields): ConnectionFailure | undefined {
  if (typeof error.code === 'string' && /^[0-9A-Z]{5}$/.test(error.code)) {
    const entry = POSTGRESQL_STATES[error.code];
    if (entry) return failure(entry, error.code);
    // Another state of the connection class (08xxx) is a failed connect with its code kept.
    if (error.code.startsWith('08')) return failure(['connect', CONNECT_FAILED], error.code);
  }
  if (/does not support SSL/i.test(error.message)) return failure(['tls', 'TLS_FAILED']);
  // The connect's deadline covers the whole handshake, so it names no finer stage.
  if (/connection timeout|timeout expired|timed out while connecting/i.test(error.message)) {
    return failure(['connect', 'TIMED_OUT']);
  }
  return undefined;
}

function clickhouseFailure(error: ErrorFields): ConnectionFailure | undefined {
  if (error.name === 'ClickhouseServerError' && typeof error.code === 'number') {
    const entry = CLICKHOUSE_SERVER_CODES[error.code];
    return entry ? failure(entry) : undefined;
  }
  if (error.name === 'ClickhouseTransportError' && typeof error.reason === 'string') {
    const own = typeof error.code === 'string' ? commonEntry(error) : undefined;
    const entry = own ?? CLICKHOUSE_TRANSPORT[error.reason];
    return entry ? failure(entry) : undefined;
  }
  return undefined;
}

function redisFailure(error: ErrorFields): ConnectionFailure | undefined {
  if (error.name === 'RedisServerError' && typeof error.prefix === 'string') {
    const entry = REDIS_PREFIXES[error.prefix];
    if (entry) return failure(entry);
  }
  // The server's refusal of SELECT, or the test's words for it (`redisTest.ts`).
  if (/out of range|invalid DB index|^Database \d+ does not exist/i.test(error.message)) {
    return failure(['select-target', 'DATABASE_NOT_FOUND']);
  }
  if (error.name === 'RedisServerError') return undefined;
  if (error.name === 'RedisConnectionError' && typeof error.failure === 'string') {
    const entry =
      error.failure === 'connect'
        ? (nodeCodeInText(error.message) ?? REDIS_FAILURES['connect'])
        : REDIS_FAILURES[error.failure];
    return entry ? failure(entry) : undefined;
  }
  return undefined;
}

/** The first server error in a MongoDB topology description, the reason of a selection error. */
function serverErrorIn(reason: unknown): Error | undefined {
  const servers = (reason as { servers?: unknown } | undefined)?.servers;
  if (!(servers instanceof Map)) return undefined;
  for (const server of servers.values()) {
    const seen = (server as { error?: unknown } | undefined)?.error;
    if (seen instanceof Error) return seen;
  }
  return undefined;
}

function mongodbFailure(error: ErrorFields): ConnectionFailure | undefined {
  if (
    error.name === 'MongoServerError' &&
    (error.code === MONGODB_AUTH_FAILED || error.codeName === 'AuthenticationFailed')
  ) {
    return failure(['auth', 'AUTH_FAILED']);
  }
  // The test's own deadline over the connect and the ping (`ConnectionService`). It carries the
  // driver's last server error as its cause when there was one: that names the stage the driver
  // saw, such as a DNS or a TLS failure. With none, it is a connect that timed out.
  if (error.message.startsWith('Connection timeout')) {
    return (
      (error.cause === undefined ? null : connectionFailureOf('mongodb', error.cause)) ??
      failure(['connect', 'TIMED_OUT'])
    );
  }
  // A selection that ran out of time names the servers' last errors in its reason.
  if (error.name === 'MongoServerSelectionError') {
    const seen = serverErrorIn(error.reason);
    const named = seen ? connectionFailureOf('mongodb', seen) : null;
    if (named) return named;
  }
  return undefined;
}

function sqliteFailure(error: ErrorFields): ConnectionFailure | undefined {
  if (error.name !== 'SqliteHostFailure' || typeof error.code !== 'string') return undefined;
  // A file open is the whole connect: the host's own code names what went wrong.
  return failure(['connect', SAFE_CODE.test(error.code) ? error.code : 'FILE_OPEN_FAILED']);
}

const ENGINE_RULES: Record<string, (error: ErrorFields) => ConnectionFailure | undefined> = {
  postgresql: postgresqlFailure,
  clickhouse: clickhouseFailure,
  redis: redisFailure,
  mongodb: mongodbFailure,
  sqlite: sqliteFailure
};

/**
 * The stage and the safe code `error` names for an attempt of `providerId`, or null when no
 * entry matches. Pure: it reads the error and its causes and changes nothing.
 */
export function connectionFailureOf(providerId: string, error: unknown): ConnectionFailure | null {
  const chain = chainOf(error);
  const engine = ENGINE_RULES[providerId];
  for (const link of chain) {
    const common = commonEntry(link);
    // SSH names its stage before an engine rule can read the inner error as the target's.
    if (common?.[0] === 'tunnel') return failure(common);
    // A TLS failure's words win over the socket code it ends with.
    if (TLS_MESSAGE.test(link.message)) return failure(['tls', 'TLS_FAILED']);
    const own = engine?.(link);
    if (own) return own;
    if (common) return failure(common);
  }
  for (const link of chain) {
    const named = nodeCodeInText(link.message);
    if (named) return failure(named);
  }
  // A driver error that names no cause: its name is the last rule.
  for (const link of chain) {
    const entry = providerId === 'mongodb' ? MONGODB_NAMES[link.name] : undefined;
    if (entry) return failure(entry);
  }
  return null;
}

/**
 * Whether `error` says the server refused the connect: the connection never opened, so a run
 * sent nothing. A run answers `CONNECTION_REFUSED` for it, the code its log row keeps.
 */
export function refusedConnect(providerId: string, error: unknown): boolean {
  return connectionFailureOf(providerId, error)?.code === CONNECTION_REFUSED;
}
