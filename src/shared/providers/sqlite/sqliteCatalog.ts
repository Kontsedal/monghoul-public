/**
 * The SQLite catalog as the server reads it: the objects of the main file and the details of each kind. The shapes follow
 * ClickHouse's (`../clickhouse/clickhouseCatalog.ts`), with SQLite's own facts: a virtual table's
 * module, `WITHOUT ROWID`, `STRICT`, hidden and generated columns, and the DDL text the file keeps.
 */
import type { SqliteLocator, SqliteObjectKind } from './sqliteLocator';

/** What the tree shows of an object without a describe. */
export type SqliteItemMetadata =
  | {
      kind: 'table';
      /** `virtual` for a virtual table (FTS5, R*Tree); its shadow tables are left out. */
      tableType: 'table' | 'virtual';
      columnCount: number;
      withoutRowid: boolean;
      strict: boolean;
    }
  | { kind: 'view'; columnCount: number }
  | { kind: 'index' | 'trigger'; table: string };

export interface SqliteCatalogObject {
  locator: SqliteLocator;
  kind: SqliteObjectKind;
  name: string;
  metadata: SqliteItemMetadata;
}

/** How a column is stored: a plain column, a hidden one of a virtual table, or a generated one. */
export type SqliteColumnStorage = 'normal' | 'hidden' | 'generated-virtual' | 'generated-stored';

export interface SqliteColumnDescription {
  name: string;
  /** The declared type, as the DDL writes it; empty text for none. */
  type: string;
  position: number;
  notNull: boolean;
  /** The default expression's text; null for none. */
  defaultExpression: string | null;
  /** The column's place in the primary key, from 1; 0 when it is not in it. */
  primaryKeyPosition: number;
  storage: SqliteColumnStorage;
}

export interface SqliteIndexDescription {
  name: string;
  unique: boolean;
  /** `create` (CREATE INDEX), `unique` (a UNIQUE constraint) or `primary-key`. */
  origin: 'create' | 'unique' | 'primary-key';
  partial: boolean;
  /** The key columns in order; an expression column is null. */
  columns: Array<{ name: string | null; descending: boolean; collation: string }>;
}

export interface SqliteForeignKeyDescription {
  id: number;
  table: string;
  from: string[];
  /** The parent columns; null where the key names the parent's primary key. */
  to: Array<string | null>;
  onUpdate: string;
  onDelete: string;
}

export interface SqliteObjectDescription {
  providerId: 'sqlite';
  locator: SqliteLocator;
  kind: SqliteObjectKind;
  observedAt: number;
  /** The DDL the file keeps (`sqlite_schema.sql`); null for an automatic index. */
  sql: string | null;
  /** The table of an index or a trigger; the object itself for a table or a view. */
  table: string;
  columns: SqliteColumnDescription[];
  /** A table's facts; absent for another kind. */
  tableFacts?: {
    tableType: 'table' | 'virtual';
    withoutRowid: boolean;
    strict: boolean;
    /** The primary key's columns in order; empty for a rowid table with none. */
    primaryKey: string[];
    indexes: SqliteIndexDescription[];
    foreignKeys: SqliteForeignKeyDescription[];
    triggers: string[];
  };
}

/**
 * An object as the tree and the cache hold it: the catalog object with its resource ID and
 * its parent key. Every object's parent is the profile's file, `root`, so no row has children.
 */
export interface SqliteCatalogItem extends SqliteCatalogObject {
  /** `pr:` and the SHA-256 of the profile and the locator key, as every SQL engine's item. */
  id: string;
  parentKey: 'root';
  hasChildren: false;
}

/** The listing of a profile's file: one page with every object, read again with `refresh`. */
export interface SqliteCatalogRequest {
  connectionId: string;
  providerId: 'sqlite';
  refresh: boolean;
}

export interface SqliteCatalogPage {
  providerId: 'sqlite';
  items: SqliteCatalogItem[];
  observedAt: number;
  complete: boolean;
  coverage: 'never' | 'partial' | 'complete' | 'stale';
  listedAt: number | null;
  /** The file could not be read: the page holds what the cache kept, and this is why. */
  listingError?: string;
}

export interface SqliteCachedResource {
  connectionId: string;
  item: SqliteCatalogItem;
  /** When the listing that wrote it started. */
  cachedAt: number;
}

/** A SQLite pin with its state from the cache, as the other SQL engines' pins. */
export interface SqlitePin {
  id: string;
  connectionId: string;
  providerId: 'sqlite';
  locator: SqliteLocator;
  displayName: string;
  pinnedAt: string;
  state: 'available' | 'unavailable' | 'unknown';
}
