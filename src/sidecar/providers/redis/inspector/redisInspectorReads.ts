/**
 * One read of the key inspector: the key's facts and one page of its value, on the browse
 * connection.
 *
 * - **Round 1** is `TYPE`, `PTTL` and `OBJECT ENCODING`, as the key facts read sends them. No value
 *   command goes out before the type is known, so a refused key gets none.
 * - **Round 2** is the size command, `MEMORY USAGE`, the reader's value commands and a closing
 *   `TYPE`. A pipeline is not atomic, and `LRANGE`, `HSCAN` and `GETRANGE` answer an empty page for
 *   a missing key, so the closing `TYPE` says whether the value came from the key round 1 saw.
 * - **Round 3** is a reader's own, such as a hash's field TTLs or `JSON.GET`. The frame adds a
 *   closing `TYPE` to it too, and a reader throws `ReadStop` for a reply that ends the read.
 *
 * The first value command's error reply decides the state: NOPERM is `denied` with the fact,
 * WRONGTYPE is `changed`, another is `error`. A type change reads the new type's sized facts once
 * more. A reply over the reader's 64 MiB bound closes the connection; the reader asks again with a
 * smaller batch, and after its last attempt the answer is `too-large` with the sized fact. Each
 * read has its own deadline. An answer takes from 1 read (a key that is gone) to over 40 in the
 * worst case: four attempts, each with up to 8 more scan calls after an empty batch and a third
 * read, and a type change.
 */
import type { RedisKeyFact } from '@shared/providers/redis/redisCatalog';
import type {
  RedisInspectorRead,
  RedisInspectorRequest
} from '@shared/providers/redis/redisInspector';
import { RD_INSPECTOR_PAGE, type RedisReaderBounds } from '@shared/providers/redis/redisLimits';
import type { RedisRead } from '../catalog/redisCatalog';
import { applySizes, factOf, readRedisKeyFacts, sizeCommandOf } from '../catalog/redisKeyFacts';
import { RedisConnectionError, serverErrorOf } from '../client/redisErrors';
import { type RedisArgument, type RedisReply, replyText } from '../client/redisReplies';
import { type Reader, type ReaderContext, ReadStop } from '../redisReaders/common';
import { hashReader } from '../redisReaders/hash';
import { jsonReader } from '../redisReaders/json';
import { listReader } from '../redisReaders/list';
import { otherReader } from '../redisReaders/other';
import { setReader } from '../redisReaders/set';
import { streamReader } from '../redisReaders/stream';
import { stringReader } from '../redisReaders/string';
import { zsetReader } from '../redisReaders/zset';

/** The JSON type word: the one type a `path` reads. */
const JSON_TYPE = 'ReJSON-RL';

/** The reader of each type; another type reads as `other`. */
const READERS = new Map<string, Reader>([
  ['string', stringReader],
  ['hash', hashReader],
  ['set', setReader],
  ['list', listReader],
  ['zset', zsetReader],
  ['stream', streamReader],
  [JSON_TYPE, jsonReader]
]);

/** The words of a cursor that does not fit the key: the key changed, or the client is wrong. */
export const PAGE_NO_LONGER_FITS = 'This page no longer fits the key. Refresh to read it again.';

/**
 * The key's facts and one page of its value. `now` stamps the answer. `bounds` are the
 * inspector's unless an MCP read passes its smaller ones.
 */
export async function readRedisKey(
  read: RedisRead,
  request: RedisInspectorRequest,
  now: () => number = Date.now,
  bounds: RedisReaderBounds = RD_INSPECTOR_PAGE
): Promise<RedisInspectorRead> {
  const { database, cursor } = request;
  const key = Buffer.from(request.key, 'base64');
  const readHere = (commands: readonly (readonly RedisArgument[])[]) => read(database, commands);

  /** The facts of the key's new type, sized, as `changed`; or the state they read as. */
  const changed = async (was: string): Promise<RedisInspectorRead> => {
    const sizedFact = async () =>
      (await readRedisKeyFacts(read, database, [request.key], true))[0] ??
      ({ key: request.key, state: 'gone' } as RedisKeyFact);
    let fact = await sizedFact();
    // The type changed again between the facts' two reads: one more read.
    if (fact.state === 'error' && fact.error?.startsWith('WRONGTYPE')) fact = await sizedFact();
    return fact.state === 'ok'
      ? { state: 'changed', was, fact, observedAt: now() }
      : stateOf(fact, now);
  };

  const [type, pttl, encoding] = await readHere([
    ['TYPE', key],
    ['PTTL', key],
    ['OBJECT', 'ENCODING', key]
  ]);
  const fact = factOf(request.key, type, pttl, encoding);
  if (fact.state !== 'ok') return stateOf(fact, now);
  const typeWord = fact.type ?? '';
  if (request.expect !== undefined && request.expect !== typeWord) {
    return changed(request.expect);
  }
  if (request.path !== undefined && typeWord !== JSON_TYPE) {
    return { state: 'error', fact, error: 'A path reads a JSON key only.', observedAt: now() };
  }

  /** The state of an error reply of a value command, with the sized fact. */
  const refused = (
    reply: Extract<RedisReply, { kind: 'error' }>,
    sized: RedisKeyFact
  ): Promise<RedisInspectorRead> | RedisInspectorRead => {
    const error = serverErrorOf(reply, []);
    if (error.prefix === 'WRONGTYPE') return changed(typeWord);
    const state = error.prefix === 'NOPERM' ? 'denied' : 'error';
    return { state, fact: sized, error: error.message, observedAt: now() };
  };

  const reader = READERS.get(typeWord) ?? otherReader;
  const context: ReaderContext = {
    key,
    fact,
    bounds,
    cursor,
    pageSize: request.pageSize ?? bounds.items,
    ...(request.path === undefined ? {} : { path: request.path }),
    // A reader's own read ends with a closing TYPE too.
    read: async (commands) => {
      const replies = await readHere([...commands, ['TYPE', key]]);
      const closing = replies.pop();
      const word = closing && closing.kind !== 'error' ? replyText(closing) : null;
      if (word === 'none') throw new ReadStop('gone');
      if (word !== null && word !== typeWord) throw new ReadStop('changed');
      return replies;
    }
  };
  const attempts = reader.attempts?.(context) ?? 0;
  for (let attempt = 0; attempt <= attempts; attempt++) {
    const commands = reader.commands(context, attempt);
    if (!commands) return { state: 'error', fact, error: PAGE_NO_LONGER_FITS, observedAt: now() };
    let replies: Awaited<ReturnType<RedisRead>>;
    try {
      replies = await readHere([
        sizeCommandOf(typeWord, key),
        ['MEMORY', 'USAGE', key, 'SAMPLES', '5'],
        ...commands,
        ['TYPE', key]
      ]);
    } catch (error) {
      // The reply passed the reader's bound and the connection closed: a smaller batch is asked
      // on a new one.
      if (!isLimit(error)) throw error;
      continue;
    }
    const closing = replies[replies.length - 1];
    const closingType = closing && closing.kind !== 'error' ? replyText(closing) : null;
    if (closingType === 'none') return stateOf({ key: request.key, state: 'gone' }, now);
    if (closingType !== null && closingType !== typeWord) return changed(typeWord);
    const sized = applySizes(fact, replies[0], replies[1]);
    if (sized === 'gone') return stateOf({ key: request.key, state: 'gone' }, now);
    if (sized === 'changed') return changed(typeWord);
    const values = replies.slice(2, -1);
    const first = values[0];
    if (first?.kind === 'error') return refused(first, sized);
    let built: Awaited<ReturnType<Reader['build']>>;
    try {
      built = await reader.build({ ...context, fact: sized }, values, attempt);
    } catch (error) {
      if (error instanceof ReadStop) {
        if (error.stop === 'gone') return stateOf({ key: request.key, state: 'gone' }, now);
        if (error.stop === 'changed') return changed(typeWord);
        if (error.stop === 'too-large')
          return { state: 'too-large', fact: sized, observedAt: now() };
        return refused(error.stop, sized);
      }
      // A reader's own read, such as `JSON.GET`, can pass the bound too.
      if (!isLimit(error)) throw error;
      continue;
    }
    if (built === 'retry') continue;
    return { state: 'ok', fact: sized, ...built, observedAt: now() };
  }
  // Every attempt passed the bound: the size and the memory still say how large the value is.
  const [size, memory] = await readHere([
    sizeCommandOf(typeWord, key),
    ['MEMORY', 'USAGE', key, 'SAMPLES', '5']
  ]);
  const sized = applySizes(fact, size, memory);
  if (sized === 'gone') return stateOf({ key: request.key, state: 'gone' }, now);
  if (sized === 'changed') return changed(typeWord);
  return { state: 'too-large', fact: sized, observedAt: now() };
}

/** Whether a read failed because its own reply passed the reader's 64 MiB bound. */
const isLimit = (error: unknown) =>
  error instanceof RedisConnectionError && error.failure === 'limit';

/** The answer of a fact that is not `ok`: `gone`, `denied`, or `error` with the server's words. */
function stateOf(fact: RedisKeyFact, now: () => number): RedisInspectorRead {
  const observedAt = now();
  if (fact.state === 'gone' || fact.state === 'denied') {
    return { state: fact.state, fact, observedAt };
  }
  return {
    state: 'error',
    fact,
    error: fact.error ?? 'The Redis server sent no answer for this key.',
    observedAt
  };
}
