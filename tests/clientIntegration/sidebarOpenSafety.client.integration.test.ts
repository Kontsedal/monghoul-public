/**
 * What an opened collection runs.
 *
 * Four tree paths open a tab that may auto-run (the menu's Open, a Snippets row, a double click and
 * a pinned row). Each marks the new tab fresh, and the auto-run the query tab's bridge starts sends
 * `origin: 'autoRun'`, so a write stops before it changes a document.
 *
 * The snippet code holds the collection's name as a string, whatever characters the name has, and
 * the stored template keeps its `{{collectionName}}` placeholder.
 *
 * Needs `mongodb-plain` (docker/docker-compose.test.yml, 27025) and `bun run test:client:integration`.
 */

import { bindFor } from '@renderer/data/queries/rootQueries';
import { snippetsQuery } from '@renderer/data/queries/snippets';
import type { SidebarApi } from '@renderer/features/sidebar/sidebar.controller';
import { consumeFreshTab } from '@renderer/utils/freshTabs';
import { encodeTreeId } from '@renderer/utils/treeIds';
import type { ActionMenuRow as MenuItem } from '@renderer/workspace/providers/actionMenu';
import {
  arrangeConnection,
  executeQueryTab,
  queryTabMember
} from '@tests/clientIntegration/arrange';
import { refreshCollections } from '@tests/clientIntegration/catalogReads';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor
} from '@tests/clientIntegration/harness';
import { MONGO_URI, type SeededCollection, seedDatabase } from '@tests/clientIntegration/mongo';
import { MongoClient } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/** A name with each character a quoted JavaScript string must escape. MongoDB refuses `$`. */
const ODD_NAME = 'o\'q"b`k\\s';

let seeded: SeededCollection;
let harness: IntegrationHarness;
let sidebar: SidebarApi;
let connectionId: string;
let dbName: string;

const collId = (name: string) => encodeTreeId('collection', connectionId, dbName, name);
const MENU_POSITION = { x: 1, y: 1 };

function menuItems(): MenuItem[] {
  const flat: MenuItem[] = [];
  const walk = (items: readonly MenuItem[]) => {
    for (const entry of items) {
      flat.push(entry);
      if (entry.children) walk(entry.children);
    }
  };
  for (const section of sidebar.menuSections.peek()) walk(section.items);
  return flat;
}

function clickMenuItem(predicate: (item: MenuItem) => boolean): void {
  const item = menuItems().find(predicate);
  if (!item)
    throw new Error(
      `no such menu item in ${menuItems()
        .map((i) => i.id)
        .join(', ')}`
    );
  item.onClick?.();
}

async function countOf(collection: string): Promise<number> {
  const client = new MongoClient(MONGO_URI);
  try {
    await client.connect();
    return await client.db(dbName).collection(collection).countDocuments({});
  } finally {
    await client.close();
  }
}

/** The tab a step opens: the new key in the tab list. */
async function newTabOf(step: () => unknown, label: string): Promise<string> {
  const keys = () => harness.root.api.tabs.items.peek().map((item) => item.key);
  const before = new Set(keys());
  await step();
  await waitFor(() => keys().some((key) => !before.has(key)), { label });
  return keys().find((key) => !before.has(key))!;
}

/** Start the tab's auto-run as the query tab's bridge does, and wait for its result. */
async function autoRunOf(tabId: string) {
  const member = queryTabMember(harness, tabId);
  member.autoRun();
  await waitFor(
    () => {
      const result = member.resultViewer.tab.peek().result;
      return !!result && result.executing === false && !!result.executedAt;
    },
    { label: 'the auto-run result', timeoutMs: 20_000 }
  );
  return member.resultViewer.tab.peek().result!;
}

beforeAll(async () => {
  seeded = await seedDatabase('opensafety', {
    orders: [{ _id: 'o1' }, { _id: 'o2' }, { _id: 'o3' }],
    [ODD_NAME]: [{ _id: 'q1' }, { _id: 'q2' }]
  });
  dbName = seeded.dbName;
  harness = await createIntegrationHarness();
  const target = await arrangeConnection(harness, {
    label: 'open-safety',
    dbName,
    collectionName: 'orders'
  });
  connectionId = target.connectionId;
  await refreshCollections(harness.trpc, connectionId, dbName);
  sidebar = harness.root.api.ensureSidebar();

  // A user's default query that writes, and a write snippet: what an auto-run must stop.
  await harness.trpc.snippets.add.mutate({
    name: 'Wipe (default)',
    code: "db.collection('{{collectionName}}').deleteMany({})",
    isDefaultQuery: true
  });
  await harness.trpc.snippets.add.mutate({
    name: 'Wipe',
    code: "db.collection('{{collectionName}}').deleteMany({})"
  });
  const count = await harness.trpc.snippets.add.mutate({
    name: 'Count',
    code: "db.collection('{{collectionName}}').countDocuments({})"
  });
  await bindFor(harness.trpc, snippetsQuery).invalidate();
  await waitFor(
    () =>
      bindFor(harness.trpc, snippetsQuery)
        .peek()
        ?.some((s) => s.id === count.id) === true,
    { label: 'the added snippets' }
  );
}, 120_000);

afterAll(async () => {
  // The default query cannot be removed, so the whole list goes back to the defaults.
  await harness?.trpc.snippets.resetToDefaults.mutate();
  await harness?.dispose();
  await stopSharedSidecar();
  await seeded?.drop();
});

describe('a tab opened from the tree with auto-run', () => {
  const paths: [string, () => unknown][] = [
    [
      'the menu’s Open',
      () => {
        sidebar.onContextMenu(collId('orders'), MENU_POSITION);
        clickMenuItem((item) => item.id === 'open-collection');
      }
    ],
    [
      'a Snippets row',
      () => {
        sidebar.onContextMenu(collId('orders'), MENU_POSITION);
        clickMenuItem((item) => item.label === 'Wipe');
      }
    ],
    ['a double click', () => sidebar.onItemDoubleClick(collId('orders'))],
    [
      'a pinned row',
      () => sidebar.onOpenPinnedCollection(connectionId, dbName, 'orders', 'Pinned orders')
    ]
  ];

  it.each(paths)(
    'stops a write opened from %s before it changes a document',
    async (_, step) => {
      const tabId = await newTabOf(step, 'the opened tab');
      // The bridge starts an auto-run only for a tab this window marked fresh.
      expect(consumeFreshTab(tabId)).toBe(true);
      const record = await harness.trpc.tab.get.query({ id: tabId });
      expect(record?.type === 'query' && record.code).toContain('deleteMany');

      const result = await autoRunOf(tabId);
      expect(result.autoRunStopped).toBe(true);
      expect(await countOf('orders')).toBe(3);
    },
    60_000
  );
});

describe('a collection name in snippet code', () => {
  it('runs a snippet against the collection whose name has quotes, a backtick and a backslash', async () => {
    const tabId = await newTabOf(() => {
      sidebar.onContextMenu(collId(ODD_NAME), MENU_POSITION);
      clickMenuItem((item) => item.label === 'Count');
    }, 'the snippet tab');
    consumeFreshTab(tabId);
    const member = queryTabMember(harness, tabId);
    await executeQueryTab(harness, tabId, {
      until: () => {
        const result = member.resultViewer.tab.peek().result;
        return !!result && result.executing === false && !!result.executedAt;
      },
      label: 'the snippet result'
    });
    const result = member.resultViewer.tab.peek().result!;
    expect(result.error).toBeUndefined();
    expect(JSON.stringify(result.value)).toContain('2');

    // The stored templates keep the placeholder.
    const stored = await harness.trpc.snippets.getAll.query();
    expect(stored.find((s) => s.name === 'Count')?.code).toBe(
      "db.collection('{{collectionName}}').countDocuments({})"
    );
  }, 60_000);
});
