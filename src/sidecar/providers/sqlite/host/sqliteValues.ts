/**
 * A SQLite value as a cell the sidecar can send. The host
 * process reads each value with `safeIntegers`, so an INTEGER arrives as a `bigint` and keeps all
 * its 64 bits; a REAL is a `number`, a TEXT a `string`, a BLOB a `Uint8Array`, and NULL is `null`.
 * Each cell names its storage class, because a SQLite column can hold a value of any class and the
 * column's declared type is only a hint. A TEXT or a BLOB over `SQLITE_VALUE_LIMIT_BYTES` keeps its
 * prefix and says it was cut. Pure.
 */

/** The bytes of a value a cell keeps: the shared 1 MiB limit of the other engines. */
const SQLITE_VALUE_LIMIT_BYTES = 1024 * 1024;

/** A value as the host sends it: its storage class and its exact text. */
export type SqliteCell =
  | { kind: 'null' }
  | { kind: 'integer'; text: string }
  | { kind: 'real'; text: string }
  /** A cut text keeps its start; `bytes` is the UTF-8 length of the whole value. */
  | { kind: 'text'; text: string; cut: true; bytes: number }
  | { kind: 'text'; text: string; cut?: undefined }
  /** The bytes in lower-case hex; `bytes` is the length of the whole value. */
  | { kind: 'blob'; hex: string; bytes: number; cut?: true };

const encoder = new TextEncoder();

/** The longest prefix of `text` within `limit` UTF-8 bytes, with no split character. */
function cutUtf8(text: string, limit: number): string {
  if (text.length <= limit / 4) return text;
  const bytes = encoder.encode(text);
  if (bytes.length <= limit) return text;
  let end = limit;
  // A continuation byte (10xxxxxx) cannot start a character: step back to a start byte.
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  return new TextDecoder().decode(bytes.subarray(0, end));
}

/** The hex text of `bytes`. */
function hexOf(bytes: Uint8Array): string {
  let hex = '';
  for (const byte of bytes) hex += byte.toString(16).padStart(2, '0');
  return hex;
}

/** The cell of one value that `bun:sqlite` answered with `safeIntegers` on. */
export function sqliteCell(value: unknown, limit = SQLITE_VALUE_LIMIT_BYTES): SqliteCell {
  if (value === null || value === undefined) return { kind: 'null' };
  if (typeof value === 'bigint') return { kind: 'integer', text: value.toString() };
  if (typeof value === 'number') {
    // A REAL; `String` gives the shortest decimal that reads back to the same double.
    if (Number.isNaN(value)) return { kind: 'null' };
    return { kind: 'real', text: String(value) };
  }
  if (typeof value === 'string') {
    const kept = cutUtf8(value, limit);
    if (kept === value) return { kind: 'text', text: value };
    return { kind: 'text', text: kept, cut: true, bytes: encoder.encode(value).length };
  }
  if (value instanceof Uint8Array) {
    if (value.length <= limit) return { kind: 'blob', hex: hexOf(value), bytes: value.length };
    return { kind: 'blob', hex: hexOf(value.subarray(0, limit)), bytes: value.length, cut: true };
  }
  // `bun:sqlite` answers no other type; a boolean would come from a binding, never from a read.
  return { kind: 'text', text: String(value) };
}
