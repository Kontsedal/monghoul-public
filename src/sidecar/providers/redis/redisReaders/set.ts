/**
 * The set reader of the key inspector: a page is one `SSCAN` batch, with the hash reader's rule. A
 * batch over the page budget is asked again from the same cursor with a smaller `COUNT`, and a
 * batch of one member is kept with its cell cut at 1 MiB.
 * `SMEMBERS` is never sent. A member is its exact bytes: text, or hex when it is not UTF-8.
 */
import type { SqlCell } from '@shared/providers/tabular';
import {
  bytesCell,
  cellBytes,
  columnsOf,
  type Reader,
  scanBatch,
  scanCommands,
  scanCounts,
  shrinkAttempts,
  tableOf
} from './common';

export const setReader: Reader = {
  attempts: shrinkAttempts,
  commands: (context, attempt) => scanCommands('SSCAN', context, attempt),
  async build(context, [reply], attempt) {
    const batch = await scanBatch('SSCAN', context, reply, attempt);
    const rows: SqlCell[][] = [];
    const seen = new Set<string>();
    let bytes = 0;
    for (const member of batch.keys) {
      // SSCAN may give a member twice; the page shows it once.
      const id = Buffer.from(member).toString('base64');
      if (seen.has(id)) continue;
      seen.add(id);
      const cell = bytesCell(member, context.bounds.cellBytes);
      bytes += cellBytes(cell);
      rows.push([cell]);
    }
    if (bytes > context.bounds.payloadBytes && attempt < scanCounts(context.pageSize).length - 1) {
      return 'retry';
    }
    const table = tableOf(columnsOf([['member', 'text', 'bulk']]), rows);
    return {
      value: { shape: 'table', table },
      page: {
        cursor: context.cursor,
        next: batch.cursor === '0' ? null : batch.cursor,
        unit: 'members',
        kept: rows.length,
        cut: table.completeness.valuesComplete ? null : 'values'
      }
    };
  }
};
