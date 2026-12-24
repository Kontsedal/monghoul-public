/**
 * The row a PostgreSQL reference peeks at, as the peek's document, which MongoDB's
 * peek draws. Pure.
 *
 * The read keeps every value as the server's text. A value becomes the Extended JSON that MongoDB's
 * tree draws only when the text reads back the same: a boolean, an integer a JavaScript number
 * holds, else `$numberLong`; a decimal or float is `$numberDecimal` with its exact text. Every
 * other value stays its text. A text over `PEEK_VALUE_CAP` characters is cut, and the cut says
 * how long the value is: a peek is a look, and Open reads the whole row. A ClickHouse value of
 * bytes that are not UTF-8 is the grid's bytes cell, its hex cut at `PEEK_VALUE_CAP`.
 */
import type { SqlBytesCell, SqlCategory } from '@shared/providers/sql/sqlResult';

/** The most characters of one value a peek shows. */
export const PEEK_VALUE_CAP = 1000;

/** A relation of a database: its schema and its name. */
export interface MapRelation {
  schema: string;
  name: string;
}

/**
 * The server refused the row read: the login may read the relation's catalog row, or some of its
 * columns, but not `SELECT *`. The catalog's own refusal of a connect stays `CatalogParentError`.
 */
export class RowReadDeniedError extends Error {
  /** Why the read did not run, when it is not a refused grant. */
  readonly reason: string | undefined;
  constructor(reason?: string) {
    super(reason ?? 'The login cannot read the row.');
    this.name = 'RowReadDeniedError';
    this.reason = reason;
  }
}

/** One line a Scan checks: a column of one relation, and the key column it may name. */
export interface LineCheck {
  source: MapRelation;
  column: string;
  target: MapRelation;
  targetColumn: string;
  /** The two columns' types compare as equal; else both are compared as text. */
  sameFamily: boolean;
}

/** What one check found: rows read, rows with a value, distinct values, and those found. */
export interface LineCheckCounts {
  sampled: number;
  present: number;
  tested: number;
  matched: number;
}

/** A value of a read row: the server's text, SQL NULL, or bytes that are not UTF-8. */
export type RowCell = string | null | SqlBytesCell;

/** Bytes as the peek's bytes cell: the lowercase hex, cut at `PEEK_VALUE_CAP` characters. */
export function peekBytesCell(bytes: Uint8Array): SqlBytesCell {
  const kept = bytes.subarray(0, PEEK_VALUE_CAP / 2);
  return { kind: 'bytes', hex: Buffer.from(kept).toString('hex'), originalBytes: bytes.length };
}

/** A column of the read, in the order of the row. */
export interface RowColumn {
  name: string;
  /** The engine's category of the column's type: PostgreSQL's by OID, ClickHouse's by text. */
  category: SqlCategory;
}

/** The text cut at `PEEK_VALUE_CAP`, never in the middle of a surrogate pair. */
function capped(text: string): string {
  if (text.length <= PEEK_VALUE_CAP) return text;
  let end = PEEK_VALUE_CAP;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return `${text.slice(0, end)}… (cut: ${text.length.toLocaleString('en-US')} characters)`;
}

/** One value as the peek shows it. */
export function peekValue(text: RowCell, category: SqlCategory): unknown {
  if (text === null || typeof text === 'object') return text;
  switch (category) {
    case 'boolean':
      // PostgreSQL writes `t` and `f`, ClickHouse `true` and `false`.
      return text === 't' || text === 'true'
        ? true
        : text === 'f' || text === 'false'
          ? false
          : text;
    case 'integer': {
      const number = Number(text);
      return Number.isSafeInteger(number) && String(number) === text
        ? number
        : { $numberLong: text };
    }
    case 'decimal':
    case 'float':
      return { $numberDecimal: text };
    default:
      return capped(text);
  }
}

/**
 * The row as a document. A name that comes two times keeps its first value. Each value is an own
 * property, so a column named `__proto__` is a field and not the prototype.
 */
export function peekDocument(
  columns: readonly RowColumn[],
  row: readonly RowCell[]
): Record<string, unknown> {
  const document: Record<string, unknown> = {};
  columns.forEach((column, i) => {
    if (Object.hasOwn(document, column.name)) return;
    Object.defineProperty(document, column.name, {
      value: peekValue(row[i] ?? null, column.category),
      enumerable: true,
      writable: true,
      configurable: true
    });
  });
  return document;
}

/** The columns whose text a peek cuts, so no deeper peek takes a cut value as a key. */
export function cutColumns(columns: readonly RowColumn[], row: readonly RowCell[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  columns.forEach((column, i) => {
    // The document keeps the first of a repeated name, so the cut is the first one's.
    if (seen.has(column.name)) return;
    seen.add(column.name);
    const text = row[i];
    const cut =
      typeof text === 'string'
        ? text.length > PEEK_VALUE_CAP
        : !!text && text.hex.length < 2 * text.originalBytes;
    if (cut) out.push(column.name);
  });
  return out;
}

/**
 * The `json` and `jsonb` columns whose whole text the peek holds: the client reads
 * each with the grid's reader, so the peek's tree opens it. A cut value, a SQL NULL and a name
 * that came before as another column stay out.
 */
export function jsonColumns(columns: readonly RowColumn[], row: readonly RowCell[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  columns.forEach((column, i) => {
    if (seen.has(column.name)) return;
    seen.add(column.name);
    const text = row[i];
    if (typeof text !== 'string' || text.length > PEEK_VALUE_CAP) return;
    if (column.category === 'json') out.push(column.name);
  });
  return out;
}
