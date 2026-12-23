/**
 * The Redis Cluster Monitor's parsers: INFO's whole text, `CLIENT LIST`'s lines and the
 * `SLOWLOG GET` reply. Pure, so the unit tests read real server texts.
 *
 * INFO's format is `key:value` lines under `# Section` headers. A value that is a number goes in
 * `info` by its name; the few text values the cards read go in `text`. A field the server did not
 * send is absent, never 0, so a card prints a dash for it.
 */

import type {
  RedisClient,
  RedisKeyspace,
  RedisMonitorReplication,
  RedisMonitorServer,
  RedisReplica,
  RedisSlowEntry
} from '@shared/providers/monitor/monitorWireRedis';
import { type RedisReply, replyText } from '../client/redisReplies';
import { redisArgsDisplay } from '../run/redisRedaction';

/** The text fields of INFO the cards and the header read. */
const TEXT_FIELDS = new Set([
  'redis_version',
  'valkey_version',
  'server_name',
  'redis_mode',
  'server_mode',
  'role',
  'run_id',
  'maxmemory_policy',
  'rdb_last_bgsave_status',
  'aof_last_write_status',
  'aof_last_bgrewrite_status',
  'master_host',
  'master_link_status'
]);

/** The `key=value` pairs of one INFO value, as `db0:keys=1,expires=0`. */
function pairsOf(value: string): Map<string, string> {
  const pairs = new Map<string, string>();
  for (const part of value.split(',')) {
    const eq = part.indexOf('=');
    if (eq > 0) pairs.set(part.slice(0, eq), part.slice(eq + 1));
  }
  return pairs;
}

const numberOrNull = (text: string | undefined): number | null => {
  if (text === undefined || text === '') return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
};

export interface ParsedInfo {
  server: Omit<RedisMonitorServer, 'endpoint'>;
  info: Record<string, number>;
  text: Record<string, string>;
  keyspace: RedisKeyspace[];
  replication: RedisMonitorReplication | null;
}

/** INFO's whole text (plain `INFO`, which Redis 6.2 and newer answer with the default sections). */
export function parseInfo(body: string): ParsedInfo {
  const info: Record<string, number> = {};
  const text: Record<string, string> = {};
  const keyspace: RedisKeyspace[] = [];
  const replicas: RedisReplica[] = [];
  for (const line of body.split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon <= 0 || line.startsWith('#')) continue;
    const key = line.slice(0, colon);
    const value = line.slice(colon + 1).trim();
    const keyspaceDb = /^db(\d+)$/.exec(key);
    if (keyspaceDb) {
      const pairs = pairsOf(value);
      keyspace.push({
        db: Number(keyspaceDb[1]),
        keys: numberOrNull(pairs.get('keys')) ?? 0,
        expires: numberOrNull(pairs.get('expires')) ?? 0,
        avgTtlMs: numberOrNull(pairs.get('avg_ttl'))
      });
      continue;
    }
    if (/^slave\d+$/.test(key)) {
      // `slaveN:ip=10.0.0.2,port=6379,state=online,offset=1234,lag=0`; Valkey writes the same.
      const pairs = pairsOf(value);
      const ip = pairs.get('ip') ?? '?';
      const port = pairs.get('port');
      replicas.push({
        address: port ? `${ip}:${port}` : ip,
        state: pairs.get('state') ?? null,
        offset: numberOrNull(pairs.get('offset')),
        lagSeconds: numberOrNull(pairs.get('lag'))
      });
      continue;
    }
    const asNumber = numberOrNull(value);
    if (asNumber !== null && !TEXT_FIELDS.has(key)) info[key] = asNumber;
    if (TEXT_FIELDS.has(key)) text[key] = value;
  }

  const roleText = text['role'];
  const role = roleText === 'master' ? 'master' : roleText === 'slave' ? 'replica' : null;
  // Valkey 8 names it `server_mode`.
  const modeText = text['redis_mode'] ?? text['server_mode'];
  const mode =
    modeText === 'standalone' || modeText === 'cluster' || modeText === 'sentinel'
      ? modeText
      : null;
  const server: ParsedInfo['server'] = {
    serverName: text['server_name'] === 'valkey' ? 'valkey' : 'redis',
    version: text['valkey_version'] ?? text['redis_version'] ?? null,
    mode,
    role,
    uptimeSeconds: info['uptime_in_seconds'] ?? null,
    runId: text['run_id'] ?? null,
    loading: info['loading'] === 1
  };
  const replication: RedisMonitorReplication | null =
    role === null
      ? null
      : {
          role,
          replicas,
          masterOffset: info['master_repl_offset'] ?? null,
          master:
            role === 'replica'
              ? {
                  host: text['master_host'] ?? null,
                  linkUp:
                    text['master_link_status'] === undefined
                      ? null
                      : text['master_link_status'] === 'up',
                  lastIoSecondsAgo: info['master_last_io_seconds_ago'] ?? null,
                  syncInProgress:
                    info['master_sync_in_progress'] === undefined
                      ? null
                      : info['master_sync_in_progress'] === 1,
                  offset: info['slave_repl_offset'] ?? null
                }
              : null
        };
  return { server, info, text, keyspace, replication };
}

/** The `key=value` fields of one `CLIENT LIST` line. A client name holds no space. */
function clientFields(line: string): Map<string, string> {
  const fields = new Map<string, string>();
  for (const part of line.split(' ')) {
    const eq = part.indexOf('=');
    if (eq > 0) fields.set(part.slice(0, eq), part.slice(eq + 1));
  }
  return fields;
}

/** One client of `CLIENT LIST`, or null for a line with no `id`. */
export function clientOf(line: string): RedisClient | null {
  const f = clientFields(line.trim());
  const id = f.get('id');
  if (!id) return null;
  const text = (name: string) => {
    const value = f.get(name);
    return value === undefined || value === '' ? null : value;
  };
  const libName = text('lib-name');
  const libVer = text('lib-ver');
  return {
    id,
    addr: text('addr'),
    name: text('name'),
    user: text('user'),
    db: numberOrNull(f.get('db')),
    ageSeconds: numberOrNull(f.get('age')),
    idleSeconds: numberOrNull(f.get('idle')),
    flags: text('flags'),
    cmd: text('cmd'),
    memoryBytes: numberOrNull(f.get('tot-mem')),
    lib: libName ? (libVer ? `${libName} ${libVer}` : libName) : null
  };
}

/** Whether a client waits in a blocking command (`BLPOP`, `XREAD BLOCK`, ...): flag `b`. */
export const isBlocked = (client: RedisClient): boolean => client.flags?.includes('b') === true;

/** Monghoul's own connections: the browse, monitor and kill ones, by their names. */
export const isMonghoulClient = (client: RedisClient): boolean =>
  client.name?.startsWith('monghoul-') === true;

/** The most clients the Live list sends (as PostgreSQL's and ClickHouse's 500). */
export const LIVE_CLIENTS_MAX = 500;

/**
 * The Live list: every client but Monghoul's own and the monitor's (by its own id too, so a user
 * client named `monghoul-*` is the only one a name hides), the blocked first, then the longest
 * idle; at most `LIVE_CLIENTS_MAX`.
 */
export function liveClients(
  body: string,
  ownId: string | null
): { clients: RedisClient[]; truncated: boolean } {
  const all = body
    .split(/\r?\n/)
    .map(clientOf)
    .filter((client): client is RedisClient => client !== null)
    .filter((client) => client.id !== ownId && !isMonghoulClient(client));
  all.sort((a, b) => {
    const blocked = Number(isBlocked(b)) - Number(isBlocked(a));
    return blocked !== 0 ? blocked : (b.idleSeconds ?? 0) - (a.idleSeconds ?? 0);
  });
  return { clients: all.slice(0, LIVE_CLIENTS_MAX), truncated: all.length > LIVE_CLIENTS_MAX };
}

const itemsOf = (reply: RedisReply | undefined): RedisReply[] =>
  reply && (reply.kind === 'array' || reply.kind === 'set' || reply.kind === 'push')
    ? reply.items
    : [];

const integerOf = (reply: RedisReply | undefined): number | null =>
  reply && (reply.kind === 'integer' || reply.kind === 'bignum') ? numberOrNull(reply.text) : null;

const bytesOf = (reply: RedisReply): Uint8Array =>
  'bytes' in reply ? reply.bytes : new TextEncoder().encode(replyText(reply));

/**
 * `SLOWLOG GET`: each entry is `[id, unix seconds, microseconds, [args...], client, name]`, the
 * last two since Redis 4.0. The arguments show through `redisArgsDisplay`.
 */
export function parseSlowLog(reply: RedisReply): RedisSlowEntry[] {
  const entries: RedisSlowEntry[] = [];
  for (const entry of itemsOf(reply)) {
    const parts = itemsOf(entry);
    const id = integerOf(parts[0]);
    const unix = integerOf(parts[1]);
    const micros = integerOf(parts[2]);
    if (id === null || micros === null) continue;
    const args = itemsOf(parts[3]).map(bytesOf);
    const client = parts[4] ? replyText(parts[4]) : '';
    const name = parts[5] ? replyText(parts[5]) : '';
    entries.push({
      id,
      time: unix === null ? null : new Date(unix * 1000).toISOString(),
      durationMicros: micros,
      command: redisArgsDisplay(args),
      client: client === '' ? null : client,
      clientName: name === '' ? null : name
    });
  }
  return entries;
}
