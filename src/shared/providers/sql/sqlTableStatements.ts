/**
 * The statements the sidecar builds for a whole table: the table part comes from the locator,
 * quoted in its engine's rules, and the user's filter goes inside its own brackets on its own
 * lines, so a trailing `--` comment cannot remove the bracket. There is no
 * ORDER BY: the server sends the rows in its own order. Pure.
 */
import { quoteClickhouseIdentifier } from '../clickhouse/clickhouseQuote';
import { quoteIdentifier } from '../postgresql/postgresqlDescription';
import type { BrowseLocator } from '../providerTab';
import { quoteSqliteName } from '../sqlite/sqliteQuote';

/**
 * The table's quoted name: `"schema"."name"` in PostgreSQL, `` `database`.`name` `` in ClickHouse,
 * `main."name"` in SQLite, never a TEMP object of the same name.
 */
export function quotedTableName(locator: BrowseLocator): string {
  if (locator.providerId === 'sqlite') return `main.${quoteSqliteName(locator.name)}`;
  return locator.providerId === 'clickhouse'
    ? `${quoteClickhouseIdentifier(locator.database)}.${quoteClickhouseIdentifier(locator.name)}`
    : `${quoteIdentifier(locator.schema)}.${quoteIdentifier(locator.name)}`;
}

/** The filter and the row limit of a table read. */
export interface TableReadOptions {
  /** A condition in the engine's SQL, as the user wrote it; empty means every row. */
  filter?: string;
  /** The rows to read at most; absent means every row. */
  limit?: number;
}

/** `SELECT * FROM <table>`, with the filter in brackets and the limit when they are set. */
export function selectAllStatement(locator: BrowseLocator, options: TableReadOptions = {}): string {
  const lines = [`SELECT * FROM ${quotedTableName(locator)}`];
  const filter = options.filter?.trim() ?? '';
  if (filter !== '') lines.push('WHERE (', filter, ')');
  if (options.limit !== undefined) {
    if (!Number.isSafeInteger(options.limit) || options.limit < 0) {
      throw new RangeError('A row limit is a whole number from 0.');
    }
    lines.push(`LIMIT ${options.limit}`);
  }
  return lines.join('\n');
}

/** How a Schema Analysis samples a table. */
export type SamplePlan =
  | { method: 'tablesample'; percent: number }
  | { method: 'sample' }
  /** SQLite: every row in a random order, so the sample stands for the whole table. */
  | { method: 'random' }
  | { method: 'first-rows' };

/**
 * The percent of pages PostgreSQL's `TABLESAMPLE SYSTEM` reads for `rows` of an estimated
 * `reltuples`: twice the share, because SYSTEM takes whole pages, from 0.001 to 100.
 */
export function tablesamplePercent(rows: number, reltuples: number): number {
  const percent = Math.min(100, Math.max(0.001, (200 * rows) / reltuples));
  return Number(percent.toFixed(6));
}

/**
 * The sample read of a table: PostgreSQL's `TABLESAMPLE SYSTEM (p)`, ClickHouse's `SAMPLE n` on
 * its sampling key, or the first rows; always with `LIMIT n`.
 */
export function sampleStatement(locator: BrowseLocator, plan: SamplePlan, rows: number): string {
  if (!Number.isSafeInteger(rows) || rows < 1) {
    throw new RangeError('A sample is a whole number of rows from 1.');
  }
  const table = quotedTableName(locator);
  switch (plan.method) {
    case 'tablesample':
      // A fixed-point text: `toFixed` writes no exponent.
      return `SELECT * FROM ${table} TABLESAMPLE SYSTEM (${plan.percent.toFixed(6)}) LIMIT ${rows}`;
    case 'sample':
      return `SELECT * FROM ${table} SAMPLE ${rows} LIMIT ${rows}`;
    case 'random':
      return `SELECT * FROM ${table} ORDER BY random() LIMIT ${rows}`;
    case 'first-rows':
      return `SELECT * FROM ${table} LIMIT ${rows}`;
  }
}

/** The refusal of a filter that is not one condition inside its brackets. */
export const FILTER_SHAPE_TEXT =
  "The WHERE condition must be one condition: every bracket closes inside it, with no ';' and no block comment.";

/**
 * Why a filter cannot go inside `WHERE (...)` as one condition, or null: a bracket that closes
 * the wrapper's, an unclosed bracket, string, quoted name or dollar string, a `;`, a block comment
 * (whose end the engines read differently), and ClickHouse's `#` comment. Strings and names are
 * read as the engine reads them, so a bracket inside one does not count. A `--` comment runs to
 * the line's end, and the wrapper puts `)` on a line of its own.
 */
/** Whether a token can start at `at`: the character before it is no part of a name. */
function startsToken(text: string, at: number): boolean {
  return at === 0 || !/[A-Za-z0-9_$\u0080-\uffff]/.test(text[at - 1] as string);
}

export function filterProblem(
  engine: 'postgresql' | 'clickhouse' | 'sqlite',
  filter: string
): string | null {
  let depth = 0;
  let i = 0;
  while (i < filter.length) {
    const char = filter[i] as string;
    if (filter.startsWith('--', i)) {
      const end = filter.indexOf('\n', i);
      i = end === -1 ? filter.length : end + 1;
      continue;
    }
    if (filter.startsWith('/*', i) || char === ';' || (engine === 'clickhouse' && char === '#')) {
      return FILTER_SHAPE_TEXT;
    }
    // A `$tag$` string starts only where a token starts: `x$a$` is one name in both engines.
    // PostgreSQL's tag has no digit first.
    // SQLite has no dollar string: `$name` is a bound value.
    const dollar =
      engine !== 'sqlite' && startsToken(filter, i)
        ? /^\$[A-Za-z0-9_\u0080-\uffff]*\$/.exec(filter.slice(i))?.[0]
        : undefined;
    if (
      dollar !== undefined &&
      (engine === 'clickhouse' ||
        /^\$(?:[A-Za-z_\u0080-\uffff][A-Za-z0-9_\u0080-\uffff]*)?\$/.test(dollar))
    ) {
      const end = filter.indexOf(dollar, i + dollar.length);
      if (end === -1) return FILTER_SHAPE_TEXT;
      i = end + dollar.length;
      continue;
    }
    // SQLite's `[name]` is a quoted name with no escape.
    if (engine === 'sqlite' && char === '[') {
      const end = filter.indexOf(']', i + 1);
      if (end === -1) return FILTER_SHAPE_TEXT;
      i = end + 1;
      continue;
    }
    if (char === "'" || char === '"' || (engine !== 'postgresql' && char === '`')) {
      // ClickHouse reads a backslash as an escape in every quote; PostgreSQL in an E'' string,
      // where the E is a token of its own: `name'\'` is a typed plain string.
      const escapes =
        engine === 'clickhouse' ||
        (char === "'" && /[eE]$/.test(filter.slice(0, i)) && startsToken(filter, i - 1));
      let j = i + 1;
      let closed = false;
      while (j < filter.length) {
        if (escapes && filter[j] === '\\') {
          j += 2;
        } else if (filter[j] === char && filter[j + 1] === char) {
          j += 2;
        } else if (filter[j] === char) {
          closed = true;
          j++;
          break;
        } else {
          j++;
        }
      }
      if (!closed) return FILTER_SHAPE_TEXT;
      i = j;
      continue;
    }
    if (char === '(') depth++;
    if (char === ')') {
      depth--;
      if (depth < 0) return FILTER_SHAPE_TEXT;
    }
    i++;
  }
  return depth === 0 ? null : FILTER_SHAPE_TEXT;
}
