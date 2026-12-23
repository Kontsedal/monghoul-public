/**
 * Import into Table: what the window and the sidecar share. The sidecar reads the table's live
 * catalog (`SqlImportTable`), the window maps each file field to a column
 * (`SqlImportMapping`), and both check the map with `mappingProblem` before any write. Every value
 * goes to the server as a bound text parameter; the column's type decides how the server reads it.
 */
import type { WriteStrategy } from '../../dataTransfer';
import { SQL_IMPORT_BATCH_ROWS, SQL_IMPORT_MAX_PARAMETERS } from './sqlLimits';

/** One column of the table, as the column map offers it. */
export interface SqlImportColumn {
  name: string;
  /** The engine's type name, as the server writes it. */
  type: string;
  nullable: boolean;
  /** A default or an identity BY DEFAULT: the column may stay out of the map. */
  hasDefault: boolean;
  /** A column of the primary key. */
  inKey: boolean;
  /** Why the import cannot write this column (generated, identity ALWAYS, no privilege), or null. */
  refusal: string | null;
}

/** The table an import writes: its columns, its primary key and its catalog fingerprint. */
export interface SqlImportTable {
  columns: SqlImportColumn[];
  primaryKey: string[];
  /** The live catalog's digest: `start` refuses a table that changed since the preview. */
  fingerprint: string;
  /** Why the engine has no upsert, or absent (ClickHouse). */
  upsertDisabled?: string;
  /**
   * Why Clear table, then insert is off, or absent: a SQLite table that other tables' foreign keys
   * name, whose DELETE could delete or change their rows.
   */
  clearDisabled?: string;
}

/** One file field written to one column. */
export interface SqlImportMapping {
  field: string;
  column: string;
}

/** What `sqlImport.preview` answers: the file's fields and first rows, and the table. */
export interface SqlImportPreview {
  fields: string[];
  /** The first rows of the file, one text or null per field. */
  sample: (string | null)[][];
  table: SqlImportTable;
  /** The default map: the same name, else the same name in any case. */
  suggested: SqlImportMapping[];
}

/**
 * One value of the file: text, NULL, the JSON text of an object or an array, or a string of a
 * JSON file (`jsonString`). A json or jsonb column takes that string as a JSON string, and every
 * other column takes its text.
 */
export type SqlImportCell = string | null | { json: string } | { jsonString: string };

/** A cell's text for the eye and for a size count: the JSON text, or the string of a JSON file. */
export function cellText(cell: SqlImportCell): string | null {
  if (cell === null || typeof cell === 'string') return cell;
  return 'json' in cell ? cell.json : cell.jsonString;
}

/** A cell for a column that is not JSON: a JSON file's string is its text. */
export function plainCell(cell: SqlImportCell): string | null | { json: string } {
  return cell !== null && typeof cell === 'object' && 'jsonString' in cell ? cell.jsonString : cell;
}

/** The file rows a preview shows. */
export const SQL_IMPORT_SAMPLE_ROWS = 20;

/** A view, a materialized view or a foreign table: the import writes a table only. */
export const IMPORT_TABLE_ONLY_TEXT = 'Import into a table.';
/** An import on a read-only profile: refused before any file read. */
export const IMPORT_READ_ONLY_TEXT =
  'This connection is read-only. Change its access mode to import into a table.';
/** A table that is gone since the window listed it. */
export const IMPORT_TABLE_GONE_TEXT = 'The table is no longer in the database. Refresh the tree.';
/** ClickHouse has no upsert: the window shows it and the sidecar refuses it. */
export const CLICKHOUSE_UPSERT_TEXT =
  'ClickHouse has no upsert. Import into a ReplacingMergeTree table with Insert to replace rows by key.';
/**
 * A PostgreSQL table with rewrite rules: an INSERT rule can write the rows to another table.
 * Import into Table and Generate Data both refuse it, as the grid edit does.
 */
export const IMPORT_TABLE_RULES_TEXT =
  'The table has rewrite rules, so Monghoul does not write rows into it: a rule can send them to another table.';
/** A PostgreSQL primary key that is DEFERRABLE: ON CONFLICT does not take it. */
export const DEFERRABLE_KEY_UPSERT_TEXT =
  'The primary key is deferrable, and PostgreSQL does not upsert on a deferrable key.';
/** A ClickHouse table whose engine the import does not write. */
export const importEngineText = (engine: string) =>
  `Monghoul imports into MergeTree, Memory and Log tables. This table uses ${engine}.`;
/**
 * A batch result's command: the log and an assistant see the code only, because the server's text
 * can quote a value of the file.
 */
export const TABLE_IMPORT_COMMAND = 'IMPORT BATCH';

/** A table that changed between the preview and the import. */
export const IMPORT_TABLE_CHANGED_TEXT =
  'The table changed since the file was read. Choose the file again.';

/** The rows of one batch: 500, fewer for a wide table, so the parameters stay under the limit. */
export function importBatchRows(columns: number): number {
  return Math.max(
    1,
    Math.min(SQL_IMPORT_BATCH_ROWS, Math.floor(SQL_IMPORT_MAX_PARAMETERS / Math.max(1, columns)))
  );
}

/** The columns that must have a value: NOT NULL with no default, and writable. */
export function requiredColumns(table: Pick<SqlImportTable, 'columns'>): string[] {
  return table.columns
    .filter((column) => !column.nullable && !column.hasDefault && column.refusal === null)
    .map((column) => column.name);
}

/** The default map: each field to the column of the same name, else of the same name in any case. */
export function suggestMapping(
  fields: readonly string[],
  table: Pick<SqlImportTable, 'columns'>
): SqlImportMapping[] {
  const writable = table.columns.filter((column) => column.refusal === null);
  const used = new Set<string>();
  const mapping: SqlImportMapping[] = [];
  for (const field of fields) {
    const column =
      writable.find((c) => c.name === field && !used.has(c.name)) ??
      writable.find((c) => c.name.toLowerCase() === field.toLowerCase() && !used.has(c.name));
    if (!column) continue;
    used.add(column.name);
    mapping.push({ field, column: column.name });
  }
  return mapping;
}

/**
 * Why the map cannot import, or null: no column, a column twice, a column the import cannot
 * write, a required column left out, and for an upsert a table with no primary key or a key
 * column left out. The window and the sidecar both ask it.
 */
export function mappingProblem(
  table: Pick<SqlImportTable, 'columns' | 'primaryKey' | 'upsertDisabled' | 'clearDisabled'>,
  mapping: readonly SqlImportMapping[],
  strategy: WriteStrategy
): string | null {
  // An engine with no upsert says so first, whatever the map (ClickHouse).
  if (strategy === 'upsert' && table.upsertDisabled !== undefined) return table.upsertDisabled;
  if (strategy === 'drop-insert' && table.clearDisabled !== undefined) return table.clearDisabled;
  if (mapping.length === 0) return 'Map at least one field to a column.';
  const byName = new Map(table.columns.map((column) => [column.name, column]));
  const seen = new Set<string>();
  for (const { column } of mapping) {
    const found = byName.get(column);
    if (!found) return `The table has no column ${column}.`;
    if (found.refusal !== null) return found.refusal;
    if (seen.has(column)) return `Two fields are mapped to ${column}.`;
    seen.add(column);
  }
  const missing = requiredColumns(table).filter((name) => !seen.has(name));
  if (missing.length > 0) {
    return `Map a field to ${missing.join(', ')}: ${missing.length === 1 ? 'it has' : 'they have'} no default and cannot be NULL.`;
  }
  if (strategy === 'upsert') {
    if (table.primaryKey.length === 0) return 'Upsert needs a table with a primary key.';
    const key = table.primaryKey.filter((name) => !seen.has(name));
    if (key.length > 0) return `Upsert needs the primary key mapped: ${key.join(', ')}.`;
  }
  return null;
}
