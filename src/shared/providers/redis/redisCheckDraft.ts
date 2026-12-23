/**
 * The read draft that checks the keys of a write with an unknown outcome: per key the write names,
 * `TYPE`, `PTTL` and one bounded read of the write's family. Reads only, never the write (the
 * console has no comments, so a write line would run); it opens in a console tab and runs nothing.
 * Keys come from the write commands' key places, once each. The family comes from the name (`SET`
 * and kin a string, `H…` a hash; geo is a sorted set, HyperLogLog a string); DEL, EXPIRE and RENAME
 * get no third line, since `TYPE` already says `none`. Keys show as redis-cli reads them
 * (`redisCliQuoteText`).
 */
import { redisCliQuoteText } from './redisBytesText';
import { classifyRedisCommand } from './redisClassify';
import { tokenizeRedisText } from './redisTokens';

export type RedisCheckFamily = 'string' | 'hash' | 'list' | 'set' | 'zset' | 'stream' | 'json';

export interface RedisCheckKey {
  key: Uint8Array;
  family: RedisCheckFamily | null;
}

/** The most keys one draft names. */
export const CHECK_KEYS_MAX = 10;

const STRING_WRITES = new Set([
  'SET',
  'SETEX',
  'PSETEX',
  'SETNX',
  'SETRANGE',
  'APPEND',
  'INCR',
  'DECR',
  'INCRBY',
  'DECRBY',
  'INCRBYFLOAT',
  'GETSET',
  'GETDEL',
  'GETEX',
  'MSET',
  'MSETNX',
  'SETBIT',
  'BITFIELD',
  'BITOP'
]);
const LIST_WRITES = new Set([
  'RPUSH',
  'RPUSHX',
  'RPOP',
  'RPOPLPUSH',
  'BLPOP',
  'BRPOP',
  'BLMOVE',
  'BRPOPLPUSH',
  'BLMPOP'
]);
const SET_WRITES = new Set([
  'SADD',
  'SREM',
  'SPOP',
  'SMOVE',
  'SINTERSTORE',
  'SUNIONSTORE',
  'SDIFFSTORE'
]);
const ZSET_BLOCKING = new Set(['BZPOPMIN', 'BZPOPMAX', 'BZMPOP']);

/** The family of a write command's name, or null for a write of the key itself. */
export function redisWriteFamily(name: string): RedisCheckFamily | null {
  // PFADD and PFMERGE write a HyperLogLog, which Redis keeps as a string.
  if (STRING_WRITES.has(name) || name.startsWith('PF')) return 'string';
  // GEOADD and GEOSEARCHSTORE write a geo set, which Redis keeps as a sorted set.
  if (name.startsWith('GEO')) return 'zset';
  if (name.startsWith('JSON.')) return 'json';
  if (LIST_WRITES.has(name) || name.startsWith('L')) return 'list';
  if (SET_WRITES.has(name)) return 'set';
  if (ZSET_BLOCKING.has(name) || name.startsWith('Z')) return 'zset';
  if (name.startsWith('H')) return 'hash';
  if (name.startsWith('X')) return 'stream';
  return null;
}

const same = (a: Uint8Array, b: Uint8Array) =>
  a.length === b.length && a.every((byte, i) => byte === b[i]);

/** The keys a text's write commands name, once each, in order, with the family of the write. */
export function redisWrittenKeys(text: string): RedisCheckKey[] {
  const found: RedisCheckKey[] = [];
  for (const line of tokenizeRedisText(text)) {
    if (!line.ok) continue;
    const command = classifyRedisCommand(line.args);
    if (!command.ok || command.commandClass !== 'write') continue;
    const family = redisWriteFamily(command.name);
    for (const at of command.keys) {
      const key = line.args[at];
      if (!key) continue;
      const known = found.find((one) => same(one.key, key));
      if (!known) found.push({ key, family });
      else if (known.family === null) known.family = family;
    }
  }
  return found;
}

/** The bounded read of each family: a page, a range or a type, never a whole value. */
function readOf(key: string, family: RedisCheckFamily): string {
  switch (family) {
    case 'string':
      return `GETRANGE ${key} 0 255`;
    case 'hash':
      return `HSCAN ${key} 0 COUNT 20`;
    case 'list':
      return `LRANGE ${key} 0 19`;
    case 'set':
      return `SSCAN ${key} 0 COUNT 20`;
    case 'zset':
      return `ZRANGE ${key} 0 19 WITHSCORES`;
    case 'stream':
      return `XREVRANGE ${key} + - COUNT 10`;
    case 'json':
      return `JSON.TYPE ${key} $`;
  }
}

/** The draft's text: `TYPE`, `PTTL` and the bounded read of each key, a blank line between keys. */
export function redisCheckDraftText(keys: readonly RedisCheckKey[]): string {
  return keys
    .map(({ key, family }) => {
      const quoted = redisCliQuoteText(key);
      const lines = [`TYPE ${quoted}`, `PTTL ${quoted}`];
      if (family) lines.push(readOf(quoted, family));
      return lines.join('\n');
    })
    .join('\n\n');
}
