/**
 * A console reply's table as the documents MongoDB's chart view reads. Pure.
 *
 * A Redis value is a byte string, so `GET`'s "42" is text, and an `HGETALL` of counters has a
 * text `value` column with no numeric axis. Each text column but `entry` is read once: when every
 * value in it is a canonical integer or a canonical finite number, the chart reads the column as
 * `integer` or `float`, and `sqlChartDocuments` makes the numbers. An integer past 2^53 stays
 * the `$numberLong` wrapper, so no digit is lost. One other value, a cut value or bytes that are
 * not UTF-8 keep the column text; a column of NULLs draws nothing either way. `entry` stays as the
 * reply gave it.
 */
import { sqlChartDocuments } from '../sql/sqlChart';
import type { SqlColumn, TabularPayload } from '../tabular';

/** An integer as Redis writes one: no sign on zero, no leading zero, no plus. */
const INTEGER = /^-?(0|[1-9][0-9]*)$/;
/** A finite number as text: an integer, then an optional fraction and exponent. */
const NUMBER = /^-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][-+]?[0-9]+)?$/;

function chartCategory(table: TabularPayload, column: SqlColumn): SqlColumn['category'] {
  if (column.name === 'entry') return column.category;
  if (column.category !== 'text' && column.category !== 'other') return column.category;
  let integers = true;
  for (const row of table.rows) {
    const cell = row[column.ordinal];
    if (cell === null || cell === undefined) continue;
    if (typeof cell !== 'string') return column.category;
    if (!NUMBER.test(cell) || !Number.isFinite(Number(cell))) return column.category;
    if (!INTEGER.test(cell)) integers = false;
  }
  return integers ? 'integer' : 'float';
}

/** The table's rows as chart documents, a numeric text column read as numbers. */
export function redisChartDocuments(table: TabularPayload): Record<string, unknown>[] {
  const columns = table.columns.map((column) => ({
    ...column,
    category: chartCategory(table, column)
  }));
  return sqlChartDocuments({ ...table, columns });
}
