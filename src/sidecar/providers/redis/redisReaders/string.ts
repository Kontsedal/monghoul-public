/**
 * The string reader of the key inspector: one page is `GETRANGE` of at most the read's
 * `stringBytes` bytes from the cursor's byte offset. The page is bytes, never cut inside a
 * character by the server: the client decides how to show a split character. A JSON-like string is
 * an ordinary `bulk`. A HyperLogLog and a bitmap are strings, so they read here too.
 */
import { bulkJson, offsetOf, type Reader } from './common';

export const stringReader: Reader = {
  commands({ key, cursor, bounds }) {
    const start = offsetOf(cursor);
    if (start === null) return null;
    const end = start + bounds.stringBytes - 1;
    return [['GETRANGE', key, String(start), String(end)]];
  },
  build({ fact, cursor, bounds }, [reply]) {
    const bytes = reply?.kind === 'bulk' ? reply.bytes : new Uint8Array();
    const start = offsetOf(cursor) ?? 0;
    const end = start + bytes.length;
    // STRLEN says where the value ends; with no STRLEN, a full page may have more after it.
    const total = fact.size ? Number(fact.size.count) : null;
    const more =
      bytes.length > 0 && (total === null ? bytes.length === bounds.stringBytes : end < total);
    return {
      value: { shape: 'reply', reply: bulkJson(bytes) },
      page: {
        cursor,
        next: more ? String(end) : null,
        unit: 'bytes',
        kept: bytes.length,
        cut: null
      }
    };
  }
};
