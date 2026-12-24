/**
 * The list reader of the key inspector: a page is `LRANGE key start start+n-1` from the cursor's
 * index. An index names the end of a page exactly, so a page over the budget is cut after the last
 * item that fits, at least one, and the next page starts after it (`cut: 'bytes'`). A reply over
 * the reader's bound is asked again with a smaller `n`. Indexes move when items are pushed or
 * popped at the head between two pages; `LLEN` in the fact lets the client see a changed length.
 */
import type { SqlCell } from '@shared/providers/tabular';
import {
  bytesCell,
  columnsOf,
  offsetOf,
  pageNext,
  type Reader,
  rangeCount,
  rowsWithin,
  shrinkAttempts,
  tableOf
} from './common';

export const listReader: Reader = {
  attempts: shrinkAttempts,
  commands(context, attempt) {
    const start = offsetOf(context.cursor);
    if (start === null) return null;
    const count = rangeCount(context.pageSize, attempt);
    return [['LRANGE', context.key, String(start), String(start + count - 1)]];
  },
  build(context, [reply], attempt) {
    const start = offsetOf(context.cursor) ?? 0;
    const items = reply?.kind === 'array' ? reply.items : [];
    // `index` is the LRANGE offset, so it counts from 0. It is the number LSET and LINDEX take.
    // The grid's row gutter counts from 1 like every grid, so the two columns differ by one.
    const rows: SqlCell[][] = items.map((item, i) => [
      String(start + i),
      bytesCell('bytes' in item ? item.bytes : new Uint8Array(), context.bounds.cellBytes)
    ]);
    const kept = rowsWithin(rows, context.bounds.payloadBytes);
    const table = tableOf(
      columnsOf([
        ['index', 'integer', 'integer'],
        ['value', 'text', 'bulk']
      ]),
      rows.slice(0, kept)
    );
    return {
      value: { shape: 'table', table },
      page: {
        cursor: context.cursor,
        next: pageNext(context, start, kept, rows.length, rangeCount(context.pageSize, attempt)),
        unit: 'items',
        kept,
        cut: kept < rows.length ? 'bytes' : table.completeness.valuesComplete ? null : 'values'
      }
    };
  }
};
