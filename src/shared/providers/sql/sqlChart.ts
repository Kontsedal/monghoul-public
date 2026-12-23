/**
 * A SQL result as the documents the chart view reads. Pure. One document per row, keyed by the
 * column's name (with its ID when the chart cannot address the name as one field), so the wizard,
 * axes, legend and refusals show the query's names. Safe integers and finite floats become numbers;
 * other integers and decimals keep exact wrappers (`$numberLong`, `$numberDecimal`), so the chart's
 * refusal names the column. A cut value is null.
 */
import type { ColumnType } from '../../chart/chartProfile';
import {
  asTabular,
  isBytesCell,
  type SqlCell,
  type SqlColumn,
  type TabularSource
} from './sqlResult';

/**
 * Whether the chart can address the name as one field. The chart splits a field path at a dot,
 * it reads no document that has a `__type` key, and a `__proto__` key of an object is its
 * prototype, not a field.
 */
const plainName = (name: string) =>
  name !== '' && !name.includes('.') && name !== '__type' && name !== '__proto__';

/**
 * The chart's field name of each column, by column ID. A plain name that no other column has is
 * the field name; else the field name is `name (c3)`, with each dot made `_`.
 */
export function sqlChartFields(columns: readonly SqlColumn[]): Map<string, string> {
  const counts = new Map<string, number>();
  for (const column of columns) counts.set(column.name, (counts.get(column.name) ?? 0) + 1);
  const fields = new Map<string, string>();
  const used = new Set<string>();
  for (const column of columns) {
    const unique = counts.get(column.name) === 1 && plainName(column.name);
    let field = unique ? column.name : `${column.name.replaceAll('.', '_')} (${column.id})`;
    // A name of the form `x (c3)` that the query gave already: the ID, then `_` until free.
    if (used.has(field)) field = column.id;
    while (used.has(field)) field = `${field}_`;
    used.add(field);
    fields.set(column.id, field);
  }
  return fields;
}

/** A timestamp's text as `Date` reads it: a `T` between date and time, and `+hh` as `+hh:00`. */
function isoText(text: string): string {
  return text.replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00');
}

/** One cell as the chart reads it. */
export function sqlChartValue(cell: SqlCell | undefined, column: SqlColumn): unknown {
  // Bytes that are not UTF-8 are their own category, never NULL's.
  if (isBytesCell(cell)) return `\\x${cell.hex}`;
  if (cell === null || cell === undefined || typeof cell !== 'string') return null;
  switch (column.category) {
    case 'boolean':
      // PostgreSQL writes `t` and `f`, ClickHouse `true` and `false`.
      return cell === 't' || cell === 'true'
        ? true
        : cell === 'f' || cell === 'false'
          ? false
          : cell;
    case 'integer': {
      const value = Number(cell);
      return Number.isSafeInteger(value) ? value : { $numberLong: cell };
    }
    case 'float': {
      const value = Number(cell);
      return Number.isFinite(value) ? value : { $numberDouble: cell };
    }
    case 'decimal':
      return { $numberDecimal: cell };
    case 'timestamp':
      return isoText(cell);
    default:
      return cell;
  }
}

/** The type the chart's profile takes as given for each category; another category is text. */
const COLUMN_TYPE: Partial<Record<SqlColumn['category'], ColumnType>> = {
  integer: 'number',
  decimal: 'number',
  float: 'number',
  date: 'date',
  timestamp: 'date',
  boolean: 'boolean'
};

/**
 * The declared type of each chart field of the result, by field name. The
 * chart's profile takes a declared type as given, so it never reads a text column of digits as
 * numbers or a number column as epoch dates.
 */
export function sqlChartColumnTypes(result: TabularSource): Record<string, ColumnType> {
  const columns = asTabular(result)?.columns ?? [];
  const fields = sqlChartFields(columns);
  const types: Record<string, ColumnType> = {};
  for (const column of columns) {
    types[fields.get(column.id) ?? column.id] = COLUMN_TYPE[column.category] ?? 'string';
  }
  return types;
}

/** The result's rows as chart documents, in row order. */
export function sqlChartDocuments(result: TabularSource): Record<string, unknown>[] {
  const columns = asTabular(result)?.columns ?? [];
  const fields = sqlChartFields(columns);
  return (asTabular(result)?.rows ?? []).map((row) => {
    const document: Record<string, unknown> = {};
    for (const column of columns) {
      document[fields.get(column.id) ?? column.id] = sqlChartValue(row[column.ordinal], column);
    }
    return document;
  });
}
