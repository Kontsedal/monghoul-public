/**
 * The SQL of a ClickHouse map line's rows: a link's Open and Find
 * references write a draft of the rows of a table whose key columns hold the values. A ClickHouse
 * node key is the table's name in the map's one database, so no key is parsed. Each value
 * is a string literal, which the server converts to the column's type, so a UInt64 above 2^53
 * stays exact.
 */
import { quoteClickhouseIdentifier } from './clickhouseQuote';

/** A ClickHouse string literal: a backslash and a quote escaped; null for a value with a NUL. */
export function clickhouseLiteral(value: string): string | null {
  if (value.includes('\u0000')) return null;
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

/**
 * `SELECT * FROM db.table WHERE col = 'value' ... LIMIT n` for one value per column; null when the
 * counts differ, there is no column, or a value cannot be a literal.
 */
export function clickhouseRowsWhereSql(
  database: string,
  table: string,
  columns: readonly string[],
  values: readonly string[],
  limit: number
): string | null {
  if (columns.length === 0 || columns.length !== values.length) return null;
  const conditions: string[] = [];
  for (const [i, column] of columns.entries()) {
    const literal = clickhouseLiteral(values[i] as string);
    if (literal === null) return null;
    conditions.push(`${quoteClickhouseIdentifier(column)} = ${literal}`);
  }
  return [
    'SELECT *',
    `FROM ${quoteClickhouseIdentifier(database)}.${quoteClickhouseIdentifier(table)}`,
    `WHERE ${conditions.join('\n  AND ')}`,
    `LIMIT ${limit}`
  ].join('\n');
}
