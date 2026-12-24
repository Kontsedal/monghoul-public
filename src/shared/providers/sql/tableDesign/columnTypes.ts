/**
 * The column types the table dialogs suggest, per engine, the common ones first and in groups. The
 * type field takes any text: a list is a suggestion, never a limit, because each engine has more
 * types and parameters than a list can hold. Pure.
 */
import type { TableDesignEngine } from './tableDesign.types';

/** A group of the type field's suggestions. */
type ColumnTypeGroup = 'number' | 'text' | 'time' | 'other';

/** One suggestion: the type text the field takes and the group it shows under. */
export interface ColumnTypeOption {
  type: string;
  group: ColumnTypeGroup;
}

const POSTGRESQL_TYPES: readonly ColumnTypeOption[] = [
  { type: 'bigint', group: 'number' },
  { type: 'integer', group: 'number' },
  { type: 'smallint', group: 'number' },
  { type: 'numeric', group: 'number' },
  { type: 'numeric(12, 2)', group: 'number' },
  { type: 'double precision', group: 'number' },
  { type: 'real', group: 'number' },
  { type: 'text', group: 'text' },
  { type: 'varchar(255)', group: 'text' },
  { type: 'char(1)', group: 'text' },
  { type: 'citext', group: 'text' },
  { type: 'timestamptz', group: 'time' },
  { type: 'timestamp', group: 'time' },
  { type: 'date', group: 'time' },
  { type: 'time', group: 'time' },
  { type: 'interval', group: 'time' },
  { type: 'boolean', group: 'other' },
  { type: 'uuid', group: 'other' },
  { type: 'jsonb', group: 'other' },
  { type: 'json', group: 'other' },
  { type: 'bytea', group: 'other' },
  { type: 'text[]', group: 'other' },
  { type: 'integer[]', group: 'other' },
  { type: 'inet', group: 'other' },
  { type: 'tsvector', group: 'other' }
];

/**
 * SQLite's five storage classes and the type names that map to them. A STRICT table takes only
 * INT, INTEGER, REAL, TEXT, BLOB and ANY (`SQLITE_STRICT_TYPES`).
 */
const SQLITE_TYPES: readonly ColumnTypeOption[] = [
  { type: 'INTEGER', group: 'number' },
  { type: 'REAL', group: 'number' },
  { type: 'NUMERIC', group: 'number' },
  { type: 'TEXT', group: 'text' },
  { type: 'BLOB', group: 'other' },
  { type: 'ANY', group: 'other' },
  { type: 'BOOLEAN', group: 'other' },
  { type: 'DATETIME', group: 'time' },
  { type: 'DATE', group: 'time' }
];

/** The types a STRICT table takes, in upper case (SQLite 3.37). */
export const SQLITE_STRICT_TYPES: ReadonlySet<string> = new Set([
  'INT',
  'INTEGER',
  'REAL',
  'TEXT',
  'BLOB',
  'ANY'
]);

const CLICKHOUSE_TYPES: readonly ColumnTypeOption[] = [
  { type: 'UInt64', group: 'number' },
  { type: 'UInt32', group: 'number' },
  { type: 'UInt8', group: 'number' },
  { type: 'Int64', group: 'number' },
  { type: 'Int32', group: 'number' },
  { type: 'Float64', group: 'number' },
  { type: 'Float32', group: 'number' },
  { type: 'Decimal(18, 4)', group: 'number' },
  { type: 'String', group: 'text' },
  { type: 'LowCardinality(String)', group: 'text' },
  { type: 'FixedString(16)', group: 'text' },
  { type: 'DateTime', group: 'time' },
  { type: "DateTime64(3, 'UTC')", group: 'time' },
  { type: 'Date', group: 'time' },
  { type: 'Date32', group: 'time' },
  { type: 'Bool', group: 'other' },
  { type: 'UUID', group: 'other' },
  { type: 'IPv4', group: 'other' },
  { type: 'IPv6', group: 'other' },
  { type: 'Array(String)', group: 'other' },
  { type: 'Map(String, String)', group: 'other' },
  { type: 'JSON', group: 'other' }
];

const TYPES: Record<TableDesignEngine, readonly ColumnTypeOption[]> = {
  postgresql: POSTGRESQL_TYPES,
  sqlite: SQLITE_TYPES,
  clickhouse: CLICKHOUSE_TYPES
};

/** What the suggestions depend on besides the engine. */
export interface ColumnTypeContext {
  /** A SQLite table is STRICT: only the types it takes show. The other engines ignore it. */
  strict?: boolean;
}

/**
 * The type suggestions of an engine, in the order the field lists them. A STRICT SQLite table
 * refuses every type outside `SQLITE_STRICT_TYPES`, so its list holds only those.
 */
export function columnTypeOptions(
  providerId: TableDesignEngine,
  context: ColumnTypeContext = {}
): readonly ColumnTypeOption[] {
  const all = TYPES[providerId];
  if (providerId !== 'sqlite' || context.strict !== true) return all;
  return all.filter((option) => SQLITE_STRICT_TYPES.has(option.type.toUpperCase()));
}
