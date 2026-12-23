/**
 * The edit capture of a SQLite read: after the rows, on the read's own host, read the table's facts and each loaded row's
 * hash, so a later apply finds exactly the row the user saw. SQLite has no row version, so the
 * host hashes each row in full (`sqliteHostEdits.ts`).
 *
 * The text's shape (`sqliteEditShape.ts`) is the first gate. Each result column maps to a table
 * column by its name, as SQLite compares names with ASCII case folding. The key is the primary
 * key, or `rowid` for a rowid table with no primary key; each key column must be in the result. A
 * row whose key cell is NULL or cut cannot be edited. The capture has 2 seconds; a slow one or any
 * failure gives a refusal, never an error: the result stays a read.
 */
import type {
  SqlColumnEditRefusal,
  SqlEditColumn,
  SqlInsertDescriptor,
  SqlResultEditRefusal,
  SqlRowEditRefusal
} from '@shared/providers/sql/sqlEdit';
import type { SqlColumn } from '@shared/providers/sql/sqlResult';
import type { SqlEditCapture } from '../../sql/writes/sqlEditSnapshots';
import type {
  SqliteColumn,
  SqliteHostRequestBody,
  SqliteKeyValue,
  SqliteRowHashesAnswer,
  SqliteTableColumn,
  SqliteTableFactsAnswer
} from '../host/sqliteHostProtocol';
import type { SqliteCell } from '../host/sqliteValues';
import type { SqliteEditableSelect } from './sqliteEditShape';

/** The capture's whole budget, as PostgreSQL's (`EDIT_CAPTURE_BUDGET_MS`). */
export const SQLITE_EDIT_CAPTURE_BUDGET_MS = 2000;

/** The key a row is found by: `rowid`, or the primary key's columns in key order. */
export type SqliteEditKey = { kind: 'rowid' } | { kind: 'columns'; names: string[] };

/** One loaded row: its key values and its hash, or null when it cannot be found again. */
interface SqliteEditRow {
  key: SqliteKeyValue[] | null;
  hash: string | null;
}

export interface SqliteEditCapture extends SqlEditCapture {
  key: SqliteEditKey;
  rows: SqliteEditRow[];
  /** The table's facts hash at the capture (`tableFacts`): the apply refuses a changed table. */
  factsHash: string;
}

export type SqliteEditOutcome =
  | { ok: true; capture: SqliteEditCapture }
  | { ok: false; refusal: SqlResultEditRefusal; kill?: true };

/** The names SQLite gives the rowid of a rowid table. */
const ROWID_NAMES = new Set(['rowid', '_rowid_', 'oid']);

/** SQLite compares names with ASCII case folding. */
const fold = (name: string) => name.replace(/[A-Z]/g, (c) => c.toLowerCase());

/** The objects SQLite keeps for itself. */
const RESERVED = /^sqlite_/i;

/** A result cell as a key value, or null when it cannot name a row (NULL, cut). */
export function keyValueOf(cell: SqliteCell): SqliteKeyValue | null {
  switch (cell.kind) {
    case 'null':
      return null;
    case 'integer':
    case 'real':
      return { kind: cell.kind, text: cell.text };
    case 'text':
      return cell.cut ? null : { kind: 'text', text: cell.text };
    case 'blob':
      return cell.cut ? null : { kind: 'blob', hex: cell.hex };
  }
}

/** A table column that is the rowid's alias: the one primary key column, of type INTEGER. */
function isRowidAlias(column: SqliteTableColumn, facts: SqliteTableFactsAnswer): boolean {
  const keyColumns = facts.columns.filter((each) => each.pk > 0);
  return (
    !facts.withoutRowid &&
    keyColumns.length === 1 &&
    column.pk === 1 &&
    column.type.toUpperCase() === 'INTEGER'
  );
}

function columnRefusal(column: SqliteTableColumn | null): SqlColumnEditRefusal | null {
  // `null`: the result's rowid, which no write changes.
  if (column === null || column.pk > 0) return 'key';
  if (column.hidden === 2 || column.hidden === 3) return 'generated';
  if (column.type.toUpperCase().includes('BLOB')) return 'type';
  return null;
}

/** Add row's fields: every column a row stores, and which ones need a value. */
function insertOf(
  facts: SqliteTableFactsAnswer,
  columnIdOf: (name: string) => string | null
): SqlInsertDescriptor {
  const fields = facts.columns
    .filter((column) => column.hidden === 0)
    .map((column) => ({
      fieldId: `f${column.cid}`,
      name: column.name,
      attnum: column.cid,
      type: column.type,
      // The rowid's alias gets the next rowid when it has no value.
      required: column.notNull && !column.hasDefault && !isRowidAlias(column, facts),
      hasDefault: column.hasDefault || isRowidAlias(column, facts),
      columnId: columnIdOf(column.name)
    }));
  return { fields, refusal: null };
}

/** The capture's facts from the table and the result, before any row: the columns and the key. */
export function sqliteEditFacts(
  facts: SqliteTableFactsAnswer,
  select: SqliteEditableSelect,
  answerColumns: readonly SqliteColumn[],
  resultColumns: readonly SqlColumn[]
):
  | {
      ok: true;
      columns: SqlEditColumn[];
      key: SqliteEditKey;
      keyAt: number[];
      insert: SqlInsertDescriptor;
    }
  | { ok: false; refusal: SqlResultEditRefusal } {
  if (facts.type !== 'table' || RESERVED.test(select.table)) {
    return { ok: false, refusal: 'relation-kind' };
  }
  const byName = new Map(facts.columns.map((column) => [fold(column.name), column]));
  const used = new Set<string>();
  const mapped: (SqliteTableColumn | null)[] = [];
  for (const column of answerColumns) {
    const name = fold(column.name);
    const table = byName.get(name);
    if (table) {
      if (used.has(name)) return { ok: false, refusal: 'columns' };
      used.add(name);
      mapped.push(table);
      continue;
    }
    // The rowid of a rowid table, when no column has its name.
    if (ROWID_NAMES.has(name) && !facts.withoutRowid && !used.has('rowid')) {
      used.add('rowid');
      mapped.push(null);
      continue;
    }
    return { ok: false, refusal: 'columns' };
  }
  const keyColumns = facts.columns.filter((column) => column.pk > 0).sort((a, b) => a.pk - b.pk);
  let key: SqliteEditKey;
  let keyAt: number[];
  if (keyColumns.length > 0) {
    keyAt = keyColumns.map((column) => mapped.indexOf(column));
    if (keyAt.some((at) => at < 0)) return { ok: false, refusal: 'key-columns' };
    key = { kind: 'columns', names: keyColumns.map((column) => column.name) };
  } else {
    // A table with a column named like the rowid hides it: no row can be found by it.
    const shadowed = facts.columns.some((column) => ROWID_NAMES.has(fold(column.name)));
    const at = mapped.indexOf(null);
    if (shadowed || at < 0) return { ok: false, refusal: 'no-key' };
    key = { kind: 'rowid' };
    keyAt = [at];
  }
  const columns = mapped.map(
    (column, at): SqlEditColumn => ({
      columnId: resultColumns[at]?.id ?? `c${at}`,
      name: column?.name ?? 'rowid',
      attnum: column?.cid ?? -1,
      type: column?.type ?? 'INTEGER',
      refusal: columnRefusal(column),
      ...(column?.hasDefault ? { hasDefault: true } : {})
    })
  );
  const columnIdOf = (name: string) => {
    const at = mapped.findIndex((column) => column !== null && fold(column.name) === fold(name));
    return at < 0 ? null : (resultColumns[at]?.id ?? `c${at}`);
  };
  return { ok: true, columns, key, keyAt, insert: insertOf(facts, columnIdOf) };
}

/** The capture of a read's rows on its host, or the refusal; it never throws. */
export async function captureSqliteEdit(input: {
  request<T>(body: SqliteHostRequestBody): Promise<T>;
  select: SqliteEditableSelect;
  answerColumns: readonly SqliteColumn[];
  resultColumns: readonly SqlColumn[];
  /** The rows the result kept, in its order. */
  rows: readonly SqliteCell[][];
  deadlineAt: number;
}): Promise<SqliteEditOutcome> {
  const budgetAt = Math.min(Date.now() + SQLITE_EDIT_CAPTURE_BUDGET_MS, input.deadlineAt);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<'late'>((resolve) => {
    timer = setTimeout(() => resolve('late'), Math.max(0, budgetAt - Date.now()));
  });
  try {
    const capture = (async (): Promise<SqliteEditOutcome> => {
      const facts = await input.request<SqliteTableFactsAnswer>({
        op: 'tableFacts',
        table: input.select.table
      });
      const shaped = sqliteEditFacts(facts, input.select, input.answerColumns, input.resultColumns);
      if (!shaped.ok) return shaped;
      const keys = input.rows.map((row) => {
        const values = shaped.keyAt.map((at) => keyValueOf(row[at] ?? { kind: 'null' }));
        return values.every((value) => value !== null) ? (values as SqliteKeyValue[]) : null;
      });
      const asked = keys.filter((key): key is SqliteKeyValue[] => key !== null);
      const answer =
        asked.length > 0
          ? await input.request<SqliteRowHashesAnswer>({
              op: 'rowHashes',
              table: input.select.table,
              key: shaped.key,
              rows: asked
            })
          : { hashes: [] };
      let next = 0;
      const rows: SqliteEditRow[] = keys.map((key) =>
        key === null ? { key: null, hash: null } : { key, hash: answer.hashes[next++] ?? null }
      );
      const rowRefusals = new Map<number, SqlRowEditRefusal>();
      rows.forEach((row, at) => {
        if (row.hash === null) rowRefusals.set(at, 'unknown-key');
      });
      return {
        ok: true,
        capture: {
          relation: { schema: 'main', name: input.select.table },
          columns: shaped.columns,
          insert: shaped.insert,
          canDelete: true,
          key: shaped.key,
          factsHash: facts.hash,
          rows,
          ...(rowRefusals.size > 0 ? { rowRefusals } : {})
        }
      };
    })().catch((): SqliteEditOutcome => ({ ok: false, refusal: 'capture' }));
    const first = await Promise.race([capture, late]);
    // A slow capture ends its host, so its query stops and no later request waits behind it.
    return first === 'late' ? { ok: false, refusal: 'capture', kill: true } : first;
  } finally {
    clearTimeout(timer);
  }
}
