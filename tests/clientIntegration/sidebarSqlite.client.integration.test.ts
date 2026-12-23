/**
 * The SQLite sidebar through the real sidecar, over a file the test makes in a temp folder: the
 * file's root lists its tables, views and indexes, a hover card shows a table's columns and its
 * indexes, and a table's menu copies its DDL, opens its details and opens its Browse draft. It
 * needs no Docker.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { SidebarRow } from '@renderer/features/sidebar/rows/sidebar.rows';
import type { ActionMenuRow } from '@renderer/workspace/providers/actionMenu';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor,
  waitForServer
} from '@tests/clientIntegration/harness';
import { installModalCatalog, resetModalCatalog } from '@tests/clientIntegration/modalCatalog';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

let harness: IntegrationHarness;
let connectionId: string;
let dir = '';

const ITEMS_DDL = 'CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT NOT NULL, price REAL)';

beforeAll(async () => {
  await installModalCatalog();
  harness = await createIntegrationHarness();
  dir = mkdtempSync(join(tmpdir(), 'monghoul-sidebar-sqlite-'));
  const file = join(dir, 'shop.db');
  const db = new DatabaseSync(file);
  db.exec(ITEMS_DDL);
  db.exec('CREATE INDEX items_name ON items (name)');
  db.exec('CREATE TABLE orders (id INTEGER PRIMARY KEY, item_id INTEGER REFERENCES items (id))');
  db.exec('CREATE VIEW cheap AS SELECT name FROM items WHERE price < 5');
  db.exec("INSERT INTO items (name, price) VALUES ('pen', 2), ('lamp', 30)");
  db.close();
  const grant = await harness.sidecar.grant(file, 'read');
  connectionId = (
    await harness.trpc.providerProfiles.create.mutate({
      profile: {
        providerId: 'sqlite',
        name: 'Shop file',
        color: null,
        storeResultDocs: null,
        writeProtection: null,
        config: { version: 1, queryTimeoutMs: 30_000, resultCap: 1000, accessMode: 'read-only' },
        file: { grant, intent: 'open' }
      }
    })
  ).id;
}, 180_000);

afterAll(async () => {
  harness.fakes.deps.modals?.closeAll();
  await harness.dispose();
  await stopSharedSidecar();
  resetModalCatalog();
  rmSync(dir, { recursive: true, force: true });
});

type Sidebar = ReturnType<IntegrationHarness['root']['api']['ensureSidebar']>;

function rowNamed(rows: readonly SidebarRow[] | undefined, text: string): SidebarRow | undefined {
  return (rows ?? []).find(
    (row) => (row.label.kind === 'name' || row.label.kind === 'text') && row.label.text === text
  );
}

const rootOf = (sidebar: Sidebar) =>
  sidebar.treeNodes.peek().find((row) => row.id === `connection:${connectionId}`);

/** Opens the file's root and answers its rows once `items` is listed. */
async function openFile(sidebar: Sidebar): Promise<readonly SidebarRow[]> {
  await waitFor(() => rootOf(sidebar) !== undefined, { label: 'the SQLite root' });
  if (!sidebar.expandedItems.peek().includes(`connection:${connectionId}`)) {
    sidebar.onExpandedItemsChange([...sidebar.expandedItems.peek(), `connection:${connectionId}`]);
  }
  await waitFor(() => rowNamed(rootOf(sidebar)?.children, 'items') !== undefined, {
    label: 'the tables of the file',
    timeoutMs: 30_000
  });
  return rootOf(sidebar)?.children ?? [];
}

const menuRows = (sidebar: Sidebar): ActionMenuRow[] =>
  sidebar.menuSections.peek().flatMap((section) => [...section.items]);
const click = (sidebar: Sidebar, rowId: string) => {
  const row = menuRows(sidebar).find((r) => r.id === rowId);
  expect(row, rowId).toBeDefined();
  return row?.onClick?.();
};

describe('the SQLite sidebar over a file', () => {
  it("the root names the file's profile, and lists its tables and its view", async () => {
    const sidebar = harness.root.api.ensureSidebar();
    await waitFor(() => rootOf(sidebar) !== undefined, { label: 'the SQLite root' });
    expect(rootOf(sidebar)?.label).toMatchObject({ text: 'Shop file', quiet: 'SQLite' });
    const rows = await openFile(sidebar);
    expect(rowNamed(rows, 'items')?.label).toMatchObject({ spoken: 'table' });
    expect(rowNamed(rows, 'orders')?.label).toMatchObject({ spoken: 'table' });
    expect(rowNamed(rows, 'cheap')?.label).toMatchObject({ spoken: 'view' });
    // Each catalog read of this profile is a SQLite read.
    const reads = harness.faults.observed.filter(
      (call) =>
        call.path.startsWith('providerCatalog.') &&
        (call.input as { connectionId?: string } | undefined)?.connectionId === connectionId
    );
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.every((call) => call.path.startsWith('providerCatalog.sqlite'))).toBe(true);
  });

  it("a hover card shows a table's columns, then its indexes once described", async () => {
    const sidebar = harness.root.api.ensureSidebar();
    const items = rowNamed(await openFile(sidebar), 'items') as SidebarRow;
    // The suite runs in Node, which has no DOMRect: the card reads only the box's numbers.
    const box = { x: 0, y: 0, width: 100, height: 20, top: 0, left: 0, right: 100, bottom: 20 };
    sidebar.startHover(items.id, () => box as DOMRect);
    await waitFor(
      () => {
        const card = sidebar.hoveredPreviewData.peek();
        return card?.type === 'collection' && card.data.indexCount !== undefined;
      },
      { label: 'the described hover card', timeoutMs: 30_000 }
    );
    expect(sidebar.hoveredPreviewData.peek()).toMatchObject({
      type: 'collection',
      data: {
        collectionName: 'items',
        connectionName: 'Shop file',
        dbName: 'main',
        columnCount: 3,
        indexCount: 1
      }
    });
    sidebar.clearHover();
    expect(sidebar.hoveredPreviewData.peek()).toBeNull();
  });

  it("a table's Copy DDL copies the CREATE text the file keeps", async () => {
    const sidebar = harness.root.api.ensureSidebar();
    const items = rowNamed(await openFile(sidebar), 'items') as SidebarRow;
    harness.fakes.clipboard.written.length = 0;
    sidebar.onContextMenu(items.id, { x: 0, y: 0 });
    click(sidebar, 'copy-ddl');
    await waitFor(() => harness.fakes.clipboard.written.length > 0, {
      label: 'the clipboard',
      timeoutMs: 30_000
    });
    expect(harness.fakes.clipboard.written.at(-1)).toContain(ITEMS_DDL);
  });

  it("a table's Details opens its columns and indexes from the file", async () => {
    const sidebar = harness.root.api.ensureSidebar();
    const items = rowNamed(await openFile(sidebar), 'items') as SidebarRow;
    sidebar.onContextMenu(items.id, { x: 0, y: 0 });
    click(sidebar, 'details');
    const modal = harness.root.api.modal.api;
    await waitFor(() => modal.peek() !== null, { label: 'the details modal' });
    const details = modal.peek() as unknown as {
      description: {
        peek():
          | { kind: string; columns: { name: string }[]; tableFacts?: { indexes: unknown[] } }
          | undefined;
      };
      name: { peek(): string };
      close(): void;
    };
    await waitFor(() => details.description.peek() !== undefined, {
      label: 'the description',
      timeoutMs: 30_000
    });
    expect(details.description.peek()?.kind).toBe('table');
    expect(details.description.peek()?.columns.map((c) => c.name)).toEqual(['id', 'name', 'price']);
    expect(details.description.peek()?.tableFacts?.indexes).toHaveLength(1);
    expect(details.name.peek()).toBe('"items"');
    details.close();
    await waitFor(() => modal.peek() === null, { label: 'the modal closes' });
  });

  it("a view's Browse opens its draft on the file, which runs nothing", async () => {
    const sidebar = harness.root.api.ensureSidebar();
    const cheap = rowNamed(await openFile(sidebar), 'cheap') as SidebarRow;
    sidebar.onContextMenu(cheap.id, { x: 0, y: 0 });
    expect(menuRows(sidebar).map((r) => r.id)[0]).toBe('browse');
    click(sidebar, 'browse');
    const draft = async () =>
      Object.values((await harness.trpc.workspace.get.query()).tabs).find(
        (tab) =>
          tab.type === 'provider-query' &&
          tab.connectionId === connectionId &&
          tab.originResource?.name === 'cheap'
      );
    await waitForServer(async () => (await draft()) !== undefined, { label: 'the Browse draft' });
    expect(JSON.stringify(await draft())).toContain('cheap');
  });
});
