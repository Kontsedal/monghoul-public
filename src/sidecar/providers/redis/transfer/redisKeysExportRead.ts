/**
 * The read of one key for Export keys: its whole value with exact bytes, in pages of 500 items, on
 * the export's connection (the inspector's readers cut cells at 1 MiB, so it has its own walk and
 * shares their reply helpers). Each round ends with `TYPE`: `none` is gone, another type changed.
 * Lists and zsets read by index under `WATCH`. A changed key is read once more, then counted
 * `changed`. Over 32 MiB is `tooLarge`, with `connectionClosed` when the reply ended the connection
 * at the bound. Key states never throw; other server errors do.
 */
import type { RedisKeyFact } from '@shared/providers/redis/redisCatalog';
import {
  REDIS_EXPORT_TYPES,
  type RedisExportBytes,
  type RedisExportSkip,
  type RedisExportType,
  type RedisExportValue
} from '@shared/providers/redis/redisKeysExport';
import { RD_EXPORT } from '@shared/providers/redis/redisLimits';
import { readRedisKeyFacts } from '../catalog/redisKeyFacts';
import { batchOf } from '../catalog/redisScan';
import { RedisConnectionError, serverErrorOf } from '../client/redisErrors';
import { type RedisArgument, type RedisReply, replyText } from '../client/redisReplies';
import { replyPairs } from '../redisReaders/common';
import { bytesJson } from './redisKeysExportLines';

/** The commands of one round on the export's connection, in its database. */
export type ExportSend = (commands: readonly (readonly RedisArgument[])[]) => Promise<RedisReply[]>;

/** The bounds a key read takes. */
export interface ExportReadBounds {
  keyBytes: number;
  page: number;
  /** The export's deadline, in ms since the epoch: a walk ends at it. */
  deadlineAt?: number;
  now?: () => number;
}

/**
 * The export's deadline came during a key's read: the key is not written, and the export ends
 * `time` with a whole file.
 */
export class ExportDeadline extends Error {
  constructor() {
    super('The export reached its time limit.');
    this.name = 'ExportDeadline';
  }
}

export type ExportKeyRead =
  | { kind: 'key'; type: RedisExportType; value: RedisExportValue }
  | { kind: 'skipped'; why: RedisExportSkip; connectionClosed?: true };

/** The export type of a `TYPE` word, or null for a type Export keys does not write. */
export function exportTypeOf(word: string): RedisExportType | null {
  if (word === 'ReJSON-RL') return 'json';
  return word !== 'json' && (REDIS_EXPORT_TYPES as readonly string[]).includes(word)
    ? (word as RedisExportType)
    : null;
}

/** The type and `PTTL` of a page of keys (base64), before any value command goes out. */
export function readExportFacts(
  send: ExportSend,
  keys: readonly string[]
): Promise<RedisKeyFact[]> {
  return readRedisKeyFacts((_database, commands) => send(commands), 0, keys, false);
}

/** A key's read that ends: the key's state, not a failure of the export. */
class KeyStop extends Error {
  readonly why: RedisExportSkip;
  constructor(why: RedisExportSkip) {
    super('The read of the key stopped.');
    this.name = 'KeyStop';
    this.why = why;
  }
}

interface KeyWalk {
  send: ExportSend;
  key: Uint8Array;
  /** The `TYPE` word the walk reads as. */
  word: string;
  bounds: ExportReadBounds;
  signal: AbortSignal | undefined;
  /** The bytes the walk holds for the key. */
  held: number;
  /**
   * The walk's `WATCH` of the key: `ask` sends it with the first round, `on` while it holds, and
   * `off` when there is none (a user who may not send WATCH) or `EXEC` ended it.
   */
  watch?: 'ask' | 'on' | 'off';
}

const bytesOf = (reply: RedisReply): Uint8Array =>
  'bytes' in reply ? reply.bytes : new TextEncoder().encode(replyText(reply));

/** An error reply as the key's state, or a server error the export reports. */
function stopOf(reply: Extract<RedisReply, { kind: 'error' }>): Error {
  const text = Buffer.from(reply.bytes).toString('utf8');
  if (text.startsWith('NOPERM')) return new KeyStop('denied');
  if (text.startsWith('WRONGTYPE')) return new KeyStop('changed');
  return serverErrorOf(reply, []);
}

/** One round: the commands and a closing `TYPE`, which says the key is still the key read. */
async function round(walk: KeyWalk, commands: RedisArgument[][]): Promise<RedisReply[]> {
  walk.signal?.throwIfAborted();
  const { deadlineAt, now = Date.now } = walk.bounds;
  if (deadlineAt !== undefined && now() >= deadlineAt) throw new ExportDeadline();
  const asks = walk.watch === 'ask';
  const replies = await walk.send([
    ...(asks ? [['WATCH', walk.key]] : []),
    ...commands,
    ['TYPE', walk.key]
  ]);
  if (asks) {
    // A refused WATCH is no state of the key: the walk reads with the closing TYPE only.
    walk.watch = replies.shift()?.kind === 'error' ? 'off' : 'on';
  }
  const closing = replies.pop();
  if (closing?.kind === 'error') throw stopOf(closing);
  const word = closing ? replyText(closing) : 'none';
  if (word === 'none') throw new KeyStop('gone');
  if (word !== walk.word) throw new KeyStop('changed');
  for (const reply of replies) if (reply.kind === 'error') throw stopOf(reply);
  return replies;
}

/** Counts `bytes` against the key's cap. */
function hold(walk: KeyWalk, bytes: Uint8Array): RedisExportBytes {
  walk.held += bytes.length;
  if (walk.held > walk.bounds.keyBytes) throw new KeyStop('tooLarge');
  return bytesJson(bytes);
}

async function readString(walk: KeyWalk): Promise<RedisExportValue> {
  const [length] = await round(walk, [['STRLEN', walk.key]]);
  // STRLEN first, so a value over the cap is never sent.
  if (Number(length ? replyText(length) : '0') > walk.bounds.keyBytes)
    throw new KeyStop('tooLarge');
  const [value] = await round(walk, [['GET', walk.key]]);
  if (!value || value.kind === 'null') throw new KeyStop('gone');
  return hold(walk, bytesOf(value));
}

/**
 * `HSCAN` or `SSCAN` from cursor 0 to cursor 0. SCAN may repeat an item: it is written once.
 * `take` counts each new group against the cap as its page comes, so a key over 32 MiB stops
 * there and is never read whole.
 */
async function scanAll(
  walk: KeyWalk,
  name: 'HSCAN' | 'SSCAN',
  step: number,
  take: (group: Uint8Array[]) => void
): Promise<void> {
  const seen = new Set<string>();
  let cursor = '0';
  do {
    const [reply] = await round(walk, [
      [name, walk.key, cursor, 'COUNT', String(walk.bounds.page)]
    ]);
    const batch = batchOf(reply);
    for (let at = 0; at + step <= batch.keys.length; at += step) {
      const group = batch.keys.slice(at, at + step);
      const id = Buffer.from(group[0] as Uint8Array).toString('base64');
      if (seen.has(id)) continue;
      seen.add(id);
      take(group);
    }
    cursor = batch.cursor;
  } while (cursor !== '0');
}

async function readHash(walk: KeyWalk): Promise<RedisExportValue> {
  const fields: [RedisExportBytes, RedisExportBytes][] = [];
  await scanAll(walk, 'HSCAN', 2, ([field, value]) => {
    fields.push([hold(walk, field as Uint8Array), hold(walk, value as Uint8Array)]);
  });
  return { fields };
}

async function readSet(walk: KeyWalk): Promise<RedisExportValue> {
  const members: RedisExportBytes[] = [];
  await scanAll(walk, 'SSCAN', 1, ([member]) => {
    members.push(hold(walk, member as Uint8Array));
  });
  return { members };
}

async function readList(walk: KeyWalk): Promise<RedisExportValue> {
  const items: RedisExportBytes[] = [];
  // Each page counts against the cap as it comes.
  for (let start = 0; ; start += walk.bounds.page) {
    const stop = start + walk.bounds.page - 1;
    const [reply] = await round(walk, [['LRANGE', walk.key, String(start), String(stop)]]);
    const page = reply?.kind === 'array' ? reply.items : [];
    for (const item of page) items.push(hold(walk, bytesOf(item)));
    if (page.length < walk.bounds.page) return { items };
  }
}

async function readZset(walk: KeyWalk): Promise<RedisExportValue> {
  const members: [RedisExportBytes, string][] = [];
  for (let start = 0; ; start += walk.bounds.page) {
    const stop = start + walk.bounds.page - 1;
    const [reply] = await round(walk, [
      ['ZRANGE', walk.key, String(start), String(stop), 'WITHSCORES']
    ]);
    const pairs = replyPairs(reply);
    // The score is the server's text: `inf`, `-inf` and 17 digits stay as sent.
    for (const [member, score] of pairs)
      members.push([hold(walk, bytesOf(member)), replyText(score)]);
    if (pairs.length < walk.bounds.page) return { members };
  }
}

/** Whether the walk's WATCH holds; a function, because a round changes it. */
const watching = (walk: KeyWalk): boolean => walk.watch === 'on';

/**
 * Why a value read under a WATCH that holds is not written when the server refused its check:
 * NOPERM is `denied`, because the user may not run the check that makes the
 * value right; another error fails the export.
 */
function uncheckedOf(reply: Extract<RedisReply, { kind: 'error' }>): Error {
  return Buffer.from(reply.bytes).toString('utf8').startsWith('NOPERM')
    ? new KeyStop('denied')
    : serverErrorOf(reply, []);
}

/**
 * Ends the walk's WATCH, or fails the export: a WATCH left on the export's
 * connection would make a later key's EXEC answer null, and the WATCH of each skipped key would
 * add up there.
 */
async function unwatch(walk: KeyWalk): Promise<void> {
  const [reply] = await walk.send([['UNWATCH']]);
  if (reply?.kind === 'error') throw serverErrorOf(reply, []);
  walk.watch = 'off';
}

/**
 * A list or a zset read under `WATCH`. An index page can repeat or miss items when the key changes
 * between two pages, though its type stays. `EXEC` answers null when the key changed after the
 * `WATCH`, so the read is `changed`. A refused `WATCH` reads as the closing TYPE says. After a
 * `WATCH` that holds, a refused `MULTI` or `EXEC` checked nothing, so the value is not written.
 * The walk never leaves the connection watching.
 */
function watched(
  read: (walk: KeyWalk) => Promise<RedisExportValue>
): (walk: KeyWalk) => Promise<RedisExportValue> {
  return async (walk) => {
    walk.watch = 'ask';
    // A connection that closed took its WATCH with it.
    let closed = false;
    try {
      const value = await read(walk);
      if (watching(walk)) {
        // A stopped export checks nothing more.
        walk.signal?.throwIfAborted();
        const [multi, exec] = await walk.send([['MULTI'], ['EXEC']]);
        // The WATCH holds and nothing checked the value: it is not written.
        if (multi?.kind === 'error') throw uncheckedOf(multi);
        if (exec?.kind === 'error') {
          // A refused EXEC leaves the block open on the export's connection: DISCARD ends
          // it, or the export fails, because each later command would only be queued.
          const [discard] = await walk.send([['DISCARD']]);
          if (discard?.kind === 'error') throw serverErrorOf(discard, []);
          // DISCARD ends the WATCH too.
          walk.watch = 'off';
          throw uncheckedOf(exec);
        }
        // EXEC ends the WATCH.
        walk.watch = 'off';
        if (exec?.kind === 'null') throw new KeyStop('changed');
      }
      return value;
    } catch (error) {
      closed = error instanceof RedisConnectionError;
      throw error;
    } finally {
      // A stopped export sends nothing more: its lease closes the connection, and the WATCH ends.
      if (watching(walk) && !closed && walk.signal?.aborted !== true) await unwatch(walk);
    }
  };
}

/** A stream entry's fields as pairs: a field name can repeat in one entry. */
function entryFields(reply: RedisReply | undefined): [RedisReply, RedisReply][] {
  if (reply?.kind === 'map') return reply.entries;
  return replyPairs(reply);
}

async function readStream(walk: KeyWalk): Promise<RedisExportValue> {
  const entries: { id: string; fields: [RedisExportBytes, RedisExportBytes][] }[] = [];
  let start = '-';
  for (;;) {
    const [reply] = await round(walk, [
      ['XRANGE', walk.key, start, '+', 'COUNT', String(walk.bounds.page)]
    ]);
    const page = reply?.kind === 'array' ? reply.items : [];
    for (const entry of page) {
      if (entry.kind !== 'array' || !entry.items[0]) continue;
      const id = replyText(entry.items[0]);
      const fields = entryFields(entry.items[1]).map(
        ([name, value]) =>
          [hold(walk, bytesOf(name)), hold(walk, bytesOf(value))] as [
            RedisExportBytes,
            RedisExportBytes
          ]
      );
      walk.held += id.length;
      entries.push({ id, fields });
      start = `(${id}`;
    }
    if (page.length < walk.bounds.page) return { entries };
  }
}

/**
 * A JSON key's document as text: `JSON.GET key` with no path answers the root document itself,
 * where `$` answers it inside an array, so `JSON.SET key $ <text>` restores it.
 */
async function readJson(walk: KeyWalk): Promise<RedisExportValue> {
  walk.signal?.throwIfAborted();
  const { deadlineAt, now = Date.now } = walk.bounds;
  if (deadlineAt !== undefined && now() >= deadlineAt) throw new ExportDeadline();
  const [value, closing] = await walk.send([
    ['JSON.GET', walk.key],
    ['TYPE', walk.key]
  ]);
  // A server with no JSON commands: the key is a type this export cannot read.
  if (value?.kind === 'error' && /^ERR unknown command/i.test(replyText(value))) {
    throw new KeyStop('otherType');
  }
  if (closing?.kind === 'error') throw stopOf(closing);
  const word = closing ? replyText(closing) : 'none';
  if (word === 'none') throw new KeyStop('gone');
  if (word !== walk.word) throw new KeyStop('changed');
  if (value?.kind === 'error') throw stopOf(value);
  if (!value || value.kind === 'null') throw new KeyStop('gone');
  return hold(walk, bytesOf(value));
}

const READERS: Record<RedisExportType, (walk: KeyWalk) => Promise<RedisExportValue>> = {
  string: readString,
  hash: readHash,
  list: watched(readList),
  set: readSet,
  zset: watched(readZset),
  stream: readStream,
  json: readJson
};

/** One key's whole value as its `TYPE` word says, or why it is not written. */
export async function readExportKey(
  send: ExportSend,
  key: Uint8Array,
  typeWord: string,
  bounds: ExportReadBounds = RD_EXPORT,
  signal?: AbortSignal
): Promise<ExportKeyRead> {
  let word = typeWord;
  for (let attempt = 0; ; attempt++) {
    const type = exportTypeOf(word);
    if (type === null) return { kind: 'skipped', why: 'otherType' };
    try {
      const value = await READERS[type]({ send, key, word, bounds, signal, held: 0 });
      return { kind: 'key', type, value };
    } catch (err) {
      if (err instanceof RedisConnectionError && err.failure === 'limit') {
        return { kind: 'skipped', why: 'tooLarge', connectionClosed: true };
      }
      if (!(err instanceof KeyStop)) throw err;
      if (err.why !== 'changed' || attempt > 0) return { kind: 'skipped', why: err.why };
    }
    // The key changed its type during the read: once more, with its new type.
    const [now] = await send([['TYPE', key]]);
    if (now?.kind === 'error') {
      const stop = stopOf(now);
      if (stop instanceof KeyStop) return { kind: 'skipped', why: stop.why };
      throw stop;
    }
    word = now ? replyText(now) : 'none';
    if (word === 'none') return { kind: 'skipped', why: 'gone' };
  }
}
