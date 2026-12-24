/**
 * The tabular types every engine's grid reads. The `Sql` names stay, since about 200 files use
 * them. This module imports nothing.
 */

/** A value cut at a UTF-8 character boundary; never a string with an invented ellipsis. */
export interface SqlTruncatedCell {
  kind: 'truncated';
  prefix: string;
  originalBytes: number;
}

/** Non-UTF-8 bytes (ClickHouse only) as lowercase hex, distinct from the text `\xff`. */
export interface SqlBytesCell {
  kind: 'bytes';
  hex: string;
  originalBytes: number;
}

/** A cell: the server's exact text, SQL NULL, a cut value, or bytes that are not UTF-8. */
export type SqlCell = string | null | SqlTruncatedCell | SqlBytesCell;

/** Whether a cell is bytes that are not UTF-8. */
export function isBytesCell(cell: SqlCell | undefined): cell is SqlBytesCell {
  return typeof cell === 'object' && cell !== null && cell.kind === 'bytes';
}

/** A cell that holds only its value's start; ask this, never "not a string". */
export function isCutCell(cell: SqlCell | undefined): cell is SqlTruncatedCell | SqlBytesCell {
  if (typeof cell !== 'object' || cell === null) return false;
  if (cell.kind === 'truncated') return true;
  return cell.kind === 'bytes' && cell.hex.length < 2 * cell.originalBytes;
}

export type SqlCategory =
  | 'boolean'
  | 'integer'
  | 'decimal'
  | 'float'
  | 'date'
  | 'time'
  | 'timestamp'
  | 'interval'
  | 'json'
  | 'array'
  | 'binary'
  | 'text'
  | 'other';

export interface SqlColumn {
  /** `c0`, `c1`, ... in this result: two columns named `id` stay two columns. */
  id: string;
  ordinal: number;
  name: string;
  /** PostgreSQL's type OID; absent for engines with none. */
  typeOid?: number;
  /** The engine's type text, such as `int4` or `Nullable(UInt64)`, or the OID as text. */
  typeName: string;
  /** How the engine wrote the value: `postgres-text`, `clickhouse-json`. */
  format: string;
  category: SqlCategory;
  /** The table column the value comes from, when the server names one (PostgreSQL only). */
  source?: { relationOid: string; attributeNumber: number };
  /** The zone of offset-less instants, such as a ClickHouse DateTime's. */
  timeZone?: string;
}

export type SqlCompletenessReason = 'complete' | 'row-limit' | 'byte-limit' | 'value-limit';

export interface TabularPayload {
  kind: 'tabular';
  columns: SqlColumn[];
  rows: SqlCell[][];
  completeness: {
    rowsComplete: boolean;
    valuesComplete: boolean;
    reason: SqlCompletenessReason;
    continuation: null;
    rerunRequired: boolean;
  };
}

/** Name, type and source per column; saved view state applies only when it matches. */
export function columnSignature(columns: readonly SqlColumn[]): string {
  return JSON.stringify(
    columns.map((column) => [
      column.name,
      column.typeOid ?? column.typeName,
      column.source?.relationOid ?? null,
      column.source?.attributeNumber ?? null
    ])
  );
}

/** FNV-1a 64-bit of `columnSignature`, as 16 hex digits. */
export function columnSignatureKey(columns: readonly SqlColumn[]): string {
  const text = columnSignature(columns);
  let hash = 0xcbf29ce484222325n;
  for (let i = 0; i < text.length; i++) {
    hash ^= BigInt(text.charCodeAt(i));
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return hash.toString(16).padStart(16, '0');
}

/** The inspector's size; `bytea` hex text counts the bytes it stands for. */
export function sqlValueBytes(column: SqlColumn, cell: SqlCell): number | null {
  if (cell === null) return null;
  const hexBytea = column.format === 'postgres-text' && column.category === 'binary';
  if (typeof cell === 'string') {
    if (hexBytea && cell.startsWith('\\x')) return Math.floor((cell.length - 2) / 2);
    return new TextEncoder().encode(cell).length;
  }
  if (hexBytea && cell.kind === 'truncated' && cell.prefix.startsWith('\\x')) {
    return Math.floor((cell.originalBytes - 2) / 2);
  }
  return cell.originalBytes;
}
