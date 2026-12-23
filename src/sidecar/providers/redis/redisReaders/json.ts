/**
 * The JSON reader of the key inspector: a RedisJSON or Valkey JSON document (`ReJSON-RL`). Round 2
 * is `JSON.TYPE` and `JSON.DEBUG MEMORY`; the memory is a guard, because `JSON.GET` of a huge
 * document would pass the reader's 64 MiB bound.
 *
 * - **A document of 1 MiB or less** is `JSON.GET key`: one `bulk` of the server's JSON text. The
 *   server never parses it, so a 20-digit number keeps every digit; the client reads numbers as
 *   text.
 * - **A larger object** is its top-level keys, `JSON.OBJKEYS key $`, as a table of a page of keys
 *   at most. A larger root of another type is `too-large`. A refused `JSON.DEBUG` falls
 *   back to the fact's `MEMORY USAGE`.
 * - **A path** reads one part, `JSON.GET key <path>`, whatever the size.
 *
 * A text over 1 MiB keeps its first 1 MiB of bytes, and the page says `cut: 'values'`. An error
 * reply of `JSON.GET` or `JSON.OBJKEYS` ends the read, and the frame answers its state.
 */
import type { SqlCell } from '@shared/providers/tabular';
import { type RedisReply, replyText } from '../client/redisReplies';
import { replyJsonOf } from '../run/redisReplyJson';
import { bytesCell, columnsOf, type Reader, ReadStop, rowsWithin, tableOf } from './common';

/**
 * The text of the first reply that is not an array: `JSON.TYPE` sends a word or `[word]`, or nil.
 * Its error reply never gets here, because the frame answers it.
 */
function firstText(reply: RedisReply | undefined): string | null {
  let at = reply;
  while (at?.kind === 'array') at = at.items[0];
  return at && at.kind !== 'null' ? replyText(at) : null;
}

/** The top-level keys of `JSON.OBJKEYS key $`: one array a match, null for a match not an object. */
function topKeysOf(reply: RedisReply | undefined): Uint8Array[] {
  const first = reply?.kind === 'array' ? reply.items[0] : undefined;
  const keys = first?.kind === 'array' ? first.items : [];
  return keys.flatMap((key) => ('bytes' in key ? [key.bytes] : []));
}

export const jsonReader: Reader = {
  // One page only: a later cursor does not fit.
  commands: ({ key, cursor }) =>
    cursor === '0'
      ? [
          ['JSON.TYPE', key],
          ['JSON.DEBUG', 'MEMORY', key]
        ]
      : null,
  async build({ key, cursor, fact, path, pageSize, read, bounds }, [type, debug]) {
    const memoryText = debug && debug.kind === 'integer' ? debug.text : null;
    const extra = { jsonType: firstText(type), memory: memoryText };
    const page = { cursor, next: null, unit: 'bytes', kept: 0, cut: null } as const;
    const memory = Number(memoryText ?? fact.memory ?? 0);
    if (path === undefined && memory > bounds.stringBytes) {
      // A large root that is not an object has no keys to show: it is too large here, and a path
      // reads a part of it.
      if (extra.jsonType !== 'object') throw new ReadStop('too-large');
      const [reply] = await read([['JSON.OBJKEYS', key, '$']]);
      if (reply?.kind === 'error') throw new ReadStop(reply);
      const rows: SqlCell[][] = topKeysOf(reply).map((name) => [bytesCell(name, bounds.cellBytes)]);
      // A page of keys at most, within the budget; a path reads the rest.
      const fit = rowsWithin(rows, bounds.payloadBytes);
      const kept = Math.min(pageSize, fit);
      const table = tableOf(columnsOf([['key', 'text', 'bulk']]), rows.slice(0, kept));
      const cut =
        kept < rows.length
          ? fit < pageSize
            ? 'bytes'
            : 'items'
          : table.completeness.valuesComplete
            ? null
            : 'values';
      return {
        value: { shape: 'table', table, extra },
        page: { ...page, unit: 'items', kept, cut }
      };
    }
    const [reply = { kind: 'null' }] = await read([
      ['JSON.GET', key, ...(path === undefined ? [] : [path])]
    ]);
    // A refused read or a path that does not parse: the frame answers its state.
    if (reply.kind === 'error') throw new ReadStop(reply);
    const size = 'bytes' in reply ? reply.bytes.length : 0;
    const kept = Math.min(size, bounds.stringBytes);
    return {
      value: {
        shape: 'reply',
        reply: replyJsonOf(reply, {
          maxItems: bounds.items,
          maxValueBytes: bounds.stringBytes
        }),
        extra
      },
      page: { ...page, kept, cut: kept < size ? 'values' : null }
    };
  }
};
