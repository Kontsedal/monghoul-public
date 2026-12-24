/**
 * The facts of a page of Redis keys. One read on the browse connection sends `TYPE`, `PTTL` and
 * `OBJECT ENCODING` for each key, so a page of 200 keys is one write. With `sizes`, a second read
 * sends the size command of each key's type and `MEMORY USAGE ... SAMPLES 5`: the type must come
 * first, because the wrong size command answers WRONGTYPE.
 *
 * - **gone**: `TYPE` is `none` or `PTTL` is `-2`. A key can expire between two commands of one
 *   read, so both decide ("Expired or deleted").
 * - **denied**: `TYPE` or `PTTL` answered NOPERM. `SCAN` lists keys that a user with a key pattern
 *   may not read. A refused `OBJECT ENCODING` or size command leaves that fact unknown.
 * - **error**: another error reply, or a key whose type changed between the two reads.
 *
 * `PTTL` stays text: `-1` is "no expiry". The key inspector's read sends the same
 * commands and reads them with `factOf` and `applySizes`, so the two never disagree.
 */
import type { RedisKeyFact } from '@shared/providers/redis/redisCatalog';
import { serverErrorOf } from '../client/redisErrors';
import { type RedisReply, replyText } from '../client/redisReplies';
import type { RedisRead } from './redisCatalog';

/** The size command of each type; a module type has none. */
const SIZE_COMMAND: Readonly<Record<string, string>> = {
  string: 'STRLEN',
  hash: 'HLEN',
  list: 'LLEN',
  set: 'SCARD',
  zset: 'ZCARD',
  stream: 'XLEN'
};

const isDenied = (reply: RedisReply | undefined) =>
  reply?.kind === 'error' && replyText(reply).startsWith('NOPERM');

/** The text of an error reply, cleared of no secret: these commands carry only a key. */
const errorText = (reply: Extract<RedisReply, { kind: 'error' }>) =>
  serverErrorOf(reply, []).message;

/**
 * The key bytes of one read at most: each key goes out three times, so a page of
 * long keys is split into reads that each stay well under the browse read's deadline.
 */
const KEY_FACTS_READ_BYTES = 1024 * 1024;

/** The keys in groups of at most `KEY_FACTS_READ_BYTES` key bytes, at least one key a group. */
function chunks(bytes: readonly Buffer[]): number[][] {
  const groups: number[][] = [];
  let group: number[] = [];
  let size = 0;
  for (const [i, key] of bytes.entries()) {
    if (group.length > 0 && size + key.length > KEY_FACTS_READ_BYTES) {
      groups.push(group);
      group = [];
      size = 0;
    }
    group.push(i);
    size += key.length;
  }
  if (group.length > 0) groups.push(group);
  return groups;
}

/** One key's facts from its `TYPE`, `PTTL` and `OBJECT ENCODING` replies. */
export function factOf(
  key: string,
  type: RedisReply | undefined,
  pttl: RedisReply | undefined,
  encoding: RedisReply | undefined
): RedisKeyFact {
  // TYPE and PTTL decide: a user that may not run OBJECT still reads the key.
  if (isDenied(type) || isDenied(pttl)) return { key, state: 'denied' };
  const typeText = type && type.kind !== 'error' ? replyText(type) : null;
  const pttlText = pttl && pttl.kind !== 'error' ? replyText(pttl) : null;
  if (typeText === 'none' || pttlText === '-2') return { key, state: 'gone' };
  const failed = [type, pttl].find((reply) => reply?.kind === 'error');
  if (failed?.kind === 'error') return { key, state: 'error', error: errorText(failed) };
  if (typeText === null || pttlText === null) {
    return { key, state: 'error', error: 'The Redis server sent no answer for this key.' };
  }
  return {
    key,
    state: 'ok',
    type: typeText,
    pttl: pttlText,
    // A refused or unknown OBJECT command leaves the encoding unknown, not the key.
    encoding:
      encoding && encoding.kind !== 'null' && encoding.kind !== 'error' ? replyText(encoding) : null
  };
}

/**
 * An `ok` fact with the replies of its size command and `MEMORY USAGE ... SAMPLES 5`: `changed`
 * when the size command answered WRONGTYPE (the key changed its type after its `TYPE`), `gone`
 * when `MEMORY USAGE` answered null (the key expired). A refused size command leaves the size
 * unknown, as a refused `MEMORY USAGE` leaves the memory; the other facts stand.
 */
export function applySizes(
  fact: RedisKeyFact,
  size: RedisReply | undefined,
  memory: RedisReply | undefined
): RedisKeyFact | 'changed' | 'gone' {
  const command = SIZE_COMMAND[fact.type ?? ''];
  if (size?.kind === 'error' && serverErrorOf(size, []).prefix === 'WRONGTYPE') return 'changed';
  if (memory?.kind === 'null') return 'gone';
  const sized: RedisKeyFact = { ...fact };
  if (command && size && size.kind !== 'error') sized.size = { command, count: replyText(size) };
  sized.memory = memory && memory.kind !== 'error' ? replyText(memory) : null;
  return sized;
}

/** The size command of a key's type, or `TYPE` for a type with none: one reply a key either way. */
export const sizeCommandOf = (type: string | undefined, key: Uint8Array) => {
  const command = SIZE_COMMAND[type ?? ''];
  return command ? [command, key] : ['TYPE', key];
};

/** The facts of `keys` (base64) in `database`; with `sizes`, the size and the memory too. */
export async function readRedisKeyFacts(
  read: RedisRead,
  database: number,
  keys: readonly string[],
  sizes: boolean
): Promise<RedisKeyFact[]> {
  const bytes = keys.map((key) => Buffer.from(key, 'base64'));
  const facts: RedisKeyFact[] = [];
  for (const group of chunks(bytes)) {
    const replies = await read(
      database,
      group.flatMap((i) => {
        const key = bytes[i] as Buffer;
        return [
          ['TYPE', key],
          ['PTTL', key],
          ['OBJECT', 'ENCODING', key]
        ];
      })
    );
    for (const [at, i] of group.entries()) {
      const [type, pttl, encoding] = replies.slice(at * 3, at * 3 + 3);
      facts.push(factOf(keys[i] as string, type, pttl, encoding));
    }
  }
  if (!sizes) return facts;
  const sized = facts.flatMap((fact, i) => (fact.state === 'ok' ? [i] : []));
  if (sized.length === 0) return facts;
  const second = await read(
    database,
    sized.flatMap((i) => {
      const key = bytes[i] as Buffer;
      return [sizeCommandOf(facts[i]?.type, key), ['MEMORY', 'USAGE', key, 'SAMPLES', '5']];
    })
  );
  for (const [at, i] of sized.entries()) {
    const fact = facts[i] as RedisKeyFact;
    const size = second[at * 2];
    const applied = applySizes(fact, size, second[at * 2 + 1]);
    // The key changed its type between the two reads, or expired.
    if (applied === 'changed' && size?.kind === 'error') {
      facts[i] = { key: fact.key, state: 'error', error: errorText(size) };
    } else if (applied === 'gone') {
      facts[i] = { key: fact.key, state: 'gone' };
    } else if (applied !== 'changed') {
      facts[i] = applied;
    }
  }
  return facts;
}
