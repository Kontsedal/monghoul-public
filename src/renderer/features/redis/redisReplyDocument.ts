/**
 * A Redis reply as a document the nested tree draws: a stream's
 * `XINFO STREAM`, the `XRANGE` reply of a stream past 128 columns. Every number keeps its text:
 * an integer becomes `{$numberLong: text}` and a double or a big number `{$numberDecimal: text}`,
 * the forms the tree draws as numbers (`readSqlJson`'s). A byte string is its text, or its escaped
 * text when it is not UTF-8; a cut one ends with "…". A map's keys are their text; a key that
 * repeats gets its place after it.
 */
import { redisBytesText } from '@shared/providers/redis/redisBytesText';
import { bytesOfBase64 } from '@shared/providers/redis/redisChangePlans';
import { type RedisReplyJson, redisBytesCut } from '@shared/providers/redis/redisReply';

const strict = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** A byte string's text: UTF-8 as it is, else escaped, with "…" when it is cut. */
function bytesText(bytes: { base64: string; size: number }): string {
  const raw = bytesOfBase64(bytes.base64);
  let text: string;
  try {
    text = strict.decode(raw);
  } catch {
    text = redisBytesText(raw);
  }
  return redisBytesCut(bytes) ? `${text}…` : text;
}

/** `reply` as a plain value for the nested tree. */
export function replyDocumentOf(reply: RedisReplyJson): unknown {
  switch (reply.kind) {
    case 'simple':
    case 'bulk':
    case 'verbatim':
      return bytesText(reply.bytes);
    case 'error':
      return { error: bytesText(reply.bytes) };
    case 'integer':
      return { $numberLong: reply.text };
    case 'double':
    case 'bignum':
      return { $numberDecimal: reply.text };
    case 'boolean':
      return reply.value;
    case 'null':
      return null;
    case 'array':
    case 'set':
    case 'push':
      return reply.items.map(replyDocumentOf);
    case 'map': {
      const document: Record<string, unknown> = {};
      for (const [key, value] of reply.entries) {
        const shown = replyDocumentOf(key);
        const base = typeof shown === 'string' ? shown : JSON.stringify(shown);
        let name = base;
        for (let n = 2; Object.hasOwn(document, name); n++) name = `${base} (${n})`;
        document[name] = replyDocumentOf(value);
      }
      return document;
    }
  }
}
