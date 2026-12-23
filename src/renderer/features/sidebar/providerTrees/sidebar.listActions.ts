import type { Ctx, ReadSignal } from '@kontsedal/olas-core';
import { computed, createQuery, signal } from '@kontsedal/olas-core';
import {
  postgresqlStatsQuery,
  sqlProfileViewQuery
} from '@renderer/data/queries/catalog/postgresqlCatalog';
import {
  catalogDescriptionsQuery,
  fetchDescriptions
} from '@renderer/data/queries/catalog/providerCatalog';
import { sqliteTreeDescriptionQuery } from '@renderer/data/queries/catalog/sqliteCatalog';
import {
  type ConnectionStatusMap,
  dbSchemasQuery,
  pinnedCollectionsQuery
} from '@renderer/data/queries/connections/connectionTree';
import type { FavoriteQueries } from '@renderer/data/queries/favoriteQueries';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { refreshSidebarSection } from '@renderer/data/queries/sidebarTree';
import { openFavorite, removeFavorite } from '@renderer/data/writes/favorites';
import type { TreeConnection } from '@renderer/features/sidebar/providerTrees/mongodb/sidebar.catalog';
import type { SidebarInputs } from '@renderer/features/sidebar/sidebar.inputs';
import type { SidebarWrites } from '@renderer/features/sidebar/sidebar.writes';
import { decodeTreeId } from '@renderer/utils/treeIds';
import type { PostgresqlLocator } from '@shared/providers/postgresql/postgresqlLocator';
import type { SqliteLocator } from '@shared/providers/sqlite/sqliteLocator';
import { parseCollectionChildId } from '@shared/tree/treeChildIds';
import { buildPreviewData, type HoveredNode } from '../sidebar.helpers';
import type {
  CollapsedSections,
  CollectionRef,
  ContextMenuTarget,
  MenuPosition
} from '../sidebar.types';
import { clickhousePreviewData } from './clickhouse/sidebar.clickhousePreview';
import type { ClickhouseTree } from './clickhouse/sidebar.clickhouseTree';
import { postgresqlPreviewData } from './postgresql/sidebar.postgresqlPreview';
import type { PostgresqlTree } from './postgresql/sidebar.postgresqlTree';
import { redisPreviewData } from './redis/sidebar.redisPreview';
import type { RedisTree } from './redis/sidebar.redisTree';
import { sqlitePreviewData } from './sqlite/sidebar.sqlitePreview';
import type { SqliteTree } from './sqlite/sidebar.sqliteTree';

// The flat lists below the tree (hover previews, section headers, Favorites, Pinned) and Add
// connection, addressed by name rather than tree id.
const HOVER_DELAY_MS = 600;

/** The PostgreSQL rows whose card reads stats: a database and the relations. */
const STATS_KINDS: ReadonlySet<string> = new Set([
  'database',
  'table',
  'view',
  'materialized-view',
  'foreign-table'
]);
const TABLE_PLACEHOLDER: SqliteLocator = {
  version: 1,
  providerId: 'sqlite',
  kind: 'table',
  name: ''
};
const DATABASE_PLACEHOLDER: PostgresqlLocator = {
  version: 1,
  providerId: 'postgresql',
  kind: 'database',
  database: ''
};

/** A listing the server answered for this profile's server: its rows say what is there. */
const isListedHere = (state: string): boolean => state === 'complete' || state === 'stale';

export interface SidebarListActionsCollaborators {
  connections: ReadSignal<TreeConnection[]>;
  connectionStatuses: ReadSignal<ConnectionStatusMap>;
  collapsedSections: ReadSignal<CollapsedSections>;
  updateCollapsedSectionsWrite: (vars: { sections: CollapsedSections }) => void;
  addTabPending: { set: (value: boolean) => void };
  openQueryTab: SidebarInputs['openQueryTab'];
  getDefaultCode: (collectionName: string) => string;
  openMenu: (target: ContextMenuTarget, position: MenuPosition) => void;
  unpinCollectionMutation: Pick<SidebarWrites['unpinCollectionMutation'], 'run'>;
  openAddConnectionModalCommand: ReadSignal<(() => void) | null>;
  /** The PostgreSQL rows' hover cards. */
  postgresql?: Pick<PostgresqlTree, 'previewRowOf'>;
  /** The ClickHouse rows' hover cards. */
  clickhouse?: Pick<ClickhouseTree, 'previewRowOf'>;
  /** The SQLite rows' hover cards. */
  sqlite?: Pick<SqliteTree, 'previewRowOf'>;
  /** The Redis rows' hover cards. */
  redis?: Pick<RedisTree, 'previewRowOf'>;
}

export function createSidebarListActions(ctx: Ctx, deps: SidebarListActionsCollaborators) {
  const {
    connections,
    connectionStatuses,
    collapsedSections,
    updateCollapsedSectionsWrite,
    addTabPending,
    openQueryTab,
    getDefaultCode,
    openMenu,
    unpinCollectionMutation,
    openAddConnectionModalCommand,
    postgresql,
    clickhouse,
    sqlite,
    redis
  } = deps;

  const hoveredNode = signal<HoveredNode>(null);

  /** The rect is a thunk, measured when the card shows, since a row can move meanwhile. */
  let hoverTimer: ReturnType<typeof setTimeout> | undefined;
  ctx.onDispose(() => {
    if (hoverTimer !== undefined) clearTimeout(hoverTimer);
  });

  function clearHover(): void {
    if (hoverTimer !== undefined) {
      clearTimeout(hoverTimer);
      hoverTimer = undefined;
    }
    hoveredNode.set(null);
  }

  function startHover(itemId: string, getRect: () => DOMRect): void {
    if (hoveredNode.peek()?.itemId === itemId) return;
    if (hoverTimer !== undefined) clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => {
      hoverTimer = undefined;
      hoveredNode.set({ itemId, rect: getRect() });
    }, HOVER_DELAY_MS);
  }

  /** A hovered connection's databases and a schema row's stored fields. */
  const hoveredConnectionId = computed<string | undefined>(() => {
    const itemId = hoveredNode.value?.itemId;
    if (!itemId?.startsWith('connection:')) return undefined;
    const id = decodeTreeId(itemId, 'connection')[0];
    // A PostgreSQL root has no MongoDB catalog to read.
    return connections.value.some((connection) => connection.id === id) ? id : undefined;
  });
  const connectionDetailsSub = createQuery(ctx, catalogDescriptionsQuery, {
    key: (): [string, null] => [hoveredConnectionId.value ?? '', null],
    enabled: () => hoveredConnectionId.value !== undefined
  });
  const hoveredSchemaDatabase = computed<[string, string] | undefined>(() => {
    const child = parseCollectionChildId(hoveredNode.value?.itemId ?? '');
    if (child?.kind !== 'schema') return undefined;
    const [connectionId, dbName] = decodeTreeId(child.collectionId, 'collection');
    return connectionId && dbName !== undefined ? [connectionId, dbName] : undefined;
  });
  const dbSchemasSub = createQuery(ctx, dbSchemasQuery, {
    key: (): [string, string] => hoveredSchemaDatabase.value ?? ['', ''],
    enabled: () => hoveredSchemaDatabase.value !== undefined
  });

  /** Tree item, profile view and one stats read. */
  const hoveredPostgresql = computed(() => {
    const itemId = hoveredNode.value?.itemId;
    return itemId && postgresql ? postgresql.previewRowOf(itemId) : undefined;
  });
  const statsTarget = computed<[string, PostgresqlLocator] | undefined>(() => {
    const row = hoveredPostgresql.value;
    const locator = row?.item?.locator;
    if (!row || !locator || !STATS_KINDS.has(locator.kind)) return undefined;
    return [row.connectionId, locator];
  });
  const statsSub = createQuery(ctx, postgresqlStatsQuery, {
    key: () => statsTarget.value ?? ['', DATABASE_PLACEHOLDER],
    enabled: () => statsTarget.value !== undefined
  });
  /** A hovered ClickHouse row: the tree's item, and the profile's view for the root. */
  const hoveredClickhouse = computed(() => {
    const itemId = hoveredNode.value?.itemId;
    if (!itemId || !clickhouse || hoveredPostgresql.value) return undefined;
    return clickhouse.previewRowOf(itemId);
  });
  /** Tree item, profile view, and the shared table description. */
  const hoveredSqlite = computed(() => {
    const itemId = hoveredNode.value?.itemId;
    if (!itemId || !sqlite || hoveredPostgresql.value || hoveredClickhouse.value) return undefined;
    return sqlite.previewRowOf(itemId);
  });
  /** A hovered Redis row: the tree's item and listing, and the profile's view for the root. */
  const hoveredRedis = computed(() => {
    const itemId = hoveredNode.value?.itemId;
    if (!itemId || !redis) return undefined;
    if (hoveredPostgresql.value || hoveredClickhouse.value || hoveredSqlite.value) return undefined;
    return redis.previewRowOf(itemId);
  });
  const describedTable = computed<[string, number, SqliteLocator] | undefined>(() => {
    const row = hoveredSqlite.value;
    const locator = row?.item?.locator;
    if (!row || locator?.kind !== 'table') return undefined;
    return [row.connectionId, row.configRevision, locator];
  });
  const describeSub = createQuery(ctx, sqliteTreeDescriptionQuery, {
    key: () => describedTable.value ?? ['', 0, TABLE_PLACEHOLDER],
    enabled: () => describedTable.value !== undefined
  });
  const hoveredRoot = computed(() => {
    const row =
      hoveredPostgresql.value ??
      hoveredClickhouse.value ??
      hoveredSqlite.value ??
      hoveredRedis.value;
    return row && !row.item ? row.connectionId : undefined;
  });
  const profileViewSub = createQuery(ctx, sqlProfileViewQuery, {
    key: () => [hoveredRoot.value ?? ''],
    enabled: () => hoveredRoot.value !== undefined
  });

  const hoveredPreviewData = computed(() => {
    const row = hoveredPostgresql.value;
    if (row) {
      return postgresqlPreviewData(row, {
        view: hoveredRoot.value ? (profileViewSub.data.value as never) : undefined,
        stats: statsTarget.value ? statsSub.data.value : undefined,
        ...(row.item ? {} : { online: connectionStatuses.value[row.connectionId] === 'online' })
      });
    }
    const clickhouseRow = hoveredClickhouse.value;
    if (clickhouseRow) {
      return clickhousePreviewData(clickhouseRow, {
        view: hoveredRoot.value ? (profileViewSub.data.value as never) : undefined,
        ...(clickhouseRow.item
          ? {}
          : { online: connectionStatuses.value[clickhouseRow.connectionId] === 'online' })
      });
    }
    const sqliteRow = hoveredSqlite.value;
    if (sqliteRow) {
      return sqlitePreviewData(sqliteRow, {
        view: hoveredRoot.value ? (profileViewSub.data.value as never) : undefined,
        description: describedTable.value ? describeSub.data.value : undefined,
        ...(sqliteRow.item
          ? {}
          : { online: connectionStatuses.value[sqliteRow.connectionId] === 'online' })
      });
    }
    const redisRow = hoveredRedis.value;
    if (redisRow) {
      return redisPreviewData(redisRow, {
        view: hoveredRoot.value ? (profileViewSub.data.value as never) : undefined,
        ...(redisRow.item
          ? {}
          : { online: connectionStatuses.value[redisRow.connectionId] === 'online' })
      });
    }
    return buildPreviewData(hoveredNode.value, connections.value, connectionStatuses.value, {
      connectionDetails: hoveredConnectionId.value ? connectionDetailsSub.data.value : undefined,
      dbSchemas: hoveredSchemaDatabase.value ? dbSchemasSub.data.value : undefined
    });
  });

  function toggleSection(section: keyof CollapsedSections): void {
    const current = collapsedSections.peek();
    updateCollapsedSectionsWrite({ sections: { ...current, [section]: !current[section] } });
  }

  /** Through `openFavorite`; the pending flag brackets the whole open. */
  async function onOpenQuery(favorite: Parameters<typeof openFavorite>[1]): Promise<void> {
    await openFavorite(ctx.deps.trpc, favorite, {
      onPending: (pending: boolean) => addTabPending.set(pending)
    });
  }

  /** The modal owns the write. */
  function onEditFavorite(
    favorite: Pick<FavoriteQueries[number], 'id' | 'name' | 'description' | 'connectionId'>
  ): void {
    const connection = favorite.connectionId
      ? connections.value.find((c) => c.id === favorite.connectionId)
      : undefined;
    ctx.deps.modals.openRegistry('edit-favorite', {
      favoriteQueryId: favorite.id,
      currentName: favorite.name,
      currentDescription: favorite.description,
      connectionName: connection?.name ?? '',
      connectionColor: connection?.color
    });
  }

  /** `removeFavorite` awaits both caches, so the toast follows them. */
  async function onRemoveFavorite(id: string): Promise<void> {
    await removeFavorite(ctx.deps.trpc, { id });
    ctx.deps.toast.success('Removed from favorites');
  }

  /** A favorite row's menu: the target names the favorite by its ID. */
  function onFavoriteContextMenu(
    favorite: Pick<FavoriteQueries[number], 'id' | 'type' | 'name'>,
    position: MenuPosition
  ): void {
    openMenu(
      {
        type: 'favorite',
        favoriteId: favorite.id,
        favoriteType: favorite.type === 'markdown' ? 'markdown' : 'query',
        name: favorite.name
      },
      position
    );
  }

  /** Both open paths share one `getDefaultCode`. */
  async function onOpenPinnedCollection(
    connectionId: string,
    dbName: string,
    collectionName: string,
    title: string
  ): Promise<void> {
    await openQueryTab({
      connectionId,
      dbName,
      code: getDefaultCode(collectionName),
      title,
      allowAutorun: true
    });
  }

  /** Awaited so the toast follows the re-read. */
  async function onUnpin(
    connectionId: string,
    dbName: string,
    collectionName: string
  ): Promise<void> {
    await unpinCollectionMutation.run({ connectionId, dbName, collectionName });
    await bindFor(ctx.deps.trpc, pinnedCollectionsQuery).invalidate();
    await refreshSidebarSection(ctx.deps.trpc, 'pinned');
    ctx.deps.toast.success(`Unpinned "${collectionName}"`);
  }

  /**
   * A pinned row's menu reads the collection's cached details first; a failed read opens it bare.
   */
  let pinnedMenuCall = 0;
  async function onPinnedContextMenu(pinned: CollectionRef, position: MenuPosition): Promise<void> {
    // Only the newest right-click opens.
    const call = ++pinnedMenuCall;
    const page = await fetchDescriptions(ctx.deps.trpc, pinned.connectionId, pinned.dbName).catch(
      () => undefined
    );
    if (call !== pinnedMenuCall) return;
    const described = page?.items.find(
      (d) => d.kind === 'collection' && d.locator.collection === pinned.collectionName
    );
    const collection =
      described?.kind === 'collection'
        ? { schema: described.schema, sizeStats: described.stats }
        : undefined;
    const target: ContextMenuTarget = {
      type: 'collection',
      connectionId: pinned.connectionId,
      dbName: pinned.dbName,
      collectionName: pinned.collectionName,
      pinned: true,
      // Listed without it: gone, so only Copy Name and Unpin.
      ...(page && isListedHere(page.listing.state) && !described
        ? { unavailable: true as const }
        : {}),
      schema: collection?.schema
        ? { sampleSize: collection.schema.sampleSize, analyzedAt: collection.schema.analyzedAt }
        : undefined,
      sizeStats: collection?.sizeStats
        ? {
            dataSize: collection.sizeStats.dataSize,
            storageSize: collection.sizeStats.storageSize,
            documentCount: collection.sizeStats.documentCount,
            avgDocumentSize: collection.sizeStats.avgDocumentSize,
            totalIndexSize: collection.sizeStats.totalIndexSize,
            calculatedAt: collection.sizeStats.calculatedAt
          }
        : undefined
    };
    openMenu(target, position);
  }

  function onAddConnection(): void {
    openAddConnectionModalCommand.value?.();
  }
  return {
    hoveredNode,
    hoveredPreviewData,
    startHover,
    clearHover,
    toggleSection,
    onOpenQuery,
    onEditFavorite,
    onRemoveFavorite,
    onFavoriteContextMenu,
    onOpenPinnedCollection,
    onUnpin,
    onPinnedContextMenu,
    onAddConnection
  };
}
