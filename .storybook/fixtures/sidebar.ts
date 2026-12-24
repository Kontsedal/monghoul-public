/**
 * What the sidebar shows above the connection tree: saved queries, pinned collections, the
 * folder structure those live in, and the snippet list a new tab's default code comes from.
 *
 * The three sections are separate reads that describe ONE tree — `sidebarTree.getBySection`
 * returns the folder nodes and the placement of each item, while `favoriteQueries.getAll` and
 * `providerCatalog.listPins` return the items themselves. They are kept in step here
 * by construction: every node's `itemId` below is the id of a fixture in the same file, so a
 * story cannot show a folder containing a favourite that does not exist.
 */

import { getDefaultSnippets } from '@shared/snippetDefaults';
import type { SidebarTreeNode } from '@shared/types';

const CREATED_AT = '2026-07-04T11:20:00.000Z';

export const FAVORITES = [
  {
    id: 'fav-slow-orders',
    type: 'query' as const,
    name: 'Slow orders (last 24h)',
    connectionId: 'conn-prod',
    dbName: 'shop',
    code: "db.orders.find({ status: 'processing', placedAt: { $lt: ISODate() } }).limit(50)",
    viewType: 'table',
    lastUsedAt: '2026-10-31T09:26:12.000Z',
    createdAt: '2026-05-19T09:02:00.000Z'
  },
  {
    id: 'fav-revenue-by-day',
    type: 'query' as const,
    name: 'Revenue by day',
    connectionId: 'conn-prod',
    dbName: 'analytics',
    code: 'db.daily_metrics.find({}).sort({ day: 1 })',
    viewType: 'chart',
    lastUsedAt: '2026-10-30T17:48:44.000Z',
    createdAt: '2026-06-02T14:31:00.000Z'
  },
  {
    id: 'fav-stuck-jobs',
    type: 'query' as const,
    name: 'Stuck jobs',
    connectionId: 'conn-staging',
    dbName: 'jobs',
    code: 'db.queue.find({ attempts: { $gte: 5 } })',
    viewType: 'tree',
    lastUsedAt: '2026-10-23T10:57:00.000Z',
    createdAt: '2026-06-28T08:00:00.000Z'
  },
  {
    // A markdown favourite: no connection, no database. The sidebar renders it with a different
    // icon and opening it makes a markdown tab rather than a query tab.
    id: 'fav-runbook',
    type: 'markdown' as const,
    name: 'Incident runbook',
    code: '# Incident runbook\n\n1. Check the replica set lag\n2. …',
    lastUsedAt: '2026-10-28T23:00:00.000Z',
    createdAt: '2026-04-11T12:00:00.000Z'
  },
  {
    // A saved query whose connection the user deleted and kept its queries:
    // the row reads "No connection (was Archive)" and opens through the connection picker.
    id: 'fav-archived-refunds',
    type: 'query' as const,
    name: 'Refunds over 500',
    dbName: 'billing',
    providerId: 'mongodb',
    formerConnectionName: 'Archive',
    code: 'db.refunds.find({ amount: { $gt: 500 } })',
    viewType: 'table',
    createdAt: '2026-03-02T10:00:00.000Z'
  }
];

/**
 * `pinnedAt` AND `createdAt` — the same instant under two names. The repository row carries
 * `createdAt` + `sortOrder` and the model adds `pinnedAt` on top, which is what the procedure
 * answers with, with the collection's `locator`. The fixture carries every key the app receives.
 */
export const PINNED_COLLECTIONS = [
  {
    id: 'pin-orders',
    connectionId: 'conn-prod',
    dbName: 'shop',
    collectionName: 'orders',
    sortOrder: 0,
    createdAt: CREATED_AT,
    pinnedAt: CREATED_AT,
    locator: {
      providerId: 'mongodb' as const,
      version: 1 as const,
      kind: 'collection' as const,
      database: 'shop',
      collection: 'orders'
    }
  },
  {
    id: 'pin-events',
    connectionId: 'conn-prod',
    dbName: 'analytics',
    collectionName: 'events',
    sortOrder: 1,
    createdAt: CREATED_AT,
    pinnedAt: CREATED_AT,
    locator: {
      providerId: 'mongodb' as const,
      version: 1 as const,
      kind: 'collection' as const,
      database: 'analytics',
      collection: 'events'
    }
  }
];

// ── The tree those items sit in ─────────────────────────────────────────

function node(
  input: Partial<SidebarTreeNode> & Pick<SidebarTreeNode, 'id' | 'section' | 'nodeType'>
): SidebarTreeNode {
  return {
    parentId: null,
    sortOrder: 0,
    name: null,
    isCollapsed: false,
    itemId: null,
    createdAt: CREATED_AT,
    ...input
  };
}

/**
 * One folder per section, and items both inside and outside it — the arrangement that shows the
 * indentation, the folder chevron and the top-level case in a single screenshot.
 */
export const SIDEBAR_TREE: SidebarTreeNode[] = [
  // Favourites
  node({ id: 'folder-shop', section: 'favorites', nodeType: 'folder', name: 'Shop', sortOrder: 0 }),
  node({
    id: 'node-fav-slow-orders',
    section: 'favorites',
    nodeType: 'favorite_query',
    parentId: 'folder-shop',
    itemId: 'fav-slow-orders',
    sortOrder: 0
  }),
  node({
    id: 'node-fav-revenue',
    section: 'favorites',
    nodeType: 'favorite_query',
    parentId: 'folder-shop',
    itemId: 'fav-revenue-by-day',
    sortOrder: 1
  }),
  node({
    id: 'node-fav-stuck-jobs',
    section: 'favorites',
    nodeType: 'favorite_query',
    itemId: 'fav-stuck-jobs',
    sortOrder: 1
  }),
  node({
    id: 'node-fav-runbook',
    section: 'favorites',
    nodeType: 'favorite_query',
    itemId: 'fav-runbook',
    sortOrder: 2
  }),
  node({
    id: 'node-fav-archived-refunds',
    section: 'favorites',
    nodeType: 'favorite_query',
    itemId: 'fav-archived-refunds',
    sortOrder: 3
  }),

  // Pinned
  node({
    id: 'node-pin-orders',
    section: 'pinned',
    nodeType: 'pinned_collection',
    itemId: 'pin-orders',
    sortOrder: 0
  }),
  node({
    id: 'node-pin-events',
    section: 'pinned',
    nodeType: 'pinned_collection',
    itemId: 'pin-events',
    sortOrder: 1
  }),

  // Connections — Production and Staging live in a folder, localhost does not.
  node({
    id: 'folder-remote',
    section: 'connections',
    nodeType: 'folder',
    name: 'Remote',
    sortOrder: 0
  }),
  node({
    id: 'node-conn-prod',
    section: 'connections',
    nodeType: 'connection',
    parentId: 'folder-remote',
    itemId: 'conn-prod',
    sortOrder: 0
  }),
  node({
    id: 'node-conn-staging',
    section: 'connections',
    nodeType: 'connection',
    parentId: 'folder-remote',
    itemId: 'conn-staging',
    sortOrder: 1
  }),
  node({
    id: 'node-conn-local',
    section: 'connections',
    nodeType: 'connection',
    itemId: 'conn-local',
    sortOrder: 1
  })
];

/** `sidebarTree.getBySection` is keyed by section — this is the per-section split. */
export function treeForSection(section: SidebarTreeNode['section']): SidebarTreeNode[] {
  return SIDEBAR_TREE.filter((entry) => entry.section === section);
}

/**
 * The app's own defaults rather than invented ones: `getDefaultCode` on the root derives a new
 * tab's starting code from this list, so a fixture that differs would give every "new tab" story
 * code the real app never writes.
 */
export const SNIPPETS = getDefaultSnippets();
