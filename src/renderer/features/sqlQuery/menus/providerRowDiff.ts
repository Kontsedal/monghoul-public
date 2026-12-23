/**
 * The rows of a SQL result as the entries of MongoDB's Document Diff window. Pure. Each row is JSON
 * text that the builder writes itself, so an int8 or a numeric keeps every digit: no value passes
 * through a JavaScript number. All columns are in the diff, in their order, as Copy writes them, so
 * a difference in a hidden column is not lost.
 *
 * - A column's key is the grid header's name, with `#n` when the name repeats (`headerLabels`).
 *   A key that is still not unique (columns `id`, `id` and `id #1`) gets one more `#n`, so no
 *   column's value hides another's.
 * - NULL is `null`; an integer, a decimal or a float whose text is a JSON number is that number,
 *   and any other (`NaN`, `inf`) is a string; a boolean's `t` or `true` is `true`, its `f` or
 *   `false` is `false`.
 * - A json or jsonb value is its exact text as a string; a cut value is its start with the cut
 *   label (`sqlCellText`). Two different values can have the same start and size, so an entry
 *   with a cut value says so (`cut`), and the window does not call two such rows identical.
 */
import {
  isBytesCell,
  isCutCell,
  type SqlCell,
  type SqlColumn
} from '@shared/providers/sql/sqlResult';
import { sqlCellText } from '@shared/providers/sql/sqlResultExport';
import { headerLabels } from '../grid/providerGrid';

/** One row of the diff: its JSON text, and each column's exact text for the window's label. */
export interface SqlDiffEntry {
  json: string;
  /** A null-prototype object, so a column named `__proto__` is a label like any other. */
  labels: Record<string, string | null>;
  /** The row holds a cut value: equal text does not prove equal values. */
  cut: boolean;
}

/** JSON's number grammar: the exact server text is written as it is. */
const JSON_NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

function jsonValue(column: SqlColumn, cell: SqlCell | undefined): string {
  // Bytes that are not UTF-8 keep their kind, so they never match the text \x....
  if (isBytesCell(cell)) {
    return JSON.stringify({ kind: 'bytes', hex: cell.hex, originalBytes: cell.originalBytes });
  }
  const text = sqlCellText(cell);
  if (text === null) return 'null';
  // A cut value keeps its label: it is no number and no boolean.
  if (cell !== null && typeof cell === 'object') return JSON.stringify(text);
  switch (column.category) {
    case 'integer':
    case 'decimal':
    case 'float':
      return JSON_NUMBER.test(text) ? text : JSON.stringify(text);
    case 'boolean':
      if (text === 't' || text === 'true') return 'true';
      if (text === 'f' || text === 'false') return 'false';
      return JSON.stringify(text);
    default:
      return JSON.stringify(text);
  }
}

/** The key of each column: the header's name, `name #n` when it repeats; each key unique. */
export function diffKeys(columns: readonly SqlColumn[]): string[] {
  const used = new Set<string>();
  return headerLabels(columns).map((label) => {
    const base = label.ordinal === null ? label.name : `${label.name} #${label.ordinal}`;
    let key = base;
    for (let n = 2; used.has(key); n++) key = `${base} #${n}`;
    used.add(key);
    return key;
  });
}

/** The diff's entries of the rows at `rowIndexes`, in that order, and the label choices. */
export function sqlRowDiffEntries(
  columns: readonly SqlColumn[],
  rows: readonly (readonly SqlCell[])[],
  rowIndexes: readonly number[]
): { entries: SqlDiffEntry[]; labelFields: { value: string; label: string }[] } {
  const ordered = [...columns].sort((a, b) => a.ordinal - b.ordinal);
  const keys = diffKeys(ordered);
  const entries = rowIndexes.map((rowIndex) => {
    const row = rows[rowIndex] ?? [];
    const lines = ordered.map(
      (column, at) => `  ${JSON.stringify(keys[at])}: ${jsonValue(column, row[column.ordinal])}`
    );
    const labels: Record<string, string | null> = Object.create(null);
    ordered.forEach((column, at) => {
      labels[keys[at] as string] = sqlCellText(row[column.ordinal]);
    });
    const cut = ordered.some((column) => isCutCell(row[column.ordinal]));
    return { json: lines.length === 0 ? '{}' : `{\n${lines.join(',\n')}\n}`, labels, cut };
  });
  return { entries, labelFields: keys.map((key) => ({ value: key, label: key })) };
}
