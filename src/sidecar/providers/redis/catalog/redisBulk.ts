/**
 * The run of a key browser bulk action and the count of a pattern. Both work on one leased
 * connection through `send`, a pipeline, so a test drives them with a fake.
 *
 * - **One command a key**: `UNLINK key` or `EXPIRE key seconds`, in pipelines of `RD_BULK.batch`.
 *   A reply of 1 is done, 0 a key that was gone, an error reply a key the server refused, so an ACL
 *   refusal fails one key and not a batch.
 * - **A pattern** is `SCAN cursor MATCH p COUNT 1000 [TYPE t]` from cursor 0, each key once by its
 *   bytes, then the UNLINK of each new key of the batch.
 * - **Stop** ends the run between two batches: the batch in flight is whole. A lost connection
 *   throws with the words of what may have run; nothing is sent again.
 * - **Bounds**: the count and a pattern's run stop at their time, key and byte bounds. A run with
 *   `RD_BULK.deniedStop` refusals and no key written ends `denied`. An error after which the
 *   server takes no write (OOM, READONLY, LOADING and the others) ends the run with its words.
 */
import {
  RD_BULK,
  type RedisBulkAction,
  type RedisBulkCounted,
  type RedisBulkSummary
} from '@shared/providers/redis/redisBulk';
import { bytesOfBase64 } from '@shared/providers/redis/redisChangePlans';
import { RedisConnectionError } from '../client/redisErrors';
import type { RedisArgument, RedisReply } from '../client/redisReplies';
import { errorOutcome, type RedisImportOutcome } from '../transfer/redisKeysImportBlock';
import { scanMatchOf } from './redisMatch';
import { batchOf } from './redisScan';

/** One pipeline on the run's connection. */
export type RedisBulkSend = (commands: RedisArgument[][]) => Promise<RedisReply[]>;

const word = (text: string) => new TextEncoder().encode(text);
const base64Of = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');

/** The SCAN call of a pattern from `cursor`, with the `MATCH` words of `scanMatchOf`. */
function scanCall(
  cursor: string,
  match: readonly string[],
  type: string | undefined
): RedisArgument[] {
  return [
    'SCAN',
    cursor,
    ...match,
    'COUNT',
    String(RD_BULK.scanCount),
    ...(type ? ['TYPE', type] : [])
  ];
}

/** The keys a walk has seen, each once, with its bound on the bytes they hold. */
class SeenKeys {
  readonly #keys = new Set<string>();
  #bytes = 0;
  readonly bounds: { keys: number; keyBytes: number };
  constructor(bounds: { keys: number; keyBytes: number }) {
    this.bounds = bounds;
  }
  /** The new keys of a batch, in order; the bound is checked before each key goes in. */
  fresh(keys: readonly Uint8Array[]): { fresh: Uint8Array[]; full: boolean } {
    const fresh: Uint8Array[] = [];
    for (const key of keys) {
      const text = base64Of(key);
      if (this.#keys.has(text)) continue;
      if (this.#keys.size >= this.bounds.keys || this.#bytes + key.length > this.bounds.keyBytes) {
        return { fresh, full: true };
      }
      this.#keys.add(text);
      this.#bytes += key.length;
      fresh.push(key);
    }
    return { fresh, full: false };
  }
  get size(): number {
    return this.#keys.size;
  }
}

export interface RedisPatternCount {
  keys: number;
  counted: RedisBulkCounted;
  /** The first keys, as base64. */
  sample: string[];
}

/**
 * The keys that match a pattern and a type now: SCAN from cursor 0 until
 * cursor 0, the time bound or the key bounds. Nothing is written.
 */
export async function countPatternKeys(
  send: RedisBulkSend,
  input: { pattern: string; type?: string; signal?: AbortSignal; now?: () => number }
): Promise<RedisPatternCount> {
  const now = input.now ?? Date.now;
  const startedAt = now();
  const seen = new SeenKeys(RD_BULK.count);
  const sample: string[] = [];
  // A pattern of several `*` on a server whose glob backtracks is matched here.
  const match = await scanMatchOf(input.pattern, async (command) => (await send([command]))[0]);
  let cursor = '0';
  for (;;) {
    input.signal?.throwIfAborted();
    const [reply] = await send([scanCall(cursor, match.args, input.type)]);
    const batch = batchOf(reply);
    cursor = batch.cursor;
    const { fresh, full } = seen.fresh(batch.keys.filter((key) => match.keeps(key)));
    for (const key of fresh) {
      if (sample.length < RD_BULK.sample) sample.push(base64Of(key));
    }
    if (full) return { keys: seen.size, counted: 'keys', sample };
    if (cursor === '0') return { keys: seen.size, counted: 'all', sample };
    if (now() - startedAt >= RD_BULK.count.ms) return { keys: seen.size, counted: 'time', sample };
  }
}

function commandOf(action: RedisBulkAction, key: Uint8Array): RedisArgument[] {
  return action.kind === 'expire'
    ? [word('EXPIRE'), key, word(action.seconds)]
    : [word('UNLINK'), key];
}

/** What may have run of the batch in flight, for a lost connection's words. */
function lostText(action: RedisBulkAction, summary: RedisBulkSummary, inFlight: number): string {
  const sent = summary.done + summary.gone + summary.failed;
  const verb = action.kind === 'expire' ? 'may have the TTL set' : 'may be deleted';
  return `The connection was lost after ${sent.toLocaleString('en-US')} keys. The keys of the last batch, up to ${inFlight.toLocaleString('en-US')}, ${verb}. Nothing is sent again.`;
}

export interface RedisBulkRunInput {
  action: RedisBulkAction;
  /** Aborts on a Stop: the run ends between two batches. */
  signal: AbortSignal;
  onProgress?: (summary: RedisBulkSummary) => void;
  /**
   * Runs before each write batch and throws to end the run, such as for a profile edit since the
   * review. Its error ends the run with the summary of what ran.
   */
  beforeBatch?: () => Promise<void>;
  /**
   * The lost connection's error, with the words of the batch in flight. It is given before the
   * run throws, so the caller keeps it even when a Stop replaces the error.
   */
  onLost?: (error: RedisConnectionError) => void;
  now?: () => number;
}

/** The run of one action on one connection. */
export async function runBulkAction(
  send: RedisBulkSend,
  input: RedisBulkRunInput
): Promise<RedisBulkSummary> {
  const { action, signal } = input;
  const now = input.now ?? Date.now;
  const startedAt = now();
  const summary: RedisBulkSummary = {
    kind: action.kind,
    done: 0,
    gone: 0,
    failed: 0,
    reached: 0,
    ended: 'complete',
    failedKeys: []
  };
  let denied = 0;

  /** Sends one batch and counts each key's reply; false when the run must end `denied`. */
  const write = async (keys: readonly Uint8Array[], firstAt: number): Promise<boolean> => {
    await input.beforeBatch?.();
    let replies: RedisReply[];
    try {
      replies = await send(keys.map((key) => commandOf(action, key)));
    } catch (error) {
      if (error instanceof RedisConnectionError) {
        const lost = new RedisConnectionError(
          error.failure,
          lostText(action, summary, keys.length)
        );
        input.onLost?.(lost);
        throw lost;
      }
      throw error;
    }
    // Every reply of the batch is counted before a stop-class error ends the run, because the
    // server already ran each command of the pipeline.
    let stop: string | null = null;
    keys.forEach((key, i) => {
      const reply = replies[i];
      if (reply?.kind === 'integer') {
        if (reply.text === '0') summary.gone++;
        else summary.done++;
        return;
      }
      const outcome: RedisImportOutcome =
        reply?.kind === 'error' ? errorOutcome(reply) : { kind: 'failed', prefix: 'ERR' };
      if (outcome.kind === 'stop') stop ??= outcome.message;
      const prefix =
        outcome.kind === 'denied' || outcome.kind === 'failed' || outcome.kind === 'stop'
          ? outcome.prefix
          : 'unknown command';
      if (outcome.kind === 'denied') denied++;
      summary.failed++;
      // A selection keeps every failed key, so the window keeps them in its list.
      if (action.kind !== 'pattern' || summary.failedKeys.length < RD_BULK.failedKeys) {
        summary.failedKeys.push({
          at: firstAt + i,
          ...(action.kind === 'pattern' ? { key: base64Of(key) } : {}),
          prefix
        });
      }
    });
    summary.reached = firstAt + keys.length;
    input.onProgress?.(summary);
    if (stop !== null) {
      throw new Error(
        `The server stopped taking writes after ${summary.done.toLocaleString('en-US')} keys: ${stop}`
      );
    }
    return !(denied >= RD_BULK.deniedStop && summary.done === 0);
  };

  if (action.kind !== 'pattern') {
    for (let at = 0; at < action.keys.length; at += RD_BULK.batch) {
      if (signal.aborted) return { ...summary, ended: 'stopped' };
      const keys = action.keys.slice(at, at + RD_BULK.batch).map(bytesOfBase64);
      if (!(await write(keys, at))) return { ...summary, ended: 'denied' };
    }
    return summary;
  }

  const seen = new SeenKeys(RD_BULK.run);
  const match = await scanMatchOf(action.pattern, async (command) => (await send([command]))[0]);
  let cursor = '0';
  for (;;) {
    if (signal.aborted) return { ...summary, ended: 'stopped' };
    const [reply] = await send([scanCall(cursor, match.args, action.type)]);
    const batch = batchOf(reply);
    cursor = batch.cursor;
    const { fresh, full } = seen.fresh(batch.keys.filter((key) => match.keeps(key)));
    for (let at = 0; at < fresh.length; at += RD_BULK.batch) {
      if (signal.aborted) return { ...summary, ended: 'stopped' };
      if (!(await write(fresh.slice(at, at + RD_BULK.batch), summary.reached))) {
        return { ...summary, ended: 'denied' };
      }
    }
    if (full) return { ...summary, ended: 'keys' };
    if (cursor === '0') return summary;
    if (now() - startedAt >= RD_BULK.run.ms) return { ...summary, ended: 'time' };
  }
}
