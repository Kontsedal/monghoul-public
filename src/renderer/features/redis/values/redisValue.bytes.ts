/**
 * A string value's bytes in the inspector. Pure.
 *
 * - **The bytes** are the pages joined. While a next page is there, an incomplete UTF-8 character
 *   at the end is held back, so a long text never shows as binary at a page edge.
 * - **The lines** are the display tokens of `redisValueTokens`, split at each line break. A line
 *   longer than a segment is cut into segments, so one line of 1 MiB is many rows.
 * - **Binary**: a value with an escape shows in the Hex tab first.
 * - **Copy Value** copies the exact text of a value that is UTF-8 with no control but tab, LF and
 *   CR, else its base64.
 */
import { type RedisValueToken, redisValueTokens } from '@shared/providers/redis/redisBytesText';

/** The tokens of one row of the Text tab, at most. */
export const TEXT_SEGMENT_TOKENS = 2_000;

/**
 * The bytes the Text tab shows, at most: a token a character of 16 MiB costs about
 * 750 MB and more rows than a browser can draw. The Hex tab shows every byte.
 */
export const TEXT_TAB_BYTES = 2 * 1024 * 1024;

/** The pages of a string joined into one byte array. */
export function joinChunks(chunks: readonly Uint8Array[]): Uint8Array {
  const length = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const bytes = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  return bytes;
}

/** The length of the UTF-8 sequence a lead byte starts; 0 for a byte that starts none. */
function sequenceLength(lead: number): number {
  if (lead >= 0xc2 && lead <= 0xdf) return 2;
  if (lead >= 0xe0 && lead <= 0xef) return 3;
  if (lead >= 0xf0 && lead <= 0xf4) return 4;
  return 0;
}

/**
 * The bytes to show: all of them, or with `more` all but an incomplete UTF-8 character at the
 * end, which the next page completes.
 */
export function shownBytes(bytes: Uint8Array, more: boolean): Uint8Array {
  if (!more) return bytes;
  // A lead byte in the last three bytes whose sequence runs past the end.
  for (let back = 1; back <= 3 && back <= bytes.length; back++) {
    const at = bytes.length - back;
    const byte = bytes[at] ?? 0;
    if ((byte & 0xc0) === 0x80) continue;
    const length = sequenceLength(byte);
    return length > back ? bytes.subarray(0, at) : bytes;
  }
  return bytes;
}

/** The rows of the Text tab: a line, or a segment of a long line. */
export function valueLines(bytes: Uint8Array): RedisValueToken[][] {
  const rows: RedisValueToken[][] = [];
  let line: RedisValueToken[] = [];
  for (const token of redisValueTokens(bytes)) {
    if (token.text === '\n' && !token.escape) {
      rows.push(line);
      line = [];
      continue;
    }
    line.push(token);
    if (line.length >= TEXT_SEGMENT_TOKENS) {
      rows.push(line);
      line = [];
    }
  }
  rows.push(line);
  return rows;
}

/** Whether a value has an escape: a control character or a byte that is not UTF-8. */
export const isBinaryValue = (rows: readonly RedisValueToken[][]) =>
  rows.some((row) => row.some((token) => token.escape));

const strict = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** Bytes as base64. */
export function base64Of(bytes: Uint8Array): string {
  let text = '';
  for (let at = 0; at < bytes.length; at += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(text);
}

/**
 * What Copy Value writes: the exact text of UTF-8 with no control but tab, LF and CR,
 * else base64, and which of the two.
 */
export function copyValueOf(bytes: Uint8Array): { text: string; base64: boolean } {
  try {
    const text = strict.decode(bytes);
    // biome-ignore lint/suspicious/noControlCharactersInRegex: the control characters are the test.
    if (!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)) return { text, base64: false };
  } catch {
    // Not UTF-8: base64 below.
  }
  return { text: base64Of(bytes), base64: true };
}
