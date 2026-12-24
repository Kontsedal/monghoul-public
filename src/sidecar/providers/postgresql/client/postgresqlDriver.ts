/**
 * The `pg` and `pg-cursor` adapters. The provider builds on these three shapes only and reads no
 * private field of either package.
 *
 * - `identityTypes`: per-query type parsers that keep every text value as the server sent it (a
 *   string or null); no global parser changes.
 * - `openCursor`: `readBatch(count)` answers `{ rows, fields }`. `pg-cursor` 2.22.1 passes the
 *   result as the callback's third argument only while the portal is open, so the adapter keeps the
 *   first callback's fields. After a failed read the cursor is done and `pg-cursor`'s own close
 *   would wait for a ReadyForQuery that never comes, so `close()` settles at once; the ROLLBACK
 *   releases the portal. `readBatch(count, budget)` measures rows as they arrive (in
 *   `handleDataRow`) and drops every row after the first one past the budget;
 *   `postgresqlDriver.unit.test.ts` runs the real package.
 * - `runWriteCollector`: a `pg.Query` with a `row` listener and no callback, so `pg` 8.23.1 keeps
 *   no rows; the collector keeps the first `cap` rows and counts the rest. It uses the extended
 *   protocol, so the server refuses two statements in one text.
 */
import pg, { type ClientBase, type CustomTypesConfig, type FieldDef } from 'pg';
import Cursor from 'pg-cursor';

/** A text-format value stays the exact server text; a binary-format value stays its bytes. */
export const identityTypes: CustomTypesConfig = {
  getTypeParser: (_oid: number, format?: string) =>
    format === 'binary' ? (value: Buffer) => value : (value: string) => value
};

/** One result column, in the order the server sent it. */
export type PostgresField = {
  name: string;
  dataTypeID: number;
  dataTypeModifier: number;
  dataTypeSize: number;
  tableID: number;
  columnID: number;
};

/** A row: one cell per field, in field order. A cell is the server text or null. */
export type PostgresRow = (string | null)[];

/** A driver field as a `PostgresField`. */
export function fieldOf(field: FieldDef): PostgresField {
  return {
    name: field.name,
    dataTypeID: field.dataTypeID,
    dataTypeModifier: field.dataTypeModifier,
    dataTypeSize: field.dataTypeSize,
    tableID: field.tableID,
    columnID: field.columnID
  };
}

/** A read's byte budget: the bytes left, and the size of a row. */
type CursorBudget = { left: number; sizeOf: (row: PostgresRow) => number };

export type PostgresCursor = {
  /**
   * Up to `count` rows, `count` a whole number from 1. An empty `rows` means the result is done.
   * With a budget, the rows stop before the first row that passes it, and `overBudget` is true.
   */
  readBatch(
    count: number,
    budget?: CursorBudget
  ): Promise<{ rows: PostgresRow[]; fields: PostgresField[]; overBudget?: true }>;
  /** Closes the portal; the client can run the next query after it settles. */
  close(): Promise<void>;
};

/** Opens a cursor with array rows and the identity parsers on `client`. */
export function openCursor(
  client: ClientBase,
  text: string,
  values: unknown[] = []
): PostgresCursor {
  const cursor = client.query(
    new Cursor<PostgresRow>(text, values, { rowMode: 'array', types: identityTypes })
  );
  let fields: PostgresField[] | undefined;
  let failure: Error | undefined;
  // The open read's budget: each row is measured before the cursor keeps it.
  let reading: (CursorBudget & { over: boolean }) | null = null;
  const keep = cursor as unknown as { handleDataRow(msg: { fields: PostgresRow }): void };
  const handleDataRow = keep.handleDataRow.bind(cursor);
  keep.handleDataRow = (msg) => {
    if (reading !== null) {
      if (reading.over) return;
      const size = reading.sizeOf(msg.fields);
      if (size > reading.left) {
        reading.over = true;
        return;
      }
      reading.left -= size;
    }
    handleDataRow(msg);
  };
  return {
    readBatch(count, budget) {
      // A count of 0 asks the server for every row.
      if (!Number.isInteger(count) || count < 1) {
        return Promise.reject(new RangeError('A cursor batch is a whole number of rows from 1.'));
      }
      reading = budget === undefined ? null : { ...budget, over: false };
      return new Promise((resolve, reject) => {
        cursor.read(count, (error, rows, result) => {
          const over = reading?.over === true;
          reading = null;
          if (error) {
            failure ??= error;
            return reject(failure);
          }
          if (!fields && result) fields = result.fields.map(fieldOf);
          resolve({ rows, fields: fields ?? [], ...(over ? { overBudget: true as const } : {}) });
        });
      });
    },
    close() {
      if (failure) return Promise.resolve();
      return new Promise((resolve, reject) => {
        cursor.close((error) => (error ? reject(error) : resolve()));
      });
    }
  };
}

export type WriteCollection = {
  /** The command tag's verb, for example `UPDATE`; null when the server sent none. */
  command: string | null;
  /** The command tag's count; null when the server sent none. */
  rowCount: number | null;
  fields: PostgresField[];
  /** The first `cap` returned rows. */
  rows: PostgresRow[];
  /** Every returned row the server sent, kept or not. */
  returnedRows: number;
  /** The rows `pg` kept on its own result: 0, or the collector's memory bound does not hold. */
  driverRows: number;
};

/** Runs a write and keeps at most `cap` of its returned rows. */
export function runWriteCollector(
  client: ClientBase,
  text: string,
  values: unknown[],
  cap: number
): Promise<WriteCollection> {
  return new Promise((resolve, reject) => {
    const config: pg.QueryArrayConfig & { queryMode: 'extended' } = {
      text,
      values,
      rowMode: 'array',
      types: identityTypes,
      queryMode: 'extended'
    };
    const query = new pg.Query<PostgresRow>(config);
    const rows: PostgresRow[] = [];
    let returnedRows = 0;
    query.on('row', (row: PostgresRow) => {
      returnedRows++;
      if (rows.length < cap) rows.push(row);
    });
    query.on('end', (result: pg.QueryResult) =>
      resolve({
        command: result.command ?? null,
        rowCount: result.rowCount ?? null,
        fields: (result.fields ?? []).map(fieldOf),
        rows,
        returnedRows,
        driverRows: result.rows.length
      })
    );
    query.on('error', reject);
    client.query(query);
  });
}
