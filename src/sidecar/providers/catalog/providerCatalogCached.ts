/**
 * The palette's read of the catalog cache, `providerCatalog.listCachedResources`. Local only: it
 * reads the cache, the profile list and each profile's tree options, and it never opens a client
 * or reaches a server.
 *
 * With no `providerId` it reads MongoDB's cache: MongoDB's rows carry their own listing state, and
 * its cursor counts rows. With a SQL engine's `providerId` (PostgreSQL, ClickHouse, SQLite, Redis)
 * it reads that engine's cache:
 *
 * - **Rows** of each profile's current revision only, of the `kinds` asked for, with the system
 *   schemas or databases left out for a profile whose tree hides them.
 * - **Coverage** on the first page: one entry per known parent (`catalogCoverage.ts`).
 * - **An opaque cursor** that carries the offset, the snapshot and a hash of what was asked.
 *   When a listing wrote between two pages, or the profiles changed, the next page is refused
 *   with `CATALOG_TOKEN_INVALID`, and the caller reads again from the first page.
 */
import { createHash } from 'node:crypto';
import {
  type CachedCoverage,
  type CachedResourcesPage,
  COVERAGE_LIMIT
} from '@shared/providers/catalogCoverage';
import {
  CLICKHOUSE_OBJECT_GROUPS,
  type ClickhouseCachedResource
} from '@shared/providers/clickhouse/clickhouseCatalog';
import {
  type CatalogListing,
  type MongoCachedResource,
  type MongoLocator,
  mongoCatalogItemId
} from '@shared/providers/mongodb/mongoCatalog';
import type { PostgresqlCachedResource } from '@shared/providers/postgresql/postgresqlCatalog';
import {
  POSTGRESQL_NAVIGATION_GROUPS,
  POSTGRESQL_RELATION_GROUPS
} from '@shared/providers/postgresql/postgresqlNavigation';
import {
  type PostgresqlTreeOptions,
  showsClickhouseSystemDatabases
} from '@shared/providers/providerUiState';
import type { RedisDatabaseItem } from '@shared/providers/redis/redisCatalog';
import type { SqliteCachedResource } from '@shared/providers/sqlite/sqliteCatalog';
import { SQLITE_OBJECT_KINDS } from '@shared/providers/sqlite/sqliteLocator';
import type { TreeChildFilter } from '@shared/tree/treeChildFilters';
import { TRPCError } from '@trpc/server';
import z from 'zod';
import { procedure } from '../../trpc';
import type { MongoCatalogModel } from '../mongodb/catalog/mongoCatalogModel';
import type { ProviderRegistry } from '../providerRegistry';
import { CatalogTokenError } from '../providerUnavailable';
import type {
  CachedReadOptions,
  CoverageOptions,
  DatabaseFilter
} from '../sql/catalog/sqlCatalogCache';
import type { ListedKinds } from '../sql/catalog/sqlCatalogCoverage';

export const databaseLocator = (database: string): Extract<MongoLocator, { kind: 'database' }> => ({
  providerId: 'mongodb',
  version: 1,
  kind: 'database',
  database
});

export const collectionLocator = (
  database: string,
  collection: string
): Extract<MongoLocator, { kind: 'collection' }> => ({
  providerId: 'mongodb',
  version: 1,
  kind: 'collection',
  database,
  collection
});

export const collectionType = (type: string | undefined) =>
  type === 'view' || type === 'timeseries' ? type : 'collection';

/** The engines whose cache the palette reads by `providerId`. */
const SQL_ENGINES = ['postgresql', 'clickhouse', 'sqlite', 'redis'] as const;
type SqlEngine = (typeof SQL_ENGINES)[number];

const ENGINE_NAMES: Record<SqlEngine, string> = {
  postgresql: 'PostgreSQL',
  clickhouse: 'ClickHouse',
  sqlite: 'SQLite',
  redis: 'Redis'
};

const cachedResourcesInput = z.strictObject({
  connectionId: z.string().min(1).optional(),
  /** Absent: MongoDB, as the palette reads it. A SQL engine: its cache. */
  providerId: z.enum(['mongodb', ...SQL_ENGINES]).optional(),
  /** A SQL engine's item kinds to read; every kind when absent. */
  kinds: z.array(z.string().min(1).max(32)).max(16).optional(),
  /**
   * Every cached place, the ones the tree hides too: the connection form's database suggestions,
   * which offer a hidden database to show again.
   */
  unfiltered: z.boolean().optional(),
  /** MongoDB's is the row offset; a SQL engine's is opaque. */
  cursor: z.string().min(1).max(512).optional(),
  pageSize: z.number().int().min(1).max(500)
});

type CachedResourcesInput = z.infer<typeof cachedResourcesInput>;

/** A cached Redis database, as the palette's read answers it. */
interface RedisCachedResource {
  connectionId: string;
  item: RedisDatabaseItem;
  cachedAt: number;
}

/** A SQL engine's page, by engine. */
export type SqlCachedPage =
  | CachedResourcesPage<'postgresql', PostgresqlCachedResource>
  | CachedResourcesPage<'clickhouse', ClickhouseCachedResource>
  | CachedResourcesPage<'sqlite', SqliteCachedResource>
  | CachedResourcesPage<'redis', RedisCachedResource>;

/** What a SQL engine's catalog cache gives the palette (`SqlCatalogCache`). */
interface PaletteCache<Resource> {
  cachedResources(
    profileIds: readonly string[],
    offset: number,
    limit: number,
    options?: CachedReadOptions
  ): Resource[];
  cachedCoverage(
    profileIds: readonly string[],
    options?: CoverageOptions,
    limit?: number
  ): { entries: CachedCoverage[]; truncated: boolean };
  snapshot(): string;
}

export interface CachedResourcesDeps {
  profiles(): Promise<{ id: string; providerId: string; configRevision?: number }[]>;
  /**
   * A SQL profile's tree options, which say whether it shows its system schemas or databases.
   * Absent in a test: every profile then hides them, which is the default.
   */
  providerTree?(connectionId: string): PostgresqlTreeOptions;
  /** A SQL profile's own database, which its tree always shows; absent in a test. */
  databaseOf?(connectionId: string): Promise<string | undefined>;
  catalogModel: MongoCatalogModel;
  postgresqlCache?: PaletteCache<PostgresqlCachedResource>;
  clickhouseCache?: PaletteCache<ClickhouseCachedResource>;
  sqliteCache?: PaletteCache<SqliteCachedResource>;
  redisCache?: PaletteCache<RedisCachedResource>;
}

/**
 * The cursor's body. `o` the offset, `s` the snapshot, `f` the hash of what was asked. The client
 * is not meant to build one, but it is not signed: a forged cursor reads only local rows that the
 * caller can read anyway, unlike a listing's HMAC token (`catalogTokens.ts`).
 */
interface CursorBody {
  v: 1;
  o: number;
  s: string;
  f: string;
}

export function encodeCachedCursor(offset: number, snapshot: string, filter: string): string {
  const body: CursorBody = { v: 1, o: offset, s: snapshot, f: filter };
  return Buffer.from(JSON.stringify(body), 'utf8').toString('base64url');
}

/**
 * The offset a cursor names. A cursor that does not decode is `malformed`; one of another
 * snapshot or another request is `snapshot`. Both tell the caller to read from the first page.
 */
export function decodeCachedCursor(cursor: string, snapshot: string, filter: string): number {
  let body: Partial<CursorBody>;
  try {
    body = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as Partial<CursorBody>;
  } catch {
    throw new CatalogTokenError('malformed');
  }
  if (
    body === null ||
    typeof body !== 'object' ||
    body.v !== 1 ||
    typeof body.o !== 'number' ||
    !Number.isSafeInteger(body.o) ||
    body.o < 0 ||
    typeof body.s !== 'string' ||
    typeof body.f !== 'string'
  ) {
    throw new CatalogTokenError('malformed');
  }
  if (body.s !== snapshot || body.f !== filter) throw new CatalogTokenError('snapshot');
  return body.o;
}

/** Whether a profile's tree hides its system schemas or databases; true with no options. */
function hidesSystem(providerId: SqlEngine, tree: PostgresqlTreeOptions | undefined): boolean {
  if (!tree) return true;
  if (providerId === 'postgresql') return !tree.showSystemSchemas;
  if (providerId === 'clickhouse') return !showsClickhouseSystemDatabases(tree);
  return false;
}

/**
 * The kinds a profile's tree lists at each kind of parent, and whether it lists system places:
 * the palette's coverage is complete where each of them was listed. A PostgreSQL schema
 * lists its relations, and its other kinds only when the tree shows all object types. ClickHouse
 * lists every group of a database, and SQLite every kind of its file. Redis has none.
 */
export function listedKindsOf(
  providerId: SqlEngine,
  tree: PostgresqlTreeOptions
): ListedKinds | undefined {
  if (providerId === 'postgresql') {
    const groups = tree.showAllKinds ? POSTGRESQL_NAVIGATION_GROUPS : POSTGRESQL_RELATION_GROUPS;
    return {
      byParent: {
        root: ['database'],
        database: ['schema'],
        schema: groups.flatMap((group) => group.kinds)
      },
      showSystem: tree.showSystemSchemas
    };
  }
  if (providerId === 'clickhouse') {
    // The tree lists with `showSystem` always, and hides the system databases as it draws.
    return {
      byParent: {
        root: ['database'],
        database: CLICKHOUSE_OBJECT_GROUPS.flatMap((group) => group.kinds)
      },
      showSystem: false
    };
  }
  if (providerId === 'sqlite')
    return { byParent: { root: SQLITE_OBJECT_KINDS }, showSystem: false };
  return undefined;
}

/**
 * What the palette leaves out of these profiles' rows: the system places of a profile whose tree
 * hides them, the databases a profile's database filter hides, never its own database, and the
 * children its child rules hide (`@shared/tree/treeChildFilters`). The object rows and the palette's
 * database list read it alike.
 */
export async function paletteHideOptions(
  providerId: SqlEngine,
  profiles: readonly { id: string }[],
  deps: Pick<CachedResourcesDeps, 'providerTree' | 'databaseOf'>
): Promise<{
  hideSystemFor: Set<string>;
  databaseFilters: Map<string, DatabaseFilter>;
  childFilters: Map<string, readonly TreeChildFilter[]>;
}> {
  const hideSystemFor = new Set(
    profiles.filter((p) => hidesSystem(providerId, deps.providerTree?.(p.id))).map((p) => p.id)
  );
  // SQLite and Redis have no database filter.
  const databaseFilters = new Map<string, DatabaseFilter>();
  const childFilters = new Map<string, readonly TreeChildFilter[]>();
  if (providerId === 'postgresql' || providerId === 'clickhouse') {
    for (const p of profiles) {
      const tree = deps.providerTree?.(p.id);
      if (tree?.childFilters && tree.childFilters.length > 0) {
        childFilters.set(p.id, tree.childFilters);
      }
      if (tree && tree.filteredDatabases.length > 0) {
        const own = await deps.databaseOf?.(p.id);
        databaseFilters.set(p.id, {
          mode: tree.dbFilterMode,
          names: tree.filteredDatabases,
          ...(own === undefined ? {} : { own })
        });
      }
    }
  }
  return { hideSystemFor, databaseFilters, childFilters };
}

export function cachedResourcesProcedure(
  deps: CachedResourcesDeps,
  registry: ProviderRegistry,
  checks: {
    /** The profile's provider after the catalog check; NOT_FOUND for no profile. */
    catalogProvider(connectionId: string): Promise<string>;
    /** The provider check first, then the decoded MongoDB profile. */
    catalogProfile(connectionId: string): Promise<unknown>;
  }
) {
  const { catalogModel } = deps;
  const caches: Record<SqlEngine, PaletteCache<unknown> | undefined> = {
    postgresql: deps.postgresqlCache,
    clickhouse: deps.clickhouseCache,
    sqlite: deps.sqliteCache,
    redis: deps.redisCache
  };

  /** One page of a SQL engine's cached rows, with the coverage on the first page. */
  async function listSqlCached(
    providerId: SqlEngine,
    input: CachedResourcesInput
  ): Promise<SqlCachedPage> {
    const { connectionId, cursor, pageSize } = input;
    if (connectionId && (await checks.catalogProvider(connectionId)) !== providerId) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: `Connection ${connectionId} is not a ${ENGINE_NAMES[providerId]} connection`
      });
    }
    const cache = caches[providerId];
    if (!cache) return { providerId, items: [], nextCursor: null, snapshot: '' } as SqlCachedPage;
    const profiles = (await deps.profiles()).filter(
      (p) =>
        p.providerId === providerId &&
        registry.hasFeature(p.providerId, 'catalog') &&
        (connectionId === undefined || p.id === connectionId)
    );
    const ids = profiles.map((p) => p.id);
    // What the tree hides stays out of the rows and the coverage alike.
    const { hideSystemFor, databaseFilters, childFilters } =
      input.unfiltered === true
        ? {
            hideSystemFor: new Set<string>(),
            databaseFilters: new Map<string, DatabaseFilter>(),
            childFilters: new Map<string, readonly TreeChildFilter[]>()
          }
        : await paletteHideOptions(providerId, profiles, deps);
    const kinds = input.kinds ? [...new Set(input.kinds)].sort() : undefined;
    // What the cursor binds: the request, the profiles and their revisions, the system choice.
    const filter = createHash('sha256')
      .update(
        JSON.stringify([
          providerId,
          connectionId ?? null,
          kinds ?? null,
          profiles.map((p) => [
            p.id,
            p.configRevision ?? 0,
            hideSystemFor.has(p.id),
            databaseFilters.get(p.id) ?? null,
            childFilters.get(p.id) ?? null
          ])
        ]),
        'utf8'
      )
      .digest('hex')
      .slice(0, 32);
    const snapshot = cache.snapshot();
    const start = cursor === undefined ? 0 : decodeCachedCursor(cursor, snapshot, filter);
    const options: CachedReadOptions = {
      ...(kinds ? { kinds } : {}),
      hideSystemFor,
      databaseFilters,
      childFilters
    };
    // One row more than the page tells whether a next page exists.
    const rows = cache.cachedResources(ids, start, pageSize + 1, options);
    const page = {
      providerId,
      items: rows.slice(0, pageSize),
      nextCursor:
        rows.length > pageSize ? encodeCachedCursor(start + pageSize, snapshot, filter) : null,
      snapshot
    } as SqlCachedPage;
    if (cursor === undefined) {
      // Each profile's tree options now: a change of them changes the coverage.
      const listedKinds = new Map<string, ListedKinds>();
      for (const id of ids) {
        const tree = deps.providerTree?.(id);
        const listed = tree ? listedKindsOf(providerId, tree) : undefined;
        if (listed) listedKinds.set(id, listed);
      }
      const coverage = cache.cachedCoverage(
        ids,
        { hideSystemFor, databaseFilters, childFilters, listedKinds },
        COVERAGE_LIMIT
      );
      page.coverage = coverage.entries;
      if (coverage.truncated) page.coverageTruncated = true;
    }
    return page;
  }

  /**
   * Every cached database and collection of the MongoDB profiles, or of one, for the palette.
   * Local only: it never opens a client. One read of names, types and listing states, in the
   * sidebar's order; the cursor counts entries of that order.
   */
  async function listMongodbCached(input: CachedResourcesInput) {
    const { connectionId, cursor, pageSize } = input;
    if (input.kinds !== undefined || (cursor !== undefined && !/^\d+$/.test(cursor))) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'A MongoDB read takes a row offset as its cursor and no kinds'
      });
    }
    if (connectionId) await checks.catalogProfile(connectionId);
    const ids = connectionId
      ? [connectionId]
      : (await deps.profiles())
          .filter((p) => p.providerId === 'mongodb' && registry.hasFeature(p.providerId, 'catalog'))
          .map((p) => p.id);
    const start = cursor ? Number(cursor) : 0;
    // One row more than the page tells whether a next page exists.
    const rows = catalogModel.cachedResources(ids, start, pageSize + 1);
    const items: MongoCachedResource[] = rows.slice(0, pageSize).map((row) => {
      const listing: CatalogListing = row.state
        ? { state: row.state, listedAt: row.listedAt }
        : { state: 'never', listedAt: null };
      if (row.collection === null) {
        const locator = databaseLocator(row.database);
        return {
          connectionId: row.connectionId,
          listing,
          item: {
            id: mongoCatalogItemId(row.connectionId, locator),
            locator,
            kind: 'database',
            name: row.database,
            parentId: null,
            hasChildren: true
          }
        };
      }
      const locator = collectionLocator(row.database, row.collection);
      return {
        connectionId: row.connectionId,
        listing,
        item: {
          id: mongoCatalogItemId(row.connectionId, locator),
          locator,
          kind: 'collection',
          name: row.collection,
          parentId: mongoCatalogItemId(row.connectionId, databaseLocator(row.database)),
          hasChildren: true,
          metadata: { collectionType: collectionType(row.type ?? undefined) }
        }
      };
    });
    return {
      items,
      nextCursor: rows.length > pageSize ? String(start + pageSize) : null
    };
  }

  return procedure.input(cachedResourcesInput).query(async (req) => {
    const { providerId } = req.input;
    if (providerId === undefined || providerId === 'mongodb') {
      return listMongodbCached(req.input);
    }
    return listSqlCached(providerId, req.input).catch((error: unknown) => {
      if (error instanceof CatalogTokenError) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: error.message, cause: error });
      }
      throw error;
    });
  });
}
