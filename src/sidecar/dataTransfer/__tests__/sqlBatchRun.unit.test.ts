import { describe, expect, it } from 'bun:test';
import type { BrowseLocator } from '@shared/providers/providerTab';
import {
  newBatchTally,
  runSqlBatches,
  type SqlBatchRow,
  SqlBatchStop
} from '@sidecar/dataTransfer/sqlBatchRun';
import type { SqlRunProfile } from '@sidecar/providers/sql/run/sqlProviders';
import type {
  SqlImportBatch,
  SqlImportBatchOutcome,
  SqlTableWriter
} from '@sidecar/providers/sql/transfer/sqlTableWriter';

/**
 * The shared batch loop of a SQL table write. Import into Table's own cases are in
 * `sqlTableImport.unit.test.ts`; these cases check the lazy row source that Generate Data gives it:
 * the loop reads a batch's rows only when it has room for them, and a stop reads no more and
 * closes the source.
 */

const TABLE: BrowseLocator = {
  version: 1,
  providerId: 'postgresql',
  kind: 'table',
  database: 'shop',
  schema: 'public',
  name: 'orders'
};

function writerOf(outcome?: (batch: SqlImportBatch, n: number) => SqlImportBatchOutcome) {
  const seen: { rows: number; read: number }[] = [];
  let read = 0;
  const writer: SqlTableWriter = {
    providerId: 'postgresql',
    batchRows: 3,
    describe: async () => {
      throw new Error('not used');
    },
    reviewStatement: () => '',
    async writeBatch(batch) {
      seen.push({ rows: batch.rows.length, read });
      return outcome?.(batch, seen.length) ?? { status: 'committed', rows: batch.rows.length };
    },
    afterImport: () => {}
  };
  /** A source of `count` generated rows that counts what the loop read and whether it closed. */
  const source = (count: number) => {
    const state = { closed: false };
    async function* rows(): AsyncGenerator<SqlBatchRow> {
      try {
        for (let n = 1; n <= count; n++) {
          read = n;
          yield { place: `row ${n}`, cells: [String(n)] };
        }
      } finally {
        state.closed = true;
      }
    }
    return { rows: rows(), state };
  };
  return { writer, seen, source };
}

const input = (tally = newBatchTally()) => ({
  operationId: 'gen1',
  profile: { id: 'c1' } as SqlRunProfile,
  locator: TABLE,
  described: { table: { columns: [], primaryKey: [], fingerprint: 'fp' }, engine: null },
  columns: ['id'],
  strategy: 'insert' as const,
  signal: new AbortController().signal,
  tally,
  words: { source: 'the run', verb: 'generated', rest: 'No more rows were generated.' }
});

describe('runSqlBatches with a lazy row source', () => {
  it('reads one batch of rows at a time and counts what it wrote', async () => {
    const { writer, seen, source } = writerOf();
    const { rows, state } = source(10);
    const tally = newBatchTally();
    const progress: number[] = [];
    await runSqlBatches(writer, rows, {
      ...input(tally),
      onCommitted: (committed) => progress.push(committed)
    });
    // The source had given only the rows of the batches written so far, and one more at most.
    expect(seen).toEqual([
      { rows: 3, read: 3 },
      { rows: 3, read: 6 },
      { rows: 3, read: 9 },
      { rows: 1, read: 10 }
    ]);
    expect(progress).toEqual([3, 6, 9, 10]);
    expect(tally).toEqual({ committed: 10, batches: 4, uncertain: false, notes: [] });
    expect(state.closed).toBe(true);
  });

  it('stops at a refused row, reads no more rows and closes the source', async () => {
    const { writer, seen, source } = writerOf((batch, n) =>
      n === 2
        ? { status: 'refused', rowIndex: 1, message: 'id needs a whole number.' }
        : {
            status: 'committed',
            rows: batch.rows.length
          }
    );
    const { rows, state } = source(100_000);
    const tally = newBatchTally();
    const stop = await runSqlBatches(writer, rows, input(tally)).catch((error) => error);
    expect(stop).toBeInstanceOf(SqlBatchStop);
    expect((stop as SqlBatchStop).message).toBe(
      'Stopped at row 5 of the run: id needs a whole number. 3 rows were generated before it, in 1 batch. The batch that holds row 5 was not saved. No more rows were generated.'
    );
    expect((stop as SqlBatchStop).code).toBe('VALUE_REFUSED');
    expect(seen.at(-1)?.read).toBe(6);
    expect(state.closed).toBe(true);
    expect(tally).toEqual({ committed: 3, batches: 2, uncertain: false, notes: [] });
  });

  it('takes a plain iterable too', async () => {
    const { writer, seen } = writerOf();
    const rows = [1, 2, 3, 4].map((n) => ({ place: `row ${n}`, cells: [String(n)] }));
    await runSqlBatches(writer, rows, input());
    expect(seen.map((batch) => batch.rows)).toEqual([3, 1]);
  });
});
