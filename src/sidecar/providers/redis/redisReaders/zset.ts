/**
 * The sorted set reader of the key inspector: a page is `ZRANGE key start stop WITHSCORES` by rank,
 * not `ZSCAN`, so it is ordered, has a rank column and gives no member twice. RESP3 answers
 * `[member, score]` pairs with a double score, and RESP2 a flat array with the score as a bulk
 * string; `replyPairs` reads both. A score is the server's text, never a `Number`: `inf`, `-inf`
 * and a 17-digit score keep their text. A page over the budget is cut by rank, as a list page is
 * by index.
 */
import type { SqlCell } from '@shared/providers/tabular';
import { replyText } from '../client/redisReplies';
import {
  bytesCell,
  columnsOf,
  offsetOf,
  pageNext,
  type Reader,
  rangeCount,
  replyPairs,
  rowsWithin,
  shrinkAttempts,
  tableOf
} from './common';

export const zsetReader: Reader = {
  attempts: shrinkAttempts,
  commands(context, attempt) {
    const start = offsetOf(context.cursor);
    if (start === null) return null;
    const count = rangeCount(context.pageSize, attempt);
    return [['ZRANGE', context.key, String(start), String(start + count - 1), 'WITHSCORES']];
  },
  build(context, [reply], attempt) {
    const start = offsetOf(context.cursor) ?? 0;
    const pairs = replyPairs(reply);
    const rows: SqlCell[][] = pairs.map(([member, score], i) => [
      String(start + i),
      bytesCell('bytes' in member ? member.bytes : new Uint8Array(), context.bounds.cellBytes),
      replyText(score)
    ]);
    const kept = rowsWithin(rows, context.bounds.payloadBytes);
    const table = tableOf(
      columnsOf([
        ['rank', 'integer', 'integer'],
        ['member', 'text', 'bulk'],
        // One type name on both protocols: RESP2 sends the score as a bulk string.
        ['score', 'float', 'double']
      ]),
      rows.slice(0, kept)
    );
    return {
      value: { shape: 'table', table },
      page: {
        cursor: context.cursor,
        next: pageNext(context, start, kept, rows.length, rangeCount(context.pageSize, attempt)),
        unit: 'members',
        kept,
        cut: kept < rows.length ? 'bytes' : table.completeness.valuesComplete ? null : 'values'
      }
    };
  }
};
