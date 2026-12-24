/**
 * One console command classed as the server reads it. Pure: the table and arguments decide, and the
 * server's own list is a second check before the send (`redisServerCommands.ts`). The table gives
 * class and marks; seven more facts come from walking the options word by word (a key may be named
 * `COUNT` or `STORE`): SORT writes only with `STORE` and is otherwise a slow read; `MEMORY USAGE`
 * takes `SAMPLES` 1 to 50; `COPY ... DB` reaches another database; a random read's negative count
 * stops at -10,000; `LRANGE`, `ZRANGE` and `ZREVRANGE` of `0 -1` read a whole key; a SCAN `COUNT`
 * over 5,000 and a blocking time are adjusted by the run. The classifier never rewrites an
 * argument, and refusals name none.
 */
import { redisKeyPositions } from '@shared/providers/redis/redisCommandKeys';
import {
  lookupRedisCommand,
  REDIS_REFUSAL_WORDS,
  type RedisCommandEntry,
  redisCommandName
} from '@shared/providers/redis/redisCommandTable';
import type {
  RedisCommandClass,
  RedisRefusalCode
} from '@shared/providers/redis/redisCommandTypes';
import { RD_SCAN_COUNT } from '@shared/providers/redis/redisLimits';

/** A change the run makes to an argument before it sends, and says so. */
type RedisAdjust =
  { kind: 'count-cap'; at: number; to: string } | { kind: 'block-time'; at: number };

export type RedisClassified =
  | {
      ok: true;
      /** The table's name, such as `CONFIG GET`. */
      name: string;
      entry: RedisCommandEntry;
      commandClass: RedisCommandClass;
      /** It reads a whole key: it runs with a notice. */
      slow: boolean;
      /** It waits: its time is in `adjust`. */
      blocking: boolean;
      adjust: RedisAdjust[];
      /** The places of its keys. */
      keys: number[];
    }
  | { ok: false; code: RedisRefusalCode; text: string };

const refuse = (code: RedisRefusalCode): RedisClassified => ({
  ok: false,
  code,
  text: REDIS_REFUSAL_WORDS[code]
});

const wordAt = (args: readonly Uint8Array[], at: number) =>
  args[at] === undefined ? null : redisCommandName(args[at]);

/** A count as the server reads one: no sign, no leading zero, or null. */
function countAt(args: readonly Uint8Array[], at: number): number | null {
  const text = wordAt(args, at);
  return text !== null && /^(0|[1-9][0-9]{0,15})$/.test(text) ? Number(text) : null;
}

/** `MEMORY USAGE key [SAMPLES n]`: SAMPLES from 1 to 50 only (the card's rule). */
function memorySamplesRefused(args: readonly Uint8Array[]): boolean {
  for (let at = 3; at < args.length; at += 2) {
    if (wordAt(args, at) !== 'SAMPLES') continue;
    const samples = countAt(args, at + 1);
    if (samples === null || samples < 1 || samples > 50) return true;
  }
  return false;
}

/**
 * `COPY source destination [DB index] [REPLACE]`: the DB option reaches another database. Each
 * place after the destination is an option or DB's index, so a DB word anywhere there refuses.
 */
const copyReachesDatabase = (args: readonly Uint8Array[]) =>
  args.slice(3).some((arg) => redisCommandName(arg) === 'DB');

/** The place of a SCAN's COUNT over the bound, walking its options from `from`. */
function countOverBound(args: readonly Uint8Array[], from: number): number | null {
  for (let at = from; at < args.length; ) {
    const word = wordAt(args, at);
    if (word === 'COUNT') {
      const count = countAt(args, at + 1);
      if (count !== null && count > RD_SCAN_COUNT.max) return at + 1;
      at += 2;
    } else if (word === 'MATCH' || word === 'TYPE') at += 2;
    else if (word === 'NOVALUES') at += 1;
    else return null;
  }
  return null;
}

/** The place of XREAD's or XREADGROUP's BLOCK time, walking the options before STREAMS. */
function blockOptionAt(args: readonly Uint8Array[]): number | null {
  for (let at = 1; at < args.length; ) {
    const word = wordAt(args, at);
    if (word === 'BLOCK') return at + 1 < args.length ? at + 1 : null;
    if (word === 'GROUP') at += 3;
    else if (word === 'COUNT' || word === 'CLAIM') at += 2;
    else if (word === 'NOACK') at += 1;
    else return null;
  }
  return null;
}

/** LRANGE, ZRANGE and ZREVRANGE of `0 -1` read the whole key; ZRANGE by score or lex does not. */
function readsWholeRange(name: string, args: readonly Uint8Array[]): boolean {
  if (name !== 'LRANGE' && name !== 'ZRANGE' && name !== 'ZREVRANGE') return false;
  if (wordAt(args, 2) !== '0' || wordAt(args, 3) !== '-1') return false;
  return !args.slice(4).some((arg) => {
    const word = redisCommandName(arg);
    return word === 'BYSCORE' || word === 'BYLEX';
  });
}

/** The most a random read's negative count asks for: it repeats members. */
const RANDOM_COUNT_LIMIT = 10_000;
const RANDOM_READS = new Set(['SRANDMEMBER', 'HRANDFIELD', 'ZRANDMEMBER']);

/** A negative count past the limit: the server would build that many replies from any key. */
function randomCountRefused(name: string, args: readonly Uint8Array[]): boolean {
  if (!RANDOM_READS.has(name)) return false;
  const text = wordAt(args, 2);
  return text !== null && /^-[0-9]+$/.test(text) && Number(text.slice(1)) > RANDOM_COUNT_LIMIT;
}

/** The first place of each scan command's options. */
const SCAN_OPTIONS: Readonly<Record<string, number>> = { SCAN: 2, HSCAN: 3, SSCAN: 3, ZSCAN: 3 };

/** One command's arguments, its name first, classed. */
export function classifyRedisCommand(args: readonly Uint8Array[]): RedisClassified {
  if (args.length === 0 || args[0]?.length === 0) return refuse('no-command');
  const read = lookupRedisCommand(args);
  if ('refusal' in read) return refuse(read.refusal);
  const { entry } = read;
  const name = entry.name;
  if (name === 'MEMORY USAGE' && memorySamplesRefused(args)) return refuse('memory-samples');
  if (name === 'COPY' && copyReachesDatabase(args)) return refuse('database');
  if (randomCountRefused(name, args)) return refuse('random-count');
  const keys = redisKeyPositions(name, entry.keys, args);
  // SORT writes only with STORE, whose key is the second place.
  const commandClass =
    entry.marks.byArgs && name === 'SORT' && keys.length < 2 ? 'read' : entry.commandClass;
  const adjust: RedisAdjust[] = [];
  const scanFrom = SCAN_OPTIONS[name];
  if (scanFrom !== undefined) {
    const at = countOverBound(args, scanFrom);
    if (at !== null) adjust.push({ kind: 'count-cap', at, to: String(RD_SCAN_COUNT.max) });
  }
  const block = entry.marks.blocking;
  const blockAt =
    block === undefined
      ? null
      : block === 'last'
        ? args.length - 1
        : block === 'BLOCK'
          ? blockOptionAt(args)
          : block;
  if (blockAt !== null && blockAt < args.length) adjust.push({ kind: 'block-time', at: blockAt });
  return {
    ok: true,
    name,
    entry,
    commandClass,
    // SORT without STORE reads the whole key, as the card says.
    slow:
      entry.marks.slow === true ||
      readsWholeRange(name, args) ||
      (name === 'SORT' && commandClass === 'read'),
    blocking: adjust.some((change) => change.kind === 'block-time'),
    adjust,
    keys
  };
}
