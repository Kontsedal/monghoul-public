/**
 * The PostgreSQL catalog's listings. `refresh: false` reads only the cache; `refresh: true` lists
 * the server as a cancellable `sync` operation and writes the page in one transaction. A failed
 * source fails the whole page, so no partial mixed page goes out.
 */
import type {
  PostgresqlCatalogItem,
  PostgresqlCatalogPage,
  PostgresqlCatalogRequest,
  PostgresqlItemMetadata,
  PostgresqlStats
} from '@shared/providers/postgresql/postgresqlCatalog';
import { POSTGRESQL_SCHEMA_OBJECT_KINDS } from '@shared/providers/postgresql/postgresqlCatalog';
import type {
  PostgresqlBrowse,
  PostgresqlResourceDescription
} from '@shared/providers/postgresql/postgresqlDescription';
import type {
  PostgresqlLocator,
  PostgresqlSchemaObjectKind,
  PostgresqlTypeName
} from '@shared/providers/postgresql/postgresqlLocator';
import type { PostgresqlRelationLocator } from '@shared/providers/providerTab';
import { POSTGRESQL_PROVIDER_ID } from '@shared/providers/providerTypes';
import type pg from 'pg';
import type { MapCatalog } from '../../../databaseMap/sql/postgresqlMap';
import type {
  LineCheck,
  LineCheckCounts,
  MapRelation,
  RowColumn
} from '../../../databaseMap/sql/postgresqlMapRow';
import type { OperationsModel } from '../../../operations/operationsModel';
import { withOperation } from '../../../operations/withOperation';
import type {
  CatalogBoundary,
  CatalogTokenScope,
  CatalogTokens
} from '../../catalog/catalogTokens';
import {
  CatalogParentError,
  CatalogRefreshCancelledError,
  CatalogTokenError
} from '../../providerUnavailable';
import type { SqlDescriptionStore, StoredBrowse } from '../../sql/catalog/sqlDescriptionStore';
import type { PostgresqlContexts, PostgresqlTarget } from '../client/postgresqlContexts';
import {
  type CachedRow,
  type CatalogListingRef,
  type CatalogScope,
  ListingSuperseded,
  type PostgresqlCatalogCache,
  type ScopeState
} from '../contract/postgresqlCatalogCache';
import { locatorKey, parentKey, providerResourceId } from '../contract/postgresqlLocator';
import { relationsReadMoreThanOnce } from '../statements/postgresqlRelationReads';
import { readEditCatalog } from '../writes/postgresqlEditCapture';
import {
  type CatalogRow,
  compareRows,
  readDatabases,
  readSchemas,
  schemaAccess,
  schemaSources
} from './postgresqlCatalogSql';
import {
  type PostgresqlRelationDdl,
  type RelationLocator,
  readRelationDdl
} from './postgresqlDdlReads';
import { describeResource, relationOfOid } from './postgresqlDescribe';
import {
  checkLine,
  type ResultSource,
  readMapCatalog,
  readMapRow,
  readResultSources
} from './postgresqlMapCatalog';

/** PostgreSQL's `insufficient_privilege`. */
const INSUFFICIENT_PRIVILEGE = '42501';
/** PostgreSQL's `invalid_catalog_name`: no database of that name. */
const INVALID_CATALOG_NAME = '3D000';

/** A connect error as the catalog's refusal: no CONNECT, or no such database. */
function connectRefusal(error: unknown): CatalogParentError | undefined {
  const code = (error as { code?: string } | null)?.code;
  if (code === INSUFFICIENT_PRIVILEGE) return new CatalogParentError('denied', 'database');
  if (code === INVALID_CATALOG_NAME) return new CatalogParentError('missing', 'database');
  return undefined;
}

/** A cached read's tokens name this listing; a refresh's name `g<generation>.<start>`. */
const CACHE_LISTING = 'cache';

export interface PostgresqlCatalogDeps {
  contexts: Pick<PostgresqlContexts, 'withMetadataClient'>;
  /** The saved profile's target at its current revision. */
  targetOf(connectionId: string): Promise<PostgresqlTarget>;
  /** The current revision with no secret check, so a cached read needs no password prompt. */
  revisionOf(connectionId: string): Promise<number>;
  tokens: CatalogTokens;
  /** The one writer of the catalog cache. */
  cache: PostgresqlCatalogCache;
  /** A refresh page runs as a `sync` operation. */
  operationsModel: OperationsModel;
  /** Sends `providerCatalog:invalidate` after a page that changed the cache. */
  broadcast(event: { type: string; payload: unknown }): void;
  /** The stored copy of each description, which Browse reads. */
  descriptions?: SqlDescriptionStore;
  now?: () => number;
}

const isSystemSchema = (name: string) => name === 'information_schema' || name.startsWith('pg_');

const listingIdOf = (ref: CatalogListingRef) => `g${ref.generation}.${ref.startedAt}`;

function listingRefOf(listing: string): CatalogListingRef {
  const match = /^g(\d+)\.(\d+)$/.exec(listing);
  if (!match) throw new CatalogTokenError('listing');
  return { generation: Number(match[1]), startedAt: Number(match[2]) };
}

export class PostgresqlCatalog {
  readonly #deps: PostgresqlCatalogDeps;
  readonly #now: () => number;

  constructor(deps: PostgresqlCatalogDeps) {
    this.#deps = deps;
    this.#now = deps.now ?? Date.now;
  }

  /** One page of the parent's children. A token of another listing throws `CatalogTokenError`. */
  async listChildren(
    request: PostgresqlCatalogRequest,
    signal?: AbortSignal
  ): Promise<PostgresqlCatalogPage> {
    // A cached read reads no secret; a refresh needs the whole target.
    const target = request.refresh ? await this.#deps.targetOf(request.connectionId) : undefined;
    const revision = target?.revision ?? (await this.#deps.revisionOf(request.connectionId));
    const { parent, showSystem } = request;
    const kinds =
      parent?.kind === 'schema' ? (request.kinds ?? POSTGRESQL_SCHEMA_OBJECT_KINDS) : [];
    const key = parent ? locatorKey(parent) : 'root';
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
      kinds: parent === null ? ['database'] : parent.kind === 'database' ? ['schema'] : kinds,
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
    return this.#refreshPage(request, target, tokenScope, cacheScope, listing, opened, signal);
  }

  /** A relation's CREATE text from the catalog, read as `describe` reads. */
  async ddl(
    connectionId: string,
    locator: RelationLocator,
    signal?: AbortSignal
  ): Promise<PostgresqlRelationDdl> {
    const target = await this.#deps.targetOf(connectionId);
    try {
      return await this.#deps.contexts.withMetadataClient(
        target,
        locator.database,
        signal,
        (client) => readRelationDdl(client, locator)
      );
    } catch (error) {
      throw connectRefusal(error) ?? error;
    }
  }

  /** One object's description from the server: no cache, no operation row. */
  async describe(
    connectionId: string,
    locator: Exclude<PostgresqlLocator, { kind: 'database' | 'schema' }>,
    signal?: AbortSignal
  ): Promise<PostgresqlResourceDescription> {
    const target = await this.#deps.targetOf(connectionId);
    let description: PostgresqlResourceDescription;
    try {
      description = await this.#deps.contexts.withMetadataClient(
        target,
        locator.database,
        signal,
        (client) => describeResource(client, locator, this.#now())
      );
    } catch (error) {
      // A refused connect is a refused database, a missing one not found.
      throw connectRefusal(error) ?? error;
    }
    // A relation's Browse part only; the store never fails the describe.
    if ('browse' in description) {
      this.#deps.descriptions?.save({
        connectionId,
        providerId: POSTGRESQL_PROVIDER_ID,
        revision: target.revision,
        locatorKey: locatorKey(locator),
        browse: description.browse,
        describedAt: this.#now()
      });
    }
    return description;
  }

  /** The stored Browse part at the current revision, or null; reads no secret and no server. */
  async storedBrowse(
    connectionId: string,
    locator: Exclude<PostgresqlLocator, { kind: 'database' | 'schema' }>
  ): Promise<StoredBrowse<PostgresqlBrowse> | null> {
    if (!this.#deps.descriptions) return null;
    const revision = await this.#deps.revisionOf(connectionId);
    return this.#deps.descriptions.load(
      connectionId,
      revision,
      locatorKey(locator),
      isPostgresqlBrowse
    );
  }

  /** Hover-card sizes and counts in one catalog read; `null` when the object is gone. */
  async stats(
    connectionId: string,
    locator: PostgresqlLocator,
    signal?: AbortSignal
  ): Promise<PostgresqlStats | null> {
    const target = await this.#deps.targetOf(connectionId);
    const number = (value: unknown) =>
      value === null || value === undefined ? null : Number(value as string);
    try {
      return await this.#deps.contexts.withMetadataClient(
        target,
        locator.database,
        signal,
        async (client) => {
          if (locator.kind === 'database') {
            const rows = (
              await client.query<{ bytes: string | null }>(
                `SELECT CASE WHEN pg_catalog.has_database_privilege(d.oid, 'CONNECT')
                   THEN pg_catalog.pg_database_size(d.oid) END AS bytes
                 FROM pg_catalog.pg_database d WHERE d.datname = $1`,
                [locator.database]
              )
            ).rows;
            return rows[0] ? { kind: 'database', bytes: number(rows[0].bytes) } : null;
          }
          if (locator.kind === 'schema') return null;
          const rows = (
            await client.query<{
              total: string | null;
              indexes: string | null;
              count: string;
              tuples: string | null;
            }>(
              `SELECT pg_catalog.pg_total_relation_size(c.oid) AS total,
                 pg_catalog.pg_indexes_size(c.oid) AS indexes,
                 (SELECT pg_catalog.count(*) FROM pg_catalog.pg_index i WHERE i.indrelid = c.oid) AS count,
                 CASE WHEN c.relkind IN ('r', 'm', 'p') AND c.reltuples >= 0 THEN c.reltuples END AS tuples
               FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
               WHERE n.nspname = $1 AND c.relname = $2 AND c.relkind IN ('r', 'p', 'v', 'm', 'f')`,
              [locator.schema, locator.name]
            )
          ).rows;
          const row = rows[0];
          if (!row) return null;
          return {
            kind: 'relation',
            totalBytes: number(row.total),
            indexBytes: number(row.indexes),
            indexCount: Number(row.count),
            estimatedRows: number(row.tuples)
          };
        }
      );
    } catch (error) {
      throw connectRefusal(error) ?? error;
    }
  }

  /** The table's current edit fingerprint, as the edit capture reads it; `null` when gone. */
  async editFingerprint(
    connectionId: string,
    database: string,
    relationOid: string,
    signal?: AbortSignal
  ): Promise<string | null> {
    const target = await this.#deps.targetOf(connectionId);
    try {
      return await this.#deps.contexts.withMetadataClient(
        target,
        database,
        signal,
        async (client) => (await readEditCatalog(client, relationOid))?.fingerprint ?? null
      );
    } catch (error) {
      throw connectRefusal(error) ?? error;
    }
  }

  /** The relation of a table OID, or `null`. */
  async relationOf(
    connectionId: string,
    database: string,
    relationOid: string,
    signal?: AbortSignal
  ): Promise<PostgresqlRelationLocator | null> {
    const target = await this.#deps.targetOf(connectionId);
    try {
      return await this.#deps.contexts.withMetadataClient(target, database, signal, (client) =>
        relationOfOid(client, database, relationOid)
      );
    } catch (error) {
      throw connectRefusal(error) ?? error;
    }
  }

  async readMap(connectionId: string, database: string, signal?: AbortSignal): Promise<MapCatalog> {
    const target = await this.#deps.targetOf(connectionId);
    try {
      return await this.#deps.contexts.withMetadataClient(target, database, signal, (client) =>
        readMapCatalog(client)
      );
    } catch (error) {
      throw connectRefusal(error) ?? error;
    }
  }

  /** Each result column's source table and column. */
  async resultSources(
    connectionId: string,
    database: string,
    pairs: readonly { relationOid: string; attributeNumber: number }[],
    signal?: AbortSignal
  ): Promise<ResultSource[]> {
    const target = await this.#deps.targetOf(connectionId);
    try {
      return await this.#deps.contexts.withMetadataClient(target, database, signal, (client) =>
        readResultSources(client, pairs)
      );
    } catch (error) {
      throw connectRefusal(error) ?? error;
    }
  }

  /** Relations the statement reads more than once, from a parse only. */
  readMoreThanOnce(
    text: string,
    relations: readonly { schema: string; name: string }[]
  ): Promise<ReadonlySet<number> | null> {
    return relationsReadMoreThanOnce(text, relations);
  }

  /** One bounded read under the metadata statement limit. */
  async readRow(
    connectionId: string,
    database: string,
    read: { relation: MapRelation; columns: string[]; values: string[] },
    signal?: AbortSignal
  ): Promise<{ columns: RowColumn[]; row: (string | null)[] | null }> {
    const target = await this.#deps.targetOf(connectionId);
    try {
      return await this.#deps.contexts.withMetadataClient(target, database, signal, (client) =>
        readMapRow(client, read)
      );
    } catch (error) {
      throw connectRefusal(error) ?? error;
    }
  }

  /** One Likely line's check, bounded; the Scan is the operation. */
  async checkLine(
    connectionId: string,
    database: string,
    check: LineCheck,
    limits: { rows: number; values: number },
    signal?: AbortSignal
  ): Promise<LineCheckCounts> {
    const target = await this.#deps.targetOf(connectionId);
    try {
      return await this.#deps.contexts.withMetadataClient(target, database, signal, (client) =>
        checkLine(client, check, limits)
      );
    } catch (error) {
      throw connectRefusal(error) ?? error;
    }
  }

  /** A page from the server, written into the cache under a `sync` operation. */
  async #refreshPage(
    request: PostgresqlCatalogRequest,
    target: PostgresqlTarget,
    tokenScope: CatalogTokenScope,
    cacheScope: CatalogScope,
    listing: CatalogListingRef,
    opened: { boundary: CatalogBoundary } | null,
    signal: AbortSignal | undefined
  ): Promise<PostgresqlCatalogPage> {
    const { connectionId } = request;
    let operationSignal: AbortSignal | undefined;
    try {
      return await withOperation(
        this.#deps.operationsModel,
        { kind: 'sync', title: 'Refresh the PostgreSQL catalog', connectionId },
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
      this.#coverageChanged(request.connectionId);
      // `withOperation` rethrows a stopped operation's own reason; the code says it was stopped.
      if (operationSignal?.aborted) throw new CatalogRefreshCancelledError();
      throw error;
    }
  }

  async #listAndWrite(
    request: PostgresqlCatalogRequest,
    target: PostgresqlTarget,
    tokenScope: CatalogTokenScope,
    cacheScope: CatalogScope,
    listing: CatalogListingRef,
    boundary: CatalogBoundary | null,
    signal: AbortSignal
  ): Promise<PostgresqlCatalogPage> {
    const { parent, pageSize, connectionId } = request;
    const kinds = (
      parent?.kind === 'schema' ? cacheScope.kinds : []
    ) as PostgresqlSchemaObjectKind[];
    const database = parent ? parent.database : target.config.database;
    // A listing a newer one superseded reads nothing.
    if (!this.#deps.cache.isCurrent(cacheScope, listing)) throw new ListingSuperseded();
    let rows: CatalogRow[] | 'denied';
    try {
      rows = await this.#deps.contexts.withMetadataClient(target, database, signal, (client) =>
        this.#read(client, request, kinds, boundary, pageSize + 1)
      );
    } catch (error) {
      // A refused connect is a refused database, never the refused-listing page.
      throw connectRefusal(error) ?? error;
    }
    if (rows === 'denied') {
      // Keeps the own database and writes nothing: the cache cannot tell the others are gone.
      this.#deps.cache.failListing(cacheScope, listing);
      this.#coverageChanged(connectionId);
      const own = this.#cachedRow(
        connectionId,
        { oid: '0', name: database, kind: 'database' },
        null
      );
      return {
        ...this.#page([own], pageSize, tokenScope, listingIdOf(listing), {
          coverage: 'stale',
          listedAt: null
        }),
        listingError:
          'The server refused the list of databases. Only the connection database shows.'
      };
    }
    const listed = rows.map((row) => this.#cachedRow(connectionId, row, parent));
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
        payload: { connectionId, listing: 'postgresql', parentKey: cacheScope.parentKey }
      });
    } else if (!more) {
      // Coverage changed with no row (an empty or refreshed schema): the palette reads again.
      this.#coverageChanged(connectionId);
    }
    const state = this.#deps.cache.stateOf(cacheScope, target.revision);
    return this.#page(listed, pageSize, tokenScope, listingIdOf(listing), state);
  }

  /** A failed listing made its scope stale: the palette reads the coverage again. */
  #coverageChanged(connectionId: string): void {
    this.#deps.broadcast({ type: 'providerCatalog:coverage', payload: { connectionId } });
  }

  /** The page of `rows`; a row past `pageSize` means a next page. */
  #page(
    rows: readonly CachedRow[],
    pageSize: number,
    tokenScope: CatalogTokenScope,
    listing: string,
    state: ScopeState
  ): PostgresqlCatalogPage {
    const more = rows.length > pageSize;
    const kept = more ? rows.slice(0, pageSize) : rows;
    const last = kept.at(-1);
    return {
      providerId: 'postgresql',
      items: kept.map((row) => row.item),
      nextToken:
        more && last
          ? this.#deps.tokens.sign(tokenScope, listing, {
              name: last.item.name,
              kind: last.item.kind,
              oid: last.oid
            })
          : null,
      observedAt: this.#now(),
      complete: !more,
      coverage: state.coverage,
      listedAt: state.listedAt
    };
  }

  async #read(
    client: pg.Client,
    request: PostgresqlCatalogRequest,
    kinds: readonly PostgresqlSchemaObjectKind[],
    boundary: CatalogBoundary | null,
    limit: number
  ): Promise<CatalogRow[] | 'denied'> {
    const { parent } = request;
    if (parent === null) {
      try {
        return await readDatabases(client, boundary, limit);
      } catch (error) {
        // Only the database statement's own refusal, on the first page, gives the fallback.
        if (!boundary && (error as { code?: string }).code === INSUFFICIENT_PRIVILEGE) {
          return 'denied';
        }
        throw error;
      }
    }
    if (parent.kind === 'database') return readSchemas(client, request.showSystem, boundary, limit);
    const access = await schemaAccess(client, parent.schema);
    if (access !== 'usable') throw new CatalogParentError(access, 'schema');
    // Each source in turn on the one client: a client runs one statement at a time.
    const merged: CatalogRow[] = [];
    for (const source of schemaSources(kinds)) {
      merged.push(...(await source.read(client, parent.schema, boundary, limit)));
    }
    return merged.sort(compareRows).slice(0, limit);
  }

  #cachedRow(
    connectionId: string,
    row: CatalogRow,
    parent: PostgresqlCatalogRequest['parent']
  ): CachedRow {
    const locator = locatorOf(row, parent);
    const key = locatorKey(locator);
    const item: PostgresqlCatalogItem = {
      id: providerResourceId(connectionId, key),
      locator,
      kind: locator.kind,
      name: row.name,
      parentKey: parentKey(locator),
      hasChildren: locator.kind === 'database' || locator.kind === 'schema',
      metadata: metadataOf(row)
    };
    return { item, locatorKey: key, oid: row.oid };
  }
}

function locatorOf(row: CatalogRow, parent: PostgresqlCatalogRequest['parent']): PostgresqlLocator {
  const base = { version: 1, providerId: 'postgresql' } as const;
  if (parent === null) return { ...base, kind: 'database', database: row.name };
  if (parent.kind === 'database') {
    return { ...base, kind: 'schema', database: parent.database, schema: row.name };
  }
  const inSchema = { ...base, database: parent.database, schema: parent.schema, name: row.name };
  if (row.kind === 'function' || row.kind === 'procedure') {
    return {
      ...inSchema,
      kind: row.kind,
      inputTypes: inputTypesOf(row.inputTypes)
    };
  }
  return {
    ...inSchema,
    kind: row.kind as Exclude<PostgresqlSchemaObjectKind, 'function' | 'procedure'>
  };
}

/** The input types' JSON text as type names; a shape it does not expect fails the page. */
function inputTypesOf(text: string | undefined): PostgresqlTypeName[] {
  const parsed: unknown = JSON.parse(text ?? '[]');
  if (
    !Array.isArray(parsed) ||
    !parsed.every(
      (pair) =>
        Array.isArray(pair) &&
        pair.length === 2 &&
        typeof pair[0] === 'string' &&
        typeof pair[1] === 'string'
    )
  ) {
    throw new Error('The routine input types have an unexpected shape');
  }
  return (parsed as [string, string][]).map(([schema, name]) => ({ schema, name }));
}

function metadataOf(row: CatalogRow): PostgresqlItemMetadata {
  switch (row.kind) {
    case 'database':
      return { kind: 'database' };
    case 'schema':
      return { kind: 'schema', system: isSystemSchema(row.name) };
    case 'table':
    case 'view':
    case 'materialized-view':
    case 'foreign-table':
      return {
        kind: row.kind,
        estimatedRows: row.estimatedRows == null ? null : Number(row.estimatedRows),
        partitioned: row.native === 'p',
        canSelectTable: row.canSelectTable === 'true'
      };
    case 'function':
    case 'procedure':
      return { kind: row.kind, signature: row.signature ?? '' };
    case 'type':
      return {
        kind: 'type',
        typeKind: row.native === 'e' ? 'enum' : row.native === 'd' ? 'domain' : 'composite'
      };
    default:
      return { kind: 'sequence' };
  }
}

/** A stored row's Browse part, as a relation's describe gives it. */
function isPostgresqlBrowse(value: unknown): value is PostgresqlBrowse {
  if (!value || typeof value !== 'object') return false;
  const browse = value as Record<string, unknown>;
  if (browse['state'] === 'available') {
    return typeof browse['sql'] === 'string' && typeof browse['ordered'] === 'boolean';
  }
  return browse['state'] === 'unavailable' && typeof browse['reason'] === 'string';
}
