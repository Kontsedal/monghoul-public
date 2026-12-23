/**
 * The lines of the Export keys file: pure writers of the header, a key and the summary, each one
 * JSON value with no line break.
 *
 * A byte string is its text when the bytes are valid UTF-8, with every control character, `\x00`
 * and a leading U+FEFF kept, because JSON escapes them exactly; other bytes are base64. A TTL is
 * written from the server's digits as a JSON number token, so a value past 2^53 keeps every digit.
 */
import type {
  RedisExportBytes,
  RedisExportHeader,
  RedisExportSummary,
  RedisExportType,
  RedisExportValue
} from '@shared/providers/redis/redisKeysExport';

// `ignoreBOM`: a value can start with U+FEFF, and it is part of the value.
const strict = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** Bytes as `{ text }` when they are valid UTF-8, else `{ base64 }`. */
export function bytesJson(bytes: Uint8Array): RedisExportBytes {
  try {
    return { text: strict.decode(bytes) };
  } catch {
    return { base64: Buffer.from(bytes).toString('base64') };
  }
}

/** `PTTL`'s text as the line's `ttlMs`: `null` for no expiry, else its digits. */
export function ttlToken(pttl: string): string {
  if (pttl === '-1') return 'null';
  // Only digits reach the file as a number; anything else is no expiry the file can state.
  return /^(0|[1-9][0-9]*)$/.test(pttl) ? pttl : 'null';
}

export function headerLineOf(header: RedisExportHeader): string {
  return JSON.stringify(header);
}

/** One key's line: its name, its type, its TTL and its value. */
export function keyLineOf(
  key: Uint8Array,
  type: RedisExportType,
  pttl: string,
  value: RedisExportValue
): string {
  return `{"key":${JSON.stringify(bytesJson(key))},"type":${JSON.stringify(type)},"ttlMs":${ttlToken(pttl)},"value":${JSON.stringify(value)}}`;
}

/** The last line. */
export function summaryLineOf(summary: RedisExportSummary): string {
  return JSON.stringify({ summary });
}
