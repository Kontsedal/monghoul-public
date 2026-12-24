/**
 * A PostgreSQL draft through the real sidecar and the PostgreSQL fixture. Browse on a table opens
 * its SELECT draft and focuses the editor, and Browse again reuses it; an edit saves with its
 * revision; a save from another window is a conflict that keeps the local text until Reload saved
 * version; a detached window reads the saved draft. Nothing runs.
 *
 * Needs the PostgreSQL fixture (`bun run test:postgres:up`) and `bun run test:client:integration`.
 * With `MONGHOUL_PG_REQUIRED=1` a fixture that is not up fails the file; without it the file skips.
 */

import type { SidebarRow } from '@renderer/features/sidebar/rows/sidebar.rows';
import type { ProviderQueryApi } from '@renderer/features/sqlQuery/providerQuery.controller';
import type { ActionMenuRow } from '@renderer/workspace/providers/actionMenu';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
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
      name: 'Draft PG',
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

function rowNamed(rows: readonly SidebarRow[] | undefined, text: string): SidebarRow | undefined {
  return (rows ?? []).find(
    (row) => (row.label.kind === 'name' || row.label.kind === 'text') && row.label.text === text
  );
}

/** Opens rows down to `sales` > Tables and answers the orders row. */
async function openOrders(sidebar: Sidebar): Promise<SidebarRow> {
  const rootOf = () =>
    sidebar.treeNodes.peek().find((row) => row.id === `connection:${connectionId}`);
  const open = (id: string) => {
    if (!sidebar.expandedItems.peek().includes(id)) {
      sidebar.onExpandedItemsChange([...sidebar.expandedItems.peek(), id]);
    }
  };
  await waitFor(() => rootOf() !== undefined, { label: 'the root' });
  open(`connection:${connectionId}`);
  const database = () => rowNamed(rootOf()?.children, FIXTURE_DATABASE);
  await waitFor(() => database() !== undefined, { label: 'the database', timeoutMs: 30_000 });
  open(database()!.id);
  const sales = () => rowNamed(database()?.children, 'sales');
  await waitFor(() => sales() !== undefined, { label: 'sales', timeoutMs: 30_000 });
  open(sales()!.id);
  // A schema's tables and views are its own children.
  await waitFor(() => rowNamed(sales()?.children, 'orders') !== undefined, {
    label: 'orders',
    timeoutMs: 30_000
  });
  return rowNamed(sales()?.children, 'orders') as SidebarRow;
}

const menuRows = (sidebar: Sidebar): ActionMenuRow[] =>
  sidebar.menuSections.peek().flatMap((section) => [...section.items]);

/** Polls an async check, as `waitFor` does a synchronous one. */
async function until(
  check: () => Promise<boolean>,
  label: string,
  timeoutMs = 10_000
): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** The drafts the sidecar holds, open or not. */
async function drafts(): Promise<ProviderQueryTab[]> {
  const workspace = await harness.trpc.workspace.get.query();
  return Object.values(workspace.tabs).filter(
    (tab): tab is ProviderQueryTab => tab.type === 'provider-query'
  );
}

function draftMember(tabId: string): ProviderQueryApi {
  const member = harness.root.api.tabs.get(tabId);
  if (!member || !('onTextChange' in member)) throw new Error(`${tabId} is not a draft member`);
  return member as unknown as ProviderQueryApi;
}

/** Closes every draft but `keep`, so the next case reads one draft as before. */
async function closeAllBut(keep: string): Promise<void> {
  for (const draft of await drafts()) {
    if (draft.id !== keep) await harness.root.api.closeTab(draft.id);
  }
  await until(async () => (await drafts()).length === 1, 'one draft left');
}

describe.skipIf(!up)('a PostgreSQL draft over the fixture', () => {
  let tabId: string;

  it('Browse opens the SELECT draft, focuses its editor, runs nothing; Browse again opens another', async () => {
    const sidebar = harness.root.api.ensureSidebar();
    const orders = await openOrders(sidebar);
    const operations = await harness.trpc.operations.listOperations.query();
    sidebar.onContextMenu(orders.id, { x: 10, y: 10 });
    await waitFor(() => menuRows(sidebar).some((row) => row.id === 'browse'), {
      label: 'the Browse row'
    });
    menuRows(sidebar)
      .find((row) => row.id === 'browse')
      ?.onClick?.();
    await until(async () => (await drafts()).length === 1, 'the draft');
    const [draft] = await drafts();
    tabId = draft!.id;
    expect(draft).toMatchObject({
      title: 'orders',
      connectionId,
      requestRevision: 1,
      originResource: { kind: 'table', schema: 'sales', name: 'orders' },
      request: { database: FIXTURE_DATABASE, schema: 'sales' }
    });
    // Browse's SELECT opens formatted.
    expect(draft!.request.text).toMatch(/^SELECT\n {2}.*\nFROM\n {2}"sales"\."orders"/s);
    await waitFor(() => harness.fakes.editorBuffer.focused.includes(tabId), {
      label: 'the focus'
    });
    // Nothing ran: no operation came with the draft.
    expect((await harness.trpc.operations.listOperations.query()).length).toBe(operations.length);

    // Browse again, and a double-click on the row, each open a new draft, as a MongoDB
    // collection opens a new tab; the first draft is not focused again.
    sidebar.onContextMenu(orders.id, { x: 10, y: 10 });
    menuRows(sidebar)
      .find((row) => row.id === 'browse')
      ?.onClick?.();
    await until(async () => (await drafts()).length === 2, 'the second draft');
    await sidebar.onItemDoubleClick(orders.id);
    await until(async () => (await drafts()).length === 3, 'the third draft');
    expect(harness.fakes.editorBuffer.focused.filter((id) => id === tabId)).toHaveLength(1);
    await closeAllBut(tabId);
  });

  it('an edit saves with its revision; another window first is a conflict until Reload', async () => {
    const member = draftMember(tabId);
    member.setActive(true);
    await waitFor(() => member.request.peek() !== null, { label: 'the record' });
    member.onTextChange('SELECT 1');
    await until(async () => (await drafts())[0]?.request.text === 'SELECT 1', 'the saved edit');
    expect((await drafts())[0]?.requestRevision).toBe(2);

    // Another window saves revision 3 while this one types.
    const other = { ...(await drafts())[0]!.request, text: 'SELECT 2 -- theirs' };
    // The typing goes on during that save, so this window always holds unsaved text: with none it
    // would take revision 3 as its own base, and the next edit would be no conflict.
    let keys = 0;
    const type = () => member.onTextChange(`SELECT 3 -- ${keys++}`);
    type();
    const typing = setInterval(type, 50);
    try {
      await harness.trpc.providerTabs.updateRequest.mutate({
        tabId,
        expectedRequestRevision: 2,
        request: other
      });
    } finally {
      clearInterval(typing);
    }
    member.onTextChange('SELECT 3 -- mine');
    await waitFor(() => member.state.peek() === 'conflict', {
      label: 'the conflict',
      timeoutMs: 10_000
    });
    expect((await drafts())[0]?.request.text).toBe('SELECT 2 -- theirs');
    expect(member.request.peek()?.text).toBe('SELECT 3 -- mine');
    member.reloadSaved();
    expect(member.request.peek()?.text).toBe('SELECT 2 -- theirs');
    expect(member.state.peek()).toBe('saved');
  });

  it('a detached window reads the saved draft', async () => {
    const detached = harness.openDetachedRoot(tabId);
    try {
      await waitFor(
        () => {
          const record = detached.root.api.record.peek();
          return record?.type === 'provider-query' && record.request.text === 'SELECT 2 -- theirs';
        },
        { label: 'the detached window reads the draft' }
      );
    } finally {
      detached.dispose();
    }
  });

  it('Browse with the draft detached opens a new draft here, and no window comes forward', async () => {
    const sidebar = harness.root.api.ensureSidebar();
    const orders = await openOrders(sidebar);
    // The sidecar's half of a detach: the harness opens no OS window.
    const window = await harness.trpc.window.detachTab.mutate({ tabId });
    expect(window?.tabId).toBe(tabId);
    const focusAsks = harness.fakes.editorBuffer.focused.length;
    const windowsBefore = harness.fakes.platform.focusedWindows.length;
    await sidebar.onItemDoubleClick(orders.id);
    await until(async () => (await drafts()).length === 2, 'the new draft');
    expect(harness.fakes.platform.focusedWindows).toHaveLength(windowsBefore);
    // The focus ask is for the new draft, which this window holds.
    expect(harness.fakes.editorBuffer.focused.length).toBe(focusAsks + 1);
    expect(harness.fakes.editorBuffer.focused.at(-1)).not.toBe(tabId);
    await closeAllBut(tabId);
  });

  it('Reopen closed tab brings the draft back, and an edit saves the next revision', async () => {
    const detached = harness.openDetachedRoot(tabId);
    try {
      await waitFor(() => detached.root.api.record.peek()?.type === 'provider-query', {
        label: 'the detached record'
      });
      await detached.root.api.reattach();
    } finally {
      detached.dispose();
    }
    await waitFor(() => harness.root.api.tabs.get(tabId) !== undefined, {
      label: 'back in the main window'
    });
    await harness.root.api.closeTab(tabId);
    await until(async () => !(await drafts()).some((tab) => tab.id === tabId), 'the close');
    await harness.trpc.tab.restoreTab.mutate({ tabId });
    await waitFor(() => harness.root.api.tabs.get(tabId) !== undefined, {
      label: 'the restored member'
    });
    const member = draftMember(tabId);
    member.setActive(true);
    await waitFor(() => member.request.peek()?.text === 'SELECT 2 -- theirs', {
      label: 'the restored text'
    });
    const before = (await drafts()).find((tab) => tab.id === tabId)!.requestRevision;
    member.onTextChange('SELECT 7 -- after the restore');
    await until(
      async () =>
        (await drafts()).find((tab) => tab.id === tabId)?.request.text ===
        'SELECT 7 -- after the restore',
      'the save after the restore'
    );
    expect((await drafts()).find((tab) => tab.id === tabId)!.requestRevision).toBe(before + 1);
  });

  it('a click on the relation pin opens its draft', async () => {
    const sidebar = harness.root.api.ensureSidebar();
    const orders = await openOrders(sidebar);
    sidebar.onContextMenu(orders.id, { x: 10, y: 10 });
    menuRows(sidebar)
      .find((row) => row.id === 'pin')
      ?.onClick?.();
    await waitFor(() => sidebar.resourcePins.peek().some((p) => p.displayName === 'sales.orders'), {
      label: 'the pin'
    });
    const pin = sidebar.resourcePins.peek().find((p) => p.displayName === 'sales.orders')!;
    const before = (await drafts()).length;
    sidebar.onOpenPinnedResource(pin.id);
    // A new draft, as Browse.
    await until(async () => (await drafts()).length === before + 1, 'the draft from the pin');
    expect(harness.root.api.modal.api.peek()).toBeNull();
  });
});
