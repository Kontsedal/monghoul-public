/**
 * The palette's local index of cached SQL objects (tables, views, materialized views, foreign
 * tables, dictionaries, sequences, routines, types) from every PostgreSQL, ClickHouse and SQLite
 * profile's listings, with each known parent's coverage. Local only: `listCachedResources` per
 * engine reads the cache. Each engine's palette kinds go in the request (no database or schema
 * rows; SQLite's indexes and triggers stay out), and the server drops what a profile's tree hides.
 * The index stops at `MAX_SQL_OBJECTS` or `MAX_INDEX_BYTES` and sets `truncated`; an engine past
 * the bound still reads one row for its coverage. A refused stale cursor (`CATALOG_TOKEN_INVALID`)
 * restarts once from the first page, then keeps what it has as `truncated`. Redis rows come from
 * `paletteDatabasesQuery` and the pins. Invalidators (`serverPush.catalog.ts`): SQL
 * `providerCatalog:invalidate`, `providerCatalog:coverage`, `providerProfiles:invalidate`.
 */
import { defineQuery } from '@kontsedal/olas-core';
import type { TrpcClient } from '@renderer/platform/deps';
import type { CachedCoverage } from '@shared/providers/catalogCoverage';
import type { ClickhouseCachedResource } from '@shared/providers/clickhouse/clickhouseCatalog';
import {
  type ClickhouseLocator,
  clickhouseLocatorKeyText
} from '@shared/providers/clickhouse/clickhouseLocator';
import type { PostgresqlCachedResource } from '@shared/providers/postgresql/postgresqlCatalog';
import {
  locatorKeyText,
  type PostgresqlSchemaObjectLocator
} from '@shared/providers/postgresql/postgresqlLocator';
import { CATALOG_TOKEN_INVALID } from '@shared/providers/providerErrors';
import type { SqliteCachedResource } from '@shared/providers/sqlite/sqliteCatalog';
import { sqliteLocatorKeyText } from '@shared/providers/sqlite/sqliteLocator';
import { catalogErrorCode } from './postgresqlCatalog';

/** The engines whose objects the palette lists. */
export type SqlObjectProvider = 'postgresql' | 'clickhouse' | 'sqlite';

/** An object's locator, by engine: never a database or a schema. */
export type SqlObjectLocator =
  | PostgresqlSchemaObjectLocator
  | Extract<ClickhouseLocator, { name: string }>
  | { version: 1; providerId: 'sqlite'; kind: 'table' | 'view'; name: string };

/** One object the palette offers, with what its row and its preview show. */
export interface SqlCachedObject {
  connectionId: string;
  providerId: SqlObjectProvider;
  locator: SqlObjectLocator;
  /** The locator's canonical text: the object's identity in its profile. */
  locatorKey: string;
  name: string;
  /** The native kind: `table`, `view`, `function`, `sequence`, … */
  kind: string;
  database: string;
  /** The schema of a PostgreSQL object; null for ClickHouse and SQLite, which have none. */
  schema: string | null;
  /** The parent's locator key, which the coverage names (`root` for SQLite). */
  parentKey: string;
  /** A routine's argument types, as PostgreSQL writes them; for display only. */
  signature?: string;
  /** A PostgreSQL relation's row estimate; null when PostgreSQL has none. */
  estimatedRows?: number | null;
  /** When the listing that wrote it started. */
  cachedAt: number;
}

/** The index: the objects, every engine's coverage, and whether the index is cut short. */
export interface SqlCachedIndex {
  objects: SqlCachedObject[];
  coverage: CachedCoverage[];
  /** The bound stopped the read, a stale cursor came twice, or the coverage list was cut. */
  truncated: boolean;
}

const PAGE_SIZE = 500;

/** The most objects the index holds. */
export const MAX_SQL_OBJECTS = 10_000;

/** The most UTF-8 bytes of row text the index holds. */
export const MAX_INDEX_BYTES = 4 * 1024 * 1024;

/** The kinds the palette lists, by engine: every kind a Browse or details opens. */
export const PALETTE_KINDS: Readonly<Record<SqlObjectProvider, readonly string[]>> = {
  postgresql: [
    'foreign-table',
    'function',
    'materialized-view',
    'procedure',
    'sequence',
    'table',
    'type',
    'view'
  ],
  clickhouse: ['dictionary', 'materialized-view', 'table', 'view'],
  sqlite: ['table', 'view']
};

const ENCODER = new TextEncoder();

type CachedResource = PostgresqlCachedResource | ClickhouseCachedResource | SqliteCachedResource;

/** One cached row as the palette's object; null for a row of another kind. */
function objectOf(providerId: SqlObjectProvider, row: CachedResource): SqlCachedObject | null {
  const { connectionId, item, cachedAt } = row;
  const locator = item.locator;
  if (!PALETTE_KINDS[providerId].includes(locator.kind) || !('name' in locator)) return null;
  const base = { connectionId, providerId, name: locator.name, kind: locator.kind, cachedAt };
  if (locator.providerId === 'postgresql') {
    const metadata = (item as PostgresqlCachedResource['item']).metadata;
    return {
      ...base,
      locator: locator as PostgresqlSchemaObjectLocator,
      locatorKey: locatorKeyText(locator),
      database: locator.database,
      schema: locator.schema,
      parentKey: item.parentKey,
      ...('signature' in metadata ? { signature: metadata.signature } : {}),
      ...('estimatedRows' in metadata ? { estimatedRows: metadata.estimatedRows } : {})
    };
  }
  if (locator.providerId === 'clickhouse') {
    return {
      ...base,
      locator,
      locatorKey: clickhouseLocatorKeyText(locator),
      database: locator.database,
      schema: null,
      parentKey: item.parentKey
    };
  }
  if (locator.kind !== 'table' && locator.kind !== 'view') return null;
  return {
    ...base,
    locator: { ...locator, kind: locator.kind },
    locatorKey: sqliteLocatorKeyText(locator),
    database: 'main',
    schema: null,
    parentKey: 'root'
  };
}

/** The bytes an object adds to the index: what its row and its search text hold. */
function bytesOf(object: SqlCachedObject): number {
  return ENCODER.encode(
    [
      object.connectionId,
      object.locatorKey,
      object.name,
      object.database,
      object.schema ?? '',
      object.signature ?? ''
    ].join('\u0000')
  ).length;
}

/** What one engine's read gave: its objects, its coverage, and whether it stopped early. */
interface EngineRead {
  objects: SqlCachedObject[];
  coverage: CachedCoverage[];
  truncated: boolean;
}

/**
 * Every page of one engine's cache, within what is left of the bound. A stale cursor starts the
 * read again once; the second one keeps what the read has.
 */
async function readEngine(
  trpc: TrpcClient,
  providerId: SqlObjectProvider,
  room: { objects: number; bytes: number },
  signal: AbortSignal | undefined
): Promise<EngineRead> {
  for (let attempt = 0; ; attempt++) {
    const read: EngineRead = { objects: [], coverage: [], truncated: false };
    let bytes = 0;
    let cursor: string | undefined;
    try {
      do {
        const page = await trpc.providerCatalog.listCachedResources.query(
          {
            providerId,
            kinds: [...PALETTE_KINDS[providerId]],
            // With no room left, one row is enough: the first page still brings the coverage.
            pageSize: room.objects > 0 && room.bytes > 0 ? PAGE_SIZE : 1,
            ...(cursor === undefined ? {} : { cursor })
          },
          { signal }
        );
        if (!('providerId' in page)) return read;
        if (cursor === undefined) {
          read.coverage = page.coverage ?? [];
          if (page.coverageTruncated) read.truncated = true;
        }
        for (const row of page.items as CachedResource[]) {
          const object = objectOf(providerId, row);
          if (!object) continue;
          const size = bytesOf(object);
          if (read.objects.length >= room.objects || bytes + size > room.bytes) {
            return { ...read, truncated: true };
          }
          read.objects.push(object);
          bytes += size;
        }
        cursor = page.nextCursor ?? undefined;
      } while (cursor !== undefined);
      return read;
    } catch (error) {
      if (catalogErrorCode(error) !== CATALOG_TOKEN_INVALID) throw error;
      // A listing wrote between two pages. Read again from the first page, once.
      if (attempt >= 1) return { ...read, truncated: true };
    }
  }
}

/** The index of every engine's cached objects, PostgreSQL's first, then ClickHouse's, SQLite's. */
export async function fetchSqlCachedObjects(
  trpc: TrpcClient,
  signal: AbortSignal | undefined
): Promise<SqlCachedIndex> {
  const index: SqlCachedIndex = { objects: [], coverage: [], truncated: false };
  let bytes = 0;
  for (const providerId of ['postgresql', 'clickhouse', 'sqlite'] as const) {
    // An engine after the bound still reads its first page, so its coverage comes back and its
    // profiles do not read as never listed.
    const room = {
      objects: Math.max(0, MAX_SQL_OBJECTS - index.objects.length),
      bytes: Math.max(0, MAX_INDEX_BYTES - bytes)
    };
    const read = await readEngine(trpc, providerId, room, signal);
    index.objects.push(...read.objects);
    index.coverage.push(...read.coverage);
    for (const object of read.objects) bytes += bytesOf(object);
    if (read.truncated) index.truncated = true;
  }
  return index;
}

export const cachedSqlObjectsQuery = defineQuery({
  id: 'providerCatalog.listCachedResources.sql',
  key: () => [],
  fetcher: ({ signal, deps }) => fetchSqlCachedObjects(deps.trpc, signal),
  staleTime: 5 * 60 * 1000,
  structuralShare: true
});

/** One cached database of a SQL profile, for the AI Access scope picker. */
export interface SqlCachedDatabase {
  connectionId: string;
  name: string;
}

/**
 * The cached databases of every PostgreSQL, ClickHouse and Redis profile, as the sidebar's
 * listings stored them (`providerCatalog.listCachedDatabases`). Local only.
 *
 * **Invalidators** (`serverPush.catalog.ts`): as `cachedSqlObjectsQuery`.
 */
export const cachedSqlDatabasesQuery = defineQuery({
  id: 'providerCatalog.listCachedDatabases',
  key: () => [],
  fetcher: async ({ signal, deps }): Promise<SqlCachedDatabase[]> => {
    const all: SqlCachedDatabase[] = [];
    for (const providerId of ['postgresql', 'clickhouse', 'redis'] as const) {
      all.push(
        ...(await deps.trpc.providerCatalog.listCachedDatabases.query({ providerId }, { signal }))
      );
    }
    return all;
  },
  staleTime: 5 * 60 * 1000,
  structuralShare: true
});

/**
 * The same databases with what each profile's tree hides left out, as the palette's object rows:
 * the palette's Redis rows and its connection preview read it. The AI Access
 * scope picker reads `cachedSqlDatabasesQuery`, which lists every database.
 *
 * **Invalidators** (`serverPush.catalog.ts`): as `cachedSqlDatabasesQuery`, and a tree options
 * write's `providerCatalog:coverage`.
 */
export const paletteDatabasesQuery = defineQuery({
  id: 'providerCatalog.listCachedDatabases.filtered',
  key: () => [],
  fetcher: async ({ signal, deps }): Promise<SqlCachedDatabase[]> => {
    const all: SqlCachedDatabase[] = [];
    for (const providerId of ['postgresql', 'clickhouse', 'redis'] as const) {
      all.push(
        ...(await deps.trpc.providerCatalog.listCachedDatabases.query(
          { providerId, filtered: true },
          { signal }
        ))
      );
    }
    return all;
  },
  staleTime: 5 * 60 * 1000,
  structuralShare: true
});
