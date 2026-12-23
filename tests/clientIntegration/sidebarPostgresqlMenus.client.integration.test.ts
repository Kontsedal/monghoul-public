/**
 * The PostgreSQL menus and the details modal through the real sidecar and the PostgreSQL fixture. A
 * table row's menu opens its details from the server, pins it, and the pin's menu reveals it; the
 * root's menu turns on `Show system schemas`; the delete confirmation counts the PostgreSQL pin.
 *
 * Needs the PostgreSQL fixture (`bun run test:postgres:up`) and `bun run test:client:integration`.
 * With `MONGHOUL_PG_REQUIRED=1` a fixture that is not up fails the file; without it the file skips.
 */

import { providerStateQuery } from '@renderer/data/queries/catalog/postgresqlCatalog';
import { bindFor } from '@renderer/data/queries/rootQueries';
import type { DatabaseMapApi } from '@renderer/features/databaseMap/databaseMap.controller';
import type { SidebarRow } from '@renderer/features/sidebar/rows/sidebar.rows';
import type { ActionMenuRow } from '@renderer/workspace/providers/actionMenu';
import { DEFAULT_POSTGRESQL_TREE } from '@shared/providers/providerUiState';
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
import {
  FIXTURE_CONNECT_TIMEOUT_MS,
  FIXTURE_DATABASE,
  FIXTURE_ROLES,
  FIXTURE_SERVERS,
  fixtureHost,
  postgresFixtureUp
} from '@tests/helpers/servers/postgresFixture';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const up = await postgresFixtureUp();
const READER = FIXTURE_ROLES.reader;

let harness: IntegrationHarness;
let connectionId: string;

beforeAll(async () => {
  if (!up) return;
  await installModalCatalog();
  harness = await createIntegrationHarness();
  const created = await harness.trpc.providerProfiles.create.mutate({
    profile: {
      providerId: 'postgresql',
      name: 'Menus PG',
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config: {
        version: 1,
        host: fixtureHost(),
        port: FIXTURE_SERVERS.pg18.port,
        database: FIXTURE_DATABASE,
        username: READER.user,
        tls: { mode: 'disable' },
        connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
        queryTimeoutMs: 30_000,
        resultCap: 1000,
        accessMode: 'read-only'
      },
      secrets: {
        password: { action: 'set', value: READER.password, persist: true },
        sshPassword: { action: 'keep' }
      }
    }
  });
  connectionId = created.id;
}, 180_000);

afterAll(async () => {
  if (!up) return;
  harness.fakes.deps.modals?.closeAll();
  await harness.dispose();
  await stopSharedSidecar();
  resetModalCatalog();
});

type Sidebar = ReturnType<IntegrationHarness['root']['api']['ensureSidebar']>;

function rowNamed(rows: readonly SidebarRow[] | undefined, text: string): SidebarRow | undefined {
  return (rows ?? []).find(
    (row) => (row.label.kind === 'name' || row.label.kind === 'text') && row.label.text === text
  );
}

const rootOf = (sidebar: Sidebar) =>
  sidebar.treeNodes.peek().find((row) => row.id === `connection:${connectionId}`);

/** Opens rows down to `sales` > Tables and answers the orders row. */
async function openOrders(sidebar: Sidebar): Promise<SidebarRow> {
  const open = (id: string) => sidebar.onExpandedItemsChange([...sidebar.expandedItems.peek(), id]);
  await waitFor(() => rootOf(sidebar) !== undefined, { label: 'the root' });
  if (!sidebar.expandedItems.peek().includes(`connection:${connectionId}`)) {
    open(`connection:${connectionId}`);
  }
  const database = () => rowNamed(rootOf(sidebar)?.children, FIXTURE_DATABASE);
  await waitFor(() => database() !== undefined, { label: 'the database', timeoutMs: 30_000 });
  if (!sidebar.expandedItems.peek().includes(database()!.id)) open(database()!.id);
  const sales = () => rowNamed(database()?.children, 'sales');
  await waitFor(() => sales() !== undefined, { label: 'sales', timeoutMs: 30_000 });
  if (!sidebar.expandedItems.peek().includes(sales()!.id)) open(sales()!.id);
  // A schema's tables and views are its own children.
  await waitFor(() => rowNamed(sales()?.children, 'orders') !== undefined, {
    label: 'orders',
    timeoutMs: 30_000
  });
  return rowNamed(sales()?.children, 'orders') as SidebarRow;
}

const menuRows = (sidebar: Sidebar): ActionMenuRow[] =>
  sidebar.menuSections.peek().flatMap((section) => [...section.items]);
const click = (sidebar: Sidebar, rowId: string) => {
  const row = menuRows(sidebar).find((r) => r.id === rowId);
  expect(row, rowId).toBeDefined();
  return row?.onClick?.();
};

describe.skipIf(!up)('PostgreSQL menus over the fixture', () => {
  it('F5 on a root that never opened sends no MongoDB request', async () => {
    const sidebar = harness.root.api.ensureSidebar();
    await waitFor(() => rootOf(sidebar) !== undefined, { label: 'the root' });
    const before = harness.faults.observed.length;
    sidebar.onRefreshRow(`connection:${connectionId}`);
    await waitFor(() => false, { timeoutMs: 500, label: 'a pause' }).catch(() => {});
    const sent = harness.faults.observed.slice(before).map((call) => call.path);
    expect(sent.filter((path) => path.startsWith('connectionTree.'))).toEqual([]);
  });

  it('Edit connection opens the PostgreSQL profile in the editor', async () => {
    const sidebar = harness.root.api.ensureSidebar();
    await waitFor(() => rootOf(sidebar) !== undefined, { label: 'the root' });
    const requests: { kind: string; profile?: { providerId: string } }[] = [];
    sidebar.openMenuModalCommand.set((request) => requests.push(request as never));
    sidebar.onContextMenu(`connection:${connectionId}`, { x: 0, y: 0 });
    click(sidebar, 'edit');
    await waitFor(() => requests.length > 0, { label: 'the editor request' });
    expect(requests[0]).toMatchObject({
      kind: 'editConnection',
      profile: { providerId: 'postgresql' }
    });
    sidebar.openMenuModalCommand.set(null);
  });

  it('a menu closes when its row leaves the tree', async () => {
    const sidebar = harness.root.api.ensureSidebar();
    const orders = await openOrders(sidebar);
    sidebar.onContextMenu(orders.id, { x: 0, y: 0 });
    expect(menuRows(sidebar).length).toBeGreaterThan(0);
    const sales = rowNamed(
      rowNamed(rootOf(sidebar)?.children, FIXTURE_DATABASE)?.children,
      'sales'
    );
    sidebar.onExpandedItemsChange(
      sidebar.expandedItems.peek().filter((id) => id !== (sales as SidebarRow).id)
    );
    await waitFor(() => sidebar.menuSections.peek().length === 0, { label: 'the menu closes' });
  });

  it("a table's menu opens its details from the server", async () => {
    const sidebar = harness.root.api.ensureSidebar();
    const orders = await openOrders(sidebar);
    sidebar.onContextMenu(orders.id, { x: 0, y: 0 });
    // Browse leads a relation's menu, and a table offers Import.
    expect(menuRows(sidebar).map((r) => r.id)).toEqual([
      'browse',
      'details',
      'import-table',
      'generate-data',
      'export-table',
      'analyze-schema',
      'copy-name',
      'copy-ddl',
      // The table dialogs' rows (2.1.0): Copy as, Maintenance, and New after Rename.
      'copy-as',
      'pin',
      'refresh',
      'maintenance',
      'rename',
      'new',
      // The tree's Hide and Show Again.
      'hide',
      'clear-rows',
      'drop'
    ]);
    click(sidebar, 'details');
    const modal = harness.root.api.modal.api;
    await waitFor(() => modal.peek() !== null, { label: 'the details modal' });
    const details = modal.peek() as unknown as {
      description: { peek(): { kind: string; columns: { name: string }[] } | undefined };
      name: { peek(): string };
      close(): void;
    };
    await waitFor(() => details.description.peek() !== undefined, {
      label: 'the description',
      timeoutMs: 30_000
    });
    expect(details.description.peek()?.kind).toBe('table');
    expect(details.description.peek()?.columns.map((c) => c.name)).toEqual(['id', 'region']);
    expect(details.name.peek()).toBe('"sales"."orders"');
    details.close();
  });

  it("a table's Generate Data opens MongoDB's window on the table", async () => {
    const sidebar = harness.root.api.ensureSidebar();
    const orders = await openOrders(sidebar);
    sidebar.onContextMenu(orders.id, { x: 0, y: 0 });
    expect(menuRows(sidebar).find((r) => r.id === 'generate-data')?.label).toBe('Generate Data');
    click(sidebar, 'generate-data');
    const modal = harness.root.api.modal.api;
    await waitFor(() => modal.peek() !== null, { label: 'the generate window' });
    const window = modal.peek() as unknown as {
      collectionName: string;
      fields: { peek(): { name: string }[] };
      closeModal(id: string): void;
      modalId: string;
    };
    expect(window.collectionName).toBe('sales.orders');
    await waitFor(() => window.fields.peek().length > 0, {
      label: 'the columns',
      timeoutMs: 30_000
    });
    expect(window.fields.peek().map((f) => f.name)).toEqual(['id', 'region']);
    window.closeModal(window.modalId);
  });

  it("a database's menu opens its Database Map from the catalog", async () => {
    const sidebar = harness.root.api.ensureSidebar();
    await openOrders(sidebar);
    const database = rowNamed(rootOf(sidebar)?.children, FIXTURE_DATABASE)!;
    sidebar.onContextMenu(database.id, { x: 0, y: 0 });
    click(sidebar, 'database-map');
    const tab = async () =>
      Object.values((await harness.trpc.workspace.get.query()).tabs).find(
        (t) => t.type === 'database-map' && t.connectionId === connectionId
      );
    await waitForServer(async () => (await tab()) !== undefined, { label: 'the map tab' });
    const tabId = (await tab())!.id;
    await waitFor(() => harness.root.api.tabs.get(tabId) !== undefined, { label: 'the member' });
    const map = harness.root.api.tabs.get(tabId) as unknown as DatabaseMapApi;
    map.setActive(true);
    await waitFor(() => map.map.peek() !== undefined, { label: 'the map', timeoutMs: 30_000 });
    const read = map.map.peek()!;
    expect(read.providerId).toBe('postgresql');
    expect(map.phase.peek()).toBe('ready');
    // The fixture's composite key, its columns in key order.
    expect(read.relationships).toContainEqual(
      expect.objectContaining({
        origin: 'catalog',
        source: { collection: 'describe.keyed', path: 'pa', columns: ['pa', 'pb'] }
      })
    );
    // A table opens its Browse draft, which runs nothing.
    map.queryCollection('describe.keyed');
    await waitForServer(
      async () =>
        Object.values((await harness.trpc.workspace.get.query()).tabs).some(
          (t) => t.type === 'provider-query' && t.originResource?.name === 'keyed'
        ),
      { label: 'the Browse draft' }
    );
  }, 60_000);

  it('Pin from the menu, then the pin menu reveals it', async () => {
    const sidebar = harness.root.api.ensureSidebar();
    const orders = await openOrders(sidebar);
    sidebar.onContextMenu(orders.id, { x: 0, y: 0 });
    click(sidebar, 'pin');
    await waitFor(() => sidebar.resourcePins.peek().some((p) => p.displayName === 'sales.orders'), {
      label: 'the pin'
    });
    const pin = sidebar.resourcePins.peek().find((p) => p.displayName === 'sales.orders')!;
    // The object's menu now offers Unpin.
    sidebar.onContextMenu(orders.id, { x: 0, y: 0 });
    expect(menuRows(sidebar).map((r) => r.id)).toContain('unpin');
    sidebar.closeMenu();
    // The pin's menu: collapse the tree first, then Reveal opens the path again.
    sidebar.onExpandedItemsChange([]);
    sidebar.onPinnedResourceContextMenu(pin.id, { x: 0, y: 0 });
    expect(menuRows(sidebar).map((r) => r.id)).toEqual([
      'browse',
      'details',
      'export-table',
      'analyze-schema',
      'copy-name',
      'copy-ddl',
      'unpin',
      'reveal'
    ]);
    click(sidebar, 'reveal');
    // Reveal reads the tree options first.
    await waitFor(() => sidebar.focusedItemId.peek() === orders.id, { label: 'the revealed row' });
    expect(sidebar.expandedItems.peek()).toContain(`connection:${connectionId}`);
    // The delete confirmation counts it.
    const confirm = await openModal<
      { pins: { peek(): number }; close(): void },
      'delete-connection'
    >(harness, 'delete-connection', { connectionId, connectionName: 'Menus PG' });
    await waitFor(() => confirm.pins.peek() === 1, { label: 'the pin count' });
    confirm.close();
    await sidebar.unpinResource(pin.id);
  });

  it('the tree option Show system schemas lists the system schemas', async () => {
    const sidebar = harness.root.api.ensureSidebar();
    await openOrders(sidebar);
    // The root menu has no setting row: the option is in the connection form.
    sidebar.onContextMenu(`connection:${connectionId}`, { x: 0, y: 0 });
    expect(menuRows(sidebar).some((r) => r.id === 'show-system-schemas')).toBe(false);
    sidebar.closeMenu();
    const setSystem = async (showSystemSchemas: boolean) => {
      await harness.trpc.uiState.setProviderTree.mutate({
        connectionId,
        tree: { ...DEFAULT_POSTGRESQL_TREE, alwaysShowSchemas: true, showSystemSchemas }
      });
      await bindFor(harness.trpc, providerStateQuery).invalidate(connectionId);
    };
    await setSystem(true);
    await waitFor(
      () =>
        rowNamed(rowNamed(rootOf(sidebar)?.children, FIXTURE_DATABASE)?.children, 'pg_catalog') !==
        undefined,
      { label: 'the system schemas', timeoutMs: 30_000 }
    );
    expect(
      (await harness.trpc.uiState.getProviderState.query({ connectionId })).tree.showSystemSchemas
    ).toBe(true);
    await setSystem(false);
    await waitFor(
      () =>
        rowNamed(rowNamed(rootOf(sidebar)?.children, FIXTURE_DATABASE)?.children, 'pg_catalog') ===
        undefined,
      { label: 'the system schemas hidden', timeoutMs: 30_000 }
    );
  });

  it('an edit that starts a new revision lists the root again', async () => {
    const sidebar = harness.root.api.ensureSidebar();
    await openOrders(sidebar);
    const view = await harness.trpc.providerProfiles.get.query({ connectionId });
    const before = harness.faults.observed.length;
    await harness.trpc.providerProfiles.update.mutate({
      connectionId,
      expectedConfigRevision: (view as { configRevision: number }).configRevision,
      profile: {
        providerId: 'postgresql',
        name: 'Menus PG',
        color: null,
        storeResultDocs: null,
        writeProtection: null,
        savePassword: true,
        config: {
          ...(view as unknown as { config: Record<string, unknown> }).config,
          queryTimeoutMs: 31_000
        },
        secrets: { password: { action: 'keep' }, sshPassword: { action: 'keep' } }
      }
    } as never);
    await waitFor(
      () =>
        harness.faults.observed
          .slice(before)
          .some(
            (call) =>
              call.path === 'providerCatalog.listChildren' &&
              (call.input as { refresh?: boolean; parent?: unknown }).refresh === true &&
              (call.input as { parent?: unknown }).parent === null
          ),
      { label: 'a new listing of the root', timeoutMs: 30_000 }
    );
  });
});
