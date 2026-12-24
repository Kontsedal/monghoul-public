import type { RedisRead } from '@sidecar/providers/redis/catalog/redisCatalog';
import type { RedisArgument, RedisReply } from '@sidecar/providers/redis/client/redisReplies';

/**
 * A fake Redis server for the key inspector's unit tests: a table of keys by their bytes, the
 * answers of the commands the readers send, and every command it got. `hook` answers a command
 * first; it can change the table, so a later command of the same read sees a key that changed or
 * went away. A command it does not know answers `ERR unknown command`.
 */

const enc = new TextEncoder();
export const simple = (text: string): RedisReply => ({ kind: 'simple', bytes: enc.encode(text) });
export const bulk = (value: string | Uint8Array): RedisReply => ({
  kind: 'bulk',
  bytes: typeof value === 'string' ? enc.encode(value) : value
});
export const int = (n: number | string): RedisReply => ({ kind: 'integer', text: String(n) });
export const err = (text: string): RedisReply => ({ kind: 'error', bytes: enc.encode(text) });
export const NULL: RedisReply = { kind: 'null' };
export const NOPERM = err('NOPERM No permissions to access a key');
export const WRONGTYPE = err('WRONGTYPE Operation against a key holding the wrong kind of value');

export const b64 = (key: string | Uint8Array) => Buffer.from(key).toString('base64');

export interface FakeKey {
  type: string;
  pttl?: number;
  encoding?: string;
  /** A string's bytes. */
  value?: Uint8Array;
  /** The count the size command answers, when the type is not a string or a hash or a set. */
  size?: number;
  memory?: number;
  /** A hash's fields and values, in the order `HSCAN` walks them. */
  fields?: [Uint8Array, Uint8Array][];
  /** A field's TTL in ms by the field's text; a field not listed has none. */
  ttls?: Record<string, number>;
  /** A set's members, in the order `SSCAN` walks them. */
  members?: Uint8Array[];
  /** A list's items. */
  items?: Uint8Array[];
  /** A sorted set's members by rank, with each score as the server's text. */
  scores?: [Uint8Array, string][];
  /** A stream's entries by ID, each with its field and value pairs. */
  entries?: [string, [string | Uint8Array, string | Uint8Array][]][];
  /** A stream's groups, each with its consumers. */
  groups?: FakeGroup[];
  /** A JSON document's text, as the server keeps it. */
  json?: string;
}

export interface FakeGroup {
  name: string;
  pending: number;
  lastId: string;
  /** Left out as a Redis before 7.0 does when not set. */
  entriesRead?: number;
  lag?: number | null;
  consumers: { name: string; pending: number; idle: number }[];
}

/** A RESP3 map of names to replies. */
export const mapOf = (fields: [string, RedisReply][]): RedisReply => ({
  kind: 'map',
  entries: fields.map(([name, value]) => [bulk(name), value])
});

/** Whether entry ID `a` is after `b`. */
const after = (a: string, b: string) => {
  const [am, as] = a.split('-').map(BigInt) as [bigint, bigint];
  const [bm, bs] = b.split('-').map(BigInt) as [bigint, bigint];
  return am > bm || (am === bm && as > bs);
};

/** The items of `list` from `start` to `stop`, both included, as `LRANGE` and `ZRANGE` take them. */
const range = <T>(list: readonly T[], words: Words) =>
  list.slice(Number(words[2]), Number(words[3]) + 1);

/**
 * One `HSCAN` or `SSCAN` call over `items`: the cursor is the place in the list, `COUNT` the items
 * of the batch, and the last batch answers cursor `0`.
 */
function scanReply(words: Words, items: readonly Uint8Array[], per: number): RedisReply {
  const start = Number(words[2]);
  const count = Number(words[4] ?? 10) * per;
  const end = Math.min(items.length, start + count);
  return {
    kind: 'array',
    items: [
      bulk(end >= items.length ? '0' : String(end)),
      { kind: 'array', items: items.slice(start, end).map((item) => bulk(item)) }
    ]
  };
}

/** A command as the test reads it: words, with a key or a value as its UTF-8 text. */
export type Words = string[];

export function inspectorServer(
  keys: Map<string, FakeKey>,
  hook?: (words: Words, args: readonly RedisArgument[]) => RedisReply | undefined
) {
  const calls: Words[][] = [];
  const keyOf = (arg: RedisArgument | undefined) =>
    arg === undefined ? undefined : keys.get(b64(arg));
  const answer = (args: readonly RedisArgument[]): RedisReply => {
    const words = args.map((arg) => (typeof arg === 'string' ? arg : Buffer.from(arg).toString()));
    const hooked = hook?.(words, args);
    if (hooked) return hooked;
    const [name] = words;
    const key = keyOf(
      name === 'OBJECT' || name === 'MEMORY' || name === 'XINFO' || name === 'JSON.DEBUG'
        ? args[2]
        : args[1]
    );
    switch (name) {
      case 'TYPE':
        return simple(key?.type ?? 'none');
      case 'PTTL':
        return int(key ? (key.pttl ?? -1) : -2);
      case 'OBJECT':
        return key?.encoding ? bulk(key.encoding) : NULL;
      case 'MEMORY':
        return key ? int(key.memory ?? 64) : NULL;
      case 'STRLEN':
        if (key && key.type !== 'string') return WRONGTYPE;
        return int(key?.value?.length ?? 0);
      case 'HLEN':
        if (key?.fields) return int(key.fields.length);
        return int(key?.size ?? 0);
      case 'SCARD':
        if (key?.members) return int(key.members.length);
        return int(key?.size ?? 0);
      case 'HSCAN':
        if (key && key.type !== 'hash') return WRONGTYPE;
        return scanReply(words, (key?.fields ?? []).flat(), 2);
      case 'SSCAN':
        if (key && key.type !== 'set') return WRONGTYPE;
        return scanReply(words, key?.members ?? [], 1);
      case 'HPTTL': {
        const names = words.slice(4);
        return {
          kind: 'array',
          items: names.map((name) => {
            const known = key?.fields?.some(([field]) => Buffer.from(field).toString() === name);
            return int(known ? (key?.ttls?.[name] ?? -1) : -2);
          })
        };
      }
      case 'LLEN':
        if (key?.items) return int(key.items.length);
        return int(key?.size ?? 0);
      case 'ZCARD':
        if (key?.scores) return int(key.scores.length);
        return int(key?.size ?? 0);
      case 'LRANGE':
        if (key && key.type !== 'list') return WRONGTYPE;
        return { kind: 'array', items: range(key?.items ?? [], words).map((item) => bulk(item)) };
      case 'ZRANGE':
        // RESP3's pairs, a double score each.
        if (key && key.type !== 'zset') return WRONGTYPE;
        return {
          kind: 'array',
          items: range(key?.scores ?? [], words).map(([member, score]) => ({
            kind: 'array',
            items: [bulk(member), { kind: 'double', text: score }]
          }))
        };
      case 'XRANGE': {
        if (key && key.type !== 'stream') return WRONGTYPE;
        const from = words[2] as string;
        const all = key?.entries ?? [];
        const listed = from === '-' ? all : all.filter(([id]) => after(id, from.slice(1)));
        return {
          kind: 'array',
          items: listed.slice(0, Number(words[5])).map(([id, pairs]) => ({
            kind: 'array',
            items: [bulk(id), { kind: 'array', items: pairs.flat().map((part) => bulk(part)) }]
          }))
        };
      }
      case 'XINFO': {
        if (key?.type !== 'stream') return err('ERR no such key');
        const groups = key.groups ?? [];
        if (words[1] === 'STREAM') {
          return mapOf([
            ['length', int(key.entries?.length ?? 0)],
            ['groups', int(groups.length)]
          ]);
        }
        if (words[1] === 'GROUPS') {
          return {
            kind: 'array',
            items: groups.map((group) =>
              mapOf([
                ['name', bulk(group.name)],
                ['consumers', int(group.consumers.length)],
                ['pending', int(group.pending)],
                ['last-delivered-id', bulk(group.lastId)],
                ...(group.entriesRead === undefined
                  ? []
                  : ([
                      ['entries-read', int(group.entriesRead)],
                      ['lag', group.lag === null ? NULL : int(group.lag ?? 0)]
                    ] as [string, RedisReply][]))
              ])
            )
          };
        }
        const group = groups.find((each) => each.name === words[3]);
        return {
          kind: 'array',
          items: (group?.consumers ?? []).map((consumer) =>
            mapOf([
              ['name', bulk(consumer.name)],
              ['pending', int(consumer.pending)],
              ['idle', int(consumer.idle)]
            ])
          )
        };
      }
      case 'JSON.TYPE':
        return simple(Array.isArray(JSON.parse(key?.json ?? 'null')) ? 'array' : 'object');
      case 'JSON.DEBUG':
        return int(new TextEncoder().encode(key?.json ?? '').length);
      case 'JSON.GET':
        return key?.json === undefined ? NULL : bulk(key.json);
      case 'JSON.OBJKEYS': {
        const root = JSON.parse(key?.json ?? 'null');
        return {
          kind: 'array',
          items: [
            root && typeof root === 'object' && !Array.isArray(root)
              ? { kind: 'array', items: Object.keys(root).map((name) => bulk(name)) }
              : NULL
          ]
        };
      }
      case 'XLEN':
        if (key?.entries) return int(key.entries.length);
        return int(key?.size ?? 0);
      case 'GETRANGE': {
        if (key && key.type !== 'string') return WRONGTYPE;
        const start = Number(words[2]);
        const end = Number(words[3]);
        return bulk((key?.value ?? new Uint8Array()).subarray(start, end + 1));
      }
      default:
        return err(`ERR unknown command '${name}'`);
    }
  };
  const read: RedisRead = async (_database, commands) => {
    calls.push(
      commands.map((args) =>
        args.map((arg) => (typeof arg === 'string' ? arg : Buffer.from(arg).toString()))
      )
    );
    return commands.map(answer);
  };
  /** The command names of each read, such as `[['TYPE', 'PTTL', 'OBJECT'], [...]]`. */
  const names = () => calls.map((read) => read.map((words) => words[0]));
  return { read, calls, names };
}

/** A table of keys from their text. */
export const keysOf = (entries: Record<string, FakeKey>) =>
  new Map(Object.entries(entries).map(([key, value]) => [b64(key), value]));
