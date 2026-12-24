/**
 * The command palette's haystack: every open tab, favorite, connection, database, collection and
 * closed tab, flattened into search rows. A pure function of the query data, so the controller
 * stays about state and the list builds the same way in a test.
 */

import type { SqlPin } from '@renderer/data/queries/catalog/postgresqlCatalog';
import { groupCachedResources } from '@renderer/data/queries/catalog/providerCatalog';
import type {
  SqlCachedDatabase,
  SqlCachedIndex
} from '@renderer/data/queries/catalog/sqlCachedObjects';
import { noConnectionLabel, UNAVAILABLE_FAVORITE_TEXT } from '@renderer/data/writes/favorites';
import type { MongoCachedResource } from '@shared/providers/mongodb/mongoCatalog';
import type { ProfileSummary } from '@shared/providers/mongodb/mongoProfileInput';
import type { WorkspaceShell } from '@shared/types';
import type {
  ConnectionTreeNode,
  FavoriteQueryRow,
  PaletteCandidate,
  PinnedCollectionRow
} from '../commandPalette.types';
import { buildObjectCandidates } from './commandPalette.cached';
import { buildRedisItems } from './commandPalette.redisItems';

export type ClosedTabRow = {
  id: string;
  type: string;
  title: string;
  data: unknown;
  code?: string | null;
  closedAt: Date | null;
};

export type OpenTabRow = {
  id: string;
  type: string;
  title: string;
  data: unknown;
  code?: string | null;
  lastActiveAt?: Date | null;
  createdAt?: Date | null;
};

/** Where an open tab lives, and whether it is the one on screen. */
export type TabPlacement = { panelName: string; isCurrent: boolean };

/**
 * tabId → panel name + whether it is the current tab, from the workspace shell.
 *
 * A panel's `name` is optional (only a renamed split has one), so an unnamed panel is numbered
 * by its position — "Panel 2" is what the tab strip calls it too. In a single-panel workspace
 * the label is dropped entirely: "Panel 1" on every row is noise, not a differentiator.
 */
export function buildTabPlacements(shell: WorkspaceShell | undefined): Map<string, TabPlacement> {
  const placements = new Map<string, TabPlacement>();
  if (!shell) return placements;
  const panelIds = Object.keys(shell.panels);
  const currentTabId = shell.activePanelId
    ? shell.panels[shell.activePanelId]?.activeTabId
    : undefined;
  panelIds.forEach((panelId, index) => {
    const panel = shell.panels[panelId];
    if (!panel) return;
    const panelName = panelIds.length > 1 ? (panel.name ?? `Panel ${index + 1}`) : '';
    for (const tabId of panel.tabIds) {
      placements.set(tabId, { panelName, isCurrent: tabId === currentTabId });
    }
  });
  return placements;
}

export type SearchableInputs = {
  connections: ConnectionTreeNode[];
  /** Every cached database and collection, in the sidebar's order. */
  resources: readonly MongoCachedResource[];
  pinnedCollections: PinnedCollectionRow[];
  favoriteQueries: FavoriteQueryRow[];
  closedTabs: ClosedTabRow[];
  openTabs: OpenTabRow[];
  placements: Map<string, TabPlacement>;
  /**
   * Every engine's profile summaries: `connections` holds MongoDB's records only, so a
   * SQL draft or favorite takes its connection's name and colour from here.
   */
  profiles?: readonly ProfileSummary[];
  /** The shared local index of cached SQL objects and their coverage. */
  sqlIndex?: SqlCachedIndex;
  /** The catalog cache's databases; a Redis profile's give its `db<N>` rows. */
  cachedDatabases?: readonly SqlCachedDatabase[];
  /** The SQL and Redis pins: a SQL pin marks its object or is a row, a Redis key pin a key row. */
  providerPins?: readonly SqlPin[];
};

/**
 * A tab row's target: a query tab's `dbName`, a SQL draft's request database, or a Redis
 * tab's index, shown as `db<N>`.
 */
type TabData = {
  connectionId?: string;
  dbName?: string;
  request?: { database?: unknown };
  providerId?: string;
  database?: unknown;
} | null;

const databaseOf = (data: TabData): string | undefined =>
  data?.providerId === 'redis' && typeof data.database === 'string'
    ? `db${data.database}`
    : (data?.dbName ??
      (typeof data?.request?.database === 'string' ? data.request.database : undefined));

/** The first text that is not empty: a row with no title of its own shows its place. */
const firstText = (...texts: (string | undefined)[]): string => texts.find((t) => !!t) ?? '';

/** Build the full flat list of searchable items (independent of the query). */
export function buildSearchableItems({
  connections,
  resources,
  pinnedCollections,
  favoriteQueries,
  closedTabs,
  openTabs,
  placements,
  profiles = [],
  sqlIndex,
  cachedDatabases = [],
  providerPins = []
}: SearchableInputs): PaletteCandidate[] {
  const items: PaletteCandidate[] = [];
  /** A connection by its ID: the MongoDB record, else any engine's summary. */
  const connectionOf = (id: string | undefined): { name: string; color?: string } | undefined => {
    if (!id) return undefined;
    const record = connections.find((c) => c.id === id);
    if (record) return record;
    const summary = profiles.find((p) => p.id === id);
    return summary
      ? { name: summary.name, ...(summary.color ? { color: summary.color } : {}) }
      : undefined;
  };
  const pinnedSet = new Set(
    pinnedCollections.map((p) => `${p.connectionId}:${p.dbName}:${p.collectionName}`)
  );

  // Open tabs (search by title + code; navigates by switching to the tab)
  openTabs.forEach((tab) => {
    const data = tab.data as TabData;
    const connection = connectionOf(data?.connectionId);
    const placement = placements.get(tab.id);
    const dbName = databaseOf(data);
    const connectionName = connection?.name || '';
    items.push({
      id: `openTab:${tab.id}`,
      kind: 'openTab',
      category: 'openTab',
      connectionId: data?.connectionId || '',
      connectionName,
      connectionColor: connection?.color,
      label: firstText(tab.title, dbName, connectionName),
      dbName,
      tabId: tab.id,
      tabType: tab.type,
      panelName: placement?.panelName || undefined,
      isCurrentTab: placement?.isCurrent ?? false,
      // `lastActiveAt` is NULL for every tab that predates the column, so `createdAt` is the
      // fallback — the same fallback the repository's ORDER BY makes.
      lastActiveAt: (tab.lastActiveAt ?? tab.createdAt)?.toISOString(),
      code: tab.code || undefined
    });
  });

  // Favorite queries
  favoriteQueries.forEach((fav) => {
    const connection = connectionOf(fav.connectionId ?? undefined);
    // A saved query with no connection is listed as "No connection (was Prod)" and opens through
    // the connection picker.
    const lost = fav.type !== 'markdown' && !fav.connectionId;
    const connectionName = lost ? noConnectionLabel(fav) : connection?.name || '';
    // A Redis favorite's database is an index, shown as the tree shows it.
    const dbName = fav.providerId === 'redis' && fav.dbName ? `db${fav.dbName}` : fav.dbName || '';
    items.push({
      id: `favorite:${fav.id}`,
      kind: 'favorite',
      category: 'favoriteQuery',
      connectionId: fav.connectionId || '',
      connectionName,
      connectionColor: connection?.color,
      label: firstText(fav.name, dbName, connectionName),
      dbName,
      lastUsedAt: fav.lastUsedAt || undefined,
      // The whole row rides along so opening it can use the shared `openFavorite`.
      favorite: fav,
      code: fav.type === 'query' ? fav.code : undefined,
      // One this build cannot read is listed, and its preview says why.
      ...(fav.unavailable ? { unavailableReason: UNAVAILABLE_FAVORITE_TEXT } : {})
    });
  });

  // Connections, databases, collections. The cached rows grouped once.
  const grouped = groupCachedResources(resources);
  connections.forEach((conn) => {
    items.push({
      id: `connection:${conn.id}`,
      kind: 'connection',
      category: 'connection',
      connectionId: conn.id,
      connectionName: conn.name,
      connectionColor: conn.color,
      label: conn.name
    });

    const own = grouped.get(conn.id);
    (own?.databases ?? []).forEach((dbName) => {
      const collections = own?.collections.get(dbName) ?? [];
      items.push({
        id: `db:${conn.id}:${dbName}`,
        kind: 'mongoDatabase',
        category: 'database',
        connectionId: conn.id,
        connectionName: conn.name,
        connectionColor: conn.color,
        label: firstText(dbName, conn.name),
        dbName,
        // The palette searches collections out of the cache, so a database that has never
        // been synced has none to find. Saying so on the row is the first time the palette
        // admits the gap instead of silently returning nothing.
        isUnsynced: collections.length === 0
      });

      collections.forEach((coll) => {
        const collKey = `${conn.id}:${dbName}:${coll.name}`;
        items.push({
          id: `collection:${collKey}`,
          kind: 'mongoCollection',
          category: 'collection',
          connectionId: conn.id,
          connectionName: conn.name,
          connectionColor: conn.color,
          label: firstText(coll.name, dbName, conn.name),
          dbName,
          collectionName: coll.name,
          isPinned: pinnedSet.has(collKey)
        });
      });
    });
  });

  // SQL profiles: a connection row reveals the profile's root.
  for (const profile of profiles) {
    if (
      profile.providerId !== 'postgresql' &&
      profile.providerId !== 'clickhouse' &&
      profile.providerId !== 'sqlite'
    ) {
      continue;
    }
    items.push({
      id: `connection:${profile.id}`,
      kind: 'connection',
      category: 'connection',
      connectionId: profile.id,
      connectionName: profile.name,
      connectionColor: profile.color ?? undefined,
      label: profile.name,
      providerId: profile.providerId
    });
  }
  // Their objects, from the shared local index and the pins (`commandPalette.cached.ts`).
  items.push(...buildObjectCandidates({ index: sqlIndex, profiles, pins: providerPins }));

  // Redis profiles, their cached databases and their pinned keys: no scan.
  items.push(...buildRedisItems(profiles, cachedDatabases, providerPins));

  // Recently closed tabs
  closedTabs.forEach((tab) => {
    const data = tab.data as TabData;
    const connection = connectionOf(data?.connectionId);
    const dbName = databaseOf(data);
    const connectionName = connection?.name || '';
    items.push({
      id: `closedTab:${tab.id}`,
      kind: 'closedTab',
      category: 'closedTab',
      connectionId: data?.connectionId || '',
      connectionName,
      connectionColor: connection?.color,
      label: firstText(tab.title, dbName, connectionName),
      dbName,
      tabId: tab.id,
      tabType: tab.type,
      closedAt: tab.closedAt ? new Date(tab.closedAt).toISOString() : undefined,
      code: tab.code || undefined
    });
  });

  return items;
}
