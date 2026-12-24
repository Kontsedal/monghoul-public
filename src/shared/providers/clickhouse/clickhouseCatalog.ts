/**
 * The ClickHouse catalog as the routes answer it: the listing request and page, the item, and the details of each kind. The
 * shapes follow PostgreSQL's (`../postgresql/postgresqlCatalog.ts`); ClickHouse has no schema
 * level, so a database lists its objects. Every count and size is the server's decimal text.
 */
import type { ClickhouseLocator, ClickhouseObjectKind } from './clickhouseLocator';

/** A listing: the databases (no parent), or a database's objects of the requested kinds. */
export interface ClickhouseCatalogRequest {
  connectionId: string;
  providerId: 'clickhouse';
  parent: Extract<ClickhouseLocator, { kind: 'database' }> | null;
  pageSize: number;
  nextToken?: string;
  /** Read the server; false answers the cache with no request. */
  refresh: boolean;
  /** With false the system databases are left out, but never the profile's own database. */
  showSystem: boolean;
  /** A database's object kinds, sorted, each once; all four when absent. */
  kinds?: ClickhouseObjectKind[];
}

export type ClickhouseItemMetadata =
  | { kind: 'database'; engine: string; comment: string; system: boolean }
  | {
      kind: ClickhouseObjectKind;
      engine: string;
      comment: string;
      /** `system.tables.total_rows`; null when the engine keeps no count (a view, Log). */
      totalRows: string | null;
      totalBytes: string | null;
    };

export interface ClickhouseCatalogItem {
  /** `pr:` and the SHA-256 of the profile and the locator key, as a PostgreSQL item's. */
  id: string;
  locator: ClickhouseLocator;
  kind: ClickhouseLocator['kind'];
  name: string;
  /** The database's locator key, or `root` for a database. */
  parentKey: string;
  /** A database has children. */
  hasChildren: boolean;
  metadata: ClickhouseItemMetadata;
}

export interface ClickhouseCatalogPage {
  providerId: 'clickhouse';
  items: ClickhouseCatalogItem[];
  nextToken: string | null;
  observedAt: number;
  complete: boolean;
  coverage: 'never' | 'partial' | 'complete' | 'stale';
  listedAt: number | null;
  /** The databases could not be listed: the page holds the profile's own database only. */
  listingError?: string;
}

/** A section the user may not read answers its reason instead of its rows. */
export type ClickhouseSection<T> =
  { state: 'available'; rows: T[] } | { state: 'unavailable'; reason: string };

/** The default kind of a column: none, `DEFAULT`, `MATERIALIZED`, `ALIAS` or `EPHEMERAL`. */
export type ClickhouseDefaultKind = '' | 'DEFAULT' | 'MATERIALIZED' | 'ALIAS' | 'EPHEMERAL';

export interface ClickhouseColumnDescription {
  name: string;
  type: string;
  position: number;
  defaultKind: ClickhouseDefaultKind;
  defaultExpression: string;
  codec: string;
  comment: string;
  keys: Array<'partition' | 'sorting' | 'primary' | 'sampling'>;
}

export interface ClickhouseObjectDescription {
  providerId: 'clickhouse';
  locator: Extract<ClickhouseLocator, { kind: ClickhouseObjectKind }>;
  kind: ClickhouseObjectKind;
  observedAt: number;
  engine: string;
  /** The engine with its arguments and settings, as the server writes it. */
  engineFull: string;
  comment: string;
  /** The key expressions; empty text for a key the engine has none of. */
  keys: { partition: string; sorting: string; primary: string; sampling: string };
  totalRows: string | null;
  totalBytes: string | null;
  columns: ClickhouseColumnDescription[];
  skipIndexes: ClickhouseSection<{
    name: string;
    type: string;
    expression: string;
    granularity: string;
  }>;
  projections: ClickhouseSection<{ name: string; type: string; query: string }>;
  /** A dictionary's state; null for another kind. */
  dictionary: ClickhouseSection<{
    status: string;
    layout: string;
    source: string;
    elementCount: string;
    bytesAllocated: string;
    lastException: string;
  }> | null;
  /** `create_table_query`, cut at 1 MiB of UTF-8 (`truncated`). */
  definition: { text: string; truncated: boolean };
  /**
   * Where the object's rows flow, as `database.name` text: a
   * materialized view's source tables and the table it writes, and the materialized views that
   * read a table. Absent when there is none. `writesTo` is null and `ownInnerTable` true for a view
   * that keeps its rows in its own inner table; both are absent when the CREATE text did not read.
   * A list cut at its first 100 names has its `...Cut` flag.
   */
  flow?: {
    readsFrom: string[];
    readsFromCut?: true;
    writesTo: string | null;
    ownInnerTable?: true;
    readBy: string[];
    readByCut?: true;
  };
  /** The draft Browse opens. */
  browse: { sql: string };
}

/** The groups below a database in the tree, in their order. */
export const CLICKHOUSE_OBJECT_GROUPS: ReadonlyArray<{
  id: string;
  label: string;
  kinds: ClickhouseObjectKind[];
  noun: string;
}> = [
  { id: 'tables', label: 'Tables', kinds: ['table'], noun: 'table' },
  { id: 'views', label: 'Views', kinds: ['view'], noun: 'view' },
  {
    id: 'materialized-views',
    label: 'Materialized Views',
    kinds: ['materialized-view'],
    noun: 'materialized view'
  },
  { id: 'dictionaries', label: 'Dictionaries', kinds: ['dictionary'], noun: 'dictionary' }
];

/** A cached ClickHouse resource for the palette and the form's filter, read locally only. */
export interface ClickhouseCachedResource {
  connectionId: string;
  item: ClickhouseCatalogItem;
  /** When the listing that wrote it started. */
  cachedAt: number;
}

/** A ClickHouse pin with its state from the cache, as PostgreSQL's (`PostgresqlPin`). */
export interface ClickhousePin {
  id: string;
  connectionId: string;
  providerId: 'clickhouse';
  locator: ClickhouseLocator;
  displayName: string;
  pinnedAt: string;
  state: 'available' | 'unavailable' | 'unknown';
}
