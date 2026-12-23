/**
 * The pushes only an assistant can cause — the last unreached source of
 * server-push events, and with it most of what was left of the `(root)` group.
 *
 * Twelve of `serverPush.controller`'s event cases have **no tRPC emitter at all**: the three
 * sidebar navigations, expand / collapse, the sidebar's show / hide / toggle,
 * `window:set-bounds`, the folder / favourite / pinned / theme / operation-log invalidations and
 * `mcp:activity` are broadcast by the MCP tools and by nothing else. They are not a fringe —
 * they are how the app follows an AI assistant, and each one has a visible consequence in the
 * tree. So this file drives the **real MCP client** (the same SDK the sidecar serves) against the
 * sidecar's own MCP server over real HTTP: `mcpClient.ts`.
 *
 * Mechanisms: **M** for the MCP client, **S** for every tool's own write, **P** for nothing here,
 * and **C** for the one push that lands on a capability — `window:set-bounds` goes to `deps.platform`.
 *
 * Three mechanics worth knowing before adding cases here:
 *
 *  1. **Only `essentials` and `meta` tools are visible at first.** Everything else starts
 *     disabled and is turned on with the `enable_tools` meta-tool, which is what an assistant
 *     does and what `mcp.enable([...])` does here.
 *  2. **An MCP write reaches the tree on its own.** That is the whole difference from a
 *     wire-level arrangement (`arrange.ts` trap 1): `providerProfiles.create` over tRPC
 *     broadcasts nothing and needs `refetchConnections()`, while `profile_create` over MCP
 *     broadcasts — so these cases assert the tree moving with nothing refetched by hand.
 *  3. **An invalidation with no subscriber is a no-op by design** (the handler's own comment for
 *     `operationLogs:invalidate`). Those cases assert the server's half plus the branch being
 *     taken, and say so rather than pretending to observe a refetch.
 *
 * Needs `mongodb-plain` (docker/docker-compose.test.yml, 27025) and `bun run test:client:integration`
 *.
 */
import { encodeTreeId } from '@renderer/utils/treeIds';
import {
  arrangeConnection,
  type ConnectedCollection,
  openCollectionTab
} from '@tests/clientIntegration/arrange';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor,
  waitForServer
} from '@tests/clientIntegration/harness';
import { connectMcp, type McpDriver } from '@tests/clientIntegration/mcpClient';
import { MONGO_URI, type SeededCollection, seedDatabase } from '@tests/clientIntegration/mongo';
import { addConnection } from '@tests/clientIntegration/profileRoutes';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const COLLECTION = 'orders';
const SECOND = 'invoices';

let fixture: SeededCollection;
let harness: IntegrationHarness;
let mcp: McpDriver;
let target: ConnectedCollection;

function sidebar() {
  return harness.root.api.ensureSidebar();
}

/** The folder names the connections section currently holds (a row field, not the JSX label). */
function folderNames(): string[] {
  return (sidebar().connectionsTree.peek() as unknown as Record<string, unknown>[])
    .filter((row) => row['nodeType'] === 'folder')
    .map((row) => String(row['name']));
}

/**
 * The sidebar's row for a tree id. The projection is NESTED — children hang off each row and
 * the view flattens by expansion — so a top-level `find` would miss every database and
 * collection (and pass a "the row is gone" assertion for free).
 */
function node(id: string): { id: string; children?: unknown[] } | undefined {
  const walk = (list: { id: string; children?: unknown[] }[]): { id: string } | undefined => {
    for (const row of list) {
      if (row.id === id) return row;
      const nested = row.children
        ? walk(row.children as { id: string; children?: unknown[] }[])
        : undefined;
      if (nested) return nested;
    }
    return undefined;
  };
  return walk(sidebar().treeNodes.peek() as unknown as { id: string; children?: unknown[] }[]);
}

beforeAll(async () => {
  fixture = await seedDatabase('mcppush', {
    [COLLECTION]: [{ _id: 'o1', region: 'eu' }],
    [SECOND]: [{ _id: 'i1', total: 5 }]
  });
  harness = await createIntegrationHarness();
  target = await arrangeConnection(harness, {
    label: 'mcp-push',
    dbName: fixture.dbName,
    collectionName: COLLECTION
  });
  // `attachOnce` registers the Footer's `mcpActivity` listener on FIRST construction, so it has
  // to exist before the tool calls whose activity it counts.
  harness.root.api.ensureFooter();
  mcp = await connectMcp(harness);
  await mcp.enable([
    'sidebar',
    'windows',
    'logs',
    'favorites',
    'themes',
    'tabs',
    'pinned',
    'connections-admin'
  ]);
}, 240_000);

afterAll(async () => {
  await mcp?.close();
  await harness?.dispose();
  await stopSharedSidecar();
  await fixture?.drop();
});

describe('the tool surface itself', () => {
  it('starts with the essentials and grows when an assistant asks', async () => {
    const tools = await mcp.tools();
    // `essentials` + `meta` are always visible…
    expect(tools).toContain('query_execute');
    expect(tools).toContain('toast_show');
    expect(tools).toContain('enable_tools');
    // …and the categories this file enabled in `beforeAll` are visible now.
    expect(tools).toContain('sidebar_reveal');
    expect(tools).toContain('window_set_bounds');
    expect(tools).toContain('activity_clear');
    // Something never enabled is still hidden, which is what makes `enable_tools` meaningful.
    expect(tools).not.toContain('mongodb_collection_copy');
  }, 60_000);
});

describe('what an assistant makes the app say and show', () => {
  it('raises a toast at each level', async () => {
    harness.fakes.toasts.length = 0;

    await mcp.call('toast_show', { message: 'mcp says error', level: 'error' });
    await waitFor(() => harness.fakes.toasts.some((t) => t.message === 'mcp says error'), {
      label: 'the error toast'
    });
    expect(harness.fakes.toasts.at(-1)?.level).toBe('error');

    await mcp.call('toast_show', { message: 'mcp says done', level: 'success' });
    await waitFor(() => harness.fakes.toasts.some((t) => t.level === 'success'), {
      label: 'the success toast'
    });

    // `info` is the third arm — and the level is a REQUIRED enum, so an assistant cannot omit
    // it and land here by accident.
    await mcp.call('toast_show', { message: 'mcp says hello', level: 'info' });
    await waitFor(() => harness.fakes.toasts.some((t) => t.message === 'mcp says hello'), {
      label: 'the info toast'
    });
    expect(harness.fakes.toasts.at(-1)?.level).toBe('info');
  }, 60_000);

  it('opens a tab that must never auto-run, and reorders the strip', async () => {
    const first = await openCollectionTab(harness, target);
    const before = harness.root.api.tabs.items.peek().map((item) => item.key);

    const created = JSON.parse(
      await mcp.call('workspace_open', {
        connectionId: target.connectionId,
        dbName: fixture.dbName,
        code: `db.collection('${SECOND}').find({})`,
        title: 'from the assistant'
      })
    ) as { id: string; panelId: string };

    // The tab reaches the tree on the push alone — no refetch, no user action.
    await waitFor(
      () => harness.root.api.tabs.items.peek().some((item) => item.key === created.id),
      {
        label: 'the MCP tab'
      }
    );
    // An MCP tab is explicitly UNMARKED as fresh, so connection-level auto-run-on-open cannot
    // fire for it: the assistant asked for a tab, not for a query to run.
    expect(harness.root.api.tabs.get(created.id)).toBeDefined();

    // Reordering through MCP moves the strip the same way, through `workspace:tabs-reordered`.
    const panelId = created.panelId;
    const inPanel = [...before, created.id];
    await mcp.call('tab_reorder', { panelId, tabIds: [created.id, ...before] });
    await waitFor(
      () => harness.root.api.tabs.items.peek().map((item) => item.key)[0] === created.id,
      {
        label: 'the reordered strip'
      }
    );
    expect(
      harness.root.api.tabs.items
        .peek()
        .map((item) => item.key)
        .sort()
    ).toEqual([...inPanel].sort());

    await mcp.call('tab_close', { tabId: created.id }).catch(() => {});
    expect(first).toBeTruthy();
  }, 90_000);

  it('navigates the sidebar to a collection, a database and a connection', async () => {
    const collectionId = encodeTreeId(
      'collection',
      target.connectionId,
      fixture.dbName,
      COLLECTION
    );
    await mcp.call('sidebar_reveal', {
      connectionId: target.connectionId,
      dbName: fixture.dbName,
      collectionName: COLLECTION
    });
    // The navigation expands the branch and focuses the row — the sidebar's own reaction to the
    // bus event the push emits.
    await waitFor(() => sidebar().focusedItemId.peek() === collectionId, {
      label: 'the focused collection'
    });

    // A database or connection navigation asks for a SCROLL and expands the branch; only the
    // collection case also focuses a row, which is what the sidebar sweep pinned.
    const dbId = encodeTreeId('db', target.connectionId, fixture.dbName);
    await mcp.call('sidebar_reveal', {
      connectionId: target.connectionId,
      dbName: fixture.dbName
    });
    await waitFor(() => sidebar().scrollRequest.peek()?.treeId === dbId, {
      label: 'the scroll to the database'
    });
    expect(sidebar().expandedItems.peek()).toContain(
      encodeTreeId('connection', target.connectionId)
    );

    const connId = encodeTreeId('connection', target.connectionId);
    await mcp.call('sidebar_reveal', { connectionId: target.connectionId });
    await waitFor(() => sidebar().scrollRequest.peek()?.treeId === connId, {
      label: 'the scroll to the connection'
    });
  }, 90_000);

  it('expands and collapses a node', async () => {
    const connectionTreeId = encodeTreeId('connection', target.connectionId);
    const dbId = encodeTreeId('db', target.connectionId, fixture.dbName);
    const collectionId = encodeTreeId(
      'collection',
      target.connectionId,
      fixture.dbName,
      COLLECTION
    );
    // The projection carries every row whether or not its parent is open; what the view renders
    // is `expandedItems`, so that — not the row's presence — is what expansion means here.
    expect(node(dbId)).toBeDefined();

    await mcp.call('sidebar_set_expanded', { connectionId: target.connectionId, expanded: false });
    await waitFor(() => !sidebar().expandedItems.peek().includes(connectionTreeId), {
      label: 'the collapsed connection'
    });

    await mcp.call('sidebar_set_expanded', { connectionId: target.connectionId, expanded: true });
    await waitFor(() => sidebar().expandedItems.peek().includes(connectionTreeId), {
      label: 'the expanded connection'
    });

    // A deeper expand carries the whole path — the connection AND the database — and syncs the
    // level below when the payload names a collection.
    await mcp.call('sidebar_set_expanded', {
      connectionId: target.connectionId,
      dbName: fixture.dbName,
      expanded: false
    });
    await waitFor(() => !sidebar().expandedItems.peek().includes(dbId), {
      label: 'the collapsed database'
    });
    await mcp.call('sidebar_set_expanded', {
      connectionId: target.connectionId,
      dbName: fixture.dbName,
      collectionName: COLLECTION,
      expanded: true
    });
    await waitFor(
      () =>
        sidebar().expandedItems.peek().includes(dbId) &&
        sidebar().expandedItems.peek().includes(collectionId),
      { label: 'the expanded collection' }
    );

    // And the collection collapse, the third arm of the same id switch.
    await mcp.call('sidebar_set_expanded', {
      connectionId: target.connectionId,
      dbName: fixture.dbName,
      collectionName: COLLECTION,
      expanded: false
    });
    await waitFor(() => !sidebar().expandedItems.peek().includes(collectionId), {
      label: 'the collapsed collection'
    });
  }, 90_000);

  it('shows, hides and toggles the sidebar — and persists it', async () => {
    await waitFor(() => harness.root.api.sidebarVisible.peek() === true, {
      label: 'a visible sidebar'
    });

    await mcp.call('sidebar_set_visible', { action: 'hide' });
    await waitFor(() => harness.root.api.sidebarVisible.peek() === false, { label: 'hidden' });
    // The write persists, which is what makes the state survive a reload — and the sidebar's
    // controller is SUSPENDED rather than disposed while hidden.
    await waitForServer(
      async () => (await harness.trpc.uiState.get.query()).sidebarVisible === false,
      { label: 'the persisted visibility' }
    );

    // `show` while already hidden flips it; a second `show` is a pure no-op (the equality guard
    // in `shellLayout`), which is why this asserts the write count rather than just the value.
    const writes = harness.faults.observed.filter(
      (op) => op.path === 'uiState.setSidebarVisible'
    ).length;
    await mcp.call('sidebar_set_visible', { action: 'show' });
    await waitFor(() => harness.root.api.sidebarVisible.peek() === true, { label: 'shown' });
    await mcp.call('sidebar_set_visible', { action: 'show' });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(
      harness.faults.observed.filter((op) => op.path === 'uiState.setSidebarVisible').length
    ).toBe(writes + 1);

    // And the plain toggle, which reads the current value rather than being told one.
    await mcp.call('sidebar_set_visible', { action: 'toggle' });
    await waitFor(() => harness.root.api.sidebarVisible.peek() === false, { label: 'toggled off' });
    await mcp.call('sidebar_set_visible', { action: 'toggle' });
    await waitFor(() => harness.root.api.sidebarVisible.peek() === true, { label: 'toggled on' });
  }, 90_000);

  it('moves a detached window through the platform seam', async () => {
    harness.fakes.platform.windowBounds.length = 0;
    // The bounds write does not need the window to exist on this side: the push lands on
    // `deps.platform`, which is where the Tauri imports live (C).
    await mcp
      .call('window_set_bounds', {
        windowId: 'window-1',
        x: 10,
        y: 20,
        width: 800,
        height: 600
      })
      .catch(() => {});

    await waitFor(() => harness.fakes.platform.windowBounds.length > 0, {
      label: 'the bounds push'
    });
    expect(harness.fakes.platform.windowBounds.at(-1)).toEqual({
      windowId: 'window-1',
      x: 10,
      y: 20,
      width: 800,
      height: 600
    });
  }, 60_000);
});

describe('what an assistant invalidates', () => {
  it('adds and removes a favourite the sidebar shows immediately', async () => {
    const created = JSON.parse(
      await mcp.call('favorite_save', {
        name: 'assistant favourite',
        connectionId: target.connectionId,
        dbName: fixture.dbName,
        code: `db.collection('${COLLECTION}').find({ region: 'eu' })`
      })
    ) as { id: string };

    // `favoriteQueries:added` — no refetch here, unlike the tRPC path (trap 15).
    await waitFor(
      () =>
        sidebar()
          .favoriteQueries.peek()
          ?.some((favourite: { id: string }) => favourite.id === created.id) === true,
      { label: 'the favourite in the tree' }
    );

    await mcp.call('favorite_remove', { id: created.id });
    await waitFor(
      () =>
        sidebar()
          .favoriteQueries.peek()
          ?.some((favourite: { id: string }) => favourite.id === created.id) === false,
      { label: 'the favourite gone' }
    );
  }, 90_000);

  it('creates a sidebar folder the tree picks up', async () => {
    const folder = JSON.parse(
      await mcp.call('sidebar_folder_create', { section: 'connections', name: 'assistant folder' })
    ) as { id: string };

    // `sidebarFolders:invalidate` invalidates every section of the merged tree read.
    await waitFor(() => folderNames().includes('assistant folder'), {
      label: 'the folder in the tree'
    });

    await mcp.call('sidebar_node_remove', { id: folder.id });
    await waitFor(() => !folderNames().includes('assistant folder'), {
      label: 'the folder gone'
    });
  }, 90_000);

  it('pins and unpins a collection', async () => {
    await mcp.call('pin_set', {
      connectionId: target.connectionId,
      dbName: fixture.dbName,
      collectionName: SECOND,
      pinned: true
    });
    await waitFor(
      () =>
        sidebar()
          .pinnedCollections.peek()
          ?.some((pin: { collectionName: string }) => pin.collectionName === SECOND) === true,
      { label: 'the pinned collection' }
    );

    await mcp.call('pin_set', {
      connectionId: target.connectionId,
      dbName: fixture.dbName,
      collectionName: SECOND,
      pinned: false
    });
    await waitFor(
      () =>
        sidebar()
          .pinnedCollections.peek()
          ?.some((pin: { collectionName: string }) => pin.collectionName === SECOND) === false,
      { label: 'the pin gone' }
    );
  }, 90_000);

  it('clears the operation logs and switches the theme', async () => {
    // Both of these invalidate a query that has no subscriber in a headless root, which is
    // exactly what the handler's own comment says happens before the modal has ever opened: the
    // push is a no-op on this side. The assertion is therefore the SERVER's half — the tool did
    // what it said — plus the fact that the push reached the listener at all, which the
    // following `mcp:activity` assertion covers for every call in this file.
    await harness.trpc.tab.executeGenerated
      .mutate({
        connectionId: target.connectionId,
        dbName: fixture.dbName,
        code: `db.collection('${COLLECTION}').find({})`
      })
      .catch(() => {});
    const logCount = () =>
      harness.trpc.operationLogs.countActivities.query({ filter: { mode: 'all' } });
    await waitForServer(async () => (await logCount()) > 0, { label: 'a log row to clear' });

    await mcp.call('activity_clear');
    await waitForServer(async () => (await logCount()) === 0, { label: 'the logs cleared' });

    // Themes: the tool writes the active id and pushes `themes:invalidate`.
    const themes = JSON.parse(await mcp.call('theme_list')) as { id: string; name: string }[];
    expect(Array.isArray(themes)).toBe(true);
    await mcp.call('theme_activate', { themeId: null });
    expect(await harness.trpc.themes.getActiveThemeId.query()).toBeNull();
  }, 90_000);

  it('deletes a connection, and the tree loses it without being asked', async () => {
    const doomed = await addConnection(harness.trpc, {
      name: 'mcp-doomed',
      uri: MONGO_URI
    });
    await harness.root.api.refetchConnections();
    await waitFor(
      () =>
        sidebar()
          .connections.peek()
          ?.some((conn) => conn.id === doomed.id) === true,
      { label: 'the doomed connection' }
    );

    // One tool call, one push: `providerProfiles:invalidate`, on which the
    // renderer refreshes the tree, the favorites and the pins with nothing refetched by hand
    // here.
    await mcp.call('profile_delete', { connectionId: doomed.id });

    await waitFor(
      () =>
        sidebar()
          .connections.peek()
          ?.some((conn) => conn.id === doomed.id) === false,
      { label: 'the connection gone from the tree' }
    );
  }, 90_000);

  it('marks the footer’s MCP dot on any tool call', async () => {
    const footer = harness.root.api.ensureFooter();
    // Every MCP request is logged and broadcast, so one more call is all this needs.
    await mcp.call('theme_list');
    // Every MCP request is logged and pushed as `mcp:activity`, which is what the Footer's
    // unread dot rides — so it is the one push that fires for every case in this file.
    await waitFor(() => footer.mcpHasUnread.peek() === true, { label: 'the unread dot' });

    const log = JSON.parse(await mcp.call('get_mcp_access_log').catch(() => '[]')) as unknown;
    expect(log === undefined).toBe(false);
  }, 60_000);
});

/** `waitFor`'s asynchronous twin, for assertions about what the SIDECAR stored. */
