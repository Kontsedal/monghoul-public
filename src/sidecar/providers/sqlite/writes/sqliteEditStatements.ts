/**
 * The statements of a batch of SQLite grid changes. Pure: from an edit snapshot and the client's staged changes it checks
 * the limits, puts the changes in PostgreSQL's canonical order (`postgresqlEditStatements.ts`), and
 * builds one statement a change with its preview and the batch digest.
 *
 * - **Order.** Deletes, then updates, then inserts; rows by their key's text, inserts by their
 *   draft ID's bytes; the columns of a change by their place in the table.
 * - **Rows.** An update or a delete names its row by the key; the host checks the row's hash before
 *   it runs the statement (`applyBatch`), so a row another program changed since the read stops
 *   the batch. The key values bind last, with their storage class.
 * - **Values.** Each value binds as text, and the column's affinity converts it as SQLite does for
 *   any text; NULL is a null value. SQLite sets a default only in a new row: an insert leaves the
 *   column out, and an update to DEFAULT is refused. An insert of defaults only is
 *   `DEFAULT VALUES`.
 * - **Refusals.** A token the snapshot does not hold, a column or a field that may not be
 *   written, a required field with no value, a second change of one row and a batch over the
 *   limits fail before any statement exists.
 */
import { createHash } from 'node:crypto';
import {
  PG_MUTATION_LIMITS,
  type PgEditValue,
  type PgMutationInput,
  type PgPreviewParameter,
  type PgPreviewStatement,
  type PgRowChange
} from '@shared/providers/postgresql/postgresqlEdit';
import type { SqlEditColumn, SqlInsertField } from '@shared/providers/sql/sqlEdit';
import { sqliteBoundValue } from '@shared/providers/sqlite/sqliteParameters';
import { quoteSqliteName } from '@shared/providers/sqlite/sqliteQuote';
import { EditInputError } from '../../sql/writes/editInputError';
import type { SqliteKeyValue } from '../host/sqliteHostProtocol';
import type { SqliteEditCapture } from './sqliteEditCapture';

/** One built statement: its text, its values, the row it checks, and what the review shows. */
export interface SqliteEditStatement {
  changeIndex: number;
  kind: 'update' | 'delete' | 'insert';
  text: string;
  /** The values the statement sets, before the key's. */
  values: (string | number | null)[];
  /** An update's or a delete's row: its key, bound last, and its hash at the capture. */
  row?: { key: SqliteKeyValue[]; hash: string };
  preview: PgPreviewStatement;
}

export interface SqliteEditBatch {
  statements: SqliteEditStatement[];
  /** SHA-256 of the snapshot, the table's facts hash and every statement with its values. */
  digest: string;
}

/** What the builder reads of a snapshot. */
export interface SqliteEditBatchSource {
  snapshotId: string;
  capture: SqliteEditCapture;
  /** A row token's place in the result. */
  rowOf: ReadonlyMap<string, number>;
}

/** A column with no declared type, or STRICT's ANY: SQLite keeps a value's class as given. */
const keepsClass = (type: string) => type.trim() === '' || type.trim().toUpperCase() === 'ANY';

/** An update to DEFAULT: SQLite has no DEFAULT in an UPDATE. */
export const SQLITE_UPDATE_DEFAULT_TEXT =
  'SQLite sets a default only in a new row. Enter a value or NULL.';

const utf8 = (text: string) => Buffer.byteLength(text, 'utf8');

/** Byte order of two strings' UTF-8, the order of draft IDs. */
const byteOrder = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));

/** A key value's text in the review. */
const keyText = (value: SqliteKeyValue) => ('text' in value ? value.text : `X'${value.hex}'`);

/** Builds the batch of `input` over `source`; throws `EditInputError` for anything that does not fit. */
export function buildSqliteEditBatch(
  source: SqliteEditBatchSource,
  input: PgMutationInput
): SqliteEditBatch {
  const { capture } = source;
  if (input.snapshotId !== source.snapshotId) {
    throw new EditInputError('The changes belong to another result. Run the query again to edit.');
  }
  if (input.changes.length === 0) throw new EditInputError('There is no change to apply.');
  if (input.changes.length > PG_MUTATION_LIMITS.changes) {
    throw new EditInputError(
      `A batch holds at most ${PG_MUTATION_LIMITS.changes} changes; this one has ${input.changes.length}.`
    );
  }
  const columnById = new Map(capture.columns.map((column) => [column.columnId, column]));
  const fieldById = new Map(capture.insert.fields.map((field) => [field.fieldId, field]));
  // The main file's table, never a TEMP one of the same name.
  const table = `main.${quoteSqliteName(capture.relation.name)}`;
  const keyNames = capture.key.kind === 'rowid' ? ['rowid'] : capture.key.names;
  const where = keyNames
    .map((name) => (name === 'rowid' ? 'rowid = ?' : `${quoteSqliteName(name)} = ?`))
    .join(' AND ');
  const keyTypes = keyNames.map((name) =>
    name === 'rowid'
      ? 'INTEGER'
      : (capture.columns.find((column) => column.name === name)?.type ?? '')
  );

  let bytes = 0;
  const checked = (name: string, value: PgEditValue): PgEditValue => {
    if (value.kind !== 'value') return value;
    const size = utf8(value.text);
    if (size > PG_MUTATION_LIMITS.cellBytes) {
      throw new EditInputError(`A value of ${name} is over 1 MiB.`);
    }
    bytes += size;
    return value;
  };

  type Cell = { name: string; type: string; place: number; value: PgEditValue };
  type Planned = {
    kind: PgRowChange['kind'];
    order: string;
    change: PgRowChange;
    row?: number;
    cells: Cell[];
  };
  const planned: Planned[] = [];
  const seenRows = new Set<string>();
  const seenDrafts = new Set<string>();
  for (const change of input.changes) {
    if (change.kind === 'insert') {
      if (capture.insert.refusal)
        throw new EditInputError('This table does not take new rows here.');
      if (seenDrafts.has(change.draftId)) throw new EditInputError('A new row comes two times.');
      seenDrafts.add(change.draftId);
      const cells: Cell[] = [];
      for (const [fieldId, value] of Object.entries(change.values)) {
        const field: SqlInsertField | undefined = fieldById.get(fieldId);
        if (!field) throw new EditInputError('A new row names a column the table does not take.');
        // A default is the column left out of the INSERT.
        if (value.kind === 'default') {
          if (!field.hasDefault && field.required) {
            throw new EditInputError(`${field.name} has no default; it needs a value.`);
          }
          continue;
        }
        cells.push({
          name: field.name,
          type: field.type,
          place: field.attnum,
          value: checked(field.name, value)
        });
      }
      for (const field of capture.insert.fields) {
        if (!field.required) continue;
        const value = change.values[field.fieldId];
        if (value?.kind !== 'value') {
          throw new EditInputError(`${field.name} needs a value in a new row.`);
        }
      }
      cells.sort((a, b) => a.place - b.place);
      planned.push({ kind: 'insert', order: change.draftId, change, cells });
      continue;
    }
    const row = source.rowOf.get(change.rowToken);
    if (row === undefined) {
      throw new EditInputError('A changed row is not in this result. Run the query again to edit.');
    }
    const captured = capture.rows[row];
    if (!captured?.key || captured.hash === null) {
      throw new EditInputError('This row cannot be found again. Run the query again to edit.');
    }
    if (seenRows.has(change.rowToken)) throw new EditInputError('A row has two changes.');
    seenRows.add(change.rowToken);
    const order = JSON.stringify(captured.key);
    if (change.kind === 'delete') {
      if (!capture.canDelete) throw new EditInputError('Rows cannot be deleted here.');
      planned.push({ kind: 'delete', order, change, row, cells: [] });
      continue;
    }
    const cells: Cell[] = [];
    for (const [columnId, value] of Object.entries(change.values)) {
      const column: SqlEditColumn | undefined = columnById.get(columnId);
      if (!column) throw new EditInputError('A change names a column the result does not have.');
      if (column.refusal) {
        throw new EditInputError(`${column.name} cannot be changed here (${column.refusal}).`);
      }
      if (value.kind === 'default') throw new EditInputError(SQLITE_UPDATE_DEFAULT_TEXT);
      cells.push({
        name: column.name,
        type: column.type,
        place: column.attnum,
        value: checked(column.name, value)
      });
    }
    if (cells.length === 0) throw new EditInputError('An update changes no column.');
    cells.sort((a, b) => a.place - b.place);
    planned.push({ kind: 'update', order, change, row, cells });
  }
  if (bytes > PG_MUTATION_LIMITS.batchBytes) {
    throw new EditInputError('The changes are over 4 MiB together.');
  }

  const rank = { delete: 0, update: 1, insert: 2 } as const;
  planned.sort((a, b) => rank[a.kind] - rank[b.kind] || byteOrder(a.order, b.order));

  const statements = planned.map((plan, changeIndex): SqliteEditStatement => {
    const values: (string | number | null)[] = [];
    const parameters: PgPreviewParameter[] = [];
    const bind = (type: string, text: string | null) => {
      // A column with no type, or STRICT's ANY, keeps a value's class as given, so a plain number
      // binds as a number, by the rule of bound values.
      values.push(text !== null && keepsClass(type) ? sqliteBoundValue(text) : text);
      parameters.push({ index: parameters.length + 1, type, text });
      return '?';
    };
    const captured = plan.row === undefined ? undefined : capture.rows[plan.row];
    const row =
      captured?.key && captured.hash ? { key: captured.key, hash: captured.hash } : undefined;
    // The key values bind after the set values; the review shows them in the same places.
    const keyParameters = () => {
      for (const [k, value] of (row?.key ?? []).entries()) {
        parameters.push({
          index: parameters.length + 1,
          type: keyTypes[k] ?? '',
          text: keyText(value)
        });
      }
    };
    const boundValueOf = (cell: Cell) =>
      bind(cell.type, cell.value.kind === 'value' ? cell.value.text : null);
    let text: string;
    if (plan.kind === 'delete') {
      text = `DELETE FROM ${table} WHERE ${where}`;
      keyParameters();
    } else if (plan.kind === 'update') {
      const sets = plan.cells
        .map((cell) => `${quoteSqliteName(cell.name)} = ${boundValueOf(cell)}`)
        .join(', ');
      // OR ABORT: the table's own ON CONFLICT REPLACE would delete another row.
      text = `UPDATE OR ABORT ${table} SET ${sets} WHERE ${where}`;
      keyParameters();
    } else if (plan.cells.length === 0) {
      text = `INSERT OR ABORT INTO ${table} DEFAULT VALUES`;
    } else {
      const names = plan.cells.map((cell) => quoteSqliteName(cell.name)).join(', ');
      const list = plan.cells.map((cell) => boundValueOf(cell)).join(', ');
      text = `INSERT OR ABORT INTO ${table} (${names}) VALUES (${list})`;
    }
    const change = plan.change;
    return {
      changeIndex,
      kind: plan.kind,
      text,
      values,
      ...(row ? { row } : {}),
      preview: {
        changeIndex,
        kind: plan.kind,
        sql: text,
        parameters,
        target:
          change.kind === 'insert' ? { draftId: change.draftId } : { rowToken: change.rowToken },
        cells: plan.cells.map((cell) => ({ column: cell.name, value: cell.value }))
      }
    };
  });

  const digest = createHash('sha256')
    .update(
      JSON.stringify([
        source.snapshotId,
        capture.factsHash,
        statements.map((statement) => [
          statement.kind,
          statement.text,
          statement.values,
          statement.row ?? null
        ])
      ])
    )
    .digest('hex');
  return { statements, digest };
}
