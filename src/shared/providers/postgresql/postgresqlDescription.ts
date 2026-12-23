/**
 * The PostgreSQL catalog's descriptions by kind, a native union. A refused section or an
 * over-cap definition says so, and every other server text is capped at `PG_DESCRIPTION_TEXT_CAP`.
 */
import type { PostgresqlLocator } from './postgresqlLocator';

/** The locator of an object of kind `K`: a schema object, narrowed to its kind. */
export type PostgresqlObjectLocator<K extends PostgresqlLocator['kind']> = Exclude<
  PostgresqlLocator,
  { kind: 'database' | 'schema' }
> & { kind: K };

/** A definition's text, capped at 1 MiB of UTF-8 with a mark, or why it is not there. */
export type PostgresqlDefinition =
  | { state: 'available'; text: string; truncated: boolean }
  | { state: 'unavailable'; reason: string };

export interface PostgresqlColumn {
  name: string;
  /** `attnum`: the column's position, 1 for the first. */
  position: number;
  /** `format_type(atttypid, atttypmod)`, schema-qualified outside `pg_catalog`. */
  type: string;
  nullable: boolean;
  /** `pg_get_expr` of the default, or null. */
  default: string | null;
  identity: 'always' | 'by-default' | null;
  generated: 'stored' | 'virtual' | null;
  /** The role's privileges on the column: Browse selects only readable ones. */
  privileges: { select: boolean; insert: boolean; update: boolean };
  /** Enum labels in sort order, through domains too; absent past `PG_ENUM_LABELS_MAX`. */
  enumLabels?: string[];
  /** `COMMENT ON COLUMN`, for the editor's hover. */
  comment?: string;
}

/** The most labels a description gives for one enum column, as the cell editor's. */
export const PG_ENUM_LABELS_MAX = 500;

export interface PostgresqlIndex {
  name: string;
  /** `pg_get_indexdef`. */
  definition: string;
  unique: boolean;
  primary: boolean;
  valid: boolean;
  ready: boolean;
  partial: boolean;
  /** Checked at commit, not at each statement (`indimmediate` false). */
  deferrable: boolean;
  /** NULLS NOT DISTINCT: one NULL key at most (PostgreSQL 15 and later). */
  nullsNotDistinct: boolean;
  /** The key entries in order: a column name, or null for an expression entry. */
  keyColumns: (string | null)[];
  /** The INCLUDE columns, which are not part of the key. */
  includeColumns: string[];
}

export interface PostgresqlConstraint {
  name: string;
  type: 'primary-key' | 'unique' | 'foreign-key' | 'check' | 'exclusion' | 'not-null' | 'trigger';
  /** `pg_get_constraintdef`. */
  definition: string;
  deferrable: boolean;
  initiallyDeferred: boolean;
  validated: boolean;
}

export interface PostgresqlForeignKey {
  name: string;
  /** The source columns, in `conkey` order. */
  columns: string[];
  /** The target relation and columns, in the matching `confkey` order. */
  references: { schema: string; name: string; columns: string[] };
  deferrable: boolean;
}

/** Browse's generated SELECT, or why there is none. It runs once on open when the profile's Auto-run on open is on. */
export type PostgresqlBrowse =
  | {
      state: 'available';
      sql: string;
      /** The primary key orders the rows; false means "Order is not guaranteed". */
      ordered: boolean;
    }
  | { state: 'unavailable'; reason: string };

export interface PostgresqlRelationDescription {
  providerId: 'postgresql';
  locator: PostgresqlObjectLocator<'table' | 'view' | 'materialized-view' | 'foreign-table'>;
  kind: 'table' | 'view' | 'materialized-view' | 'foreign-table';
  observedAt: number;
  persistence: 'permanent' | 'unlogged' | 'temporary';
  /** `relkind` `p`. */
  partitioned: boolean;
  /** The partitioned table this one is a partition of, qualified. */
  partitionOf: { schema: string; name: string } | null;
  /** The tables it inherits from (not a partition parent), in `inhseqno` order. */
  inherits: { schema: string; name: string }[];
  /** `COMMENT ON` the relation; absent when there is none, as for a column. */
  comment?: string;
  /** `reltuples` (null before ANALYZE) and sizes (null for views and foreign tables). */
  stats?: {
    estimatedRows: number | null;
    totalBytes: number | null;
    indexBytes: number | null;
  };
  columns: PostgresqlColumn[];
  /** The role's DELETE privilege on a table or a foreign table; null for a view. */
  canDelete: boolean | null;
  primaryKey: { name: string; columns: string[]; deferrable: boolean } | null;
  /** Unique indexes usable as row identity: valid, ready, not partial, plain key columns. */
  uniqueKeys: {
    name: string;
    columns: string[];
    /** A key column allows NULL. With `nullsNotDistinct` one NULL key at most is allowed. */
    nullable: boolean;
    nullsNotDistinct: boolean;
    /** A deferrable unique constraint is checked at commit. */
    deferrable: boolean;
  }[];
  indexes: PostgresqlIndex[];
  constraints: PostgresqlConstraint[];
  foreignKeys: PostgresqlForeignKey[];
  /** A view's or a materialized view's definition; null for a table or a foreign table. */
  definition: PostgresqlDefinition | null;
  /** A materialized view's `relispopulated`; null for another kind. */
  populated: boolean | null;
  browse: PostgresqlBrowse;
}

export interface PostgresqlSequenceDescription {
  providerId: 'postgresql';
  locator: PostgresqlObjectLocator<'sequence'>;
  kind: 'sequence';
  observedAt: number;
  /** The settings as decimal text: an int8 does not fit a JavaScript number. No live value. */
  dataType: string;
  start: string;
  increment: string;
  min: string;
  max: string;
  cache: string;
  cycle: boolean;
}

export interface PostgresqlRoutineDescription {
  providerId: 'postgresql';
  locator: PostgresqlObjectLocator<'function' | 'procedure'>;
  kind: 'function' | 'procedure';
  observedAt: number;
  /** `pg_get_function_identity_arguments`. */
  signature: string;
  /** `pg_get_function_arguments`: names, modes and defaults. */
  arguments: string;
  /** `pg_get_function_result`; null for a procedure. */
  result: string | null;
  language: string;
  volatility: 'immutable' | 'stable' | 'volatile';
  securityDefiner: boolean;
  strict: boolean;
  definition: PostgresqlDefinition;
}

export type PostgresqlTypeDescription = {
  providerId: 'postgresql';
  locator: PostgresqlObjectLocator<'type'>;
  kind: 'type';
  observedAt: number;
} & (
  | { typeKind: 'enum'; labels: string[] }
  | {
      typeKind: 'domain';
      baseType: string;
      default: string | null;
      notNull: boolean;
      constraints: { name: string; definition: string }[];
    }
  | { typeKind: 'composite'; fields: { name: string; type: string }[] }
);

export type PostgresqlResourceDescription =
  | PostgresqlRelationDescription
  | PostgresqlSequenceDescription
  | PostgresqlRoutineDescription
  | PostgresqlTypeDescription;

/** The cap of one definition, in bytes of UTF-8. */
export const PG_DEFINITION_CAP_BYTES = 1024 * 1024;

/** Characters kept of each other text; longer ones end in `…`. */
export const PG_DESCRIPTION_TEXT_CAP = 8192;

/** The mark at the end of a text cut at `PG_DESCRIPTION_TEXT_CAP`. */
export const PG_DESCRIPTION_TEXT_MARK = '…';

/** A PostgreSQL identifier, quoted: double quotes around it, an inner quote doubled. */
export function quoteIdentifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

/**
 * The name Copy qualified name copies, every part quoted. `pg_catalog` types keep their schema,
 * since `char` unquoted is `bpchar` and `any` is reserved.
 */
export function qualifiedName(locator: PostgresqlLocator): string {
  if (locator.kind === 'database') return quoteIdentifier(locator.database);
  if (locator.kind === 'schema') return quoteIdentifier(locator.schema);
  const name = `${quoteIdentifier(locator.schema)}.${quoteIdentifier(locator.name)}`;
  if (locator.kind !== 'function' && locator.kind !== 'procedure') return name;
  const types = locator.inputTypes
    .map((type) => `${quoteIdentifier(type.schema)}.${quoteIdentifier(type.name)}`)
    .join(', ');
  return `${name}(${types})`;
}

/** Readable columns, ordered by the primary key when all its columns are readable. No LIMIT. */
export function browseQuery(
  schema: string,
  name: string,
  columns: readonly Pick<PostgresqlColumn, 'name' | 'privileges'>[],
  primaryKey: readonly string[] | null
): PostgresqlBrowse {
  if (columns.length === 0) {
    return { state: 'unavailable', reason: 'This relation has no column.' };
  }
  const readable = columns.filter((column) => column.privileges.select);
  if (readable.length === 0) {
    return {
      state: 'unavailable',
      reason: "The connection's user cannot read any column of this relation."
    };
  }
  const select = readable.map((column) => quoteIdentifier(column.name)).join(', ');
  let sql = `SELECT ${select} FROM ${quoteIdentifier(schema)}.${quoteIdentifier(name)}`;
  const readableNames = new Set(readable.map((column) => column.name));
  const ordered =
    primaryKey !== null &&
    primaryKey.length > 0 &&
    primaryKey.every((column) => readableNames.has(column));
  if (ordered) sql += ` ORDER BY ${primaryKey.map(quoteIdentifier).join(', ')}`;
  return { state: 'available', sql, ordered };
}
