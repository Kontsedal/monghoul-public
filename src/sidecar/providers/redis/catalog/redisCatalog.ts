/**
 * The databases of a Redis server. A pure reader over a `RedisRead`, so a unit test runs it on
 * scripted replies.
 *
 * - **The count** is `CONFIG GET databases`. A user that may not run CONFIG gets 16, or more when
 *   the keyspace or the profile names a higher index, and the page says the server may have more.
 *   On the fixture `SELECT 16` is out of range, so 16 is the real count there.
 * - **The key counts** come from `INFO keyspace`, which lists the databases with keys. A user that
 *   may not run INFO gets a `SELECT i` and `DBSIZE` pair for each database, up to
 *   `RD_DBSIZE_PROBE_MAX`, in one read; `DBSIZE` gives no expire count. A `SELECT` the server
 *   refuses means the database does not exist, and its `DBSIZE` is the one before, so it is not
 *   read. The profile's own database is always probed.
 * - **No counts.** A user that may run neither INFO nor `DBSIZE` gets the source `none`, not a
 *   failure, so the tree still shows the own database.
 */
import type { RedisCountSource } from '@shared/providers/redis/redisCatalog';
import { RD_DBSIZE_PROBE_MAX } from '@shared/providers/redis/redisLimits';
import { type RedisArgument, type RedisReply, replyText } from '../client/redisReplies';

/** One read on the browse connection: the replies of the commands, after `SELECT database`. */
export type RedisRead = (
  database: number,
  commands: readonly (readonly RedisArgument[])[]
) => Promise<RedisReply[]>;

/** A database with keys, as the server counted it. */
export interface RedisListedDatabase {
  index: number;
  keys: number;
  expires: number;
}

export interface RedisDatabaseFacts {
  databases: number;
  /** `CONFIG GET databases` was refused. */
  assumed: boolean;
  counts: RedisCountSource;
  /** The databases below this index were counted; the own one is counted too. */
  counted: number;
  /** The databases with keys, by index. */
  listed: RedisListedDatabase[];
}

/** The server's default when it does not say. */
const DEFAULT_DATABASES = 16;

/** The value of `databases` in a `CONFIG GET` reply: a RESP3 map or RESP2's flat array. */
export function configDatabases(reply: RedisReply | undefined): number | null {
  if (!reply || reply.kind === 'error') return null;
  const pairs: [RedisReply, RedisReply | undefined][] =
    reply.kind === 'map'
      ? reply.entries
      : reply.kind === 'array'
        ? reply.items.flatMap((item, i, all) => (i % 2 === 0 ? [[item, all[i + 1]]] : []))
        : [];
  const value = pairs.find(([key]) => replyText(key) === 'databases')?.[1];
  const count = value ? Number(replyText(value)) : Number.NaN;
  return Number.isSafeInteger(count) && count > 0 ? count : null;
}

/** The `dbN:keys=K,expires=E,...` lines of `INFO keyspace`; other fields are read by name. */
export function keyspaceOf(text: string): RedisListedDatabase[] {
  const listed: RedisListedDatabase[] = [];
  for (const line of text.split(/\r?\n/)) {
    const match = /^db(\d+):(.*)$/.exec(line.trim());
    if (!match) continue;
    const fields = new Map(
      (match[2] ?? '').split(',').map((pair) => pair.split('=') as [string, string])
    );
    listed.push({
      index: Number(match[1]),
      keys: Number(fields.get('keys') ?? 0),
      expires: Number(fields.get('expires') ?? 0)
    });
  }
  return listed.sort((a, b) => a.index - b.index);
}

/** The databases of the server, read on the profile's own database `own`. */
export async function readRedisDatabases(
  read: RedisRead,
  own: number
): Promise<RedisDatabaseFacts> {
  const [config, info] = await read(own, [
    ['CONFIG', 'GET', 'databases'],
    ['INFO', 'keyspace']
  ]);
  const configured = configDatabases(config);
  const keyspace = info && info.kind !== 'error' ? keyspaceOf(replyText(info)) : null;
  const highest = Math.max(own, ...(keyspace ?? []).map((db) => db.index));
  const databases = configured ?? Math.max(DEFAULT_DATABASES, highest + 1);
  const assumed = configured === null;
  if (keyspace) return { databases, assumed, counts: 'info', counted: databases, listed: keyspace };
  const probed = Math.min(databases, RD_DBSIZE_PROBE_MAX);
  const indexes = Array.from({ length: probed }, (_, index) => index);
  if (own >= probed) indexes.push(own);
  const commands: string[][] = [];
  for (const index of indexes) commands.push(['SELECT', String(index)], ['DBSIZE']);
  const replies = await read(own, commands);
  const listed: RedisListedDatabase[] = [];
  for (const [at, index] of indexes.entries()) {
    const selected = replies[at * 2];
    const size = replies[at * 2 + 1];
    // A refused SELECT: no such database, and the DBSIZE after it counted the one before.
    if (!selected || selected.kind === 'error' || !size) continue;
    // A user that may not run DBSIZE either: nothing counts.
    if (size.kind === 'error') {
      return { databases, assumed, counts: 'none', counted: 0, listed: [] };
    }
    const keys = Number(replyText(size));
    if (keys > 0) listed.push({ index, keys, expires: 0 });
  }
  return { databases, assumed, counts: 'dbsize', counted: probed, listed };
}
