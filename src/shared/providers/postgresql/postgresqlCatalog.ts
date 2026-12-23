/**
 * The PostgreSQL catalog's request and page. The strict schemas are
 * `sidecar/providers/postgresql/contract/postgresqlCatalogSchema.ts`.
 *
 * A listing names its parent: `null` lists the databases, a database lists its schemas, and a
 * schema lists its objects of the requested kinds. A page holds at most `pageSize` items, in the
 * C order of the name, then the kind, then the OID. `nextToken` continues the same listing; it
 * binds the profile, its revision, the parent, the kinds and `showSystem`, and it expires.
 */
import type { PostgresqlLocator, PostgresqlSchemaObjectKind } from './postgresqlLocator';

/** Every kind a schema lists, in the order the request's `kinds` sorts them. */
export const POSTGRESQL_SCHEMA_OBJECT_KINDS: readonly PostgresqlSchemaObjectKind[] = [
  'foreign-table',
  'function',
  'materialized-view',
  'procedure',
  'sequence',
  'table',
  'type',
  'view'
];

export interface PostgresqlCatalogRequest {
  connectionId: string;
  /** Tells the request from the MongoDB one, which has no provider field. */
  providerId: 'postgresql';
  /** `null` for the databases; a database or a schema locator. */
  parent: Extract<PostgresqlLocator, { kind: 'database' | 'schema' }> | null;
  pageSize: number;
  /** The token of the page before; absent for the first page. */
  nextToken?: string;
  /**
   * `true` lists the server and writes each page into the cache; `false` reads the
   * cache only. A token continues only a listing of the same mode.
   */
  refresh: boolean;
  /** Shows `information_schema` and the `pg_` schemas. */
  showSystem: boolean;
  /** A schema's kinds, sorted and with no repeat; absent for every kind. Only a schema takes it. */
  kinds?: PostgresqlSchemaObjectKind[];
}

/** What an item's metadata holds: estimates and display text, never a value of a row. */
export type PostgresqlItemMetadata =
  | { kind: 'database' }
  | { kind: 'schema'; system: boolean }
  | {
      kind: 'table' | 'view' | 'materialized-view' | 'foreign-table';
      /** `reltuples`; `null` when PostgreSQL has no estimate. An estimate, never a count. */
      estimatedRows: number | null;
      /** A partitioned table (`relkind` `p`). */
      partitioned: boolean;
      /** SELECT on the relation; false when only some columns are readable. */
      canSelectTable: boolean;
    }
  | { kind: 'sequence' }
  | {
      kind: 'function' | 'procedure';
      /** `pg_get_function_identity_arguments`, for display only. */
      signature: string;
    }
  | { kind: 'type'; typeKind: 'enum' | 'domain' | 'composite' };

export interface PostgresqlCatalogItem {
  /** `pr:` and the hash of the profile and the locator key. */
  id: string;
  locator: PostgresqlLocator;
  kind: PostgresqlLocator['kind'];
  name: string;
  /** The parent's locator key, or `root`. */
  parentKey: string;
  hasChildren: boolean;
  metadata: PostgresqlItemMetadata;
}

/**
 * How much of a listing the cache holds at the profile's current revision:
 * `never` listed, `partial` while a listing runs, `complete`, or `stale` after a failed,
 * cancelled or overtaken listing.
 */
type PostgresqlCatalogCoverage = 'never' | 'partial' | 'complete' | 'stale';

export interface PostgresqlCatalogPage {
  providerId: 'postgresql';
  items: PostgresqlCatalogItem[];
  nextToken: string | null;
  observedAt: number;
  /** No page follows in this listing. */
  complete: boolean;
  /** The cache's coverage of this parent and filter after this page, and when it was listed. */
  coverage: PostgresqlCatalogCoverage;
  listedAt: number | null;
  /**
   * The database listing was refused, so the page holds the profile's own database only, and
   * this says why.
   */
  listingError?: string;
}

/** A cached PostgreSQL resource for the palette; read locally only. */
export interface PostgresqlCachedResource {
  connectionId: string;
  item: PostgresqlCatalogItem;
  /** When the listing that wrote it started. */
  cachedAt: number;
}

/**
 * The few numbers a hover card shows for a database or a relation: read on
 * a metadata client on hover, never stored. A size the login may not read is null.
 */
export type PostgresqlStats =
  | { kind: 'database'; bytes: number | null }
  | {
      kind: 'relation';
      totalBytes: number | null;
      indexBytes: number | null;
      indexCount: number;
      /** PostgreSQL's estimate (`reltuples`); null when it has none (-1 or a view). */
      estimatedRows: number | null;
    };
