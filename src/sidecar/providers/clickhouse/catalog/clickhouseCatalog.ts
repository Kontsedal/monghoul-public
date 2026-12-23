/**
 * The ClickHouse catalog listings and details, on PostgreSQL's cache, tokens and operations
 * (`../postgresql/postgresqlCatalog.ts`). The root lists databases; a database lists the kinds the
 * request names (tables, views, materialized views, dictionaries); no schema level. A cached read
 * sends no request. A refresh page runs under a `sync` operation (ended by delete, disconnect, a
 * client-key edit or Stop) and writes the cache in one transaction. A page token names its last row
 * by name and kind (OID `0`). System databases hide unless `showSystem`, never the profile's own
 * database.
 */
import type {
  ClickhouseCatalogItem,
  ClickhouseCatalogPage,
  ClickhouseCatalogRequest,
  ClickhouseItemMetadata,
  ClickhouseObjectDescription
} from '@shared/providers/clickhouse/clickhouseCatalog';
import { CH_SYSTEM_DATABASES } from '@shared/providers/clickhouse/clickhouseLimits';
import {
  CLICKHOUSE_OBJECT_KINDS,
  type ClickhouseLocator,
  type ClickhouseObjectKind
} from '@shared/providers/clickhouse/clickhouseLocator';
import { CLICKHOUSE_PROVIDER_ID } from '@shared/providers/providerTypes';
import type { ClickhouseMapCatalog } from '../../../databaseMap/sql/clickhouseMap';
import type {
  LineCheck,
  LineCheckCounts,
  MapRelation,
  RowCell,
  RowColumn
} from '../../../databaseMap/sql/postgresqlMapRow';
import type { OperationsModel } from '../../../operations/operationsModel';
import { withOperation } from '../../../operations/withOperation';
import type {
  CatalogBoundary,
  CatalogTokenScope,
  CatalogTokens
} from '../../catalog/catalogTokens';
import { providerResourceId } from '../../postgresql/contract/postgresqlLocator';
import {
  CatalogParentError,
  CatalogRefreshCancelledError,
  CatalogTokenError
} from '../../providerUnavailable';
import {
  type CachedRow,
  type CatalogListingRef,
  type CatalogScope,
  ListingSuperseded,
  type ScopeState
} from '../../sql/catalog/sqlCatalogCache';
import type { SqlDescriptionStore, StoredBrowse } from '../../sql/catalog/sqlDescriptionStore';
import type {
  ClickhouseContexts,
  ClickhouseReadonly,
  ClickhouseTarget
} from '../client/clickhouseContexts';
import { CLICKHOUSE_CODES, ClickhouseServerError } from '../client/clickhouseErrors';
import type { ClickhouseCatalogCache } from './clickhouseCatalogCache';
import {
  type ClickhouseCatalogRow,
  countDatabaseObjects,
  databaseExists,
  hexOfName,
  readDatabases,
  readObjects
} from './clickhouseCatalogSql';
import { describeObject } from './clickhouseDescribe';
import { clickhouseLocatorKey, clickhouseParentKey } from './clickhouseLocator';
import {
  checkClickhouseMapLine,
  readClickhouseMapCatalog,
  readClickhouseMapRow
} from './clickhouseMapCatalog';

/** A cached read's tokens name this listing; a refresh's name `g<generation>.<start>`. */
const CACHE_LISTING = 'cache';

export interface ClickhouseCatalogDeps {
  contexts: Pick<ClickhouseContexts, 'lease'>;
  /** The saved profile's target at its current revision. */
  targetOf(connectionId: string): Promise<ClickhouseTarget>;
  /** The saved profile's current revision, with no secret check: a cached read needs no more. */
  revisionOf(connectionId: string): Promise<number>;
  tokens: CatalogTokens;
  cache: ClickhouseCatalogCache;
  operationsModel: OperationsModel;
  /** Sends `providerCatalog:invalidate` after a page that changed the cache. */
  broadcast(event: { type: string; payload: unknown }): void;
  /** The stored copy of each description, which Browse reads. */
  descriptions?: SqlDescriptionStore;
  now?: () => number;
}

const listingIdOf = (ref: CatalogListingRef) => `g${ref.generation}.${ref.startedAt}`;

function listingRefOf(listing: string): CatalogListingRef {
  const match = /^g(\d+)\.(\d+)$/.exec(listing);
  if (!match) throw new CatalogTokenError('listing');
  return { generation: Number(match[1]), startedAt: Number(match[2]) };
}

/** A server error that says the database is gone or refused, as the catalog's refusal. */
function parentRefusal(error: unknown): CatalogParentError | undefined {
  if (!(error instanceof ClickhouseServerError)) return undefined;
  if (error.code === CLICKHOUSE_CODES.UNKNOWN_DATABASE) {
    return new CatalogParentError('missing', 'database');
  }
  if (error.code === CLICKHOUSE_CODES.ACCESS_DENIED) {
    return new CatalogParentError('denied', 'database');
  }
  return undefined;
}

export class ClickhouseCatalog {
  readonly #deps: ClickhouseCatalogDeps;
  readonly #now: () => number;

  constructor(deps: ClickhouseCatalogDeps) {
    this.#deps = deps;
    this.#now = deps.now ?? Date.now;
  }

  /** One page of the parent's children. A token of another listing throws `CatalogTokenError`. */
  async listChildren(
    request: ClickhouseCatalogRequest,
    signal?: AbortSignal
  ): Promise<ClickhouseCatalogPage> {
    const target = request.refresh ? await this.#deps.targetOf(request.connectionId) : undefined;
    const revision = target?.revision ?? (await this.#deps.revisionOf(request.connectionId));
    const { parent, showSystem } = request;
    const kinds = parent ? (request.kinds ?? [...CLICKHOUSE_OBJECT_KINDS]) : [];
    const key = parent ? clickhouseLocatorKey(parent) : 'root';
    const tokenScope: CatalogTokenScope = {
      connectionId: request.connectionId,
      revision,
      parentKey: key,
      kinds,
      showSystem
    };
    const cacheScope: CatalogScope = {
      connectionId: request.connectionId,
      parentKey: key,
      kinds: parent === null ? ['database'] : kinds,
      showSystem
    };
    const opened = request.nextToken ? this.#deps.tokens.open(request.nextToken, tokenScope) : null;
    if (!request.refresh) {
      if (opened && opened.listing !== CACHE_LISTING) throw new CatalogTokenError('listing');
      const rows = this.#deps.cache.readPage(
        cacheScope,
        revision,
        opened?.boundary ?? null,
        request.pageSize + 1
      );
      const state = this.#deps.cache.stateOf(cacheScope, revision);
      return this.#page(rows, request.pageSize, tokenScope, CACHE_LISTING, state);
    }
    if (opened?.listing === CACHE_LISTING) throw new CatalogTokenError('listing');
    if (!target) throw new Error('A refresh reads its target first');
    const listing = opened
      ? listingRefOf(opened.listing)
      : this.#deps.cache.beginListing(cacheScope, target.revision);
    const { connectionId } = request;
    let operationSignal: AbortSignal | undefined;
    try {
      return await withOperation(
        this.#deps.operationsModel,
        { kind: 'sync', title: 'Refresh the ClickHouse catalog', connectionId },
        async (stop) => {
          operationSignal = stop;
          const both = signal ? AbortSignal.any([stop, signal]) : stop;
          return await this.#listAndWrite(
            request,
            target,
            tokenScope,
            cacheScope,
            listing,
            opened?.boundary ?? null,
            both
          );
        }
      );
    } catch (error) {
      if (error instanceof ListingSuperseded) throw new CatalogTokenError('superseded');
      this.#deps.cache.failListing(cacheScope, listing);
      // The scope is stale now: the palette reads the coverage again.
      this.#deps.broadcast({
        type: 'providerCatalog:coverage',
        payload: { connectionId: request.connectionId }
      });
      if (operationSignal?.aborted) throw new CatalogRefreshCancelledError();
      throw parentRefusal(error) ?? error;
    }
  }

  /** One object's details from the server: no cache, no operation row. */
  async describe(
    connectionId: string,
    locator: Extract<ClickhouseLocator, { kind: ClickhouseObjectKind }>,
    signal?: AbortSignal
  ): Promise<ClickhouseObjectDescription> {
    const target = await this.#deps.targetOf(connectionId);
    let description: ClickhouseObjectDescription;
    try {
      description = await describeObject(this.#deps.contexts, target, locator, this.#now(), signal);
    } catch (error) {
      throw parentRefusal(error) ?? error;
    }
    // The Browse part only; the store never fails the describe.
    this.#deps.descriptions?.save({
      connectionId,
      providerId: CLICKHOUSE_PROVIDER_ID,
      revision: target.revision,
      locatorKey: clickhouseLocatorKey(locator),
      browse: description.browse,
      describedAt: this.#now()
    });
    return description;
  }

  /**
   * What a database's Drop and Rename check first: how many objects it holds,
   * and whether it is the profile's own database. One read, no cache, no operation row.
   */
  async databaseFacts(
    connectionId: string,
    database: string,
    signal?: AbortSignal
  ): Promise<{ objects: number; isDefault: boolean }> {
    const target = await this.#deps.targetOf(connectionId);
    try {
      const objects = await countDatabaseObjects(this.#deps.contexts, target, database, signal);
      return { objects, isDefault: target.config.database === database };
    } catch (error) {
      throw parentRefusal(error) ?? error;
    }
  }

  /**
   * The server user's own `readonly`, from a lease of the profile: the generation reads it
   * once. A tree action's prepare refuses a user that cannot write.
   */
  async userReadonly(connectionId: string, signal?: AbortSignal): Promise<ClickhouseReadonly> {
    const target = await this.#deps.targetOf(connectionId);
    const lease = await this.#deps.contexts.lease(target, signal);
    try {
      return lease.userReadonly;
    } finally {
      lease.release();
    }
  }

  /** The tables and columns of a database for its map; a refused database as the catalog's. */
  async readMap(
    connectionId: string,
    database: string,
    signal?: AbortSignal
  ): Promise<ClickhouseMapCatalog> {
    const target = await this.#deps.targetOf(connectionId);
    try {
      return await readClickhouseMapCatalog(this.#deps.contexts, target, database, signal);
    } catch (error) {
      throw parentRefusal(error) ?? error;
    }
  }

  /** The one row a map link names. */
  async readRow(
    connectionId: string,
    _database: string,
    read: { relation: MapRelation; columns: string[]; values: string[] },
    signal?: AbortSignal
  ): Promise<{ columns: RowColumn[]; row: RowCell[] | null }> {
    const target = await this.#deps.targetOf(connectionId);
    return readClickhouseMapRow(this.#deps.contexts, target, read, signal);
  }

  /** One Likely line's check for a Scan. */
  async checkLine(
    connectionId: string,
    _database: string,
    check: LineCheck,
    limits: { rows: number; values: number },
    signal?: AbortSignal
  ): Promise<LineCheckCounts> {
    const target = await this.#deps.targetOf(connectionId);
    return checkClickhouseMapLine(this.#deps.contexts, target, check, limits, signal);
  }

  /**
   * The Browse part the last describe stored at the profile's current revision, or null.
   * It reads no secret and nothing from the server, so a Browse opens at once.
   */
  async storedBrowse(
    connectionId: string,
    locator: Extract<ClickhouseLocator, { kind: ClickhouseObjectKind }>
  ): Promise<StoredBrowse<ClickhouseObjectDescription['browse']> | null> {
    if (!this.#deps.descriptions) return null;
    const revision = await this.#deps.revisionOf(connectionId);
    return this.#deps.descriptions.load(
      connectionId,
      revision,
      clickhouseLocatorKey(locator),
      (value): value is ClickhouseObjectDescription['browse'] =>
        !!value && typeof (value as { sql?: unknown }).sql === 'string'
    );
  }

  async #listAndWrite(
    request: ClickhouseCatalogRequest,
    target: ClickhouseTarget,
    tokenScope: CatalogTokenScope,
    cacheScope: CatalogScope,
    listing: CatalogListingRef,
    boundary: CatalogBoundary | null,
    signal: AbortSignal
  ): Promise<ClickhouseCatalogPage> {
    const { parent, pageSize, connectionId } = request;
    if (!this.#deps.cache.isCurrent(cacheScope, listing)) throw new ListingSuperseded();
    if (parent !== null && boundary === null) {
      // A database the user may not see lists nothing on the server: it is not found.
      if (!(await databaseExists(this.#deps.contexts, target, parent.database, signal))) {
        throw new CatalogParentError('missing', 'database');
      }
    }
    // The page's rows the catalog can show, read on after the last row the server sent until
    // the page is full or the server has no more: a name it cannot show never ends a page.
    const rows: ClickhouseCatalogRow[] = [];
    let after = boundary ? { hex: hexOfName(boundary.name), kind: boundary.kind } : null;
    for (;;) {
      const limit = pageSize + 1 - rows.length;
      const batch =
        parent === null
          ? await readDatabases(
              this.#deps.contexts,
              target,
              { showSystem: request.showSystem, afterHex: after?.hex ?? null, limit },
              signal
            )
          : await readObjects(
              this.#deps.contexts,
              target,
              {
                database: parent.database,
                kinds: cacheScope.kinds as ClickhouseObjectKind[],
                after,
                limit
              },
              signal
            );
      rows.push(...batch.filter((row) => row.name !== null));
      const last = batch.at(-1);
      if (batch.length < limit || rows.length > pageSize || !last) break;
      after = { hex: last.hex, kind: last.kind };
    }
    const listed = rows.map((row) =>
      this.#cachedRow(connectionId, target, { ...row, name: row.name as string }, parent)
    );
    const more = listed.length > pageSize;
    signal.throwIfAborted();
    const { changed } = this.#deps.cache.writePage(
      cacheScope,
      target.revision,
      listing,
      more ? listed.slice(0, pageSize) : listed,
      !more
    );
    if (changed) {
      this.#deps.broadcast({
        type: 'providerCatalog:invalidate',
        payload: { connectionId, listing: 'clickhouse', parentKey: cacheScope.parentKey }
      });
    } else if (!more) {
      // The last page set the coverage with no row changed: an empty database, or a refresh of
      // a stale one. The palette reads it again.
      this.#deps.broadcast({ type: 'providerCatalog:coverage', payload: { connectionId } });
    }
    const state = this.#deps.cache.stateOf(cacheScope, target.revision);
    return this.#page(listed, pageSize, tokenScope, listingIdOf(listing), state);
  }

  /** The page of `rows`; a row past `pageSize` means a next page. */
  #page(
    rows: readonly CachedRow<ClickhouseCatalogItem>[],
    pageSize: number,
    tokenScope: CatalogTokenScope,
    listing: string,
    state: ScopeState
  ): ClickhouseCatalogPage {
    const more = rows.length > pageSize;
    const kept = more ? rows.slice(0, pageSize) : rows;
    const last = kept.at(-1);
    return {
      providerId: 'clickhouse',
      items: kept.map((row) => row.item),
      nextToken:
        more && last
          ? this.#deps.tokens.sign(tokenScope, listing, {
              name: last.item.name,
              kind: last.item.kind,
              oid: '0'
            })
          : null,
      observedAt: this.#now(),
      complete: !more,
      coverage: state.coverage,
      listedAt: state.listedAt
    };
  }

  #cachedRow(
    connectionId: string,
    target: ClickhouseTarget,
    row: ClickhouseCatalogRow & { name: string },
    parent: ClickhouseCatalogRequest['parent']
  ): CachedRow<ClickhouseCatalogItem> {
    const locator: ClickhouseLocator =
      parent === null || row.kind === 'database'
        ? { version: 1, providerId: 'clickhouse', kind: 'database', database: row.name }
        : {
            version: 1,
            providerId: 'clickhouse',
            kind: row.kind,
            database: parent.database,
            name: row.name
          };
    const key = clickhouseLocatorKey(locator);
    const metadata: ClickhouseItemMetadata =
      locator.kind === 'database'
        ? {
            kind: 'database',
            engine: row.engine,
            comment: row.comment,
            // The profile's own database always shows.
            system:
              (CH_SYSTEM_DATABASES as readonly string[]).includes(row.name) &&
              row.name !== target.config.database
          }
        : {
            kind: locator.kind,
            engine: row.engine,
            comment: row.comment,
            totalRows: row.totalRows,
            totalBytes: row.totalBytes
          };
    return {
      item: {
        id: providerResourceId(connectionId, key),
        locator,
        kind: locator.kind,
        name: row.name,
        parentKey: clickhouseParentKey(locator),
        hasChildren: locator.kind === 'database',
        metadata
      },
      locatorKey: key,
      oid: '0'
    };
  }
}
