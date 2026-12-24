import { describe, expect, it } from 'bun:test';
import { EventEmitter } from 'node:events';
import { openCursor } from '@sidecar/providers/postgresql/client/postgresqlDriver';
import { budgetBatchRows } from '@sidecar/providers/postgresql/transfer/postgresqlTableExport';
import { rowBytes } from '@sidecar/providers/sql/transfer/sqlTableReader';

/**
 * `openCursor`'s byte budget on the real `pg-cursor`: no server, the protocol messages come from a
 * fake connection. After hundreds of small rows a FETCH asks for hundreds of rows, and the rows
 * that arrive then are large; the cursor keeps no row past the budget, so one FETCH holds no more
 * than the budget.
 */

const SMALL_ROWS = 405;
const LARGE = 256 * 1024;

/** A client whose connection answers each FETCH with `rowAt(n)` for the next rows. */
function fakeClient(rowAt: (n: number) => string) {
  let cursor: any;
  let sent = 0;
  const connection = Object.assign(new EventEmitter(), {
    parse() {},
    bind() {},
    describe() {},
    flush() {},
    close() {},
    sync() {
      setImmediate(() => connection.emit('readyForQuery'));
    },
    execute({ rows }: { rows: number }) {
      setImmediate(() => {
        for (let i = 0; i < rows; i++) {
          cursor.handleDataRow({ fields: [rowAt(sent)] });
          sent++;
        }
        cursor.handlePortalSuspended();
      });
    }
  });
  return {
    query(c: any) {
      cursor = c;
      c.submit(connection);
      c.handleRowDescription({
        fields: [
          {
            name: 'v',
            dataTypeID: 25,
            dataTypeModifier: -1,
            dataTypeSize: -1,
            tableID: 0,
            columnID: 0,
            format: 'text'
          }
        ]
      });
      return c;
    }
  };
}

describe('openCursor with a byte budget', () => {
  it('keeps no row past the budget when large rows follow many small ones', async () => {
    const client = fakeClient((n) => (n < SMALL_ROWS ? '0000000000' : 'A'.repeat(LARGE)));
    const cursor = openCursor(client as never, 'SELECT v FROM t');
    const budget = 16 * 1024 * 1024;
    let kept = 0;
    let bytes = 0;
    let largest = 0;
    let largestBatch = 0;
    for (;;) {
      const want = budgetBatchRows(budget - bytes, kept, largest);
      const batch = await cursor.readBatch(want, { left: budget - bytes, sizeOf: rowBytes });
      const held = batch.rows.reduce((sum, row) => sum + rowBytes(row), 0);
      largestBatch = Math.max(largestBatch, held);
      for (const row of batch.rows) largest = Math.max(largest, rowBytes(row));
      kept += batch.rows.length;
      bytes += held;
      if (batch.overBudget) break;
    }
    // Without the budget, one FETCH would hold 500 large rows: 125 MiB.
    expect(largestBatch).toBeLessThanOrEqual(budget);
    expect(bytes).toBeLessThanOrEqual(budget);
    expect(kept).toBe(SMALL_ROWS + Math.floor((budget - SMALL_ROWS * 10) / LARGE));
    await cursor.close();
  });

  it('a read with no budget keeps every row, and the next read starts a new budget', async () => {
    const client = fakeClient(() => 'xxxx');
    const cursor = openCursor(client as never, 'SELECT v FROM t');
    expect((await cursor.readBatch(3)).rows).toHaveLength(3);
    const capped = await cursor.readBatch(3, { left: 9, sizeOf: rowBytes });
    expect(capped.rows).toHaveLength(2);
    expect(capped.overBudget).toBe(true);
    const next = await cursor.readBatch(3);
    expect(next.rows).toHaveLength(3);
    expect(next.overBudget).toBeUndefined();
    await cursor.close();
  });
});
