/**
 * A Redis reply as JSON: the form a stored result and an MCP answer hold. The sidecar's `RedisReply`
 * (`sidecar/providers/redis/client/redisReplies.ts`) holds a `Uint8Array` for each byte string; this form
 * holds the same tree with each byte string as base64 and its size, and the same kind names.
 *
 * - Every number is its text, as the server sent it.
 * - A byte string whose base64 decodes to fewer bytes than `size` was cut: it holds the value's
 *   start (`redisBytesCut`), as a cut grid cell does (`isCutCell`).
 * - A container that the run's item cap cut says so in `cut`: how many items it kept of how many.
 *   A trailing marker item would break a map's pairs.
 */

/** A byte string: the base64 of its bytes, or of their start when the value was cut. */
export interface RedisBytes {
  base64: string;
  /** The server's byte count of the whole value. */
  size: number;
}

/**
 * A container's cut: the items the run kept, of the items the server sent or the key holds. An
 * assistant's answer can show fewer items than `kept` when it passes the MCP budget; then its
 * `projection.omittedItems` counts the rest.
 */
export interface RedisCut {
  kept: number;
  total: number;
}

export type RedisReplyJson = (
  | { kind: 'simple' | 'error' | 'bulk'; bytes: RedisBytes }
  | { kind: 'integer' | 'double' | 'bignum'; text: string }
  | { kind: 'boolean'; value: boolean }
  | { kind: 'null' }
  | { kind: 'verbatim'; format: string; bytes: RedisBytes }
  | { kind: 'array' | 'set' | 'push'; items: RedisReplyJson[]; cut?: RedisCut }
  | { kind: 'map'; entries: [RedisReplyJson, RedisReplyJson][]; cut?: RedisCut }
) & {
  /** The attribute the server sent before this reply (RESP3 `|`), as its pairs. */
  attributes?: [RedisReplyJson, RedisReplyJson][];
};

/** The count of bytes a base64 text holds. */
export function base64ByteCount(base64: string): number {
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return Math.floor((base64.length * 3) / 4) - padding;
}

/** Whether a byte string holds only the start of its value. */
export function redisBytesCut(bytes: RedisBytes): boolean {
  return base64ByteCount(bytes.base64) < bytes.size;
}
