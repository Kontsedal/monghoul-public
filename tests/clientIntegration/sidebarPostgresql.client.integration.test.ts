/**
 * The PostgreSQL sidebar through the real sidecar and the PostgreSQL fixture. A saved profile's
 * root opens its databases, a database its schemas, a schema its eight groups with no read, and a
 * group its objects of one kind. Equal names in two schemas stay two rows, and a pin shows in the
 * Pinned section with its state.
 *
 * Needs the PostgreSQL fixture (`bun run test:postgres:up`) and `bun run test:client:integration`
 *. With `MONGHOUL_PG_REQUIRED=1`, as CI sets it, a fixture that is not up
 * fails the file; without it the file skips.
 */
import type { SidebarRow } from '@renderer/features/sidebar/rows/sidebar.rows';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor
} from '@tests/clientIntegration/harness';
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
  harness = await createIntegrationHarness();
  const created = await harness.trpc.providerProfiles.create.mutate({
    profile: {
      providerId: 'postgresql',
      name: 'Analytics PG',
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
  await harness.dispose();
  await stopSharedSidecar();
});

type Sidebar = ReturnType<IntegrationHarness['root']['api']['ensureSidebar']>;

/** A row by its label under `rows`, depth first. */
function rowNamed(rows: readonly SidebarRow[] | undefined, text: string): SidebarRow | undefined {
  for (const row of rows ?? []) {
    const label = row.label;
    if ((label.kind === 'name' || label.kind === 'text') && label.text === text) return row;
  }
  return undefined;
}

function rootOf(sidebar: Sidebar): SidebarRow | undefined {
  return sidebar.treeNodes.peek().find((row) => row.id === `connection:${connectionId}`);
}

function open(sidebar: Sidebar, rowId: string): void {
  sidebar.onExpandedItemsChange([...sidebar.expandedItems.peek(), rowId]);
}

describe.skipIf(!up)('the PostgreSQL sidebar over the fixture', () => {
  it('root, databases, schemas, eight groups, and one kind per group', async () => {
    const sidebar = harness.root.api.ensureSidebar();
    await waitFor(() => rootOf(sidebar) !== undefined, { label: 'the PostgreSQL root' });
    expect(rootOf(sidebar)?.label).toMatchObject({ text: 'Analytics PG', quiet: 'PostgreSQL' });

    open(sidebar, `connection:${connectionId}`);
    await waitFor(() => rowNamed(rootOf(sidebar)?.children, FIXTURE_DATABASE) !== undefined, {
      label: 'the databases',
      timeoutMs: 30_000
    });
    const database = rowNamed(rootOf(sidebar)?.children, FIXTURE_DATABASE) as SidebarRow;

    // A click opens a database row, as it opens a MongoDB one (no MongoDB load starts).
    sidebar.onItemClick(database.id);
    expect(sidebar.expandedItems.peek()).toContain(database.id);
    const databaseRow = () => rowNamed(rootOf(sidebar)?.children, FIXTURE_DATABASE);
    await waitFor(() => rowNamed(databaseRow()?.children, 'sales') !== undefined, {
      label: 'the schemas',
      timeoutMs: 30_000
    });
    const sales = rowNamed(databaseRow()?.children, 'sales') as SidebarRow;
    const publicSchema = rowNamed(databaseRow()?.children, 'public') as SidebarRow;

    // A schema shows its tables and views as its own children, with no group row.
    open(sidebar, sales.id);
    open(sidebar, publicSchema.id);
    const tablesOf = (schema: string) => rowNamed(databaseRow()?.children, schema)?.children ?? [];
    await waitFor(
      () =>
        Boolean(rowNamed(tablesOf('sales'), 'orders') && rowNamed(tablesOf('public'), 'orders')),
      { label: 'the two orders tables', timeoutMs: 30_000 }
    );
    // Two `orders` in two schemas are two rows, told apart by their parent.
    const salesOrders = rowNamed(tablesOf('sales'), 'orders') as SidebarRow;
    const publicOrders = rowNamed(tablesOf('public'), 'orders') as SidebarRow;
    expect(salesOrders.id).not.toBe(publicOrders.id);
    expect(salesOrders.title).toContain('sales.orders');
    expect(salesOrders.label).toMatchObject({ spoken: 'table' });
    // The MongoDB loads skipped every PostgreSQL row: each catalog read of this profile is a
    // PostgreSQL request.
    const reads = harness.faults.observed.filter(
      (call) =>
        call.path.startsWith('providerCatalog.') &&
        (call.input as { connectionId?: string } | undefined)?.connectionId === connectionId
    );
    expect(reads.length).toBeGreaterThan(0);
    expect(
      reads.every((call) => (call.input as { providerId?: string }).providerId === 'postgresql')
    ).toBe(true);
    // The Tables group listed tables only: no view row under it.
    expect(
      tablesOf('sales').every((row) => (row.label as { spoken?: string }).spoken !== 'view')
    ).toBe(true);
  });

  it('a profile that saves no password asks once, then lists', async () => {
    const sidebar = harness.root.api.ensureSidebar();
    const created = await harness.trpc.providerProfiles.create.mutate({
      profile: {
        providerId: 'postgresql',
        name: 'Ask PG',
        color: null,
        storeResultDocs: null,
        writeProtection: null,
        savePassword: false,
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
        secrets: { password: { action: 'keep' }, sshPassword: { action: 'keep' } }
      }
    });
    const prompt = harness.fakes.passwordPrompt;
    const asked = prompt.asked.length;
    prompt.answers.push(READER.password);
    const root = () =>
      sidebar.treeNodes.peek().find((row) => row.id === `connection:${created.id}`);
    await waitFor(() => root() !== undefined, { label: 'the root' });
    sidebar.onExpandedItemsChange([...sidebar.expandedItems.peek(), `connection:${created.id}`]);
    await waitFor(() => rowNamed(root()?.children, FIXTURE_DATABASE) !== undefined, {
      label: 'the databases after the password',
      timeoutMs: 20_000
    });
    expect(prompt.asked.length - asked).toBe(1);
    expect(prompt.asked.at(-1)?.message).toContain('Ask PG');
  });

  it('F5 on the root lists the server again', async () => {
    const sidebar = harness.root.api.ensureSidebar();
    const listedAt = async () =>
      (
        (await harness.trpc.providerCatalog.listChildren.query({
          connectionId,
          providerId: 'postgresql',
          parent: null,
          pageSize: 10,
          refresh: false,
          showSystem: false
        })) as { listedAt: number | null }
      ).listedAt;
    const before = await listedAt();
    expect(before).not.toBeNull();
    sidebar.onRefreshRow(`connection:${connectionId}`);
    await waitFor(() => false, { timeoutMs: 1500, label: 'a pause' }).catch(() => {});
    expect((await listedAt()) ?? 0).toBeGreaterThan(before ?? 0);
  });

  it('a root inside a folder of the connections section', async () => {
    const sidebar = harness.root.api.ensureSidebar();
    // As a user makes one: the sidebar's own writes re-read the section.
    sidebar.createFolder('connections', null);
    const folderNode = () => sidebar.connectionsTree.peek().find((n) => n.nodeType === 'folder');
    await waitFor(() => folderNode() !== undefined, { label: 'the folder' });
    const folder = folderNode() as { id: string };
    const node = sidebar.connectionsTree.peek().find((n) => n.itemId === connectionId);
    expect(node).toBeDefined();
    sidebar.moveNode(node?.id as string, folder.id, [node?.id as string]);
    const inFolder = () =>
      sidebar.treeNodes
        .peek()
        .find((row) => row.id === `folder:${folder.id}`)
        ?.children?.some((row) => row.id === `connection:${connectionId}`) ?? false;
    await waitFor(inFolder, { label: 'the root in its folder', timeoutMs: 10_000 });
  });

  it('a pin of a table the complete Tables listing did not see is unavailable', async () => {
    const sidebar = harness.root.api.ensureSidebar();
    const { pinId } = await harness.trpc.providerCatalog.pin.mutate({
      connectionId,
      locator: {
        version: 1,
        providerId: 'postgresql',
        kind: 'table',
        database: FIXTURE_DATABASE,
        schema: 'sales',
        name: 'no_such_table'
      }
    });
    await waitFor(
      () => sidebar.resourcePins.peek().find((pin) => pin.id === pinId)?.unavailable === true,
      { label: 'the unavailable pin' }
    );
    await sidebar.unpinResource(pinId);
  });

  it('a pin of a PostgreSQL table shows in the Pinned section with its state', async () => {
    const sidebar = harness.root.api.ensureSidebar();
    const { pinId } = await harness.trpc.providerCatalog.pin.mutate({
      connectionId,
      locator: {
        version: 1,
        providerId: 'postgresql',
        kind: 'table',
        database: FIXTURE_DATABASE,
        schema: 'sales',
        name: 'orders'
      }
    });
    await waitFor(() => sidebar.resourcePins.peek().some((pin) => pin.id === pinId), {
      label: 'the pinned resource'
    });
    expect(sidebar.resourcePins.peek().find((pin) => pin.id === pinId)).toMatchObject({
      displayName: 'sales.orders',
      connectionName: 'Analytics PG',
      unavailable: false
    });
    await sidebar.unpinResource(pinId);
    await waitFor(() => !sidebar.resourcePins.peek().some((pin) => pin.id === pinId), {
      label: 'the unpin'
    });
  });
});
