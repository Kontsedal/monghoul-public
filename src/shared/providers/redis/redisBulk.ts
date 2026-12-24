/**
 * The key browser's bulk actions: Delete and Set TTL on selected keys, and Delete Keys Matching
 * Pattern with a count first. The window builds the action and the sidecar parses it again
 * (`redisBulkRouter.ts`), sending one `UNLINK key` or `EXPIRE key seconds` per key so an ACL
 * refusal fails one key alone. Every bulk action asks for a review (`bulk-delete`, `bulk-expire`,
 * `pattern-delete`), its token bound to the tab, profile revision and an action digest. A pattern
 * is counted in the review by SCAN MATCH and the TYPE filter within `RD_BULK.count`; the run scans
 * again and deletes what matches then. No write receipt: one operation, one log row, as Import
 * keys.
 */

/** Base64 of the exact bytes. */
type B64 = string;

export type RedisBulkAction =
  | { kind: 'delete'; keys: B64[] }
  | { kind: 'expire'; keys: B64[]; seconds: string }
  | { kind: 'pattern'; pattern: string; type?: string };

type RedisBulkKind = RedisBulkAction['kind'];

/** The bounds of a bulk action. */
export const RD_BULK = {
  /**
   * A selection holds at most what the tab can load: its caps, plus the Scan action that
   * crossed them, which is kept whole (up to 1,000 new keys and the last call's COUNT of 5,000).
   * So Select All then Delete always fits.
   */
  selectedKeys: 50_000 + 1_000 + 5_000,
  selectedBytes: (32 + 4 + 4) * 1024 * 1024,
  /** The keys of one pipeline. */
  batch: 500,
  /** The COUNT of each SCAN call of a pattern. */
  scanCount: 1_000,
  /** The count of a pattern's keys, in the review. */
  count: { ms: 15_000, keys: 1_000_000, keyBytes: 64 * 1024 * 1024 },
  run: { ms: 30 * 60 * 1000, keys: 1_000_000, keyBytes: 64 * 1024 * 1024 },
  /** After this many keys refused and none written, the user's rights are the problem. */
  deniedStop: 20,
  /** The failed keys a summary names. */
  failedKeys: 50,
  /** The first keys the confirm names. */
  sample: 5
} as const;

/** How a pattern's count ended: every key, the time bound, or the key bound. */
export type RedisBulkCounted = 'all' | 'time' | 'keys';

/** The review of a bulk action, with its token (`redisBulk.prepare`). */
export interface RedisBulkReview {
  token: string;
  expiresAt: number;
  kind: RedisBulkKind;
  /** The keys the action writes: the selection's, or the pattern's count. */
  keys: number;
  /** A pattern's count: whole, or stopped by a bound, so the confirm says "at least". */
  counted: RedisBulkCounted;
  /** The first keys, as base64, for the confirm. */
  sample: B64[];
  reasons: string[];
  reasonLabels: string[];
  writeProtected: boolean;
  connectionName: string;
  database: string;
}

/** A pattern with no key that matches: the window says so and asks nothing. */
export interface RedisBulkNoMatch {
  kind: 'pattern';
  keys: 0;
  counted: RedisBulkCounted;
}

/**
 * How a run ended: every key, a Stop, a bound of a pattern (`time`, `keys`), the server's refusal
 * of every key (`denied`), a lost connection (`lost`: the batch in flight may have run), or an
 * error after which the server takes no write (`failed`).
 */
type RedisBulkEnd = 'complete' | 'stopped' | 'time' | 'keys' | 'denied' | 'lost' | 'failed';

/** What a run did (`redisBulk.run`). */
export interface RedisBulkSummary {
  kind: RedisBulkKind;
  /** The keys written: deleted, or given the TTL. */
  done: number;
  /** The keys that were gone when their command ran. */
  gone: number;
  /** The keys the server refused, such as NOPERM. */
  failed: number;
  /** A selection's keys the run sent, from the first: the rest were not sent. */
  reached: number;
  ended: RedisBulkEnd;
  /**
   * The failed keys with the server's prefix: every one of a selection, by its place, and the
   * first `RD_BULK.failedKeys` of a pattern, by its key.
   */
  failedKeys: { at: number; key?: B64; prefix: string }[];
  /** The words of a `lost` or `failed` end. */
  message?: string;
}

export const keysText = (count: number) =>
  `${count.toLocaleString('en-US')} ${count === 1 ? 'key' : 'keys'}`;

/** The word of a done key of each kind. */
const DONE_WORD: Readonly<Record<RedisBulkKind, string>> = {
  delete: 'Deleted',
  expire: 'Set the TTL of',
  pattern: 'Deleted'
};

/** What a refused key of each run was not. */
const FAILED_WORD: Readonly<Record<RedisBulkKind, string>> = {
  delete: 'deleted',
  expire: 'given the TTL',
  pattern: 'deleted'
};

const wasText = (count: number) => `${keysText(count)} ${count === 1 ? 'was' : 'were'}`;

/** The first failed key's prefix, such as NOPERM, in brackets. */
const prefixText = (summary: RedisBulkSummary) => {
  const prefix = summary.failedKeys[0]?.prefix;
  return prefix ? ` (${prefix})` : '';
};

/**
 * The outcome line of a run: what it wrote, the keys that were gone, the
 * keys the server refused, and why it ended early.
 */
export function bulkSummaryText(summary: RedisBulkSummary, total?: number): string {
  const parts: string[] = [];
  if (summary.ended === 'stopped') {
    const of = total === undefined ? '' : ` of ${total.toLocaleString('en-US')}`;
    parts.push(`Stopped after ${summary.reached.toLocaleString('en-US')}${of} keys.`);
  }
  parts.push(`${DONE_WORD[summary.kind]} ${keysText(summary.done)}.`);
  if (summary.gone > 0) parts.push(`${wasText(summary.gone)} already gone.`);
  if (summary.failed > 0)
    parts.push(
      `${wasText(summary.failed)} not ${FAILED_WORD[summary.kind]}${prefixText(summary)}.`
    );
  if (summary.ended === 'time' || summary.ended === 'keys') {
    parts.push('The run stopped at its limit. Run it again to delete the rest.');
  }
  if ((summary.ended === 'lost' || summary.ended === 'failed') && summary.message) {
    parts.push(summary.message);
  }
  if (summary.ended === 'denied') {
    parts.push(
      `The server refused ${RD_BULK.deniedStop} keys and wrote none. The user may not write these keys.`
    );
  }
  return parts.join(' ');
}
