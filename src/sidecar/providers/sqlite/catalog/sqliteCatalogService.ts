/**
 * The SQLite catalog of a saved profile: each read leases a host process of
 * the profile's generation (`SqliteContexts`), reads, and gives the host back. A stop of the
 * caller's signal kills the host, so a read stuck on a locked file ends at once; a refused open or
 * a stale revision throws as the lease does. The providerCatalog routes call it.
 *
 * A listing reads the whole file in one page and writes it to the SQL catalog cache, so
 * the pins have their state and the palette its rows. With no `refresh`, a complete listing of
 * the profile's revision answers from the cache. A file that cannot be read answers what the
 * cache kept, with the reason in `listingError`.
 */
import type {
  SqliteCatalogItem,
  SqliteCatalogObject,
  SqliteCatalogPage,
  SqliteCatalogRequest,
  SqliteObjectDescription
} from '@shared/providers/sqlite/sqliteCatalog';
import { SQLITE_CATALOG_OBJECTS_MAX } from '@shared/providers/sqlite/sqliteLimits';
import type { SqliteLocator } from '@shared/providers/sqlite/sqliteLocator';
import { SQLITE_OBJECT_KINDS } from '@shared/providers/sqlite/sqliteLocator';
import { broadcastEvent } from '../../../platform/eventBus';
import { providerResourceId } from '../../postgresql/contract/postgresqlLocator';
import type { CatalogScope, SqlCatalogCache } from '../../sql/catalog/sqlCatalogCache';
import type { SqliteContexts, SqliteTarget } from '../host/sqliteContexts';
import {
  describeSqliteObject,
  hostRead,
  readSqliteObjects,
  type SqliteRead
} from './sqliteCatalog';
import { sqliteLocatorKey } from './sqliteLocator';

/** The one scope of a profile: every kind of object of its file. */
const scopeOf = (connectionId: string): CatalogScope => ({
  connectionId,
  parentKey: 'root',
  kinds: SQLITE_OBJECT_KINDS,
  showSystem: false
});

/**
 * A listing ended: the palette reads the file's rows and coverage again. The
 * SQLite listing sends no `providerCatalog:invalidate` of its own.
 */
function coverageChanged(connectionId: string): void {
  broadcastEvent({ type: 'providerCatalog:coverage', payload: { connectionId } });
}

export class SqliteCatalog {
  private readonly contexts: SqliteContexts;
  private readonly targetOf: (connectionId: string) => Promise<SqliteTarget>;
  private readonly cache: SqlCatalogCache<SqliteCatalogItem> | undefined;

  constructor(
    contexts: SqliteContexts,
    targetOf: (connectionId: string) => Promise<SqliteTarget>,
    cache?: SqlCatalogCache<SqliteCatalogItem>
  ) {
    this.contexts = contexts;
    this.targetOf = targetOf;
    this.cache = cache;
  }

  /** The tree's listing of the file: from the cache when it is complete, else from the file. */
  async listChildren(
    request: SqliteCatalogRequest,
    signal?: AbortSignal
  ): Promise<SqliteCatalogPage> {
    const { connectionId } = request;
    const cache = this.cache;
    if (!cache) throw new Error('This SQLite catalog has no cache');
    const { revision } = await this.targetOf(connectionId);
    const scope = scopeOf(connectionId);
    const state = cache.stateOf(scope, revision);
    if (!request.refresh && state.coverage === 'complete') {
      return this.cachedPage(scope, revision, state);
    }
    const listing = cache.beginListing(scope, revision);
    let objects: SqliteCatalogObject[];
    try {
      objects = await this.listObjects(connectionId, signal);
    } catch (error) {
      cache.failListing(scope, listing);
      coverageChanged(connectionId);
      const message = error instanceof Error ? error.message : String(error);
      return {
        ...this.cachedPage(scope, revision, cache.stateOf(scope, revision)),
        listingError: message
      };
    }
    const kept = objects.slice(0, SQLITE_CATALOG_OBJECTS_MAX);
    cache.writePage(
      scope,
      revision,
      listing,
      kept.map((object) => {
        const locatorKey = sqliteLocatorKey(object.locator);
        return {
          item: {
            ...object,
            id: providerResourceId(connectionId, locatorKey),
            parentKey: 'root' as const,
            hasChildren: false as const
          },
          locatorKey,
          oid: '0'
        };
      }),
      true
    );
    coverageChanged(connectionId);
    const page = this.cachedPage(scope, revision, cache.stateOf(scope, revision));
    return kept.length < objects.length ? { ...page, complete: false } : page;
  }

  private cachedPage(
    scope: CatalogScope,
    revision: number,
    state: { coverage: SqliteCatalogPage['coverage']; listedAt: number | null }
  ): SqliteCatalogPage {
    const rows = this.cache?.readPage(scope, revision, null, SQLITE_CATALOG_OBJECTS_MAX) ?? [];
    return {
      providerId: 'sqlite',
      items: rows.map((row) => row.item),
      observedAt: state.listedAt ?? Date.now(),
      complete: state.coverage === 'complete',
      coverage: state.coverage,
      listedAt: state.listedAt
    };
  }

  /** The objects of the profile's main file. */
  listObjects(connectionId: string, signal?: AbortSignal): Promise<SqliteCatalogObject[]> {
    return this.withRead(connectionId, signal, (read) => readSqliteObjects(read));
  }

  /** The details of one object; throws `SqliteObjectMissingError` when it is not in the file. */
  describe(
    connectionId: string,
    locator: SqliteLocator,
    signal?: AbortSignal
  ): Promise<SqliteObjectDescription> {
    return this.withRead(connectionId, signal, (read) => describeSqliteObject(read, locator));
  }

  private async withRead<T>(
    connectionId: string,
    signal: AbortSignal | undefined,
    body: (read: SqliteRead) => Promise<T>
  ): Promise<T> {
    const lease = await this.contexts.lease(await this.targetOf(connectionId), signal);
    const stop = () => lease.release(true);
    lease.signal.addEventListener('abort', stop, { once: true });
    try {
      return await body(hostRead(lease.host));
    } catch (error) {
      throw lease.signal.aborted ? (signal?.reason ?? error) : error;
    } finally {
      lease.signal.removeEventListener('abort', stop);
      // A host that answered, even with SQLite's refusal, keeps its file open for the next read;
      // a killed one is not given back (`release` kills a host that ended).
      lease.release();
    }
  }
}
