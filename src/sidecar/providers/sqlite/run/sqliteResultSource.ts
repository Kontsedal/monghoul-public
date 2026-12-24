/**
 * The table and column of a SQLite result's columns, for reference links. `bun:sqlite` names no
 * source table, so it is read from the statement, as `clickhouseColumnSources` does: only a plain,
 * editable read of one table (`sqliteEditableSelect`) whose listed columns are the result's, in
 * order. Joins, FROM subqueries, GROUP BY, DISTINCT, set operations, aliases and expressions give
 * no source: a missed link beats a wrong one. Names match case-sensitively against the map. Pure.
 */
import { sqliteEditableSelect } from '../writes/sqliteEditShape';

/**
 * Each result column's map node and column, by its ID: the read's table and the column's name. A
 * name that comes two times in the result is left out.
 */
export function sqliteColumnSources(
  text: string,
  columns: readonly { id: string; name: string }[]
): Record<string, { collection: string; column: string }> {
  const source = sqliteEditableSelect(text);
  if (!source) return {};
  if (
    source.columns !== '*' &&
    (source.columns.length !== columns.length ||
      columns.some((column, i) => column.name !== (source.columns as string[])[i]))
  ) {
    return {};
  }
  const seen = new Map<string, number>();
  for (const column of columns) seen.set(column.name, (seen.get(column.name) ?? 0) + 1);
  const out: Record<string, { collection: string; column: string }> = {};
  for (const column of columns) {
    if (seen.get(column.name) === 1) {
      out[column.id] = { collection: source.table, column: column.name };
    }
  }
  return out;
}
