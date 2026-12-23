/**
 * The key scan of a Redis database. One action sends `SCAN` calls on the browse connection until a
 * bound: about 1,000 new keys, 200 calls, 2 seconds, or 4 MiB of key bytes. A cursor of
 * `0` ends it complete. The browser never sends `KEYS`. Whatever a key costs against the bound,
 * the action holds at most about 4 MiB of real key bytes (`SCAN_HELD_BYTES`).
 *
 * - **The cursor is text**, so a cursor above 2^53 never passes through a number.
 * - **A key is its bytes as base64.** A key that `SCAN` returns twice in one action shows once;
 *   two keys whose display text is equal keep two entries. The client keeps the seen keys
 *   across Scan more.
 * - **Stop** ends the action between two calls: the call in flight answers, its keys and
 *   its cursor are kept, and no further `SCAN` goes. A dropped request throws instead.
 * - **The TYPE filter** reads the batch first and filters it, so a rare type gives empty batches
 *   with a live cursor.
 *
 * `RedisScans` holds the running actions by the client's scan ID, so `redisScanStop` can reach one.
 * An entry lives only while its action runs.
 */
import type { RedisScanEnd, RedisScanPage } from '@shared/providers/redis/redisCatalog';
import { RD_SCAN_ACTION, type RedisScanBounds } from '@shared/providers/redis/redisLimits';
import { RedisConnectionError, serverErrorOf } from '../client/redisErrors';
import { type RedisReply, replyText } from '../client/redisReplies';
import type { RedisRead } from './redisCatalog';
import { scanMatchOf } from './redisMatch';

export interface RedisScanInput {
  read: RedisRead;
  database: number;
  /** The `MATCH` pattern; empty or `*` sends none. */
  pattern: string;
  /** The `TYPE` filter, such as `hash`; none lists every type. */
  type?: string;
  /** Where the action starts: `0`, or the cursor of the last action. */
  cursor: string;
  /** The `COUNT` of each call: the profile's scan size. */
  count: number;
  /** Aborts when the user stops the action. */
  stop: AbortSignal;
  bounds?: RedisScanBounds;
  /**
   * The bytes a key of `size` bytes counts against `bounds.keyBytes`; its size when absent. MCP
   * counts a key over 2 KiB as the 256 bytes it lists.
   */
  keyCost?: (size: number) => number;
  now?: () => number;
}

/** The COUNT of an action's first call, before a key size is known. */
const SCAN_FIRST_COUNT = 100;
/** The smallest COUNT: the size a call takes after a reply over the reader's limit. */
const SCAN_SMALLEST_COUNT = 10;
/**
 * The real bytes of the new keys one action holds at most, whatever `keyCost` counts: the key
 * browser's own bound. An MCP scan counts a key over 2 KiB as 256 bytes but holds its whole name,
 * so without this bound 200 names of 1 MiB would hold about 267 MiB as base64.
 */
export const SCAN_HELD_BYTES = RD_SCAN_ACTION.keyBytes;

/** A second action with the same scan ID while the first runs. */
export class RedisScanInUseError extends Error {
  constructor() {
    super('This scan is already running.');
    this.name = 'RedisScanInUseError';
  }
}

/**
 * The cursor and the items of one `SCAN` reply, `[cursor, [item, ...]]` on both protocols. The key
 * inspector reads `HSCAN` and `SSCAN` replies with it too.
 */
export function batchOf(reply: RedisReply | undefined): { cursor: string; keys: Uint8Array[] } {
  if (reply?.kind === 'error') throw serverErrorOf(reply, []);
  if (reply?.kind !== 'array' || reply.items.length !== 2) {
    throw new Error('The Redis server sent a SCAN reply of an unknown shape.');
  }
  const [cursor, keys] = reply.items;
  if (!cursor || !keys || keys.kind !== 'array') {
    throw new Error('The Redis server sent a SCAN reply of an unknown shape.');
  }
  return {
    cursor: replyText(cursor),
    keys: keys.items.map((key) =>
      'bytes' in key ? key.bytes : new TextEncoder().encode(replyText(key))
    )
  };
}

/** One action: `SCAN` calls from `cursor` until a bound, a cursor of `0` or a Stop. */
export async function runRedisScan(
  input: RedisScanInput
): Promise<Omit<RedisScanPage, 'providerId' | 'database'>> {
  const { read, database, pattern, type, count, stop } = input;
  const bounds = input.bounds ?? RD_SCAN_ACTION;
  const now = input.now ?? Date.now;
  const startedAt = now();
  const seen = new Set<string>();
  const keys: string[] = [];
  let cursor = input.cursor;
  let calls = 0;
  let keyBytes = 0;
  // The real bytes of the new keys held, whatever they cost.
  let heldBytes = 0;
  // A pattern of several `*` on a server whose glob backtracks is matched here.
  const scanMatch = await scanMatchOf(
    pattern,
    async (command) => (await read(database, [command]))[0]
  );
  const match = scanMatch.args;
  const filter = type ? ['TYPE', type] : [];
  const end = (ended: RedisScanEnd) => ({
    keys,
    cursor,
    ended,
    calls,
    elapsedMs: now() - startedAt
  });
  // Each call's COUNT follows the key bytes left in the bound, from the average key seen so far,
  // so one call of long keys does not pass the bound many times over or the reader's 64 MiB a
  // reply. The first call is small, because no key has been seen yet. With a `keyCost`, the bound
  // counts the cost and one call's reply still holds at most about the bound's bytes of keys.
  const costOf = input.keyCost ?? ((size: number) => size);
  let callCount = Math.min(count, SCAN_FIRST_COUNT);
  let seenBytes = 0;
  let seenCost = 0;
  let seenKeys = 0;
  const sent = (at: number) => [['SCAN', cursor, ...match, 'COUNT', String(at), ...filter]];
  for (;;) {
    if (stop.aborted) return end('stopped');
    let reply: RedisReply | undefined;
    try {
      // A call asks for no more keys than the action has left, so an MCP `limit` of 5 sends
      // COUNT 5. COUNT is a hint: a batch can still hold more.
      [reply] = await read(database, sent(Math.min(callCount, bounds.newKeys - keys.length)));
    } catch (error) {
      // A reply over the reader's limit closed the browse connection: the cursor is tried once
      // more with the smallest COUNT, on a new one, before the action fails.
      if (!(error instanceof RedisConnectionError) || error.failure !== 'limit') throw error;
      [reply] = await read(database, sent(SCAN_SMALLEST_COUNT));
    }
    calls++;
    const batch = batchOf(reply);
    cursor = batch.cursor;
    for (const key of batch.keys) {
      const cost = costOf(key.length);
      seenBytes += key.length;
      seenCost += cost;
      seenKeys++;
      if (!scanMatch.keeps(key)) continue;
      const base64 = Buffer.from(key).toString('base64');
      if (seen.has(base64)) continue;
      seen.add(base64);
      keys.push(base64);
      keyBytes += cost;
      heldBytes += key.length;
    }
    if (seenKeys > 0) {
      const left = Math.max(0, bounds.keyBytes - keyBytes);
      const fits = Math.floor(left / Math.max(1, seenCost / seenKeys));
      // A reply of long keys stays near the bound's bytes, whatever they cost.
      const average = Math.max(1, seenBytes / seenKeys);
      const reply = Math.floor(bounds.keyBytes / average);
      const held = Math.floor(Math.max(0, SCAN_HELD_BYTES - heldBytes) / average);
      callCount = Math.max(SCAN_SMALLEST_COUNT, Math.min(count, fits, reply, held));
    }
    if (cursor === '0') return end('complete');
    if (keys.length >= bounds.newKeys) return end('keys');
    if (keyBytes >= bounds.keyBytes || heldBytes >= SCAN_HELD_BYTES) return end('bytes');
    if (calls >= bounds.calls) return end('calls');
    if (now() - startedAt >= bounds.ms) return end('time');
  }
}

/** The running actions by scan ID; each entry leaves when its action ends. */
export class RedisScans {
  readonly #running = new Map<string, AbortController>();

  /** Runs `action` with its stop signal; a scan ID that already runs is refused. */
  async run<T>(scanId: string, action: (stop: AbortSignal) => Promise<T>): Promise<T> {
    if (this.#running.has(scanId)) throw new RedisScanInUseError();
    const stop = new AbortController();
    this.#running.set(scanId, stop);
    try {
      return await action(stop.signal);
    } finally {
      this.#running.delete(scanId);
    }
  }

  /** Stops the action of `scanId`; false when none runs. */
  stop(scanId: string): boolean {
    const running = this.#running.get(scanId);
    if (!running) return false;
    running.abort(new Error('The scan was stopped.'));
    return true;
  }

  /** The actions running now; a test reads it. */
  get size(): number {
    return this.#running.size;
  }
}
