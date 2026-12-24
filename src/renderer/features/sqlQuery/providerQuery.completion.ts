/**
 * The completion source of a SQL draft. It reads what the draft's context gives, and nothing per
 * keystroke:
 *
 * - PostgreSQL: the schema names of the draft's database, from the listing the target select
 *   already reads; the relation names of the draft's schema, from the sidecar's cached listing,
 *   which never reaches the server; with `Default search path`, those of `public` when the
 *   database lists it;
 * - ClickHouse: the database names the target select reads, and the tables, views and
 *   dictionaries of the draft's database, from the same cached listing;
 * - SQLite: the tables and views of the file, from its one cached listing;
 * - the readable columns of the draft's Browse relation, described once per context;
 * - the columns of every relation the text names, which the editor and the completion ask the
 *   loader for; it reads the server after a pause in the typing
 *   (`providerQuery.completionColumns.ts`).
 *
 * The source goes to the editor's store when one of them changes; the editor ranks and cuts it.
 */

import { type Ctx, computed, createQuery, type ReadSignal } from '@kontsedal/olas-core';
import {
  type ClickhouseListingRequest,
  type ClickhouseObjectLocator,
  clickhouseDescriptionQuery,
  clickhouseListingQuery
} from '@renderer/data/queries/catalog/clickhouseCatalog';
import {
  type PostgresqlListing,
  type PostgresqlListingRequest,
  postgresqlDescriptionQuery,
  postgresqlListingQuery
} from '@renderer/data/queries/catalog/postgresqlCatalog';
import {
  type SqliteListingRequest,
  sqliteDescriptionQuery,
  sqliteListingQuery
} from '@renderer/data/queries/catalog/sqliteCatalog';
import { sqlMapLinksQuery } from '@renderer/data/queries/databaseMap';
import {
  CLICKHOUSE_KEYWORD_ENTRIES,
  clickhouseIdentifier,
  KEYWORD_ENTRIES,
  nameEntries,
  type SqlCompletionSource,
  sqlIdentifier
} from '@renderer/editor/sql/sqlCompletion';
import { sqlClientAdapterOf } from '@renderer/workspace/providers/sql/sqlClientAdapters';
import { CLICKHOUSE_OBJECT_KINDS } from '@shared/providers/clickhouse/clickhouseLocator';
import {
  clickhouseDatabaseLocator,
  clickhouseLocatorKey
} from '@shared/providers/clickhouse/clickhouseNavigation';
import { postgresqlLocatorKey } from '@shared/providers/postgresql/postgresqlNavigation';
import type {
  PostgresqlRelationLocator,
  ProviderQueryTab,
  SqliteBrowseLocator
} from '@shared/providers/providerTab';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import { createColumnLoader } from './providerQuery.completionColumns';

/** The relation kinds a statement reads from, sorted as the listing route needs them. */
const RELATION_KINDS = ['foreign-table', 'materialized-view', 'table', 'view'] as const;

/** The schema PostgreSQL's default `search_path` reads after the user's own. */
const DEFAULT_SCHEMA = 'public';

export interface CompletionInputs {
  tabId: string;
  record: ReadSignal<ProviderQueryTab | undefined>;
  request: ReadSignal<SqlRequest | null>;
  /** The profile's revision, when the profile list holds the draft's profile. */
  revision: ReadSignal<number | undefined>;
  /** The schema listing of the draft's database, and its names (PostgreSQL). */
  schemaListing: ReadSignal<PostgresqlListing | undefined>;
  schemas: ReadSignal<readonly string[]>;
  /** The profile's database names, which a ClickHouse statement names before a table. */
  databases: ReadSignal<readonly string[]>;
}

/** Wire the source of `inputs.tabId`'s editor to the context; it lives as long as `ctx`. */
export function wireCompletion(ctx: Ctx, inputs: CompletionInputs): void {
  const { tabId } = inputs;
  const catalog = computed(() => sqlClientAdapterOf(inputs.record.value?.providerId)?.catalog);
  // The target alone: an edit of the text changes neither, so a keystroke rebuilds nothing.
  const database = computed(() => inputs.request.value?.database);
  const chosenSchema = computed(() => inputs.request.value?.schema);

  /** The schema whose relations the list offers, or null when there is none to list. */
  const relationSchema = (): string | null => {
    if (database.value === undefined) return null;
    const schema = chosenSchema.value;
    if (schema !== null && schema !== undefined) return schema;
    return inputs.schemas.value.includes(DEFAULT_SCHEMA) ? DEFAULT_SCHEMA : null;
  };

  /** The listing's profile part, or null while the draft or its revision is not known. */
  const listingBase = () => {
    const tab = inputs.record.value;
    const revision = inputs.revision.value;
    if (!tab || database.value === undefined || revision === undefined) return null;
    return { connectionId: tab.connectionId, revision, showSystem: false };
  };

  const postgresqlRequest = (): PostgresqlListingRequest | null => {
    const base = listingBase();
    const schema = relationSchema();
    if (base === null || schema === null || catalog.value !== 'postgresql') return null;
    const parent = {
      version: 1,
      providerId: 'postgresql',
      kind: 'schema',
      database: database.value!,
      schema
    } as const;
    return {
      ...base,
      parent,
      parentKey: postgresqlLocatorKey(parent),
      kinds: [...RELATION_KINDS]
    };
  };
  const clickhouseRequest = (): ClickhouseListingRequest | null => {
    const base = listingBase();
    if (base === null || catalog.value !== 'clickhouse') return null;
    const parent = clickhouseDatabaseLocator(database.value!);
    return {
      ...base,
      parent,
      parentKey: clickhouseLocatorKey(parent),
      kinds: [...CLICKHOUSE_OBJECT_KINDS]
    };
  };
  const sqliteRequest = (): SqliteListingRequest | null => {
    const base = listingBase();
    if (base === null || catalog.value !== 'sqlite') return null;
    return { ...base, parent: null, parentKey: 'root', kinds: undefined };
  };
  // The loader reads the context when the editor asks it, not in an effect.
  // SQLite's columns of a named table come later: the loader serves PostgreSQL and ClickHouse.
  const loader = createColumnLoader(ctx.deps.trpc, () => {
    const base = listingBase();
    const kind = catalog.value;
    if (base === null || (kind !== 'postgresql' && kind !== 'clickhouse')) return null;
    return {
      catalog: kind,
      connectionId: base.connectionId,
      revision: base.revision,
      database: database.value!,
      defaultSchema: kind === 'postgresql' ? relationSchema() : null
    };
  });
  // A write on the draft's connection can change any table (DDL); a catalog change can add one.
  const ownConnection = (connectionId: string) =>
    connectionId === inputs.record.value?.connectionId;
  ctx.on(ctx.deps.events.providerDataChanged, (change) => {
    if (ownConnection(change.connectionId)) loader.clear('all');
  });
  ctx.on(ctx.deps.events.sqlCatalogChanged, (change) => {
    if (ownConnection(change.connectionId)) loader.clear('listings');
  });
  ctx.onDispose(() => loader.dispose());
  // The saved Database Map's lines, for JOIN completion; never a catalog read.
  const mapLinks = createQuery(ctx, sqlMapLinksQuery, {
    key: () => [inputs.record.value?.connectionId ?? '', database.value ?? ''] as [string, string],
    enabled: () =>
      inputs.record.value !== undefined &&
      database.value !== undefined &&
      catalog.value !== undefined
  });
  ctx.effect(() => loader.setMapLinks(mapLinks.data.value?.relationships ?? []));
  const postgresqlRelations = createQuery(ctx, postgresqlListingQuery, {
    key: () => [postgresqlRequest(), 1] as [PostgresqlListingRequest, number],
    enabled: () => postgresqlRequest() !== null
  });
  const clickhouseRelations = createQuery(ctx, clickhouseListingQuery, {
    key: () => [clickhouseRequest(), 1] as [ClickhouseListingRequest, number],
    enabled: () => clickhouseRequest() !== null
  });
  const sqliteRelations = createQuery(ctx, sqliteListingQuery, {
    key: () => [sqliteRequest(), 1] as [SqliteListingRequest, number],
    enabled: () => sqliteRequest() !== null
  });

  /** The Browse relation, when it is in the draft's database. */
  const browsed = () => {
    const origin = inputs.record.value?.originResource;
    if (origin === undefined || origin.providerId !== catalog.value) return null;
    // A SQLite source names no database: the file has one.
    if (origin.providerId === 'sqlite') return origin;
    return origin.database === database.value ? origin : null;
  };
  const describedKey = <L>(locator: L) =>
    [inputs.record.value?.connectionId ?? '', inputs.revision.value ?? 0, locator] as [
      string,
      number,
      L
    ];
  const postgresqlDescription = createQuery(ctx, postgresqlDescriptionQuery, {
    key: () => describedKey(browsed() as PostgresqlRelationLocator),
    enabled: () => browsed()?.providerId === 'postgresql' && inputs.revision.value !== undefined
  });
  const clickhouseDescription = createQuery(ctx, clickhouseDescriptionQuery, {
    key: () => describedKey(browsed() as ClickhouseObjectLocator),
    enabled: () => browsed()?.providerId === 'clickhouse' && inputs.revision.value !== undefined
  });
  const sqliteDescription = createQuery(ctx, sqliteDescriptionQuery, {
    key: () => describedKey(browsed() as SqliteBrowseLocator),
    enabled: () => browsed()?.providerId === 'sqlite' && inputs.revision.value !== undefined
  });

  /** The Browse relation's columns, with their types; PostgreSQL's readable ones only. */
  const columns = (): { name: string; detail: string }[] => {
    const origin = browsed();
    if (origin?.providerId === 'clickhouse') {
      return (clickhouseDescription.data.value?.columns ?? []).map((column) => ({
        name: column.name,
        detail: column.type
      }));
    }
    if (origin?.providerId === 'sqlite') {
      return (sqliteDescription.data.value?.columns ?? [])
        .filter((column) => column.storage !== 'hidden')
        .map((column) => ({ name: column.name, detail: column.type }));
    }
    const described = origin ? postgresqlDescription.data.value : undefined;
    return described && 'columns' in described
      ? described.columns
          .filter((column) => column.privileges.select)
          .map((column) => ({ name: column.name, detail: column.type }))
      : [];
  };

  ctx.effect(() => {
    const clickhouse = catalog.value === 'clickhouse';
    const sqlite = catalog.value === 'sqlite';
    const request = clickhouse
      ? clickhouseRequest()
      : sqlite
        ? sqliteRequest()
        : postgresqlRequest();
    // A listing keeps the last answer while a new one loads: only the request's rows count.
    const listing = clickhouse
      ? clickhouseRelations.data.value
      : sqlite
        ? sqliteRelations.data.value
        : postgresqlRelations.data.value;
    const relationRows = (listing?.items ?? []).filter(
      (item) =>
        request !== null &&
        item.parentKey === request.parentKey &&
        // SQLite's listing holds its indexes and triggers too: a statement reads tables and views.
        (!sqlite || item.kind === 'table' || item.kind === 'view')
    );
    // ClickHouse names a table `database.table`; its databases take the place of schemas. A
    // SQLite file has no level above its tables.
    const containers = clickhouse
      ? inputs.databases.value.map((name) => ({ name, detail: 'database' }))
      : sqlite
        ? []
        : inputs.schemas.value.map((name) => ({ name, detail: 'schema' }));
    // ClickHouse's words and backtick quoting.
    const identifier = clickhouse ? clickhouseIdentifier : sqlIdentifier;
    const source: SqlCompletionSource = {
      entries: [
        ...nameEntries('column', columns(), identifier),
        ...nameEntries(
          'relation',
          relationRows.map((item) => ({ name: item.name, detail: item.kind })),
          identifier
        ),
        ...nameEntries('schema', containers, identifier),
        ...(clickhouse ? CLICKHOUSE_KEYWORD_ENTRIES : KEYWORD_ENTRIES)
      ],
      incomplete:
        (listing?.hasMore ?? false) ||
        (!clickhouse && !sqlite && (inputs.schemaListing.value?.hasMore ?? false)),
      columnsOf: loader.columnsOf,
      writeColumnsOf: loader.writeColumnsOf,
      relationsIn: loader.relationsIn,
      load: loader.load,
      linksOf: loader.linksOf,
      resolve: loader.resolve,
      commentOf: loader.commentOf,
      ...(clickhouse ? { quote: '`' as const } : {})
    };
    ctx.deps.editorBuffer.setSqlCompletion(tabId, source);
  });
}
