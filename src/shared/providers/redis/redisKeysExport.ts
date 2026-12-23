/**
 * The file of Export keys: JSON lines in
 * UTF-8, one JSON value a line. The first line is the header, then one line a key, and the last
 * line is the summary. A file with no summary line is not whole.
 *
 * A byte string is `{ text }` when its bytes are valid UTF-8 and `{ base64 }` when they are not.
 * A zset score, a stream ID and a TTL keep the server's text, so no digit is lost.
 */

/** The version of the file's lines. */
export const REDIS_KEYS_EXPORT_VERSION = 1;

/** A key name, a value, a field or a member: exact bytes. */
export type RedisExportBytes = { text: string } | { base64: string };

/** The key types Export keys writes. `json` is the server's `ReJSON-RL`. */
export const REDIS_EXPORT_TYPES = [
  'string',
  'hash',
  'list',
  'set',
  'zset',
  'stream',
  'json'
] as const;
export type RedisExportType = (typeof REDIS_EXPORT_TYPES)[number];

/** One key's value, by its type. A hash keeps its pairs; a stream keeps its entries only. */
export type RedisExportValue =
  | RedisExportBytes
  | { fields: [RedisExportBytes, RedisExportBytes][] }
  | { items: RedisExportBytes[] }
  | { members: RedisExportBytes[] }
  // A zset's members with their scores; the line's `type` tells it from a set's.
  | { members: [RedisExportBytes, string][] }
  | { entries: { id: string; fields: [RedisExportBytes, RedisExportBytes][] }[] };

/** Why a key was not written. `otherType` is by design; the others happened during the read. */
const REDIS_EXPORT_SKIPS = ['otherType', 'gone', 'changed', 'denied', 'tooLarge'] as const;
export type RedisExportSkip = (typeof REDIS_EXPORT_SKIPS)[number];

/** The first line: the server, the database and the user's choice. No host, profile or user. */
export interface RedisExportHeader {
  monghoulRedisKeys: typeof REDIS_KEYS_EXPORT_VERSION;
  server: 'redis' | 'valkey';
  serverVersion: string;
  database: number;
  exportedAt: string;
  pattern: string | null;
  type: string | null;
}

/**
 * How the export ended: every key, the key limit, the memory limit of the keys seen,
 * or the time limit.
 */
export type RedisExportEnd = 'complete' | 'keyLimit' | 'seenLimit' | 'time';

/** The last line. */
export interface RedisExportSummary {
  keys: number;
  skipped: Record<RedisExportSkip, number>;
  ended: RedisExportEnd;
}

/** No key skipped yet. */
export function noSkips(): Record<RedisExportSkip, number> {
  return { otherType: 0, gone: 0, changed: 0, denied: 0, tooLarge: 0 };
}

const SKIP_WORDS: Record<RedisExportSkip, string> = {
  otherType: 'of a type Export keys does not write',
  gone: 'expired or deleted during the export',
  changed: 'changed during the read',
  denied: 'not readable by this user',
  tooLarge: 'over 32 MiB'
};

/** The skipped keys in words, such as "2 keys skipped: 1 expired or deleted ...", or ''. */
export function exportSkipText(skipped: Record<RedisExportSkip, number>): string {
  const parts = REDIS_EXPORT_SKIPS.filter((why) => skipped[why] > 0).map(
    (why) => `${skipped[why].toLocaleString('en-US')} ${SKIP_WORDS[why]}`
  );
  if (parts.length === 0) return '';
  const total = REDIS_EXPORT_SKIPS.reduce((sum, why) => sum + skipped[why], 0);
  return `${total.toLocaleString('en-US')} ${total === 1 ? 'key' : 'keys'} skipped: ${parts.join(', ')}.`;
}
