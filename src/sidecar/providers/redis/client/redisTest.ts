/**
 * Test Connection for a Redis profile, disposable as ClickHouse's: its own tunnel and connection,
 * both closed before it answers, no generation, no server write, no kept secret; the route records
 * the log row, and an abort ends handshake and connection. HELLO (allowed for every user) gives
 * kind, version, mode and role; `INFO server` corrects a Valkey 7.2 that says `redis` and fills a
 * proxy's missing HELLO; `ACL WHOAMI` names the user. A read-only profile gets the guard line (a
 * read-only replica, or `ACL DRYRUN` of a `SET`). NOPERM is an answer. Cluster nodes, Sentinels and
 * servers before 6.2 are refused. Messages pass `hideSecrets` with both passwords.
 */
import { REDIS_PROVIDER_ID } from '@shared/providers/providerTypes';
import { type AttemptSteps, NO_STEPS } from '../../../operations/connectionAttempts';
import type { SSHTunnel, TunnelInfo } from '../../../platform/sshTunnelService';
import { hideSecrets } from '../../profile/secretText';
import { RedisConnection, type RedisHello } from './redisConnection';
import {
  openRedisTunnel,
  type RedisTarget,
  redisEndpointOf,
  redisHostOf,
  redisTlsFilesOf
} from './redisEndpoint';
import { RedisConnectionError, RedisServerError, serverErrorOf } from './redisErrors';
import { replyText } from './redisReplies';

/** What a successful test shows: no endpoint and no secret. */
export interface RedisTestResponse {
  providerId: typeof REDIS_PROVIDER_ID;
  serverKind: 'redis' | 'valkey';
  /** The server's own version: HELLO's `version`, never `INFO`'s `redis_version` on Valkey. */
  serverVersion: string;
  role: 'primary' | 'replica';
  /** The user the server logged in; `verified` when `ACL WHOAMI` said so. */
  user: { name: string; verified: boolean };
  database: number;
  connectionTimeMs: number;
  /** Lines the form shows under the answer, such as a version Monghoul does not test. */
  notices: string[];
  /** The read-only guard of a read-only profile; null for a read-write one. */
  guard: null | { kind: 'server' | 'app-only' | 'unchecked'; text: string };
}

/** The name the test's connection gives itself in HELLO. */
const REDIS_TEST_CLIENT_NAME = 'monghoul-test';

export const CLUSTER_TEXT =
  'Redis Cluster is not supported in this version. Connect to a standalone endpoint.';
export const SENTINEL_TEXT =
  'This is a Redis Sentinel endpoint. Redis Sentinel is not supported in this version. Connect to the primary or a replica of the set.';
export const NOT_TESTED_TEXT = 'This version is not tested.';

/** The read-only guard's lines. A primary has no read-only switch of its own: only an ACL can refuse. */
export const GUARD_TEXT = {
  server: 'The server also refuses writes for this user.',
  replica: 'This replica refuses writes.',
  appOnly: 'Only Monghoul refuses writes. For a hard limit, use an ACL user without @write.',
  unchecked:
    'Monghoul could not check whether the server also refuses writes. This user may not run ACL DRYRUN.',
  noDryrun:
    'Monghoul could not check whether the server also refuses writes. ACL DRYRUN needs Redis 7.0 or newer.'
} as const;

/** The key the guard's `ACL DRYRUN` names. Nothing writes it: DRYRUN runs no command. */
export const GUARD_PROBE_KEY = 'monghoul-probe';

/** What the server said of itself. */
interface ServerFacts {
  kind: 'redis' | 'valkey';
  version: string;
  mode: string;
  role: 'primary' | 'replica';
}

/** A version's major and minor numbers; 0 for a part it does not have. */
function versionOf(text: string): [number, number] {
  const [major = 0, minor = 0] = text.split('.').map((part) => Number.parseInt(part, 10) || 0);
  return [major, minor];
}

/** The `field:value` lines of an `INFO` answer. */
function infoFieldsOf(text: string): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon > 0 && !line.startsWith('#')) fields[line.slice(0, colon)] = line.slice(colon + 1);
  }
  return fields;
}

/**
 * The reply of a command whose refusal is an answer: null for NOPERM and for an unknown command
 * (a proxy). Any other error reply throws; a connection error is never an answer.
 */
async function tolerated(
  connection: RedisConnection,
  args: string[],
  secrets: readonly string[]
): Promise<string | null> {
  const reply = await connection.send(args);
  if (reply.kind !== 'error') return replyText(reply);
  const error = serverErrorOf(reply, secrets);
  if (error.prefix === 'NOPERM' || /unknown command/i.test(error.message)) return null;
  throw error;
}

/**
 * The server's kind, version, mode and role: from HELLO first, from `INFO server` second. NOPERM on
 * INFO leaves HELLO's facts.
 */
async function factsOf(
  connection: RedisConnection,
  secrets: readonly string[]
): Promise<ServerFacts> {
  const hello: RedisHello = connection.hello;
  const info = infoFieldsOf((await tolerated(connection, ['INFO', 'server'], secrets)) ?? '');
  const kind =
    hello['server'] === 'valkey' || info['server_name'] === 'valkey' ? 'valkey' : 'redis';
  return {
    kind,
    // Valkey's INFO says `redis_version:7.2.4`; its own version is `valkey_version`. A
    // Valkey 7.2 says `redis` in HELLO, so INFO's own version wins there.
    version:
      (info['server_name'] === 'valkey' ? info['valkey_version'] : undefined) ??
      hello['version'] ??
      info['redis_version'] ??
      '',
    mode: hello['mode'] ?? info['redis_mode'] ?? info['server_mode'] ?? '',
    role: hello['role'] === 'replica' || hello['role'] === 'slave' ? 'replica' : 'primary'
  };
}

/** Refuses a server Monghoul does not support, and answers the notices of one it does not test. */
function noticesOf(facts: ServerFacts): string[] {
  if (facts.mode === 'cluster') throw new Error(CLUSTER_TEXT);
  if (facts.mode === 'sentinel') throw new Error(SENTINEL_TEXT);
  if (facts.version === '') return [`The server did not say its version. ${NOT_TESTED_TEXT}`];
  const [major, minor] = versionOf(facts.version);
  if (major < 6 || (major === 6 && minor < 2)) {
    const name = facts.kind === 'valkey' ? 'Valkey' : 'Redis';
    throw new Error(
      `${name} ${facts.version} is older than 6.2, the oldest version Monghoul supports.`
    );
  }
  // Tested: Redis 7.2 to 8.x and Valkey 7.2 to 8.x.
  if (major < 7 || (major === 7 && minor < 2) || major > 8) return [NOT_TESTED_TEXT];
  return [];
}

/** The user the server logged in: `ACL WHOAMI`, else the configured one, not verified. */
async function userOf(
  connection: RedisConnection,
  username: string,
  secrets: readonly string[]
): Promise<RedisTestResponse['user']> {
  const whoami = await tolerated(connection, ['ACL', 'WHOAMI'], secrets);
  return whoami === null
    ? { name: username || 'default', verified: false }
    : { name: whoami, verified: true };
}

/**
 * Whether the server also refuses writes for this user. A replica with
 * `slave_read_only:1` refuses them. Else `ACL DRYRUN <user> SET` answers OK when the user may
 * write (`app-only`) and a denial when it may not (`server`). An error reply, NOPERM included, or
 * a server older than 7.0 is `unchecked`. DRYRUN runs no command, so nothing is written.
 */
async function guardOf(
  connection: RedisConnection,
  facts: ServerFacts,
  user: string,
  secrets: readonly string[]
): Promise<NonNullable<RedisTestResponse['guard']>> {
  if (facts.role === 'replica') {
    const info = infoFieldsOf(
      (await tolerated(connection, ['INFO', 'replication'], secrets)) ?? ''
    );
    if ((info['slave_read_only'] ?? info['replica_read_only']) === '1') {
      return { kind: 'server', text: GUARD_TEXT.replica };
    }
  }
  if (facts.version !== '' && versionOf(facts.version)[0] < 7) {
    return { kind: 'unchecked', text: GUARD_TEXT.noDryrun };
  }
  const reply = await connection.send(['ACL', 'DRYRUN', user, 'SET', GUARD_PROBE_KEY, '1']);
  if (reply.kind === 'error') return { kind: 'unchecked', text: GUARD_TEXT.unchecked };
  if (replyText(reply) === 'OK') return { kind: 'app-only', text: GUARD_TEXT.appOnly };
  return { kind: 'server', text: GUARD_TEXT.server };
}

/** Selects the profile's database; a cluster or a missing index gets the user's words. */
async function selectDatabase(
  connection: RedisConnection,
  database: number,
  secrets: readonly string[]
): Promise<void> {
  const reply = await connection.send(['SELECT', String(database)]);
  if (reply.kind !== 'error') return;
  const error = serverErrorOf(reply, secrets);
  // A failsafe for a user who could not read the mode.
  if (/cluster mode/i.test(error.message)) throw new Error(CLUSTER_TEXT);
  if (/out of range/i.test(error.message)) {
    throw new Error(`Database ${database} does not exist on this server.`);
  }
  throw error;
}

/**
 * The reason a test or a connect failed, in the user's words: a refused login, an
 * unreachable host, a late answer, a TLS failure or a server that does not speak RESP. Any other
 * error keeps its text. No message keeps the password or the SSH password.
 */
export function redisConnectError(error: unknown, target: RedisTarget): Error {
  const secrets = [target.password, target.sshPassword].filter(
    (secret): secret is string => typeof secret === 'string' && secret !== ''
  );
  const hidden = (text: string) => new Error(hideSecrets(text, secrets));
  const where = `${redisHostOf(target.config.host)}:${target.config.port}`;
  if (error instanceof RedisServerError) {
    if (error.prefix === 'WRONGPASS' || error.prefix === 'NOAUTH') {
      const needs =
        error.prefix === 'NOAUTH' && !target.password ? ' This server needs a password.' : '';
      return hidden(`The server refused the user name or the password: ${error.message}${needs}`);
    }
    return hidden(error.message);
  }
  if (error instanceof RedisConnectionError) {
    const reason = error.message.replace(/^.*?: /, '');
    switch (error.failure) {
      case 'connect':
        return hidden(`Cannot reach the Redis server at ${where}: ${reason}`);
      case 'timeout':
        return hidden(`The Redis server at ${where} did not answer in time.`);
      case 'tls': {
        const name = /altname|hostname|does not match|not in the cert/i.test(error.message)
          ? ` The certificate does not name ${redisHostOf(target.config.host)}.`
          : '';
        return hidden(`The TLS handshake with ${where} failed: ${reason}${name}`);
      }
      case 'protocol':
      case 'limit':
        return hidden(`The server at ${where} did not answer like Redis.`);
      default:
        return hidden(error.message);
    }
  }
  return hidden(error instanceof Error ? error.message : String(error));
}

/**
 * Opens one connection with the target's settings, reads the server's facts, and closes. `steps`
 * brackets the tunnel, the connect (the socket, TLS and HELLO with its login) and the SELECT of
 * the profile's database for the test's log row.
 */
export async function testRedis(
  target: RedisTarget,
  tunnels: SSHTunnel,
  signal: AbortSignal,
  steps: AttemptSteps = NO_STEPS
): Promise<RedisTestResponse> {
  const started = performance.now();
  const secrets = [target.password, target.sshPassword].filter(
    (secret): secret is string => typeof secret === 'string' && secret !== ''
  );
  let tunnel: TunnelInfo | null = null;
  let connection: RedisConnection | null = null;
  try {
    // An SSH failure and a host-key refusal keep their own error: the route keeps its cause.
    tunnel = target.config.ssh
      ? await steps('tunnel', () => openRedisTunnel(tunnels, target, signal), {
          transport: 'ssh'
        })
      : null;
    try {
      const endpoint = redisEndpointOf(target, tunnel, await redisTlsFilesOf(target.config.tls));
      const opened = await steps(
        'connect',
        () =>
          RedisConnection.open(endpoint, {
            connectTimeoutMs: target.config.connectTimeoutMs,
            clientName: REDIS_TEST_CLIENT_NAME,
            signal
          }),
        { transport: endpoint.tls ? 'tls' : 'direct' }
      );
      connection = opened;
      const facts = await factsOf(opened, secrets);
      const notices = noticesOf(facts);
      const user = await userOf(opened, target.config.username, secrets);
      await steps('select-target', () => selectDatabase(opened, target.config.database, secrets));
      const guard =
        target.config.accessMode === 'read-only'
          ? await guardOf(opened, facts, user.name, secrets)
          : null;
      return {
        providerId: REDIS_PROVIDER_ID,
        serverKind: facts.kind,
        serverVersion: facts.version,
        role: facts.role,
        user,
        database: target.config.database,
        connectionTimeMs: Math.round(performance.now() - started),
        notices,
        guard
      };
    } catch (error) {
      throw signal.aborted ? signal.reason : redisConnectError(error, target);
    }
  } finally {
    connection?.close();
    await tunnel?.close().catch(() => {});
  }
}
