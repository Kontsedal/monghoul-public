/**
 * The Sidebar, the feature with the widest spread of mechanisms:
 *
 *  - **S** for nearly everything. The tree the sidebar projects IS the sidecar's synced rows,
 *    so a branch about a write-protected database, a collection's validation badge or an index
 *    child row is reached by making the sidecar hold that row: `editConnection`,
 *    `updateCollectionValidation`, an indexes refresh, `analyzeSchema`, `calculateCollectionStats`.
 *    The sixteen `connectionTree` writes behind the context menu run for real against
 *    `mongodb-plain`.
 *  - **C** for `confirm` (six destructive actions ask first) and `kv` (the search term).
 *  - **P** for the three opens that go through `deps.modals.openRegistry`: `create-index` and
 *    `snippets` from the menu.
 *  - **E** for the failure halves: an action aimed at a connection id the sidecar does not have
 *    is a real rejection.
 *  - **F** for a pin that fails, which has no real condition.
 *
 * **This file plays the bridge, deliberately and in one place** (`playBridge`): the sidebar's
 * eight pushed commands are how a menu action reaches a modal, and a headless member has none
 * of them. Every recorder is the bridge's own shape (`sidebar.bridge.tsx`), and one of them
 * (`openSchemaModalCommand`) is left to record rather than open, because what the branch
 * decides is *which request it builds*, not what React does with it.
 *
 * Needs `mongodb-plain` (docker/docker-compose.test.yml, 27025) and `bun run test:client:integration`
 *.
 */

import { type CtrlApi, effect } from '@kontsedal/olas-core';
import { catalogDescriptionsQuery } from '@renderer/data/queries/catalog/providerCatalog';
import { favoriteQueriesQuery } from '@renderer/data/queries/favoriteQueries';
import { bindFor } from '@renderer/data/queries/rootQueries';
import {
  getAutoSchemaAnalysisQuery,
  getAutoUpdateEnabledQuery,
  getSchemaSampleSizeQuery,
  getTelemetryEnabledQuery,
  getTipsEnabledQuery
} from '@renderer/data/queries/uiState';
import type { deleteConnectionModalController } from '@renderer/features/modals/system/deleteConnectionModal/deleteConnectionModal.controller';
import {
  DimLabel,
  HiddenLabel,
  ShowAgainButton
} from '@renderer/features/sidebar/rows/hiddenRowParts';
import { RefreshButton } from '@renderer/features/sidebar/rows/sidebar.treeRows';
import { toTreeNodes } from '@renderer/features/sidebar/rows/sidebarTreeNodes';
import type { MenuModalRequest, SidebarApi } from '@renderer/features/sidebar/sidebar.controller';
import type { CollectionRef } from '@renderer/features/sidebar/sidebar.types';
import { hiddenRowId } from '@renderer/features/sidebar/utils/hiddenRowIds';
import { decodeTreeId, encodeTreeId } from '@renderer/utils/treeIds';
import type { ActionMenuRow as MenuItem } from '@renderer/workspace/providers/actionMenu';
import { arrangeConnection, type ConnectedCollection } from '@tests/clientIntegration/arrange';
import {
  refreshCollections,
  refreshDatabases,
  refreshIndexes
} from '@tests/clientIntegration/catalogReads';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor,
  waitForServer
} from '@tests/clientIntegration/harness';
import {
  installModalCatalog,
  openModal,
  resetModalCatalog
} from '@tests/clientIntegration/modalCatalog';
import { MONGO_URI, type SeededCollection, seedDatabase } from '@tests/clientIntegration/mongo';
import {
  addConnection,
  editConnection as editProfile,
  profileRecords
} from '@tests/clientIntegration/profileRoutes';
import { serverErrorResponse } from '@tests/clientIntegration/testTrpcClient';
import { type Db, MongoClient } from 'mongodb';
import { Fragment } from 'react';
import { MdLinkOff } from 'react-icons/md';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * The empty-state panel's five preference reads, keyed by the tRPC path each one takes — so a
 * case can fail them by name (the `?? default` arm) or ask for them again after arranging the
 * rows (the `server` arm). None of the five writes broadcasts, which is why the refresh is
 * explicit (trap 1). Each refresh binds to the harness it is given: a case that opens a second
 * root would otherwise make the query's own helper ambiguous under olas 1.x.
 */
const uiStateQueries: Record<string, (on: IntegrationHarness) => Promise<void>> = {
  'uiState.getTelemetryEnabled': async (on) => {
    await bindFor(on.trpc, getTelemetryEnabledQuery).invalidate();
  },
  'uiState.getTipsEnabled': async (on) => {
    await bindFor(on.trpc, getTipsEnabledQuery).invalidate();
  },
  'uiState.getAutoUpdateEnabled': async (on) => {
    await bindFor(on.trpc, getAutoUpdateEnabledQuery).invalidate();
  },
  'uiState.getAutoSchemaAnalysis': async (on) => {
    await bindFor(on.trpc, getAutoSchemaAnalysisQuery).invalidate();
  },
  'uiState.getSchemaSampleSize': async (on) => {
    await bindFor(on.trpc, getSchemaSampleSizeQuery).invalidate();
  }
};

/**
 * One database with a collection for every shape the tree has to draw, plus four scratch
 * collections the destructive cases consume. Empty collections are free — what matters is that
 * the names differ enough for the search cases to have something to prune.
 */
const PRIMARY = {
  orders: [
    { _id: 'o1', total: 10, region: 'eu' },
    { _id: 'o2', total: 20, region: 'us' }
  ],
  invoices: [{ _id: 'i1', paid: true }],
  archive: [],
  audit: [],
  metrics: [],
  sessions: [],
  scratchClear: [{ _id: 'c1' }, { _id: 'c2' }],
  scratchSingle: [{ _id: 's1' }],
  scratchDrop: [],
  scratchIndex: [],
  scratchRules: []
} satisfies Record<string, Record<string, unknown>[]>;

/** A second database on the SAME connection — the db-filter and navigation branches need two. */
const ALT = { ledger: [{ _id: 'l1' }] } satisfies Record<string, Record<string, unknown>[]>;

let primary: SeededCollection;
let alt: SeededCollection;
let harness: IntegrationHarness;
let sidebar: SidebarApi;
let bridge: BridgeRecorder;
let target: ConnectedCollection;
let connectionId: string;
let dbName: string;
let altDbName: string;
/** A second connection row, created by the expansion sweep and reused by drag & drop. */
let lazyId = '';
/** The `sidebarTree` folder created by the folder sweep, reused by the reorder cases. */
let folderId = '';

// The bridge's pushed commands, as recorders.

interface BridgeRecorder {
  menuModals: MenuModalRequest[];
  schemaModals: CollectionRef[];
  collectionCopies: {
    connectionId: string;
    dbName: string;
    collectionName: string;
    targetConnectionId: string;
    targetDbName: string;
  }[];
  databaseCopies: { connectionId: string; dbName: string; targetConnectionId: string }[];
  addConnectionOpens: number;
  reset(): void;
}

/**
 * What `sidebar.bridge.tsx` sets in its `useEffect`s, recorded instead of rendered. (The
 * workspace refetch is gone from the bridge: the favourite-open path fetches `workspace.get`
 * off the client itself now, through the shared `openFavorite`.)
 */
function playBridge(api: SidebarApi): BridgeRecorder {
  const recorder: BridgeRecorder = {
    menuModals: [],
    schemaModals: [],
    collectionCopies: [],
    databaseCopies: [],
    addConnectionOpens: 0,
    reset() {
      recorder.menuModals.length = 0;
      recorder.schemaModals.length = 0;
      recorder.collectionCopies.length = 0;
      recorder.databaseCopies.length = 0;
      recorder.addConnectionOpens = 0;
    }
  };
  api.openMenuModalCommand.set((request) => {
    recorder.menuModals.push(request);
  });
  api.openSchemaModalCommand.set((ref) => {
    recorder.schemaModals.push(ref);
  });
  api.openCollectionCopyCommand.set((args) => {
    recorder.collectionCopies.push(args);
  });
  api.openDatabaseCopyCommand.set((args) => {
    recorder.databaseCopies.push(args);
  });
  api.openAddConnectionModalCommand.set(() => {
    recorder.addConnectionOpens += 1;
  });
  return recorder;
}

/**
 * The tree rows as the view receives them; `label` / `icon` / `suffix` are React nodes. The
 * controller builds the rows as data, and `toTreeNodes` draws them as the bridge does.
 */
interface ProjectedNode {
  id: string;
  label?: unknown;
  title?: string;
  icon?: unknown;
  suffix?: unknown;
  expandable?: boolean;
  children?: ProjectedNode[];
}

interface RenderedElement {
  type: unknown;
  props: Record<string, any>;
}

function isElement(value: unknown): value is RenderedElement {
  return typeof value === 'object' && value !== null && 'type' in value && 'props' in value;
}

/**
 * Which shape a row's icon has. `withShieldOverlay` is a `div`, and `renderLoadingIcon` is a
 * `span`. A connection with no client in the sidecar's pool gets the broken link, or, with its
 * engine named, the engine's logo with no open dot (`renderIcon`).
 *
 * A row with a refresh button never spins its icon: the button spins instead (`isBusy`). So
 * `loading` here means a row lost its icon to the spinner, which no row in this tree should do.
 */
function iconKind(icon: unknown): 'shield' | 'loading' | 'unlinked' | 'plain' | 'none' {
  if (!isElement(icon)) return 'none';
  if (icon.type === 'div') return 'shield';
  if (icon.type === 'span') return 'loading';
  if (icon.type === MdLinkOff) return 'unlinked';
  // A connection's engine logo says its state by its `connected` prop: the dot (2026-11-06).
  const props = icon.props as { engine?: unknown; connected?: unknown };
  if (props.engine !== undefined && props.connected === false) return 'unlinked';
  return 'plain';
}

/** `highlightLabel` returns the bare string when nothing matched and a fragment when it did. */
const isHighlighted = (label: unknown): boolean => typeof label !== 'string';

/**
 * A connection's label is a fragment: the highlighted name, then a screen-reader word that says
 * whether it is connected. These read the two halves. The fragment also holds the slots of a
 * PostgreSQL root's type and a catalog row's kind, which are empty here, so the word is found by
 * what it says, not by its place.
 */
function connectionLabelParts(node: ProjectedNode): { name: unknown; state: unknown } {
  if (!isElement(node.label)) throw new Error(`${node.id} has no connection label`);
  const [name, ...rest] = node.label.props['children'] as unknown[];
  const words = rest
    .filter(isElement)
    .map((child) => child.props['children'])
    .filter((text) => text === ', connected' || text === ', not connected');
  return { name, state: words[0] };
}

/** The pieces of a row's suffix. The `indexes` row puts its count before its refresh button. */
function suffixParts(node: ProjectedNode): unknown[] {
  const { suffix } = node;
  if (suffix === undefined) return [];
  if (isElement(suffix) && suffix.type === Fragment) {
    return [suffix.props['children']].flat().filter((part) => part !== undefined);
  }
  return [suffix];
}

function refreshButtonOf(node: ProjectedNode): RenderedElement | undefined {
  return suffixParts(node).find(
    (part): part is RenderedElement => isElement(part) && part.type === RefreshButton
  );
}

/** The row's loading key, as the view shows it: its refresh button spins. */
const isBusy = (node: ProjectedNode): boolean => refreshButtonOf(node)?.props['busy'] === true;

/**
 * Whether the row `id` shows its refresh as busy at any moment from now on, watched on the tree
 * itself. An expand reads the row's listing before it loads, so the spinner starts one local read
 * after the click, and a poll could miss a fast load.
 */
function watchBusy(id: string): { seen: () => boolean; stop: () => void } {
  let seen = false;
  const stop = effect(() => {
    // A tracked read: `nodes()` peeks, and an effect re-runs only on what it read.
    const node = findNode(id, toTreeNodes(sidebar.treeNodes.value) as unknown as ProjectedNode[]);
    if (node && isBusy(node)) seen = true;
  });
  return { seen: () => seen, stop };
}

/** The `indexes` row's count badge, or nothing while no index is synced. */
function indexCountOf(node: ProjectedNode): RenderedElement | undefined {
  return suffixParts(node).find(
    (part): part is RenderedElement => isElement(part) && part.type !== RefreshButton
  );
}

function nodes(): ProjectedNode[] {
  return toTreeNodes(sidebar.treeNodes.peek()) as unknown as ProjectedNode[];
}

function findNode(id: string, list: ProjectedNode[] = nodes()): ProjectedNode | undefined {
  for (const node of list) {
    if (node.id === id) return node;
    const nested = node.children ? findNode(id, node.children) : undefined;
    if (nested) return nested;
  }
  return undefined;
}

function requireNode(id: string): ProjectedNode {
  const node = findNode(id);
  if (!node) throw new Error(`no tree node ${JSON.stringify(id)}`);
  return node;
}

/** The ids of a row's own children, in the order the tree draws them. */
function childIds(id: string): string[] {
  return (requireNode(id).children ?? []).map((child) => child.id);
}

/**
 * The ids under a container's hidden row ("2 hidden"). The row's count is its child count, and
 * each child is a hidden child: a dim label, and Show Again titled `showTitle` in place of its
 * refresh button.
 */
function hiddenChildIds(parentId: string, noun: string, showTitle: string): string[] {
  const row = (requireNode(parentId).children ?? []).find(
    (child) => child.id === hiddenRowId(parentId)
  );
  if (!row) throw new Error(`${parentId} has no hidden row`);
  const children = row.children ?? [];
  if (!isElement(row.label) || row.label.type !== HiddenLabel) {
    throw new Error(`${row.id} has no hidden label`);
  }
  expect(row.label.props).toMatchObject({ count: children.length, noun });
  for (const child of children) {
    expect(isElement(child.label) && child.label.type === DimLabel).toBe(true);
    const show = suffixParts(child).find(
      (part): part is RenderedElement => isElement(part) && part.type === ShowAgainButton
    );
    expect(show?.props['title']).toBe(showTitle);
    expect(refreshButtonOf(child)).toBeUndefined();
  }
  return children.map((child) => child.id);
}

const MENU_POSITION = { x: 12, y: 34 };

/** Every item the open menu offers, submenu children included. */
function menuItems(api: SidebarApi = sidebar): MenuItem[] {
  const flat: MenuItem[] = [];
  const walk = (items: readonly MenuItem[]) => {
    for (const entry of items) {
      flat.push(entry);
      if (entry.children) walk(entry.children);
    }
  };
  for (const section of api.menuSections.peek()) walk(section.items);
  return flat;
}

function menuItem(id: string, api: SidebarApi = sidebar): MenuItem {
  const found = menuItems(api).find((entry) => entry.id === id);
  if (!found) {
    throw new Error(
      `no menu item ${JSON.stringify(id)} — the menu offers ${menuItems(api)
        .map((entry) => entry.id)
        .join(', ')}`
    );
  }
  return found;
}

/** Click it the way `Menu` does. */
function clickMenuItem(id: string, api: SidebarApi = sidebar): void {
  menuItem(id, api).onClick?.();
}

/** `waitFor` for a condition only the sidecar can answer (it takes a sync predicate). */

const connId = () => `connection:${connectionId}`;
const dbId = (db = dbName) => encodeTreeId('db', connectionId, db);
const collId = (name: string, db = dbName) => encodeTreeId('collection', connectionId, db, name);
const indexesId = (name: string, db = dbName) => `indexes:${collId(name, db)}`;
const schemaId = (name: string, db = dbName) => `schema:${collId(name, db)}`;
const validationId = (name: string, db = dbName) => `validation:${collId(name, db)}`;

// Arranging the sidecar's rows.

/** The connection row as the sidecar holds it — `editConnection` needs every field back. */
async function connectionRow(): Promise<Record<string, any>> {
  const all = (await profileRecords(harness.trpc)) as unknown as Record<string, any>[];
  const row = all.find((c) => c['id'] === connectionId);
  if (!row) throw new Error('the connection row is gone');
  return row;
}

/**
 * Patch the connection and make the tree see it. `editConnection` broadcasts nothing (the
 * app's own writer refreshes its window), so the refetch is the arrangement's, not sloppiness.
 */
async function editConnection(patch: Record<string, unknown>): Promise<void> {
  const row = await connectionRow();
  await editProfile(harness.trpc, {
    id: connectionId,
    name: row['name'],
    uri: row['uri'],
    ...patch
  } as never);
  await harness.root.api.refetchConnections();
}

/** List a database's collections again on the server; its commit re-reads the catalog reads. */
async function syncCollections(db = dbName): Promise<void> {
  await refreshCollections(harness.trpc, connectionId, db);
}

/** Change the seeded database through the driver, the way a change made in mongosh would. */
async function outsideTheApp(change: (db: Db) => Promise<unknown>): Promise<void> {
  const client = new MongoClient(MONGO_URI);
  try {
    await client.connect();
    await change(client.db(dbName));
  } finally {
    await client.close();
  }
}

/**
 * The details the renderer holds for the seeded database, as the tree reads them: the entry of the
 * connection's descriptions. Peeked, not read: a read would fetch.
 */
function databaseRow(): Record<string, any> | undefined {
  const page = bindFor(harness.trpc, catalogDescriptionsQuery).peek(connectionId, null);
  const d = page?.items.find(
    (item) => item.kind === 'database' && item.locator.database === dbName
  );
  return d?.kind === 'database' ? { name: dbName, sizeStats: d.stats ?? undefined } : undefined;
}

/** The details the renderer holds for one collection: its database's descriptions entry. */
function collectionRow(name: string, db = dbName): Record<string, any> | undefined {
  const page = bindFor(harness.trpc, catalogDescriptionsQuery).peek(connectionId, db);
  const d = page?.items.find(
    (item) => item.kind === 'collection' && item.locator.collection === name
  );
  if (d?.kind !== 'collection') return undefined;
  return {
    name,
    indexes: d.indexes,
    sizeStats: d.stats ?? undefined,
    ...(d.schema ? { schema: d.schema } : {}),
    ...(d.validation ? { validation: d.validation } : {})
  };
}

type DeleteApi = CtrlApi<typeof deleteConnectionModalController>;

beforeAll(async () => {
  await installModalCatalog();
  primary = await seedDatabase('sidebar', PRIMARY);
  alt = await seedDatabase('sidebaralt', ALT);
  dbName = primary.dbName;
  altDbName = alt.dbName;

  harness = await createIntegrationHarness();
  target = await arrangeConnection(harness, {
    label: 'sidebar-sweep',
    dbName,
    collectionName: 'orders'
  });
  connectionId = target.connectionId;
  sidebar = harness.root.api.ensureSidebar();
  bridge = playBridge(sidebar);
  // The second database's collections, so the filter and navigation cases have two to move
  // between (`arrangeConnection` syncs only the one it was given).
  await syncCollections(altDbName);
  // A row's details (indexes, schema, validation, sizes) are read for an OPEN list only
  // as a user sees them: open the connection and the seeded database.
  sidebar.onExpandedItemsChange([...sidebar.expandedItems.peek(), connId()]);
  sidebar.onExpandedItemsChange([...sidebar.expandedItems.peek(), dbId()]);
  await waitFor(() => collectionRow('orders') !== undefined, {
    label: 'the open database’s details'
  });
}, 120_000);

afterAll(async () => {
  await harness?.dispose();
  await stopSharedSidecar();
  await primary?.drop();
  await alt?.drop();
  resetModalCatalog();
});

describe('the tree the sidebar projects', () => {
  it('draws the connection, its databases and the collections under them', async () => {
    const connection = requireNode(connId());
    // The row's tooltip is the URI, which is what tells two connections to the same host apart.
    expect(connection.title).toBe((await connectionRow())['uri']);
    expect(connection.expandable).toBe(true);
    // `arrangeConnection` connected it, so the icon is the whole link and the word says so.
    expect(iconKind(connection.icon)).toBe('plain');
    expect(isHighlighted(connectionLabelParts(connection).name)).toBe(false);
    expect(connectionLabelParts(connection).state).toBe(', connected');

    const database = requireNode(dbId());
    expect(database.title).toBe(dbName);
    // Collections are sorted by name, whatever order the sidecar synced them in.
    const collectionNames = (database.children ?? []).map((child) => child.title);
    expect(collectionNames).toEqual([...collectionNames].sort((a, b) => a!.localeCompare(b!)));
    expect(collectionNames).toContain('orders');

    const orders = requireNode(collId('orders'));
    expect(orders.expandable).toBe(true);
    expect(iconKind(orders.icon)).toBe('plain');
    // Every collection carries an `indexes` child even before anything synced them — and with
    // nothing synced it has no count badge and no children. Its suffix holds the refresh button
    // alone.
    const indexes = requireNode(indexesId('orders'));
    expect(indexes.expandable).toBe(true);
    expect(indexCountOf(indexes)).toBeUndefined();
    expect(refreshButtonOf(indexes)?.props['label']).toBe('Refresh indexes');
    // The row carries `indexes: []` rather than nothing at all, so the child list is empty
    // rather than absent — and an empty list is what keeps the badge off.
    expect(indexes.children).toEqual([]);
    // The three optional children are absent until the sidecar has something to say.
    expect(findNode(schemaId('orders'))).toBeUndefined();
    expect(findNode(validationId('orders'))).toBeUndefined();
  });

  it('grows the index, schema and validation children as the sidecar learns about them', async () => {
    await refreshIndexes(harness.trpc, connectionId, dbName, 'orders');
    // Waited out rather than read straight after the refetch: `refetchConnections()` resolves on
    // the request, and the projection this file reads is rebuilt from the row that arrives with
    // it. Reading synchronously passed most runs and failed some — the schema step below already
    // knew this and the index step did not (2026-08-19).
    await waitFor(() => (collectionRow('orders')?.['indexes']?.length ?? 0) > 0, {
      label: 'the synced indexes on the row'
    });

    const indexes = requireNode(indexesId('orders'));
    // `_id_` alone is enough for the badge and the one index child.
    expect(indexes.children?.length).toBeGreaterThan(0);
    // The badge draws the count with separators, so it is text.
    expect(indexCountOf(indexes)?.props['children']).toBe(
      indexes.children?.length.toLocaleString('en-US')
    );
    const firstIndex = requireNode(`index:_id_:${collId('orders')}`);
    expect(iconKind(firstIndex.icon)).toBe('plain');

    await harness.trpc.connectionTree.analyzeSchema.mutate({
      connectionId,
      dbName,
      collectionName: 'orders',
      sampleSize: 10
    });
    // A direct analysis broadcasts nothing: its callers re-read the database's details, as the
    // schema modal does.
    await bindFor(harness.trpc, catalogDescriptionsQuery).invalidate(connectionId, dbName);
    await waitFor(() => collectionRow('orders')?.['schema'] !== undefined, {
      label: 'the analysed schema on the row'
    });
    expect(requireNode(schemaId('orders'))).toBeDefined();

    // A validator makes the fourth child row, and its badge is built from the level and the
    // action — both of which have a colour branch of their own.
    await harness.trpc.connectionTree.updateCollectionValidation.mutate({
      connectionId,
      dbName,
      collectionName: 'orders',
      validator: { $jsonSchema: { bsonType: 'object' } },
      validationLevel: 'strict',
      validationAction: 'error'
    });
    await syncCollections();
    await waitFor(() => collectionRow('orders')?.['validation']?.level === 'strict', {
      label: 'the strict validator on the row'
    });
    expect(collectionRow('orders')?.['validation']).toMatchObject({
      level: 'strict',
      action: 'error'
    });
    expect(requireNode(validationId('orders')).suffix).toBeDefined();

    await harness.trpc.connectionTree.updateCollectionValidation.mutate({
      connectionId,
      dbName,
      collectionName: 'orders',
      validator: { $jsonSchema: { bsonType: 'object' } },
      validationLevel: 'moderate',
      validationAction: 'warn'
    });
    await syncCollections();
    // The second write is the one that catches the stale read: the row already HAS a validation,
    // so an assertion taken before the refetch's notification lands still sees the first one.
    await waitFor(() => collectionRow('orders')?.['validation']?.level === 'moderate', {
      label: 'the relaxed validator on the row'
    });
    expect(collectionRow('orders')?.['validation']).toMatchObject({
      level: 'moderate',
      action: 'warn'
    });
    expect(requireNode(validationId('orders')).suffix).toBeDefined();

    await harness.trpc.connectionTree.removeCollectionValidation.mutate({
      connectionId,
      dbName,
      collectionName: 'orders'
    });
    await syncCollections();
    await waitFor(() => findNode(validationId('orders')) === undefined, {
      label: 'the validation row leaving the tree'
    });
  });

  it('shields a write-protected row at whichever scope the connection names', async () => {
    // No scope at all → the whole connection is protected, icon included.
    await editConnection({ writeProtection: { enabled: true } });
    expect(iconKind(requireNode(connId()).icon)).toBe('shield');
    expect(iconKind(requireNode(dbId()).icon)).toBe('shield');
    expect(iconKind(requireNode(collId('orders')).icon)).toBe('shield');

    // One database named → the connection itself is no longer flagged, but everything inside
    // that database is.
    await editConnection({ writeProtection: { enabled: true, protectedDatabases: [dbName] } });
    expect(iconKind(requireNode(connId()).icon)).toBe('plain');
    expect(iconKind(requireNode(dbId()).icon)).toBe('shield');
    expect(iconKind(requireNode(collId('orders')).icon)).toBe('shield');
    expect(iconKind(requireNode(dbId(altDbName)).icon)).toBe('plain');

    // One collection named → the database is clean and only that collection is shielded.
    await editConnection({
      writeProtection: { enabled: true, protectedCollections: ['orders'] }
    });
    expect(iconKind(requireNode(dbId()).icon)).toBe('plain');
    expect(iconKind(requireNode(collId('orders')).icon)).toBe('shield');
    expect(iconKind(requireNode(collId('invoices')).icon)).toBe('plain');

    await editConnection({ writeProtection: { enabled: false } });
    expect(iconKind(requireNode(connId()).icon)).toBe('plain');
  });

  /**
   * The shield above is decoration; this is the enforcement behind it. Until the guard existed
   * the sidebar's administration actions never consulted write protection at all — a fully
   * protected connection dropped a collection with the same one-click confirmation as an
   * unprotected one, while the identical `drop()` typed into a query tab was refused. The
   * sidecar is the boundary, so the refusal has to hold for a caller that never saw a dialog.
   */
  it('refuses a destructive administration action on protected scope without the bypass', async () => {
    await harness.trpc.connectionTree.createCollection.mutate({
      connectionId,
      dbName,
      collectionName: 'protectedScratch'
    });
    await editConnection({
      writeProtection: { enabled: true, protectedCollections: ['protectedScratch'] }
    });

    const drop = (extra: Record<string, unknown> = {}) =>
      harness.trpc.connectionTree.deleteCollection.mutate({
        connectionId,
        dbName,
        collectionName: 'protectedScratch',
        ...extra
      } as never);

    await expect(drop()).rejects.toThrow(/write protection blocked/i);

    // An unprotected sibling in the same database is unaffected — the refusal is scoped, not
    // a blanket block on the connection.
    await harness.trpc.connectionTree.createCollection.mutate({
      connectionId,
      dbName,
      collectionName: 'unprotectedScratch'
    });
    await harness.trpc.connectionTree.deleteCollection.mutate({
      connectionId,
      dbName,
      collectionName: 'unprotectedScratch'
    } as never);

    // And the confirmed path goes through, which is what the dialog sends.
    await drop({ bypassWriteProtection: true });

    await editConnection({ writeProtection: { enabled: false } });
  });

  /**
   * The state is the icon's shape and a screen-reader word, not 0.55 opacity. The old dimming made
   * every connection that was not open yet look disabled (2e381d59, 1.14.0).
   */
  it('draws a broken link for a connection the sidecar reports as offline', async () => {
    await harness.trpc.providerProfiles.disconnect.mutate({ connectionId });
    await waitFor(() => sidebar.connectionStatuses.peek()[connectionId] === 'offline', {
      label: 'connectionStatus:changed → offline'
    });

    const connection = requireNode(connId());
    expect(iconKind(connection.icon)).toBe('unlinked');
    expect(connectionLabelParts(connection).state).toBe(', not connected');
    // Its refresh connects first, and the tooltip says so.
    expect(refreshButtonOf(connection)?.props['label']).toMatch(/^Connect and refresh databases/);

    await harness.trpc.connectionTree.connect.mutate({ connectionId });
    await waitFor(() => sidebar.connectionStatuses.peek()[connectionId] === 'online', {
      label: 'connectionStatus:changed → online'
    });
    expect(iconKind(requireNode(connId()).icon)).toBe('plain');
    expect(connectionLabelParts(requireNode(connId())).state).toBe(', connected');
  });

  it('hides what the connection filters out, in both modes', async () => {
    // `ignore` is an EXCLUDE list, and it is the default mode. A hidden database leaves the
    // connection's list and shows, dim, under the hidden row at the end of that list.
    await editConnection({ dbFilterMode: 'ignore', filteredDatabases: [altDbName] });
    expect(childIds(connId())).not.toContain(dbId(altDbName));
    expect(childIds(connId())).toContain(dbId());
    expect(childIds(connId()).at(-1)).toBe(hiddenRowId(connId()));
    expect(hiddenChildIds(connId(), 'databases', 'Show again')).toEqual([dbId(altDbName)]);

    // `allow` with a list is the inverse; `allow` with an EMPTY list falls back to everything,
    // which is the arm a reader assumes hides all of them.
    await editConnection({ dbFilterMode: 'allow', filteredDatabases: [dbName] });
    expect(childIds(connId())).not.toContain(dbId(altDbName));
    expect(childIds(connId())).toContain(dbId());
    expect(hiddenChildIds(connId(), 'databases', 'Show again')).toContain(dbId(altDbName));
    expect(hiddenChildIds(connId(), 'databases', 'Show again')).not.toContain(dbId());
    await editConnection({ dbFilterMode: 'allow', filteredDatabases: [] });
    expect(childIds(connId())).toContain(dbId(altDbName));
    expect(findNode(hiddenRowId(connId()))).toBeUndefined();

    // A collection name with no database is the every-database rule, and its Show Again says so.
    await editConnection({
      dbFilterMode: 'ignore',
      filteredDatabases: [],
      collectionFilterMode: 'ignore',
      filteredCollections: ['archive']
    });
    expect(childIds(dbId())).not.toContain(collId('archive'));
    expect(childIds(dbId())).toContain(collId('orders'));
    expect(childIds(dbId()).at(-1)).toBe(hiddenRowId(dbId()));
    expect(hiddenChildIds(dbId(), 'collections', 'Show in every database')).toEqual([
      collId('archive')
    ]);
    // The other database has no `archive`, so it has nothing hidden.
    expect(findNode(hiddenRowId(dbId(altDbName)))).toBeUndefined();

    await editConnection({ collectionFilterMode: 'allow', filteredCollections: ['orders'] });
    expect(childIds(dbId())).not.toContain(collId('archive'));
    expect(childIds(dbId())).toContain(collId('orders'));
    expect(hiddenChildIds(dbId(), 'collections', 'Show in every database')).toContain(
      collId('archive')
    );
    expect(hiddenChildIds(dbId(), 'collections', 'Show in every database')).not.toContain(
      collId('orders')
    );
    // The rule holds in every database: the other one's `ledger` is hidden too.
    expect(hiddenChildIds(dbId(altDbName), 'collections', 'Show in every database')).toEqual([
      collId('ledger', altDbName)
    ]);
    await editConnection({ collectionFilterMode: 'allow', filteredCollections: [] });
    expect(childIds(dbId())).toContain(collId('archive'));
    expect(findNode(hiddenRowId(dbId()))).toBeUndefined();

    await editConnection({ collectionFilterMode: 'ignore', filteredCollections: [] });
  });

  it('prunes and highlights while a search term is set, and puts it back afterwards', () => {
    const expandedBefore = sidebar.expandedItems.peek();
    expect(sidebar.sortableIds.peek()).toContain(collId('orders'));

    sidebar.setSearchTerm('invoic');
    // One collection matched, and it is the only child left under its database.
    expect(sidebar.matchCount.peek()).toBe(1);
    expect(findNode(collId('orders'))).toBeUndefined();
    expect(isHighlighted(requireNode(collId('invoices')).label)).toBe(true);
    // The database's own name did not match, so its label is the bare string.
    expect(isHighlighted(requireNode(dbId()).label)).toBe(false);
    // The other database has nothing matching and is gone entirely.
    expect(findNode(dbId(altDbName))).toBeUndefined();
    // Drag is off while filtering, and the term is persisted through `kv`.
    expect(sidebar.sortableIds.peek()).toEqual([]);
    expect(harness.fakes.kv.get('monghoul-collections-filter')).toBe('invoic');
    // The auto-expand opened the path to the match.
    expect(sidebar.expandedItems.peek()).toContain(dbId());

    // A term that matches the DATABASE shows every collection under it, matched or not.
    sidebar.setSearchTerm(dbName);
    expect(sidebar.matchCount.peek()).toBeGreaterThan(1);
    expect(findNode(collId('orders'))).toBeDefined();
    expect(isHighlighted(requireNode(dbId()).label)).toBe(true);

    // A term that matches nothing prunes the connection itself.
    sidebar.setSearchTerm('zzz-nothing-matches');
    expect(nodes()).toEqual([]);
    expect(sidebar.matchCount.peek()).toBe(0);

    // A term that matches only the CONNECTION keeps its row with no databases under it.
    sidebar.setSearchTerm('sidebar-sweep');
    expect(requireNode(connId()).children).toEqual([]);

    sidebar.setSearchTerm('');
    expect(harness.fakes.kv.get('monghoul-collections-filter')).toBeUndefined();
    expect(findNode(collId('orders'))).toBeDefined();
    // The pre-filter expansion came back rather than the filter's.
    expect([...sidebar.expandedItems.peek()].sort()).toEqual([...expandedBefore].sort());

    sidebar.setSearchVisible(true);
    expect(sidebar.searchVisible.peek()).toBe(true);
    sidebar.setSearchVisible(false);
  });
});

describe('folders', () => {
  /** The `sidebarTree` rows behind the folder half of the projection. */
  const folderRows = () =>
    (sidebar.connectionsTree.peek() as unknown as Record<string, any>[]).filter(
      (row) => row['nodeType'] === 'folder'
    );

  it('creates a folder, renames it through the row editor, nests one and removes it', async () => {
    sidebar.createFolder('connections');
    await waitFor(() => folderRows().length === 1, { label: 'the folder row' });
    const folder = folderRows()[0]!;
    folderId = folder['id'] as string;
    const folderNodeId = `folder:${folder['id']}`;

    const node = requireNode(folderNodeId);
    expect(node.label).toBe('New Folder');
    expect(node.expandable).toBe(true);
    // The hover actions are rendered whenever the controller passes `folderActions` — which it
    // always does; the branch that matters is the one below, where the label becomes an editor.
    expect(node.suffix).toBeDefined();

    // A double click on a folder row starts the rename; the label is the editor component, and
    // its `onCommit` / `onCancel` are the controller's own folder actions.
    await sidebar.onItemDoubleClick(folderNodeId);
    const editing = requireNode(folderNodeId);
    expect(isElement(editing.label)).toBe(true);
    (editing.label as RenderedElement).props['onCancel']();
    expect(requireNode(folderNodeId).label).toBe('New Folder');

    await sidebar.onItemDoubleClick(folderNodeId);
    (requireNode(folderNodeId).label as RenderedElement).props['onCommit']('Production');
    await waitFor(() => folderRows()[0]?.['name'] === 'Production', { label: 'the rename' });
    expect(requireNode(folderNodeId).label).toBe('Production');

    // A subfolder is the recursive arm of `buildFolderedNodes`.
    sidebar.createFolder('connections', folder['id']);
    await waitFor(() => folderRows().length === 2, { label: 'the subfolder row' });
    const child = folderRows().find((row) => row['parentId'] === folder['id'])!;
    expect(
      findNode(`folder:${child['id']}`, requireNode(folderNodeId).children ?? [])
    ).toBeDefined();

    sidebar.removeFolder(child['id'] as string);
    await waitFor(() => folderRows().length === 1, { label: 'the subfolder removal' });
  });

  it('reconciles the server collapse state into the local expansion', async () => {
    const folderNodeId = `folder:${folderId}`;

    // A server-expanded folder is expanded locally, and its icon is the open one.
    await waitFor(() => sidebar.expandedItems.peek().includes(folderNodeId), {
      label: 'the folder reconciled as expanded'
    });
    const open = requireNode(folderNodeId).icon;

    sidebar.toggleFolderCollapsed(folderId, true);
    await waitFor(() => !sidebar.expandedItems.peek().includes(folderNodeId), {
      label: 'the folder reconciled as collapsed'
    });
    expect(requireNode(folderNodeId).icon).not.toBe(open);

    // A later, unrelated change to the same rows re-runs the reconcile over a folder that is
    // ALREADY collapsed locally — it must leave the expansion alone rather than toggle it.
    sidebar.renameFolder(folderId, 'Production');
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(sidebar.expandedItems.peek()).not.toContain(folderNodeId);

    // Expanding the row is the user's half of the same state, and it persists.
    sidebar.onExpandedItemsChange([...sidebar.expandedItems.peek(), folderNodeId]);
    await waitForServer(
      async () =>
        (await harness.trpc.sidebarTree.getBySection.query({ section: 'connections' })).some(
          (row) => row.id === folderId && row.isCollapsed === false
        ),
      { label: 'sidebarTree.toggleCollapsed persisted' }
    );
  });
});

describe('expanding, collapsing and focusing rows', () => {
  it('syncs what is missing while expanding, and shows a loading key while it does', async () => {
    const created = await addConnection(harness.trpc, {
      name: 'sidebar-lazy',
      uri: MONGO_URI
    });
    lazyId = created.id as string;
    await harness.root.api.refetchConnections();
    const lazyNode = `connection:${lazyId}`;

    // `loadingKeys` is NOT on the api: the row's refresh button is where a loading key is
    // visible. It spins and the row keeps its icon (2e381d59). The list was never listed, so
    // the expand loads it.
    const lazyBusy = watchBusy(lazyNode);
    sidebar.onItemClick(lazyNode);
    expect(iconKind(requireNode(lazyNode).icon)).not.toBe('loading');
    // Waited on the DATA rather than on the button: the button stops when the mutation settles,
    // and the projection this file reads is rebuilt by the refetch that follows it. Reading the
    // tree on the spinner's signal passed here and failed on CI's slower runner.
    await waitFor(() => findNode(encodeTreeId('db', lazyId, dbName)) !== undefined, {
      label: 'syncDatabases done'
    });
    lazyBusy.stop();
    expect(lazyBusy.seen()).toBe(true);
    // The rows show from the listing's answer; the spinner stops after the tree's re-read.
    await waitFor(() => !isBusy(requireNode(lazyNode)), { label: 'databases spinner stops' });
    expect(sidebar.expandedItems.peek()).toContain(lazyNode);
    // A sync uses its own short-lived client, so expanding the row does not connect it.
    expect(iconKind(requireNode(lazyNode).icon)).toBe('unlinked');

    // A database with no collections synced yet takes the same path one level down.
    const lazyDb = encodeTreeId('db', lazyId, dbName);
    const dbBusy = watchBusy(lazyDb);
    sidebar.onItemClick(lazyDb);
    await waitFor(
      () => findNode(encodeTreeId('collection', lazyId, dbName, 'orders')) !== undefined,
      { label: 'syncCollections done' }
    );
    dbBusy.stop();
    expect(dbBusy.seen()).toBe(true);
    await waitFor(() => !isBusy(requireNode(lazyDb)), { label: 'collections spinner stops' });

    // And so does the `indexes` child row.
    const lazyIndexes = `indexes:${encodeTreeId('collection', lazyId, dbName, 'orders')}`;
    // Its collection's indexes listing decides, read from the cache first: a list never listed
    // loads behind the row's spinner.
    const indexesBusy = watchBusy(lazyIndexes);
    sidebar.onItemClick(lazyIndexes);
    await waitFor(() => (findNode(lazyIndexes)?.children?.length ?? 0) > 0, {
      label: 'the indexes listed'
    });
    indexesBusy.stop();
    expect(indexesBusy.seen()).toBe(true);
    await waitFor(() => !isBusy(requireNode(lazyIndexes)), { label: 'indexes spinner stops' });
    expect(isBusy(requireNode(lazyIndexes))).toBe(false);

    // A second click COLLAPSES, and a collapse never syncs anything.
    sidebar.onItemClick(lazyNode);
    expect(sidebar.expandedItems.peek()).not.toContain(lazyNode);
    expect(isBusy(requireNode(lazyNode))).toBe(false);

    // Re-expanding a connection whose list was checked in the last five minutes fetches nothing.
    sidebar.onItemClick(lazyNode);
    expect(isBusy(requireNode(lazyNode))).toBe(false);
    await waitFor(() => sidebar.expandedItems.peek().includes(lazyNode), {
      label: 're-expanded without a sync'
    });
  });

  it('focuses a collection, opens the schema modal and clears the focus on its timer', async () => {
    sidebar.onItemClick(collId('orders'));
    expect(sidebar.focusedItemId.peek()).toBe(collId('orders'));

    // A second request SUPERSEDES the first rather than stacking a second timer — the
    // double-timer lesson, and the reason the long delay below never fires.
    sidebar.clearFocusAfterDelay(30_000);
    sidebar.clearFocusAfterDelay(30);
    await waitFor(() => sidebar.focusedItemId.peek() === null, { label: 'the focus auto-clear' });

    bridge.reset();
    sidebar.onItemClick(schemaId('orders'));
    expect(bridge.schemaModals).toEqual([{ connectionId, dbName, collectionName: 'orders' }]);
    // A schema row is not a collection leaf, so it does not take the focus with it.
    expect(sidebar.focusedItemId.peek()).toBeNull();
  });

  it('opens a tab on a double click, and refuses a second one while the first is in flight', async () => {
    const before = new Set(harness.root.api.tabs.items.peek().map((item) => item.key));

    // Two clicks in the same turn: the guard is a plain `creatingTab` latch, so the second
    // returns before it can create anything. The MEMBER arrives on `workspace:tab-added`
    // rather than from the call, so the count is waited for and then held still.
    await Promise.all([
      sidebar.onItemDoubleClick(collId('invoices')),
      sidebar.onItemDoubleClick(collId('invoices'))
    ]);
    const addedKeys = () =>
      harness.root.api.tabs.items.peek().filter((item) => !before.has(item.key));
    await waitFor(() => addedKeys().length === 1, { label: 'workspace:tab-added' });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(addedKeys()).toHaveLength(1);

    // The three shapes that do nothing: a database row, an id with too few parts, and one
    // whose parts are empty.
    const after = new Set(harness.root.api.tabs.items.peek().map((item) => item.key));
    await sidebar.onItemDoubleClick(dbId());
    await sidebar.onItemDoubleClick('collection:only-one-part');
    await sidebar.onItemDoubleClick(encodeTreeId('collection', connectionId, '', 'orders'));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(harness.root.api.tabs.items.peek().every((item) => after.has(item.key))).toBe(true);
  });

  it('persists the expansion after the debounce, and flushes it on dispose', async () => {
    // A second root on the SAME sidecar: the flush happens in `dispose()`, so the sidecar has
    // to outlive it (an owned one would be stopped by the same call).
    const second = await createIntegrationHarness();
    const other = second.root.api.ensureSidebar();

    // A section toggled BEFORE `uiState.get` resolves has no cache to patch: the optimistic
    // write skips the patch and returns no snapshot, and the persist still goes out.
    other.toggleSection('pinned');

    // The seed is a one-shot latch, driven here before `uiState.get` resolves — a second
    // seed is ignored even though its contents differ.
    other.seedExpandedItems(['seeded:one']);
    expect(other.expandedItems.peek()).toEqual(['seeded:one']);
    other.seedExpandedItems(['seeded:two']);
    expect(other.expandedItems.peek()).toEqual(['seeded:one']);

    // The debounced persist lands on its own.
    other.onExpandedItemsChange(['seeded:one', 'debounced:one']);
    await waitForServer(
      async () =>
        ((await second.trpc.uiState.get.query())?.expandedTreeItems ?? []).includes(
          'debounced:one'
        ),
      { label: 'uiState.updateExpandedTreeItems (debounced)' }
    );

    // A change inside the 500ms window is flushed by the dispose rather than dropped — the
    // behaviour the hook did NOT have, and the reason the flush calls the procedure directly.
    // The other two timers are armed here as well, because dispose CANCELS those: a focus
    // clear and a hover card that never arrive are the point.
    other.onExpandedItemsChange(['flushed:one']);
    other.setFocused(collId('orders'));
    other.clearFocusAfterDelay(30_000);
    other.startHover(connId(), () => ({}) as DOMRect);
    await second.dispose();
    await waitForServer(
      async () =>
        ((await harness.trpc.uiState.get.query())?.expandedTreeItems ?? []).includes('flushed:one'),
      { label: 'the dispose flush' }
    );
  });

  it('expands and collapses from the app event bus', async () => {
    const events = harness.root.api.events;
    sidebar.onExpandedItemsChange([]);

    events.sidebarExpand.emit({ connectionId });
    await waitFor(() => sidebar.expandedItems.peek().includes(connId()), {
      label: 'sidebarExpand (connection)'
    });

    events.sidebarExpand.emit({ connectionId, dbName });
    await waitFor(() => sidebar.expandedItems.peek().includes(dbId()), {
      label: 'sidebarExpand (database)'
    });

    // The full path also expands the collection row itself.
    events.sidebarExpand.emit({ connectionId, dbName, collectionName: 'orders' });
    await waitFor(() => sidebar.expandedItems.peek().includes(collId('orders')), {
      label: 'sidebarExpand (collection)'
    });

    // Collapse takes the same three shapes, deepest first.
    events.sidebarCollapse.emit({ connectionId, dbName, collectionName: 'orders' });
    await waitFor(() => !sidebar.expandedItems.peek().includes(collId('orders')), {
      label: 'sidebarCollapse (collection)'
    });
    events.sidebarCollapse.emit({ connectionId, dbName });
    await waitFor(() => !sidebar.expandedItems.peek().includes(dbId()), {
      label: 'sidebarCollapse (database)'
    });
    events.sidebarCollapse.emit({ connectionId });
    await waitFor(() => !sidebar.expandedItems.peek().includes(connId()), {
      label: 'sidebarCollapse (connection)'
    });
  });

  it('navigates to a connection, a database and a collection, asking for a scroll each time', async () => {
    const events = harness.root.api.events;

    events.navigateToConnection.emit({ connectionId });
    await waitFor(() => sidebar.scrollRequest.peek()?.treeId === connId(), {
      label: 'navigateToConnection'
    });
    const firstSeq = sidebar.scrollRequest.peek()!.seq;
    // The same row again has to re-fire rather than dedupe, which is what `seq` is for.
    events.navigateToConnection.emit({ connectionId });
    await waitFor(() => (sidebar.scrollRequest.peek()?.seq ?? 0) > firstSeq, {
      label: 'the second scroll request'
    });

    events.navigateToDatabase.emit({ connectionId, dbName });
    await waitFor(() => sidebar.scrollRequest.peek()?.treeId === dbId(), {
      label: 'navigateToDatabase'
    });
    expect(sidebar.expandedItems.peek()).toContain(connId());

    events.navigateToCollection.emit({ connectionId, dbName, collectionName: 'orders' });
    await waitFor(() => sidebar.scrollRequest.peek()?.treeId === collId('orders'), {
      label: 'navigateToCollection'
    });
    expect(sidebar.expandedItems.peek()).toEqual(expect.arrayContaining([connId(), dbId()]));
    expect(sidebar.focusedItemId.peek()).toBe(collId('orders'));
  });

  it('syncs the missing level when navigation lands on a database nobody opened', async () => {
    // The lazy connection's SECOND database has no collections synced, so the collection
    // listener takes its sync arm rather than skipping it.
    const lazyAltDb = encodeTreeId('db', lazyId, altDbName);
    const lazyLedger = encodeTreeId('collection', lazyId, altDbName, 'ledger');
    // Watched on the tree, not polled: a fast sync could start and end between two polls, and the
    // spinner would never be seen.
    const dbBusy = watchBusy(lazyAltDb);
    harness.root.api.events.navigateToCollection.emit({
      connectionId: lazyId,
      dbName: altDbName,
      collectionName: 'ledger'
    });
    await waitFor(() => sidebar.scrollRequest.peek()?.treeId === lazyLedger, {
      label: 'navigateToCollection (synced)'
    });
    dbBusy.stop();
    expect(dbBusy.seen()).toBe(true);
    expect(findNode(lazyLedger)).toBeDefined();
  });

  it('syncs the databases first when navigation lands on a connection nobody opened', async () => {
    // Each listener has its own "this connection has no databases yet" arm, and a connection
    // is only fresh once — so this needs three rows, not one.
    const fresh = async (name: string) => {
      const created = await addConnection(harness.trpc, {
        name,
        uri: MONGO_URI
      });
      await harness.root.api.refetchConnections();
      return created.id as string;
    };
    const [forDatabase, forExpand, forCollection, forDeepExpand] = await Promise.all([
      fresh('sidebar-fresh-a'),
      fresh('sidebar-fresh-b'),
      fresh('sidebar-fresh-c'),
      fresh('sidebar-fresh-d')
    ]);

    // The scroll request and the expansion are set by the listener; the ROW they name arrives
    // with the refetch behind them. Both conditions in one predicate, or the node read is a race
    // a slower runner loses (CI-only failure, 2026-08-19).
    harness.root.api.events.navigateToDatabase.emit({ connectionId: forDatabase, dbName });
    await waitFor(
      () =>
        sidebar.scrollRequest.peek()?.treeId === encodeTreeId('db', forDatabase, dbName) &&
        findNode(encodeTreeId('db', forDatabase, dbName)) !== undefined,
      { label: 'navigateToDatabase (synced)' }
    );

    harness.root.api.events.sidebarExpand.emit({ connectionId: forExpand, dbName });
    await waitFor(
      () =>
        sidebar.expandedItems.peek().includes(encodeTreeId('db', forExpand, dbName)) &&
        findNode(encodeTreeId('db', forExpand, dbName)) !== undefined,
      { label: 'sidebarExpand (synced)' }
    );

    harness.root.api.events.navigateToCollection.emit({
      connectionId: forCollection,
      dbName,
      collectionName: 'orders'
    });
    await waitFor(
      () =>
        sidebar.scrollRequest.peek()?.treeId ===
        encodeTreeId('collection', forCollection, dbName, 'orders'),
      { label: 'navigateToCollection (both levels synced)' }
    );

    // The expand listener has a second sync of its own, one level deeper: the collection is
    // only expandable once its database has been listed.
    harness.root.api.events.sidebarExpand.emit({
      connectionId: forDeepExpand,
      dbName,
      collectionName: 'orders'
    });
    await waitFor(
      () =>
        sidebar.expandedItems
          .peek()
          .includes(encodeTreeId('collection', forDeepExpand, dbName, 'orders')),
      { label: 'sidebarExpand (collection, both levels synced)' }
    );
  });

  it('refreshes the focused collection, the active tab’s, or nothing at all', async () => {
    harness.fakes.toasts.length = 0;

    // A focused collection row wins.
    sidebar.setFocused(collId('orders'));
    sidebar.refreshFocusedCollection();
    await waitFor(() => harness.fakes.toasts.some((t) => t.message === 'Refreshed "orders"'), {
      label: 'refreshActiveCollection (focused)'
    });

    // An explicit `null` fallback means "the active tab has no collection" — and it must NOT
    // fall through to the sidebar's own idea of the active tab.
    harness.fakes.toasts.length = 0;
    sidebar.setFocused(null);
    sidebar.refreshFocusedCollection(null);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(harness.fakes.toasts).toEqual([]);

    // A caller-resolved target is honoured verbatim.
    sidebar.refreshFocusedCollection({ connectionId, dbName, collectionName: 'invoices' });
    await waitFor(() => harness.fakes.toasts.some((t) => t.message === 'Refreshed "invoices"'), {
      label: 'refreshActiveCollection (caller target)'
    });

    // With no argument at all the sidebar answers from its own active-tab subscription, which
    // needs the workspace structure the bridge pushes.
    harness.fakes.toasts.length = 0;
    sidebar.workspaceData.set(harness.root.api.shell.peek());
    await waitFor(() => sidebar.activeCollectionTreeId.peek() !== null, {
      label: 'activeCollectionTreeId from the active tab'
    });
    const activeCollection = decodeTreeId(sidebar.activeCollectionTreeId.peek()!, 'collection')[2];
    sidebar.refreshFocusedCollection();
    await waitFor(
      () => harness.fakes.toasts.some((t) => t.message === `Refreshed "${activeCollection}"`),
      { label: 'refreshActiveCollection (active tab)' }
    );
  });

  it('has nothing to refresh when neither the focus nor the active tab names a collection', async () => {
    harness.fakes.toasts.length = 0;

    // A focused row whose id carries no database or collection — the decode guard's other arm.
    sidebar.setFocused('collection:only-a-connection');
    sidebar.refreshFocusedCollection();
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(harness.fakes.toasts).toEqual([]);

    // No focus and no workspace structure: `activeTabId` is undefined, so the highlight has
    // nothing to compute from and the hotkey is a no-op rather than a wrong refresh.
    sidebar.setFocused(null);
    sidebar.workspaceData.set(undefined);
    expect(sidebar.activeCollectionTreeId.peek()).toBeNull();
    sidebar.refreshFocusedCollection();
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(harness.fakes.toasts).toEqual([]);

    // A structure whose active tab is a MARKDOWN one resolves no collection either — the
    // extraction's own null.
    const markdown = await harness.trpc.tab.addMarkdown.mutate({ title: 'notes', content: '# x' });
    await harness.trpc.tab.activate.mutate({ id: markdown.id });
    await waitFor(
      () => {
        const shell = harness.root.api.shell.peek() as any;
        const panel = shell?.activePanelId ? shell.panels?.[shell.activePanelId] : undefined;
        return panel?.activeTabId === markdown.id;
      },
      { label: 'the markdown tab becoming active' }
    );
    sidebar.workspaceData.set(harness.root.api.shell.peek());
    await waitFor(() => sidebar.activeCollectionTreeId.peek() === null, {
      label: 'no collection for a markdown tab'
    });
    sidebar.refreshFocusedCollection();
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(harness.fakes.toasts).toEqual([]);
  });

  it('reports a refresh that fails against a connection the sidecar does not have', async () => {
    harness.fakes.toasts.length = 0;
    harness.root.api.events.refreshActiveCollection.emit({
      connectionId: 'no-such-connection',
      dbName,
      collectionName: 'orders'
    });
    // The toast's message is the short label, and the server's error is its `detail`.
    await waitFor(
      () =>
        harness.fakes.toasts.some(
          (t) => t.level === 'error' && t.message === 'Failed to refresh collection' && !!t.detail
        ),
      { label: 'the refresh failure toast' }
    );
  });
});

describe('the context menu', () => {
  it('resolves a target for every row kind, and none for anything else', () => {
    sidebar.onContextMenu(connId(), MENU_POSITION);
    expect(sidebar.isMenuOpen.peek()).toBe(true);
    expect(sidebar.activeMenu.peek()?.position).toEqual(MENU_POSITION);
    expect(sidebar.menuTarget.peek()).toMatchObject({
      type: 'connection',
      connectionId,
      connectionName: 'sidebar-sweep'
    });
    expect(sidebar.menuSections.peek().map((section) => section.id)).toEqual([
      'actions',
      'data-operations',
      'settings',
      'destructive'
    ]);

    sidebar.onContextMenu(dbId(), MENU_POSITION);
    expect(sidebar.menuTarget.peek()).toMatchObject({ type: 'database', connectionId, dbName });
    expect(menuItem('create-collection').label).toBe('Create Collection');

    sidebar.onContextMenu(collId('orders'), MENU_POSITION);
    // The collection target carries the analysed schema off the row (case 2 analysed it).
    expect(sidebar.menuTarget.peek()).toMatchObject({
      type: 'collection',
      collectionName: 'orders',
      schema: { sampleSize: expect.any(Number) }
    });

    sidebar.onContextMenu(schemaId('orders'), MENU_POSITION);
    expect(sidebar.menuTarget.peek()).toMatchObject({ type: 'schema', collectionName: 'orders' });
    expect(menuItems().map((entry) => entry.id)).toEqual(['view-schema']);

    // A validation row resolves from the id alone — the parse never consults the tree.
    sidebar.onContextMenu(validationId('orders'), MENU_POSITION);
    expect(sidebar.menuTarget.peek()).toMatchObject({ type: 'validation' });
    expect(menuItems().map((entry) => entry.id)).toEqual(['edit-validation', 'remove-validation']);

    sidebar.onContextMenu(indexesId('orders'), MENU_POSITION);
    expect(sidebar.menuTarget.peek()).toMatchObject({ type: 'indexes' });
    expect(menuItems().map((entry) => entry.id)).toEqual(['create-index', 'refresh']);

    // An index row DOES consult the tree — the name comes from the synced row.
    sidebar.onContextMenu(`index:_id_:${collId('orders')}`, MENU_POSITION);
    expect(sidebar.menuTarget.peek()).toMatchObject({ type: 'index', indexName: '_id_' });

    // Three shapes that resolve to nothing, so the menu that was open stays open — the
    // controller only opens on a resolved target.
    sidebar.closeMenu();
    expect(sidebar.isMenuOpen.peek()).toBe(false);
    // The closed menu is one stable empty array rather than a fresh `[]` per read.
    expect(sidebar.menuSections.peek()).toBe(sidebar.menuSections.peek());
    sidebar.onContextMenu(`index:missing_1:${collId('orders')}`, MENU_POSITION);
    sidebar.onContextMenu('folder:not-a-row', MENU_POSITION);
    sidebar.onContextMenu(`connection:${connectionId}-missing`, MENU_POSITION);
    expect(sidebar.isMenuOpen.peek()).toBe(false);
  });

  it('offers the monitor and user management, and opens the database transfer modals', () => {
    bridge.reset();

    sidebar.onContextMenu(connId(), MENU_POSITION);
    expect(menuItem('cluster-monitor').label).toBe('Cluster Monitor');
    expect(menuItem('user-management').label).toBe('Manage Users');
    clickMenuItem('import-database');
    expect(bridge.menuModals.at(-1)).toEqual({ kind: 'importDatabase', connectionId });

    sidebar.onContextMenu(dbId(), MENU_POSITION);
    clickMenuItem('export-database');
    expect(bridge.menuModals.at(-1)).toEqual({ kind: 'exportDatabase', connectionId, dbName });
  });

  it('offers Connect or Disconnect by the connection’s live status', async () => {
    harness.fakes.toasts.length = 0;
    sidebar.onContextMenu(connId(), MENU_POSITION);
    expect(menuItem('disconnect').label).toBe('Disconnect');

    clickMenuItem('disconnect');
    await waitFor(() => harness.fakes.toasts.some((t) => t.message.startsWith('Disconnected')), {
      label: 'the disconnect toast'
    });
    // The menu closed itself, and the status came back over the push rather than a refetch.
    expect(sidebar.isMenuOpen.peek()).toBe(false);
    await waitFor(() => sidebar.connectionStatuses.peek()[connectionId] === 'offline', {
      label: 'connectionStatus:changed'
    });

    sidebar.onContextMenu(connId(), MENU_POSITION);
    expect(menuItem('connect').label).toBe('Connect');
    clickMenuItem('connect');
    await waitFor(() => sidebar.connectionStatuses.peek()[connectionId] === 'online', {
      label: 'reconnected'
    });
    expect(harness.fakes.toasts.some((t) => t.message === 'Connected to "sidebar-sweep"')).toBe(
      true
    );
  });

  it('says Calculate before there are stats and Recalculate afterwards', async () => {
    harness.fakes.toasts.length = 0;
    sidebar.onContextMenu(dbId(), MENU_POSITION);
    expect(menuItem('calculate-size').label).toBe('Calculate Size');
    clickMenuItem('calculate-size');
    await waitFor(() => harness.fakes.toasts.some((t) => t.message.startsWith('Calculated size')), {
      label: 'calculateDbSize'
    });
    // The Connect in the case above starts a quiet re-check of the open connection, and its
    // refetch can supersede the handler's own. The abort link lets `refetchConnections` wait for
    // the newer fetch, so the toast does not land before the tree has the size; the wait guards it.
    await waitFor(() => databaseRow()?.['sizeStats'] !== undefined, {
      label: 'the size on the database row'
    });
    sidebar.onContextMenu(dbId(), MENU_POSITION);
    expect(menuItem('calculate-size').label).toBe('Recalculate Size');
    expect(sidebar.menuTarget.peek()).toMatchObject({
      sizeStats: { dataSize: expect.any(Number) }
    });

    harness.fakes.toasts.length = 0;
    sidebar.onContextMenu(collId('metrics'), MENU_POSITION);
    expect(menuItem('calculate-stats').label).toBe('Calculate Size');
    clickMenuItem('calculate-stats');
    await waitFor(
      () => harness.fakes.toasts.some((t) => t.message.startsWith('Calculated stats')),
      {
        label: 'calculateCollectionStats'
      }
    );
    await waitFor(() => collectionRow('metrics')?.['sizeStats'] !== undefined, {
      label: 'the stats on the collection row'
    });
    sidebar.onContextMenu(collId('metrics'), MENU_POSITION);
    expect(menuItem('calculate-stats').label).toBe('Recalculate Size');
  });

  /**
   * The three Refresh items are `refreshList`, the same call as the row's button and F5. Since
   * 2e381d59 none of them toasts a success, because the list changing is the answer. So each
   * step changes Mongo through the driver, as mongosh would, and waits for the tree to show it.
   */
  it('refreshes a connection, a database and an index list, and reports a failure', async () => {
    harness.fakes.toasts.length = 0;
    // A connection's refresh also re-checks its OPEN databases, so the database is opened first.
    // The bus opens it without a sync, so only the refresh below can bring the new row in.
    harness.root.api.events.sidebarExpand.emit({ connectionId, dbName });
    await waitFor(() => sidebar.expandedItems.peek().includes(dbId()), {
      label: 'the database open'
    });

    await outsideTheApp((db) => db.createCollection('madeOutsideA'));
    sidebar.onContextMenu(connId(), MENU_POSITION);
    clickMenuItem('refresh');
    await waitFor(() => findNode(collId('madeOutsideA')) !== undefined, {
      label: 'refreshConnection'
    });
    // The button's tooltip says when the list was checked.
    expect(refreshButtonOf(requireNode(connId()))?.props['label']).toContain('last checked');

    await outsideTheApp((db) => db.createCollection('madeOutsideB'));
    sidebar.onContextMenu(dbId(), MENU_POSITION);
    clickMenuItem('refresh');
    await waitFor(() => findNode(collId('madeOutsideB')) !== undefined, {
      label: 'refreshDatabase'
    });

    await outsideTheApp((db) =>
      db.collection('orders').createIndex({ region: 1 }, { name: 'region_1' })
    );
    sidebar.onContextMenu(indexesId('orders'), MENU_POSITION);
    clickMenuItem('refresh');
    await waitFor(
      () =>
        (collectionRow('orders')?.['indexes'] ?? []).some(
          (index: any) => index.name === 'region_1'
        ),
      { label: 'refreshIndexes' }
    );
    expect(harness.fakes.toasts).toEqual([]);

    // A pinned row builds its own target, so it is also the cheapest way to aim an action at
    // a connection the sidecar does not have: the write rejects and the handler's own catch
    // reports it, with the server's error as the toast's `detail`.
    // The menu reads the collection's details from the cache first.
    await sidebar.onPinnedContextMenu(
      { connectionId: 'no-such-connection', dbName: 'x', collectionName: 'y' },
      MENU_POSITION
    );
    expect(sidebar.menuTarget.peek()).toMatchObject({
      type: 'collection',
      schema: undefined,
      sizeStats: undefined
    });
    clickMenuItem('calculate-stats');
    await waitFor(
      () =>
        harness.fakes.toasts.some(
          (t) => t.level === 'error' && t.message === 'Failed to calculate stats' && !!t.detail
        ),
      { label: 'the failure toast' }
    );
  });

  it('hands every eager-JSX modal the row it was opened on', async () => {
    bridge.reset();
    harness.fakes.modals.opened.length = 0;

    sidebar.onContextMenu(connId(), MENU_POSITION);
    clickMenuItem('edit');
    // Edit reads the safe view first, then opens with it.
    await waitFor(() => bridge.menuModals.at(-1)?.kind === 'editConnection', {
      label: 'the editor opening with the profile view'
    });
    expect(bridge.menuModals.at(-1)).toMatchObject({
      kind: 'editConnection',
      profile: { id: connectionId, availability: 'available' }
    });
    sidebar.onContextMenu(connId(), MENU_POSITION);
    clickMenuItem('create-database');
    expect(bridge.menuModals.at(-1)).toEqual({
      kind: 'createDatabase',
      connectionId,
      connectionName: 'sidebar-sweep'
    });

    sidebar.onContextMenu(dbId(), MENU_POSITION);
    clickMenuItem('create-collection');
    expect(bridge.menuModals.at(-1)).toEqual({
      kind: 'createCollection',
      connectionId,
      connectionName: 'sidebar-sweep',
      dbName
    });
    sidebar.onContextMenu(dbId(), MENU_POSITION);
    clickMenuItem('import-collection');
    expect(bridge.menuModals.at(-1)).toEqual({
      kind: 'importCollectionToDatabase',
      connectionId,
      dbName
    });
    sidebar.onContextMenu(dbId(), MENU_POSITION);
    clickMenuItem('rename-database');
    expect(bridge.menuModals.at(-1)).toEqual({
      kind: 'renameDatabase',
      connectionId,
      connectionName: 'sidebar-sweep',
      currentDbName: dbName
    });

    const collection = { connectionId, dbName, collectionName: 'orders' };
    for (const [itemId, expected] of [
      ['import-collection', { kind: 'importIntoCollection', ...collection }],
      ['export-collection', { kind: 'exportCollection', ...collection }],
      ['generate-data', { kind: 'generateData', ...collection }],
      [
        'rename-collection',
        {
          kind: 'renameCollection',
          connectionId,
          connectionName: 'sidebar-sweep',
          dbName,
          currentCollectionName: 'orders'
        }
      ],
      [
        'validation-rules',
        {
          kind: 'validationRules',
          connectionId,
          connectionName: 'sidebar-sweep',
          dbName,
          collectionName: 'orders'
        }
      ]
    ] as const) {
      sidebar.onContextMenu(collId('orders'), MENU_POSITION);
      clickMenuItem(itemId);
      expect(bridge.menuModals.at(-1)).toEqual(expected);
    }

    // The three opens that have a registry entry go through `deps.modals` instead — the P
    // mechanism, and the same call a modal-owning controller makes.
    sidebar.onContextMenu(collId('orders'), MENU_POSITION);
    clickMenuItem('create-index');
    expect(harness.fakes.modals.opened.at(-1)).toEqual({
      id: 'create-index',
      props: { connectionId, connectionName: 'sidebar-sweep', dbName, collectionName: 'orders' }
    });
    sidebar.onContextMenu(collId('orders'), MENU_POSITION);
    clickMenuItem('snippet-customize');
    expect(harness.fakes.modals.opened.at(-1)).toEqual({ id: 'snippets', props: {} });

    // The schema modal is the same request from two rows — the collection menu and the child.
    bridge.reset();
    sidebar.onContextMenu(collId('orders'), MENU_POSITION);
    clickMenuItem('analyze-schema');
    sidebar.onContextMenu(schemaId('orders'), MENU_POSITION);
    clickMenuItem('view-schema');
    expect(bridge.schemaModals).toEqual([collection, collection]);
  });

  it('asks before anything destructive, and does nothing when the answer is no', async () => {
    harness.fakes.confirm.answer = false;
    harness.fakes.confirm.asked.length = 0;
    harness.fakes.toasts.length = 0;

    // A connection's Delete opens its own confirmation, not the confirm.
    bridge.reset();
    sidebar.onContextMenu(connId(), MENU_POSITION);
    clickMenuItem('delete');
    expect(bridge.menuModals.at(-1)).toEqual({
      kind: 'deleteConnection',
      connectionId,
      connectionName: expect.any(String)
    });
    sidebar.onContextMenu(dbId(), MENU_POSITION);
    clickMenuItem('drop-database');
    sidebar.onContextMenu(collId('archive'), MENU_POSITION);
    clickMenuItem('clear-collection');
    sidebar.onContextMenu(collId('archive'), MENU_POSITION);
    clickMenuItem('delete');
    sidebar.onContextMenu(`index:_id_:${collId('orders')}`, MENU_POSITION);
    clickMenuItem('drop');
    sidebar.onContextMenu(validationId('orders'), MENU_POSITION);
    clickMenuItem('remove-validation');

    await waitFor(() => harness.fakes.confirm.asked.length === 5, {
      label: 'five confirmations asked'
    });
    expect(harness.fakes.confirm.asked.map((ask) => ask.title)).toEqual([
      'Drop Database',
      'Clear Collection',
      'Delete Collection',
      'Drop Index',
      'Remove Validation'
    ]);
    // Nothing ran, so nothing toasted and the tree is intact.
    expect(harness.fakes.toasts).toEqual([]);
    await harness.root.api.refetchConnections();
    expect(findNode(collId('archive'))).toBeDefined();
    expect(findNode(dbId())).toBeDefined();

    harness.fakes.confirm.answer = true;
  });

  it('clears, drops and rebuilds for real once the answer is yes', async () => {
    harness.fakes.toasts.length = 0;

    // Two documents, then one — the toast's plural is built from the write's own result,
    // before the tree re-read lands.
    sidebar.onContextMenu(collId('scratchClear'), MENU_POSITION);
    clickMenuItem('clear-collection');
    await waitFor(
      () =>
        harness.fakes.toasts.some((t) =>
          t.message.startsWith('Cleared 2 documents from "scratchClear"')
        ),
      { label: 'clearCollection (plural)' }
    );
    sidebar.onContextMenu(collId('scratchSingle'), MENU_POSITION);
    clickMenuItem('clear-collection');
    await waitFor(
      () =>
        harness.fakes.toasts.some((t) =>
          t.message.startsWith('Cleared 1 document from "scratchSingle"')
        ),
      { label: 'clearCollection (singular)' }
    );

    // A dropped collection leaves the tree.
    sidebar.onContextMenu(collId('scratchDrop'), MENU_POSITION);
    clickMenuItem('delete');
    await waitFor(() => findNode(collId('scratchDrop')) === undefined, {
      label: 'deleteCollection'
    });
    expect(
      harness.fakes.toasts.some((t) =>
        t.message.startsWith('Collection "scratchDrop" deleted from "sidebar-sweep')
      )
    ).toBe(true);

    // An index the app itself created, rebuilt and then dropped through its own menu.
    await harness.trpc.connectionTree.createIndex.mutate({
      connectionId,
      dbName,
      collectionName: 'scratchIndex',
      keys: { total: 1 },
      options: { name: 'total_1' }
    });
    await refreshIndexes(harness.trpc, connectionId, dbName, 'scratchIndex');
    await harness.root.api.refetchConnections();
    // Waited, not read: the refetch resolves on the request and the row this reads is rebuilt
    // behind it (CI-only failure, 2026-08-19).
    await waitFor(
      () =>
        (collectionRow('scratchIndex')?.['indexes'] ?? []).some(
          (index: any) => index.name === 'total_1'
        ),
      { label: 'the created index on the row' }
    );
    // An index row names its index.
    const indexRow = `index:total_1:${collId('scratchIndex')}`;

    harness.fakes.toasts.length = 0;
    sidebar.onContextMenu(indexRow, MENU_POSITION);
    clickMenuItem('rebuild');
    await waitFor(
      () => harness.fakes.toasts.some((t) => t.message.startsWith('Index "total_1" rebuilt')),
      { label: 'rebuildIndex' }
    );
    sidebar.onContextMenu(indexRow, MENU_POSITION);
    clickMenuItem('drop');
    await waitFor(
      () => harness.fakes.toasts.some((t) => t.message.startsWith('Index "total_1" dropped')),
      { label: 'dropIndex' }
    );

    // Validation removed from the row it was set on — two writes and one refresh.
    await harness.trpc.connectionTree.updateCollectionValidation.mutate({
      connectionId,
      dbName,
      collectionName: 'scratchRules',
      validator: { $jsonSchema: { bsonType: 'object' } },
      validationLevel: 'strict',
      validationAction: 'error'
    });
    await syncCollections();
    await waitFor(() => findNode(validationId('scratchRules')) !== undefined, {
      label: 'the validation row arriving in the tree'
    });
    harness.fakes.toasts.length = 0;
    sidebar.onContextMenu(validationId('scratchRules'), MENU_POSITION);
    clickMenuItem('remove-validation');
    await waitFor(
      () =>
        harness.fakes.toasts.some((t) => t.message === 'Validation removed from "scratchRules"'),
      { label: 'removeValidation' }
    );
    await waitFor(() => findNode(validationId('scratchRules')) === undefined, {
      label: 'the validation row leaving the tree'
    });
  });

  it('pins a collection and unpins it', async () => {
    harness.fakes.toasts.length = 0;
    sidebar.onContextMenu(collId('metrics'), MENU_POSITION);
    expect(menuItem('pin').label).toBe('Pin');
    clickMenuItem('pin');
    await waitFor(() => harness.fakes.toasts.some((t) => t.message === 'Pinned "metrics"'), {
      label: 'the pin'
    });
    await waitFor(
      () => sidebar.pinnedCollections.peek().some((row: any) => row.collectionName === 'metrics'),
      { label: 'the pinned list' }
    );

    // The same row now offers Unpin instead.
    sidebar.onContextMenu(collId('metrics'), MENU_POSITION);
    expect(menuItem('unpin').label).toBe('Unpin');
    clickMenuItem('unpin');
    await waitFor(() => harness.fakes.toasts.some((t) => t.message === 'Unpinned "metrics"'), {
      label: 'the unpin'
    });

    // Five pins over the wire, and the tree learns about every one of them on its own:
    // `pinCollection` broadcasts `pinnedCollections:added`, so a pin made in the UI reaches every
    // window. The pinned describe below uses these rows.
    for (const name of ['orders', 'invoices', 'archive', 'audit', 'sessions']) {
      await harness.trpc.providerCatalog.pin.mutate({
        connectionId: connectionId,
        locator: {
          providerId: 'mongodb',
          version: 1,
          kind: 'collection',
          database: dbName,
          collection: name
        }
      });
    }
    await waitFor(() => sidebar.pinnedCollections.peek().length === 5, {
      label: 'pinnedCollections:added reaching the tree'
    });
  });

  it('toasts a pin that fails', async () => {
    // The pin handler's catch arm. The procedure has no real failure a client can cause, so
    // this is the injected-fault seam, with a server error response as the wire carries one.
    bridge.reset();
    harness.fakes.toasts.length = 0;
    harness.faults.failNext('providerCatalog.pin', serverErrorResponse('disk is on fire'));

    sidebar.onContextMenu(collId('metrics'), MENU_POSITION);
    expect(menuItem('pin').label).toBe('Pin');
    clickMenuItem('pin');
    // The fault's text is the toast's `detail`, under the short label.
    await waitFor(
      () =>
        harness.fakes.toasts.some(
          (t) =>
            t.level === 'error' &&
            t.message === 'Failed to pin collection' &&
            t.detail?.includes('disk is on fire') === true
        ),
      { label: 'the pin failure toast' }
    );
    expect(bridge.menuModals).toEqual([]);
    harness.faults.clear();
  });

  it('opens a collection and a snippet from the menu, unless a tab is already being created', async () => {
    const tabKeys = () => new Set(harness.root.api.tabs.items.peek().map((item) => item.key));
    const before = tabKeys();

    sidebar.onContextMenu(collId('audit'), MENU_POSITION);
    // Twice in the same turn: `addTabPending` goes up synchronously inside the first call, so
    // the second returns before it creates a duplicate. The handler is taken once because the
    // first call CLOSES the menu — which is what a fast double click on the row hands the
    // component too.
    const open = menuItem('open-collection').onClick;
    open?.();
    open?.();
    await waitFor(() => [...tabKeys()].some((key) => !before.has(key)), {
      label: 'the menu’s Open'
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect([...tabKeys()].filter((key) => !before.has(key))).toHaveLength(1);

    // A snippet row opens the same tab with the snippet's code instead of the default query —
    // and carries the same guard, without the menu closing behind it.
    const afterOpen = tabKeys();
    sidebar.onContextMenu(collId('audit'), MENU_POSITION);
    const snippet = menuItems().find(
      (entry) =>
        entry.id.startsWith('snippet-') && !entry.separator && entry.id !== 'snippet-customize'
    );
    expect(snippet).toBeDefined();
    snippet?.onClick?.();
    snippet?.onClick?.();
    await waitFor(() => [...tabKeys()].some((key) => !afterOpen.has(key)), {
      label: 'the snippet’s tab'
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect([...tabKeys()].filter((key) => !afterOpen.has(key))).toHaveLength(1);
    const snippetTab = [...tabKeys()].find((key) => !afterOpen.has(key))!;
    const record = await harness.trpc.tab.get.query({ id: snippetTab });
    expect(record?.type === 'query' && record.code).toContain('audit');
  });

  it('drops a database it created, once the confirm comes back yes', async () => {
    const scratchDb = `${dbName}_scratch`;
    await harness.trpc.connectionTree.createDatabase.mutate({
      connectionId,
      dbName: scratchDb,
      collectionName: 'seed'
    });
    await refreshDatabases(harness.trpc, connectionId);
    await harness.root.api.refetchConnections();
    // Waited, not read: the refetch resolves on the root's subscription and the tree this file
    // reads catches up behind it. Same class as every other stale read in this file.
    await waitFor(() => findNode(dbId(scratchDb)) !== undefined, {
      label: 'the new database in the tree'
    });

    harness.fakes.toasts.length = 0;
    sidebar.onContextMenu(dbId(scratchDb), MENU_POSITION);
    clickMenuItem('drop-database');
    await waitFor(
      () =>
        harness.fakes.toasts.some(
          (t) => t.message === `Database "${scratchDb}" dropped from "sidebar-sweep"`
        ),
      { label: 'dropDatabase' }
    );
    await waitFor(() => findNode(dbId(scratchDb)) === undefined, {
      label: 'the database leaving the tree'
    });
  });
});

describe('drag and drop', () => {
  it('offers a copy drop zone only where a copy can land', () => {
    // Dragging a collection or a database is a COPY gesture, and a row that resolves to a
    // connection or a DIFFERENT database is a target. A collection row stands for its database,
    // so `ledger` in the alt db is a legitimate destination for a collection in the primary one.
    expect(sidebar.overrideDropZone(collId('orders'), dbId(altDbName))).toBe('on');
    expect(sidebar.overrideDropZone(dbId(), `connection:${lazyId}`)).toBe('on');
    expect(sidebar.overrideDropZone(collId('orders'), collId('ledger', altDbName))).toBe('on');
    // Dragging something that is NOT a copy source answers `null` — no opinion, so the Tree keeps
    // the reorder geometry connections and folders have always had.
    expect(sidebar.overrideDropZone(connId(), dbId())).toBeNull();
    expect(sidebar.overrideDropZone(`folder:${folderId}`, dbId())).toBeNull();
  });

  /**
   * `'none'` and `null` are different answers: `null` means "not my gesture, let the Tree decide",
   * while `'none'` means "this IS a copy drag and this row refuses it", which is what stops a row
   * lighting up for a drop that would do nothing.
   *
   * Copying a collection into the database it already lives in is that case
   * (`resolveDragCopyDestination` returns null for a same-connection, same-database target).
   */
  it('refuses, rather than ignores, a copy that would land where it started', () => {
    expect(sidebar.overrideDropZone(collId('orders'), collId('invoices'))).toBe('none');
    expect(sidebar.overrideDropZone(collId('orders'), dbId())).toBe('none');
    expect(sidebar.overrideDropZone(dbId(), `connection:${connectionId}`)).toBe('none');
    // The root band is refused for the same reason and by name: a collection has no root level
    // to be copied to, so unrolling it promised a drop nothing would honour.
    expect(sidebar.overrideDropZone(collId('orders'), '__root_drop__')).toBe('none');
  });

  it('turns a cross-database drop into the copy modals', () => {
    bridge.reset();

    // A collection onto another database is a copy…
    sidebar.onDragEnd(collId('orders'), dbId(altDbName));
    expect(bridge.collectionCopies).toEqual([
      {
        connectionId,
        dbName,
        collectionName: 'orders',
        targetConnectionId: connectionId,
        targetDbName: altDbName
      }
    ]);

    // …and a database onto another connection is the other one.
    sidebar.onDragEnd(dbId(), `connection:${lazyId}`);
    expect(bridge.databaseCopies).toEqual([{ connectionId, dbName, targetConnectionId: lazyId }]);

    // Neither fires when the drop lands where the row already is: same connection AND same
    // database for a collection, the same connection for a database.
    bridge.reset();
    sidebar.onDragEnd(collId('orders'), collId('invoices'));
    sidebar.onDragEnd(dbId(), dbId(altDbName));
    sidebar.onDragEnd(collId('orders'), '__root_drop__');
    expect(bridge.collectionCopies).toEqual([]);
    expect(bridge.databaseCopies).toEqual([]);
  });

  it('reparents and reorders the connection rows through the tree model', async () => {
    const rows = () => sidebar.connectionsTree.peek() as unknown as Record<string, any>[];
    const rowFor = (id: string) => rows().find((row) => row['itemId'] === id);
    /** The root children, in sort order — a folder as `folder:<id>`, a connection as its id. */
    const orderOf = (
      list: { parentId?: string | null; sortOrder: number; itemId?: string | null; id: string }[]
    ) =>
      list
        .filter((row) => (row.parentId ?? null) === null)
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .map((row) => row.itemId ?? `folder:${row.id}`)
        // The navigation cases left a few connection rows behind; only the relative order of
        // these three is what a drop decides.
        .filter((id) => id === `folder:${folderId}` || id === lazyId || id === connectionId)
        .join(' > ');

    /**
     * `moveNodeWrite` is fire-and-forget, so a second drop can leave before the first write has
     * landed, which is why this waits on the exact order rather than on a comparison that the
     * pre-write state already satisfies. (`sidebarTree.moveNode` is one atomic write, so two rows
     * never share a `sortOrder`; the case below guards that.)
     */
    const settleOrder = async (expected: string[], label: string) => {
      const wanted = expected.join(' > ');
      await waitForServer(
        async () =>
          orderOf(await harness.trpc.sidebarTree.getBySection.query({ section: 'connections' })) ===
          wanted,
        { label: `${label} (sidecar)` }
      );
      await waitFor(() => orderOf(rows() as never) === wanted, { label: `${label} (tree)` });
    };

    // Dropping ON a folder reparents.
    sidebar.onDragEnd(connId(), `folder:${folderId}`, 'on');
    await waitForServer(
      async () =>
        (await harness.trpc.sidebarTree.getBySection.query({ section: 'connections' })).some(
          (row) => row.itemId === connectionId && row.parentId === folderId
        ),
      { label: 'moveNode into the folder' }
    );
    await waitFor(() => rowFor(connectionId)?.['parentId'] === folderId, {
      label: 'the reparent in the tree'
    });

    // `__root_drop__` puts it back at the top level, appended last.
    sidebar.onDragEnd(connId(), '__root_drop__');
    await settleOrder([`folder:${folderId}`, lazyId, connectionId], 'moveNode to the root');

    // A drop BEFORE a sibling inserts at its index; AFTER inserts past it.
    sidebar.onDragEnd(connId(), `connection:${lazyId}`, 'before');
    await settleOrder([`folder:${folderId}`, connectionId, lazyId], 'reorder before');
    sidebar.onDragEnd(connId(), `connection:${lazyId}`, 'after');
    await settleOrder([`folder:${folderId}`, lazyId, connectionId], 'reorder after');

    // Three shapes that return before writing anything: an id that resolves to no node, a
    // drop onto one, and a folder dropped into its own subfolder.
    sidebar.createFolder('connections', folderId);
    await waitFor(() => rows().some((row) => row['parentId'] === folderId), {
      label: 'the subfolder row'
    });
    const child = rows().find((row) => row['parentId'] === folderId)!;
    const before = rows().map((row) => `${row['id']}:${row['parentId']}:${row['sortOrder']}`);
    sidebar.onDragEnd('__root_drop__', connId());
    sidebar.onDragEnd(connId(), 'connection:not-a-connection');
    sidebar.onDragEnd(`folder:${folderId}`, `folder:${child['id']}`, 'on');
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(rows().find((row) => row['id'] === folderId)?.['parentId'] ?? null).toBeNull();
    expect(rows().map((row) => `${row['id']}:${row['parentId']}:${row['sortOrder']}`)).toEqual(
      before
    );
  });
});

describe('two drops in the same turn', () => {
  it('never leaves two rows sharing a sort order', async () => {
    // The regression for the interleaving bug: `moveNodeWrite` is fire-and-forget, so these
    // two requests overlap by construction. Each one is a single atomic write now
    // (`sidebarTree.moveNode` → `moveAndReorder`), so whichever lands last wins CLEANLY —
    // before the fix the second request's updates landed between the first's and left two
    // connections at the same `sortOrder`, after which the order was whatever SQLite returned.
    sidebar.onDragEnd(connId(), `connection:${lazyId}`, 'before');
    sidebar.onDragEnd(connId(), `connection:${lazyId}`, 'after');

    await waitForServer(
      async () => {
        const rows = await harness.trpc.sidebarTree.getBySection.query({ section: 'connections' });
        const roots = rows.filter((row) => (row.parentId ?? null) === null);
        const orders = roots.map((row) => row.sortOrder);
        return orders.length === new Set(orders).size;
      },
      { label: 'distinct sort orders' }
    );

    const rows = await harness.trpc.sidebarTree.getBySection.query({ section: 'connections' });
    const roots = rows.filter((row) => (row.parentId ?? null) === null);
    expect(new Set(roots.map((row) => row.sortOrder)).size).toBe(roots.length);
    // And the winner is a real ordering, not a partially-applied one: every root child holds
    // its own index in the list the last drop sent.
    expect(
      [...roots].sort((a, b) => a.sortOrder - b.sortOrder).map((row) => row.sortOrder)
    ).toEqual(roots.map((_, index) => index));
  });
});

describe('the favorites, pinned and section headers', () => {
  const tabKeys = () => new Set(harness.root.api.tabs.items.peek().map((item) => item.key));

  it('opens a favorite query, its markdown sibling, and the tab it already has', async () => {
    const favorite = await harness.trpc.favoriteQueries.add.mutate({
      type: 'query',
      name: 'Recent orders',
      code: "db.collection('orders').find({})",
      connectionId,
      dbName
    });
    const markdown = await harness.trpc.favoriteQueries.add.mutate({
      type: 'markdown',
      name: 'Runbook',
      code: '# notes'
    });
    // `favoriteQueries.add` broadcasts nothing — the app's own writer refreshes its window —
    // so the arrangement asks through the same refresh the app uses.
    await favoriteQueriesQuery.invalidate();
    await waitFor(() => sidebar.favoriteQueries.peek().length >= 2, {
      label: 'the favourites list'
    });
    const rowFor = (id: string) => sidebar.favoriteQueries.peek().find((row: any) => row.id === id);

    const before = tabKeys();
    await sidebar.onOpenQuery(rowFor(favorite.id));
    await waitFor(() => [...tabKeys()].some((key) => !before.has(key)), {
      label: 'the favourite’s tab'
    });
    const opened = [...tabKeys()].filter((key) => !before.has(key));
    expect(opened).toHaveLength(1);
    // The write stamps `lastUsedAt`, which is what orders the section.
    await waitForServer(
      async () =>
        (await harness.trpc.favoriteQueries.getAll.query()).some(
          (row: any) => row.id === favorite.id && row.lastUsedAt
        ),
      { label: 'favoriteQueries.updateLastUsed' }
    );

    // Opening it a second time finds the tab it already has and activates that instead —
    // which is what the pushed workspace refetch is for.
    const beforeSecond = tabKeys();
    await sidebar.onOpenQuery(rowFor(favorite.id));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(tabKeys()).toEqual(beforeSecond);

    // A markdown favourite takes the third arm and creates a markdown tab.
    await sidebar.onOpenQuery(rowFor(markdown.id));
    await waitFor(() => [...tabKeys()].some((key) => !beforeSecond.has(key)), {
      label: 'the markdown tab'
    });

    // Removing one toasts after BOTH lists have been re-read.
    harness.fakes.toasts.length = 0;
    await sidebar.onRemoveFavorite(markdown.id);
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'success',
      message: 'Removed from favorites'
    });
    await waitFor(
      () => !sidebar.favoriteQueries.peek().some((row: any) => row.id === markdown.id),
      { label: 'the favourite leaving the list' }
    );
  });

  it('opens a pinned collection, menus it from the row, and unpins it', async () => {
    await waitFor(() => sidebar.pinnedCollections.peek().length > 0, { label: 'the pinned list' });
    const pinned = sidebar.pinnedCollections
      .peek()
      .find((row: any) => row.collectionName === 'orders');
    expect(pinned).toBeDefined();

    const before = tabKeys();
    await sidebar.onOpenPinnedCollection(connectionId, dbName, 'orders', 'Pinned orders');
    await waitFor(() => [...tabKeys()].some((key) => !before.has(key)), {
      label: 'the pinned row’s tab'
    });

    // The row's own context menu resolves a collection target with whatever the SYNCED row
    // knows — both optional halves present here, where the failure case above had neither.
    await harness.trpc.connectionTree.calculateCollectionStats.mutate({
      connectionId,
      dbName,
      collectionName: 'orders'
    });
    await harness.root.api.refetchConnections();
    // The menu reads the collection's details from the cache first.
    await sidebar.onPinnedContextMenu(pinned, MENU_POSITION);
    expect(sidebar.menuTarget.peek()).toMatchObject({
      type: 'collection',
      collectionName: 'orders',
      schema: { sampleSize: expect.any(Number) },
      sizeStats: { documentCount: expect.any(Number) }
    });
    sidebar.closeMenu();

    // The section's own unpin has no try/catch — the menu's version wraps this one.
    harness.fakes.toasts.length = 0;
    await sidebar.onUnpin(connectionId, dbName, 'orders');
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      message: 'Unpinned "orders"'
    });
    expect(
      sidebar.pinnedCollections.peek().some((row: any) => row.collectionName === 'orders')
    ).toBe(false);
  });

  it('offers Copy Name and Unpin only on a pin whose collection was dropped', async () => {
    await outsideTheApp((db) => db.createCollection('pinGone'));
    await syncCollections();
    await harness.trpc.providerCatalog.pin.mutate({
      connectionId,
      locator: {
        providerId: 'mongodb',
        version: 1,
        kind: 'collection',
        database: dbName,
        collection: 'pinGone'
      }
    });
    await waitFor(
      () => sidebar.pinnedCollections.peek().some((row: any) => row.collectionName === 'pinGone'),
      { label: 'the new pin' }
    );
    const pinned = sidebar.pinnedCollections
      .peek()
      .find((row: any) => row.collectionName === 'pinGone');

    // Dropped in mongosh, and the database's list read again: the server no longer lists it.
    await outsideTheApp((db) => db.collection('pinGone').drop());
    await syncCollections();
    await sidebar.onPinnedContextMenu(pinned, MENU_POSITION);
    expect(sidebar.menuTarget.peek()).toMatchObject({ pinned: true, unavailable: true });
    expect(menuItems().map((item) => item.id)).toEqual(['copy-name', 'unpin']);

    harness.fakes.toasts.length = 0;
    clickMenuItem('unpin');
    await waitFor(() => harness.fakes.toasts.some((t) => t.message === 'Unpinned "pinGone"'), {
      label: 'the unpin'
    });
    expect(
      sidebar.pinnedCollections.peek().some((row: any) => row.collectionName === 'pinGone')
    ).toBe(false);
  });

  it('collapses a section optimistically and persists the whole map', async () => {
    expect(sidebar.collapsedSections.peek()).toMatchObject({
      favorites: false,
      pinned: false,
      connections: false
    });

    // The patch is applied to the shared `uiState.get` cache before the write leaves, so the
    // header flips in the same turn as the click.
    sidebar.toggleSection('favorites');
    expect(sidebar.collapsedSections.peek().favorites).toBe(true);
    await waitForServer(
      async () => (await harness.trpc.uiState.get.query())?.collapsedSections?.favorites === true,
      { label: 'uiState.updateCollapsedSections' }
    );
    // The other two are carried through untouched — the write sends the whole map.
    expect(sidebar.collapsedSections.peek()).toMatchObject({ pinned: false, connections: false });

    sidebar.toggleSection('favorites');
    expect(sidebar.collapsedSections.peek().favorites).toBe(false);
    await waitForServer(
      async () => (await harness.trpc.uiState.get.query())?.collapsedSections?.favorites === false,
      { label: 'uiState.updateCollapsedSections (back)' }
    );
  });
});

describe('the hover preview cards', () => {
  /** Hover a row and wait out the 600ms delay. The rect is a thunk the timer calls. */
  async function hover(itemId: string) {
    sidebar.clearHover();
    sidebar.startHover(itemId, () => ({}) as DOMRect);
    await waitFor(() => sidebar.hoveredNode.peek()?.itemId === itemId, {
      label: `the hover card for ${itemId}`
    });
    return sidebar.hoveredPreviewData.peek();
  }

  it('measures the row when the card shows, not when the pointer arrives', async () => {
    let measured = 0;
    sidebar.clearHover();
    sidebar.startHover(connId(), () => {
      measured += 1;
      return {} as DOMRect;
    });
    // Nothing yet: the 600ms timer owns both the card and the measurement, because a row can
    // move while the pointer rests on it.
    expect(sidebar.hoveredNode.peek()).toBeNull();
    expect(measured).toBe(0);
    await waitFor(() => sidebar.hoveredNode.peek() !== null, { label: 'the hover delay' });
    expect(measured).toBe(1);

    // The same row again is a no-op rather than a re-arm.
    sidebar.startHover(connId(), () => {
      measured += 1;
      return {} as DOMRect;
    });
    expect(measured).toBe(1);

    sidebar.clearHover();
    expect(sidebar.hoveredNode.peek()).toBeNull();
    expect(sidebar.hoveredPreviewData.peek()).toBeNull();

    // Moving to a DIFFERENT row while the timer is armed supersedes it, so only the row the
    // pointer settled on ever gets a card…
    sidebar.startHover(dbId(), () => ({}) as DOMRect);
    sidebar.startHover(collId('orders'), () => ({}) as DOMRect);
    await waitFor(() => sidebar.hoveredNode.peek() !== null, { label: 'the superseded hover' });
    expect(sidebar.hoveredNode.peek()?.itemId).toBe(collId('orders'));

    // …and leaving the tree before the delay is up cancels it entirely.
    sidebar.clearHover();
    sidebar.startHover(dbId(), () => ({}) as DOMRect);
    sidebar.clearHover();
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(sidebar.hoveredNode.peek()).toBeNull();
  });

  it('builds a card for each row kind, and none for a row the tree cannot answer for', async () => {
    expect(await hover(connId())).toMatchObject({
      type: 'connection',
      data: { connectionName: 'sidebar-sweep', databaseCount: expect.any(Number) }
    });
    expect(await hover(dbId())).toMatchObject({
      type: 'database',
      data: { dbName, collectionCount: expect.any(Number) }
    });
    expect(await hover(collId('orders'))).toMatchObject({
      type: 'collection',
      data: { collectionName: 'orders', documentCount: expect.any(Number), writeProtected: false }
    });
    expect(await hover(indexesId('orders'))).toMatchObject({
      type: 'indexes',
      data: { collectionName: 'orders', indexes: expect.any(Array) }
    });
    expect(await hover(`index:_id_:${collId('orders')}`)).toMatchObject({
      type: 'index',
      data: { indexName: '_id_' }
    });
    expect(await hover(schemaId('orders'))).toMatchObject({
      type: 'schema',
      data: { collectionName: 'orders', fields: expect.any(Array) }
    });

    // Every kind's "the row is not in the tree" arm answers with no card at all.
    expect(await hover('connection:ghost')).toBeNull();
    expect(await hover(dbId('ghost-db'))).toBeNull();
    expect(await hover(collId('ghost'))).toBeNull();
    expect(await hover(indexesId('ghost'))).toBeNull();
    expect(await hover(schemaId('ghost'))).toBeNull();
    expect(await hover(`index:missing_1:${collId('orders')}`)).toBeNull();
    sidebar.clearHover();
  });
});

describe('the rows and ids that resolve to nothing', () => {
  it('answers with no target, no card and no write', async () => {
    // An `index:` id whose position is not a number is no child row (`@shared/tree/treeChildIds`).
    sidebar.closeMenu();
    sidebar.onContextMenu(`index:abc:${collId('orders')}`, MENU_POSITION);
    expect(sidebar.isMenuOpen.peek()).toBe(false);

    // The preview builder has the same three shapes, and each answers `null` rather than
    // throwing on a half-formed id.
    const hover = async (itemId: string) => {
      sidebar.clearHover();
      sidebar.startHover(itemId, () => ({}) as DOMRect);
      await waitFor(() => sidebar.hoveredNode.peek()?.itemId === itemId, { label: itemId });
      return sidebar.hoveredPreviewData.peek();
    };
    expect(await hover(`index:abc:${collId('orders')}`)).toBeNull();
    expect(await hover('collection:only-one-part')).toBeNull();
    expect(await hover(`folder:${folderId}`)).toBeNull();
    sidebar.clearHover();

    // An expansion change that toggles NOTHING (the same list back) returns before it writes
    // or persists anything.
    const expanded = sidebar.expandedItems.peek();
    sidebar.onExpandedItemsChange([...expanded]);
    expect(sidebar.expandedItems.peek()).toBe(expanded);

    // A drag whose OVER row is not a folder or a connection resolves to no node at all, so
    // the reorder returns before it writes. A `folder:` id resolves by string surgery rather
    // than by lookup, so an id with no row behind it gets past that and is caught by the
    // row checks instead — on either side of the drag.
    const rows = () => sidebar.connectionsTree.peek() as unknown as Record<string, any>[];
    const snapshot = rows().map((row) => `${row['id']}:${row['parentId']}:${row['sortOrder']}`);
    sidebar.onDragEnd(`folder:${folderId}`, collId('orders'));
    sidebar.onDragEnd('folder:no-such-node', connId());
    sidebar.onDragEnd(connId(), 'folder:no-such-node');
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(rows().map((row) => `${row['id']}:${row['parentId']}:${row['sortOrder']}`)).toEqual(
      snapshot
    );
  });

  it('deletes a connection from its confirmation, and the list and the tree drop it', async () => {
    // The dialog's own cases are in deleteConnection.client.integration.test.ts; this one holds the sidebar's half:
    // the one providerProfiles:invalidate re-reads the list and the tree.
    bridge.reset();
    sidebar.onContextMenu(`connection:${lazyId}`, MENU_POSITION);
    clickMenuItem('delete');
    const request = bridge.menuModals.at(-1);
    expect(request).toEqual({
      kind: 'deleteConnection',
      connectionId: lazyId,
      connectionName: 'sidebar-lazy'
    });
    const dialog = await openModal<DeleteApi, 'delete-connection'>(harness, 'delete-connection', {
      connectionId: lazyId,
      connectionName: 'sidebar-lazy'
    });
    await waitFor(() => dialog.ready.peek(), { label: 'the counts read' });
    await dialog.submit();
    await waitFor(
      () =>
        harness.fakes.toasts.some(
          (t) => t.message === 'Connection "sidebar-lazy" deleted successfully'
        ),
      { label: 'deleteConnection' }
    );
    await waitFor(() => !sidebar.connections.peek().some((row: any) => row.id === lazyId), {
      label: 'the list dropping it'
    });
    await waitFor(
      () =>
        !(sidebar.connectionsTree.peek() as unknown as Record<string, any>[]).some(
          (row) => row['itemId'] === lazyId
        ),
      { label: 'the tree row leaving with it' }
    );
  });
});

describe('the empty state', () => {
  it('owns the no-connections panel until the first connection lands', async () => {
    // Its own sidecar: the panel exists only while the connection list is empty, and every
    // other case in this file has spent the shared one.
    const empty = await createIntegrationHarness({ isolate: true });
    try {
      const bar = empty.root.api.ensureSidebar();
      const recorder = playBridge(bar);
      await waitFor(() => bar.isLoading.peek() === false, { label: 'connections load' });
      expect(bar.hasConnections.peek()).toBe(false);

      // A 0-or-1 collection sourced off `hasConnections`, so the panel is a real member with
      // a real lifetime rather than a view branch.
      await waitFor(() => bar.noConnections.items.peek().length === 1, {
        label: 'the no-connections member'
      });
      expect(bar.noConnections.items.peek()[0]?.key).toBe('no-connections');

      // The button opens the connection modal.
      bar.onAddConnection();
      expect(recorder.addConnectionOpens).toBe(1);

      await addConnection(empty.trpc, { name: 'first', uri: MONGO_URI });
      await empty.root.api.refetchConnections();
      await waitFor(() => bar.noConnections.items.peek().length === 0, {
        label: 'the panel dying with the first connection'
      });
      expect(bar.hasConnections.peek()).toBe(true);
    } finally {
      await empty.dispose();
    }
  }, 60_000);

  /**
   * The panel's one preference pair, `local ?? server ?? default`. The three arms are three
   * separate arrangements, because that is the only way to tell them apart:
   *
   *  - **default**: the reads FAIL, so `sub.data` stays `undefined` for good. Deterministic
   *    where "look before the fetch resolves" is a race (trap 27), and a real condition: a
   *    sidecar that cannot answer still has to draw the panel.
   *  - **server**: real rows, written over the wire and then asked for.
   *  - **local**: the optimistic override, proven by moving the SERVER underneath it and
   *    refetching: the override still wins, which is what "override-over-seed" means.
   */
  it('shows the consent box unticked when the read fails', async () => {
    // A rejected read reaches the root's error sink, which logs through the module-level `logger`
    // rather than `deps.log` (`root.ts:97`), so it prints a stack on an otherwise green
    // run. Silenced rather than asserted on — see the observation-log note below for why.
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const empty = await createIntegrationHarness({ isolate: true });
    try {
      // Only the panel's own read.
      empty.faults.failAlways('uiState.getTelemetryEnabled');
      await uiStateQueries['uiState.getTelemetryEnabled']?.(empty);

      const bar = empty.root.api.ensureSidebar();
      await waitFor(() => bar.noConnections.items.peek().length === 1, {
        label: 'the no-connections member'
      });
      const panel = bar.noConnections.get('no-connections')!;

      // Consent reads as not given while the panel knows nothing, written out rather than
      // re-derived from the server's own default.
      expect(panel.telemetryEnabled.peek()).toBe(false);

      /*
       * The default is shown BECAUSE the read failed, not because nothing was read: asserted on
       * the OBSERVATION LOG, which is the panel's own behaviour, rather than on the root's error
       * sink. With only telemetry failing, nothing else subscribes at that moment, so nothing
       * rejects into the sink and a wait on it would time out.
       */
      expect(
        empty.faults.observed.filter((op) => op.path === 'uiState.getTelemetryEnabled').length
      ).toBeGreaterThan(0);
    } finally {
      errorSpy.mockRestore();
      await empty.dispose();
    }
  }, 60_000);

  it('reads its one preference off the sidecar, and its own override beats it', async () => {
    const empty = await createIntegrationHarness({ isolate: true });
    try {
      /*
       * ONE preference, over the wire. This case read five until first run was cut back to
       * consent only — tips, automatic updates, schema analysis and its sample size moved to
       * Settings, and `appMenuDrawer` is where their end-to-end coverage lives now.
       *
       * Arranged over the wire, then ASKED for: the write does not broadcast (trap 1), and the
       * value is the opposite of the panel's default so the arms cannot be confused.
       */
      await empty.trpc.uiState.setTelemetryEnabled.mutate({ enabled: true });
      for (const invalidate of Object.values(uiStateQueries)) await invalidate(empty);

      const bar = empty.root.api.ensureSidebar();
      await waitFor(() => bar.noConnections.items.peek().length === 1, {
        label: 'the no-connections member'
      });
      const panel = bar.noConnections.get('no-connections')!;

      await waitFor(() => panel.telemetryEnabled.peek() === true, {
        label: 'the stored consent value'
      });

      // The toggle flips optimistically off the CURRENT coalesced value and persists.
      panel.onToggleTelemetry();
      expect(panel.telemetryEnabled.peek()).toBe(false);

      // Read back through the dedicated getter, because `uiState.get` answers the layout fields
      // only and none of the preferences. The write is fire-and-forget with its rejection
      // swallowed, so `waitFor` takes a SYNCHRONOUS predicate (trap 30) and the read-back is its
      // own loop.
      await waitForServer(
        async () => (await empty.trpc.uiState.getTelemetryEnabled.query()) === false,
        { label: 'the consent value persisted' }
      );

      // And the override outlives a disagreeing server: move the row back behind the panel and
      // make it refetch — the optimistic value is still what the panel shows, which is the whole
      // point of `local ?? server` and the reason there is no seeding effect here.
      await empty.trpc.uiState.setTelemetryEnabled.mutate({ enabled: true });
      await bindFor(empty.trpc, getTelemetryEnabledQuery).invalidate();
      await waitForServer(
        async () => (await empty.trpc.uiState.getTelemetryEnabled.query()) === true,
        { label: 'the row moved underneath' }
      );
      expect(panel.telemetryEnabled.peek()).toBe(false);

      // The Add Connection button is a pushed command, and unpushed it is a silent no-op
      // rather than a crash — headless, nothing pushes.
      panel.onAddConnection();
      let pushed = 0;
      panel.onAddConnectionCommand.set(() => {
        pushed += 1;
      });
      panel.onAddConnection();
      expect(pushed).toBe(1);
    } finally {
      await empty.dispose();
    }
  }, 90_000);
});

/**
 * The open lists read their catalog listing: the listing is stored with its time, so an empty list
 * stays known after a restart; a stopped load is no failure; an edit of the server reloads the open
 * lists.
 */
describe('the catalog listings', () => {
  const statusText = (parentId: string, list: ProjectedNode[] = nodes()): string | undefined =>
    statusLineText(
      (findNode(`status:${parentId}`, list)?.label as RenderedElement | undefined)?.props['line']
    );
  /** A status line's whole text, as its tooltip shows it (`StatusLabel`'s `line`). */
  const statusLineText = (line: { text: string; detail?: string } | undefined) =>
    line && [line.text, line.detail].filter(Boolean).join(' ');
  const databaseLocator = (database: string) =>
    ({ providerId: 'mongodb', version: 1, kind: 'database', database }) as const;
  const listedAt = async (id: string, database: string | null) => {
    const page = await harness.trpc.providerCatalog.listChildren.query({
      connectionId: id,
      parent: database === null ? null : databaseLocator(database),
      refresh: false,
      pageSize: 500
    });
    if ('providerId' in page) throw new Error('a MongoDB listing answered a PostgreSQL page');
    return page.listing;
  };

  it('an empty list stays empty after a restart, with no load', async () => {
    const client = await new MongoClient(MONGO_URI).connect();
    const name = `sidebar_empty_${Date.now()}`;
    const created = await addConnection(harness.trpc, { name: `${name}_conn`, uri: MONGO_URI });
    const id = created.id as string;
    try {
      await client.db(name).collection('only').insertOne({ n: 1 });
      const connNode = `connection:${id}`;
      const dbNode = encodeTreeId('db', id, name);
      // A profile made over the wire reaches the tree when the profiles are read again, as the
      // connection modal's save does. A catalog event no longer re-reads them.
      await harness.root.api.refetchConnections();
      await waitFor(() => findNode(connNode) !== undefined, { label: 'the new connection row' });
      sidebar.onItemClick(connNode);
      await waitFor(() => findNode(dbNode) !== undefined, { label: 'databases listed' });
      sidebar.onItemClick(dbNode);
      await waitFor(() => findNode(encodeTreeId('collection', id, name, 'only')) !== undefined, {
        label: 'collections listed'
      });
      // The last collection goes on the server; a refresh lists the database empty.
      await client.db(name).dropDatabase();
      sidebar.onRefreshRow(dbNode);
      await waitFor(() => statusText(dbNode) === 'No collections', { label: 'listed empty' });
      const before = [await listedAt(id, null), await listedAt(id, name)];
      expect(before.map((listing) => listing.state)).toEqual(['complete', 'complete']);

      // A restart: a second root on the same sidecar, with none of this session's state.
      const second = await createIntegrationHarness();
      try {
        const restarted = second.root.api.ensureSidebar();
        const tree = () => toTreeNodes(restarted.treeNodes.peek()) as unknown as ProjectedNode[];
        // The saved expansion seeds first; a click would then toggle a row closed, and a
        // collapsed connection reads nothing. Open both rows outright.
        await waitFor(() => restarted.expandedItems.peek().length > 0, { label: 'the seed' });
        restarted.onExpandedItemsChange([
          ...new Set([...restarted.expandedItems.peek(), connNode, dbNode])
        ]);
        await waitFor(() => findNode(dbNode, tree()) !== undefined, { label: 'restarted rows' });
        await waitFor(() => statusText(dbNode, tree()) === 'No collections', {
          label: 'restarted empty'
        });
        // Nothing was listed again: both listings keep their time.
        expect([await listedAt(id, null), await listedAt(id, name)]).toEqual(before);
      } finally {
        await second.dispose();
      }
    } finally {
      await client.close();
      await harness.trpc.providerProfiles.delete.mutate({ connectionId: id, favorites: 'keep' });
    }
  });

  it('a disconnect during a load shows no error, and the row stays as it was', async () => {
    // A server that refuses every connect: the load waits out its server selection.
    const created = await addConnection(harness.trpc, {
      name: `sidebar_refused_${Date.now()}`,
      uri: 'mongodb://127.0.0.1:1/?serverSelectionTimeoutMS=20000'
    });
    const id = created.id as string;
    const node = `connection:${id}`;
    try {
      harness.fakes.toasts.length = 0;
      await harness.root.api.refetchConnections();
      sidebar.onItemClick(node);
      await waitFor(() => isBusy(requireNode(node)), { label: 'loading' });
      await harness.trpc.providerProfiles.disconnect.mutate({ connectionId: id });
      await waitFor(() => !isBusy(requireNode(node)), { label: 'load stopped' });

      expect(statusText(node)).toBeUndefined();
      expect(harness.fakes.toasts).toEqual([]);
      expect((await listedAt(id, null)).state).toBe('never');
    } finally {
      await harness.trpc.providerProfiles.delete.mutate({ connectionId: id, favorites: 'keep' });
    }
  });

  it('an endpoint edit reloads the open lists from the new server', async () => {
    const name = `sidebar_edit_${Date.now()}`;
    const created = await addConnection(harness.trpc, { name, uri: MONGO_URI });
    const id = created.id as string;
    const node = `connection:${id}`;
    try {
      await harness.root.api.refetchConnections();
      sidebar.onItemClick(node);
      await waitFor(() => findNode(encodeTreeId('db', id, dbName)) !== undefined, {
        label: 'listed'
      });
      const first = (await listedAt(id, null)).listedAt as number;

      // The same server under another host name: a new endpoint, so the lists are unverified.
      await editProfile(harness.trpc, {
        id,
        name,
        uri: MONGO_URI.replace('127.0.0.1', 'localhost')
      });
      await waitForServer(
        async () => {
          const listing = await listedAt(id, null);
          return listing.state === 'complete' && (listing.listedAt as number) > first;
        },
        { label: 'listed again' }
      );
      await waitFor(() => findNode(encodeTreeId('db', id, dbName)) !== undefined, {
        label: 'rows back'
      });
      expect(sidebar.expandedItems.peek()).toContain(node);
    } finally {
      await harness.trpc.providerProfiles.delete.mutate({ connectionId: id, favorites: 'keep' });
    }
  });
});
