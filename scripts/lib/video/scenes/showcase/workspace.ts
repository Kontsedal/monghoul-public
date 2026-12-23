/**
 * The workspace the showcase opens in, arranged as one used for a month. Every segment arranges
 * all of it, plus what earlier segments put on screen, so each can be re-recorded alone and the
 * cuts stay invisible.
 */

import type { ArrangeClient } from '../../arrange';
import {
  connectTo,
  DEMO_DATABASES,
  DEMO_URI,
  listCollections,
  listDatabases,
  listIndexes
} from '../../arrange';
import { encodeTreeId } from '../../scene';

/**
 * The film's database, `demoSeeds/shop.ts`: its references are scan-verified and chain three
 * deep, where `ecommerce`'s customers reference nothing.
 */
export const DB = 'shop';

/** The allow-list with `shop` in place of `ecommerce`, so the tree shows one store. */
const SHOWCASE_DATABASES = [DB, ...DEMO_DATABASES.filter((name) => name !== 'ecommerce')];

/** References the scan must call Verified before a take; a Likely one gets no link. */
const FILMED_REFERENCES = [
  'orders.customerId',
  'customers.referral.customerId',
  'orders.items.product._id',
  'products.categoryId',
  'categories.parentId'
];

/**
 * Scan the database and wait. Each take boots an empty sidecar, so every segment runs it. It runs
 * after `analyzeSchema`, so the larger schema samples stay.
 */
async function arrangeScan(trpc: ArrangeClient, connectionId: string): Promise<void> {
  await trpc.databaseMap.startScan.mutate({ connectionId, dbName: DB });
  const startedAt = Date.now();
  for (;;) {
    const map = await trpc.databaseMap.get.query({ connectionId, dbName: DB });
    if (map.scan && map.scan.status !== 'running') {
      const tiers = new Map(
        map.relationships.map((r) => [`${r.source.collection}.${r.source.path}`, r.tier])
      );
      const short = FILMED_REFERENCES.filter((path) => tiers.get(path) !== 'verified');
      if (short.length > 0) {
        throw new Error(
          `the scan did not verify ${short.join(', ')} (scan ${map.scan.status}). ` +
            'Is shop seeded? `bun run demo:seed`'
        );
      }
      return;
    }
    if (Date.now() - startedAt > 90_000) throw new Error('the Database Map scan did not finish');
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}

/** Analyzed in `arrange`, because the completions the film is about come from here. */
export const ANALYZED = ['orders', 'customers', 'products'];

/** Pinned before the film starts. Three is a workspace; one is a demonstration of pinning. */
const PINNED = ['orders', 'products', 'reviews'];

/** Saved and filed before the film, so a fourth saved on camera has a structure to go into. */
const FAVOURITES = [
  { name: 'Revenue by month', folder: 'weekly' },
  { name: 'Refunds this week', folder: 'weekly' },
  { name: 'Stock below reorder point', folder: 'reports' }
] as const;

const FAVOURITE_CODE: Record<string, string> = {
  'Revenue by month':
    "db.collection('orders').aggregate([\n" +
    "  { $group: { _id: { $month: '$createdAt' }, revenue: { $sum: '$total' } } }\n" +
    '])',
  'Refunds this week': "db.collection('orders').find({ status: 'refunded' })",
  'Stock below reorder point': "db.collection('products').find({ stock: { $lt: 10 } })"
};

export type Node = { id: string; name: string | null; nodeType: string; itemId: string | null };

export type ShowcaseWorkspace = {
  connectionId: string;
  stagingId: string;
  /** Sidebar node id of the `Reports/Weekly` folder, which the film drags a favourite into. */
  weeklyFolderId: string;
};

/** The tree node that stands for a favourite, by the favourite's own id. */
export function nodeFor(nodes: Node[], favouriteId: string): string {
  const found = nodes.find((node) => node.itemId === favouriteId);
  if (!found) throw new Error(`no sidebar node points at favourite ${favouriteId}`);
  return found.id;
}

/** Build the workspace. `options.extraFavourite` carries one the previous segment saved. */
export async function arrangeWorkspace(
  trpc: ArrangeClient,
  options: { extraFavourite?: { name: string; code: string } } = {}
): Promise<ShowcaseWorkspace> {
  const connectionId = await connectTo(trpc, {
    name: 'Production',
    uri: DEMO_URI,
    color: '#4ade80',
    databases: SHOWCASE_DATABASES,
    autoRunOnOpen: true
  });

  // A second cluster on the same server: the film never queries it.
  const stagingId = await connectTo(trpc, {
    name: 'Staging',
    uri: DEMO_URI,
    color: '#f59e0b',
    databases: [DB, 'analytics', 'sandbox']
  });

  await listDatabases(trpc, connectionId);
  await listCollections(trpc, connectionId, DB);
  await listDatabases(trpc, stagingId);

  // The completions come from these analyses; the film peeks into each collection.
  for (const collectionName of ANALYZED) {
    // The value rules are saved with the collection, so they are set before the analysis.
    await trpc.connectionTree.editSchemaCuration.mutate({
      connectionId,
      dbName: DB,
      collectionName,
      edit: {
        kind: 'setRules',
        rules: {
          enabled: true,
          maxValues: 30,
          maxRatio: 0.2,
          includeNumbers: false,
          // Off, so the world matches the one the film was recorded in.
          includeArrayItems: false
        }
      }
    });
    await trpc.connectionTree.analyzeSchema.mutate({
      connectionId,
      dbName: DB,
      collectionName,
      sampleSize: 500
    });

    // Size stats and indexes, so the hover card shows numbers instead of its empty state.
    await trpc.connectionTree.calculateCollectionStats.mutate({
      connectionId,
      dbName: DB,
      collectionName
    });
    await listIndexes(trpc, connectionId, DB, collectionName);
  }

  // The references the film follows come from here: without a scan, an id in a result is text.
  await arrangeScan(trpc, connectionId);

  for (const pin of PINNED) {
    await trpc.providerCatalog.pin.mutate({
      connectionId,
      locator: {
        providerId: 'mongodb',
        version: 1,
        kind: 'collection',
        database: DB,
        collection: pin
      }
    });
  }

  const reports = (await trpc.sidebarTree.createFolder.mutate({
    section: 'favorites',
    name: 'Reports'
  })) as { id: string };
  const weekly = (await trpc.sidebarTree.createFolder.mutate({
    section: 'favorites',
    name: 'Weekly',
    parentId: reports.id
  })) as { id: string };

  const savedIds: Record<string, string> = {};
  for (const favourite of FAVOURITES) {
    const saved = (await trpc.favoriteQueries.add.mutate({
      name: favourite.name,
      connectionId,
      dbName: DB,
      code: FAVOURITE_CODE[favourite.name] as string
    })) as { id: string };
    savedIds[favourite.name] = saved.id;
  }

  const nodes = (await trpc.sidebarTree.getBySection.query({ section: 'favorites' })) as Node[];
  const inWeekly = FAVOURITES.filter((f) => f.folder === 'weekly').map((f) =>
    nodeFor(nodes, savedIds[f.name] as string)
  );
  for (const node of inWeekly) {
    await trpc.sidebarTree.moveNode.mutate({ id: node, parentId: weekly.id, siblingIds: inWeekly });
  }
  const inReports = FAVOURITES.filter((f) => f.folder === 'reports').map((f) =>
    nodeFor(nodes, savedIds[f.name] as string)
  );
  for (const node of inReports) {
    await trpc.sidebarTree.moveNode.mutate({
      id: node,
      parentId: reports.id,
      siblingIds: inReports
    });
  }

  // Without it the Favourites count drops at the cut.
  if (options.extraFavourite) {
    const extra = (await trpc.favoriteQueries.add.mutate({
      name: options.extraFavourite.name,
      connectionId,
      dbName: DB,
      code: options.extraFavourite.code
    })) as { id: string };
    const withExtra = (await trpc.sidebarTree.getBySection.query({
      section: 'favorites'
    })) as Node[];
    await trpc.sidebarTree.moveNode.mutate({
      id: nodeFor(withExtra, extra.id),
      parentId: weekly.id,
      siblingIds: [nodeFor(withExtra, extra.id)]
    });
  }

  // Saving a favourite would show a tip card while the film points at the sidebar.
  await trpc.uiState.setTipsEnabled.mutate({ enabled: false });

  await trpc.uiState.updateExpandedTreeItems.mutate({
    items: [
      encodeTreeId('connection', connectionId),
      encodeTreeId('db', connectionId, DB),
      encodeTreeId('connection', stagingId)
    ]
  });

  return { connectionId, stagingId, weeklyFolderId: weekly.id };
}
