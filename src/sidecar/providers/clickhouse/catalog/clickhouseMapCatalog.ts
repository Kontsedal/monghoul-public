/**
 * The reads of ClickHouse's Database Map: one database's tables, columns and skip indexes, the row
 * a link names, and a Likely line's check. Each is one parameterized statement through
 * `readCatalogTable`, with `readonly = 2` and the time limit when allowed, and a `query_id` so Stop
 * ends it on the server. Catalog reads are bounded by `LIMIT`; the row read and the check read
 * values no `LIMIT` bounds, so they need the time and row limits, and a user who cannot set them
 * gets no peek and no value check.
 */
import { randomUUID } from 'node:crypto';
import {
  quoteClickhouseIdentifier,
  unquoteClickhouseIdentifier
} from '@shared/providers/clickhouse/clickhouseQuote';
import {
  type ClickhouseMapCatalog,
  type ClickhouseMapColumn,
  type ClickhouseMapTable,
  clickhouseTypeFamily
} from '../../../databaseMap/sql/clickhouseMap';
import {
  type LineCheck,
  type LineCheckCounts,
  type MapRelation,
  peekBytesCell,
  type RowCell,
  type RowColumn,
  RowReadDeniedError
} from '../../../databaseMap/sql/postgresqlMapRow';
import type { ClickhouseContexts, ClickhouseTarget } from '../client/clickhouseContexts';
import { CLICKHOUSE_CODES, ClickhouseServerError } from '../client/clickhouseErrors';
import { categoryOf } from '../run/clickhouseResult';
import { readCatalogTable, UnboundedReadError } from './clickhouseCatalogSql';

/** The most tables, columns and skip indexes one map reads; a cut list is a gap on the map. */
export const CH_MAP_CAPS = { tables: 2000, columns: 50_000, skipIndexes: 2000 } as const;

/**
 * The most rows the server may read for one line's check or peek: the source's rows and the
 * target's rows that hold a sampled value. A check over the limit is a gap, not a result.
 */
const CH_CHECK_ROWS = 10_000_000;

/** The refusal of a peek for a user who may set no time or row limit. */
const UNBOUNDED_PEEK_TEXT =
  'This login cannot set a time or row limit, so Monghoul does not read the row it points to.';

/** The refusal of a peek that would read more rows, or longer, than a check may. */
export const PEEK_LIMIT_TEXT =
  'Monghoul stops a peek at 10,000,000 rows or its time limit, and this row was not found within them.';

/** A map read's own `query_id`, which a Stop's KILL names. */
const stoppable = () => ({ queryId: randomUUID() });

/** A table's kind by its engine, as the catalog's rule (`KIND_OF_ENGINE`). */
const kindOf = (engine: string): ClickhouseMapTable['kind'] =>
  engine === 'View' ? 'view' : engine === 'MaterializedView' ? 'materialized-view' : 'table';

// A dictionary is no node, and a materialized view's `.inner` table is its view's.
const TABLES_SQL = `SELECT name, engine, primary_key, sorting_key FROM system.tables
  WHERE database = {db:String} AND is_temporary = 0 AND engine != 'Dictionary'
    AND NOT startsWith(name, '.inner')
  ORDER BY name LIMIT {limit:UInt32}`;

const COLUMNS_SQL = `SELECT table, name, type, is_in_primary_key FROM system.columns
  WHERE database = {db:String} ORDER BY table, position LIMIT {limit:UInt32}`;

const SKIP_INDEXES_SQL = `SELECT table, name, expr FROM system.data_skipping_indices
  WHERE database = {db:String} ORDER BY table, name LIMIT {limit:UInt32}`;

/** The tables and columns of a database, each list cut at its cap. */
export async function readClickhouseMapCatalog(
  contexts: Pick<ClickhouseContexts, 'lease'>,
  target: ClickhouseTarget,
  database: string,
  signal?: AbortSignal
): Promise<ClickhouseMapCatalog> {
  const tableRows = (
    await readCatalogTable(
      contexts,
      target,
      TABLES_SQL,
      { db: database, limit: CH_MAP_CAPS.tables + 1 },
      signal,
      stoppable()
    )
  ).rows;
  const columnRows = (
    await readCatalogTable(
      contexts,
      target,
      COLUMNS_SQL,
      { db: database, limit: CH_MAP_CAPS.columns + 1 },
      signal,
      stoppable()
    )
  ).rows;
  // A login may read the tables but not the skip indexes (Code 497): the map says so.
  let skipRows: Awaited<ReturnType<typeof readCatalogTable>>['rows'] | null;
  try {
    skipRows = (
      await readCatalogTable(
        contexts,
        target,
        SKIP_INDEXES_SQL,
        { db: database, limit: CH_MAP_CAPS.skipIndexes + 1 },
        signal,
        stoppable()
      )
    ).rows;
  } catch (error) {
    if (
      !(error instanceof ClickhouseServerError) ||
      error.code !== CLICKHOUSE_CODES.ACCESS_DENIED
    ) {
      throw error;
    }
    skipRows = null;
  }
  const capped: ClickhouseMapCatalog['capped'] = [];
  if (tableRows.length > CH_MAP_CAPS.tables) capped.push('tables');
  if (columnRows.length > CH_MAP_CAPS.columns) capped.push('columns');
  if (skipRows && skipRows.length > CH_MAP_CAPS.skipIndexes) capped.push('skipIndexes');
  const tables: ClickhouseMapTable[] = [];
  for (const { values } of tableRows.slice(0, CH_MAP_CAPS.tables)) {
    const [name, engine, primaryKey, sortingKey] = values;
    // A name that is not UTF-8 has no node, as the tree shows none.
    if (typeof name !== 'string' || name.includes('\u0000')) continue;
    tables.push({
      name,
      kind: kindOf(engine ?? ''),
      primaryKey: primaryKeyColumns(primaryKey ?? ''),
      unsortedMergeTree: (engine ?? '').endsWith('MergeTree') && (sortingKey ?? '') === ''
    });
  }
  const columns: ClickhouseMapColumn[] = [];
  for (const { values } of columnRows.slice(0, CH_MAP_CAPS.columns)) {
    const [table, name, type, inKey] = values;
    if (typeof table !== 'string' || typeof name !== 'string' || typeof type !== 'string') continue;
    columns.push({ table, name, type, inPrimaryKey: inKey === '1' });
  }
  const skipIndexes =
    skipRows?.slice(0, CH_MAP_CAPS.skipIndexes).flatMap(({ values }) => {
      const [table, name, expr] = values;
      return typeof table === 'string' && typeof name === 'string' && typeof expr === 'string'
        ? [{ table, name, expr }]
        : [];
    }) ?? null;
  return { tables, columns, skipIndexes, capped };
}

/**
 * The columns of a primary key's text in their order (`kind, user_id`), backticks and escapes
 * taken off (`unquoteClickhouseIdentifier`); an expression (`toDate(ts)`) ends the list, because no column
 * after it leads the key. An escaped or doubled backtick stays inside its name.
 */
export function primaryKeyColumns(text: string): string[] {
  let depth = 0;
  let quoted = false;
  let part = '';
  const parts: string[] = [];
  for (let i = 0; i < text.length; i++) {
    const char = text[i] as string;
    if (quoted) {
      part += char;
      if (char === '\\' && i + 1 < text.length) {
        part += text[i + 1];
        i++;
      } else if (char === '`' && text[i + 1] === '`') {
        part += '`';
        i++;
      } else if (char === '`') {
        quoted = false;
      }
      continue;
    }
    if (char === '`') quoted = true;
    if (char === '(') depth++;
    if (char === ')') depth--;
    if (depth === 0 && char === ',') {
      parts.push(part.trim());
      part = '';
      continue;
    }
    part += char;
  }
  if (part.trim() !== '') parts.push(part.trim());
  const out: string[] = [];
  for (const item of parts) {
    const name = unquoteClickhouseIdentifier(item);
    if (name === null) break;
    out.push(name);
  }
  return out;
}

/**
 * The server refused the read for a type the value does not parse as: no row has the value.
 * CANNOT_PARSE_TEXT, CANNOT_PARSE_DATE, CANNOT_PARSE_DATETIME, CANNOT_PARSE_INPUT_ASSERTION_FAILED,
 * TYPE_MISMATCH, CANNOT_CONVERT_TYPE, CANNOT_PARSE_NUMBER, CANNOT_PARSE_UUID, CANNOT_PARSE_IPV4
 * and CANNOT_PARSE_IPV6 (each one seen on 26.3 or 26.8).
 */
const NO_SUCH_VALUE = new Set([6, 27, 38, 41, 53, 70, 72, 376, 675, 676]);

/** A whole number as decimal text. */
const INTEGER = /^[+-]?\d+$/;

/**
 * The first row of `relation` whose columns equal the values, each value a String parameter that
 * the server converts to the column's type, so the key's index holds. A value that does not parse
 * as the column's type is no row; a refused read throws `RowReadDeniedError`. A value of bytes
 * that are not UTF-8 is the grid's bytes cell, not text with replacement characters.
 */
export async function readClickhouseMapRow(
  contexts: Pick<ClickhouseContexts, 'lease'>,
  target: ClickhouseTarget,
  read: { relation: MapRelation; columns: string[]; values: string[] },
  signal?: AbortSignal
): Promise<{ columns: RowColumn[]; row: RowCell[] | null }> {
  const where = read.columns
    .map((column, i) => `${quoteClickhouseIdentifier(column)} = {v${i}:String}`)
    .join(' AND ');
  const parameters: Record<string, string> = {};
  read.values.forEach((value, i) => {
    parameters[`v${i}`] = value;
  });
  const from = `${quoteClickhouseIdentifier(read.relation.schema)}.${quoteClickhouseIdentifier(read.relation.name)}`;
  try {
    const answer = await readCatalogTable(
      contexts,
      target,
      `SELECT * FROM ${from} WHERE ${where} LIMIT 1`,
      parameters,
      signal,
      // `LIMIT 1` bounds the rows sent, not the rows read: a value no row holds, a column no
      // index leads, or a view reads on, so a peek has a check's bounds.
      { ...stoppable(), rowLimit: CH_CHECK_ROWS }
    );
    const columns = answer.names.map((name, i) => ({
      name,
      category: categoryOf(answer.types[i] ?? '')
    }));
    const first = answer.rows[0];
    // The server reads `-1` as a UInt64 by wrap-around, so the row it finds holds another number:
    // that row is not the one the value names.
    const exact =
      first !== undefined &&
      read.columns.every((column, i) => {
        const at = answer.names.indexOf(column);
        const value = read.values[i] as string;
        const cell = first.values[at];
        if (clickhouseTypeFamily(answer.types[at] ?? '') !== 'integer') return true;
        if (!INTEGER.test(value) || typeof cell !== 'string' || !INTEGER.test(cell)) return true;
        return BigInt(value) === BigInt(cell);
      });
    return {
      columns,
      row:
        first && exact
          ? first.values.map((value, i): RowCell => {
              if (value !== undefined) return value;
              const bytes = first.bytes?.[i];
              return bytes ? peekBytesCell(bytes) : (first.shown[i] ?? null);
            })
          : null
    };
  } catch (error) {
    if (error instanceof UnboundedReadError) throw new RowReadDeniedError(UNBOUNDED_PEEK_TEXT);
    if (
      error instanceof ClickhouseServerError &&
      (error.code === CLICKHOUSE_CODES.TOO_MANY_ROWS ||
        error.code === CLICKHOUSE_CODES.TIMEOUT_EXCEEDED)
    ) {
      // The server checks its estimate before it reads, and `LIMIT 1` does not lower it: a large
      // table that no index narrows to the value is over the limit.
      throw new RowReadDeniedError(PEEK_LIMIT_TEXT);
    }
    if (error instanceof ClickhouseServerError) {
      if (error.code === CLICKHOUSE_CODES.ACCESS_DENIED) throw new RowReadDeniedError();
      if (NO_SUCH_VALUE.has(error.code)) return { columns: [], row: null };
    }
    throw error;
  }
}

/**
 * One Likely line's check: the first `rows` rows of the source column, its
 * distinct values up to `values`, and how many of them the target column holds. The target read
 * filters by the values, so a key column's index holds, and stops at `values` distinct values. A
 * target column that no index leads, or a value that many rows hold, can still read many rows, so
 * the check runs only with the time limit and `CH_CHECK_ROWS`: over them it fails,
 * and the line keeps its tier with the reason. Two columns of different families compare as text.
 */
export async function checkClickhouseMapLine(
  contexts: Pick<ClickhouseContexts, 'lease'>,
  target: ClickhouseTarget,
  check: LineCheck,
  limits: { rows: number; values: number },
  signal?: AbortSignal
): Promise<LineCheckCounts> {
  const q = quoteClickhouseIdentifier;
  const value = (column: string) => (check.sameFamily ? q(column) : `toString(${q(column)})`);
  const source = `${q(check.source.schema)}.${q(check.source.name)}`;
  const targetTable = `${q(check.target.schema)}.${q(check.target.name)}`;
  const query = `WITH r AS (SELECT ${value(check.column)} AS v FROM ${source} LIMIT {rows:UInt32}),
    d AS (SELECT DISTINCT v FROM r WHERE v IS NOT NULL LIMIT {values:UInt32})
  SELECT (SELECT count() FROM r) AS sampled,
    (SELECT count() FROM r WHERE v IS NOT NULL) AS present,
    (SELECT count() FROM d) AS tested,
    (SELECT count() FROM (SELECT DISTINCT ${value(check.targetColumn)} AS t FROM ${targetTable}
      WHERE t IN (SELECT v FROM d) LIMIT {values:UInt32})) AS matched`;
  try {
    const rows = (
      await readCatalogTable(
        contexts,
        target,
        query,
        { rows: limits.rows, values: limits.values },
        signal,
        { ...stoppable(), rowLimit: CH_CHECK_ROWS }
      )
    ).rows;
    // A read that ended with no count row, or one that does not read, is no result: zero counts
    // would say that no value was found.
    const counts = (rows[0]?.values ?? []).map((v) => (typeof v === 'string' ? Number(v) : NaN));
    if (counts.length !== 4 || counts.some((n) => !Number.isSafeInteger(n) || n < 0)) {
      throw new Error('The check answered no counts.');
    }
    const [sampled, present, tested, matched] = counts as [number, number, number, number];
    return { sampled, present, tested, matched };
  } catch (error) {
    if (error instanceof ClickhouseServerError && error.code === CLICKHOUSE_CODES.ACCESS_DENIED) {
      throw new RowReadDeniedError();
    }
    throw error;
  }
}
