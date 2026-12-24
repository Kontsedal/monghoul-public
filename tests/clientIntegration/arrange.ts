/**
 * Arranging the world: the setup every branch behind a live query needs.
 *
 * The golden path (`goldenPath.client.integration.test.ts`) walks these steps one assertion at a time,
 * because there the walk IS the subject. Every other file needs the same world as a
 * precondition and should not re-litigate it — hence one helper, driven through the
 * same commands, so a break in the arrangement shows up as a failed `waitFor` here
 * rather than as a puzzling absence three files away.
 *
 * Needs `mongodb-plain` (docker/docker-compose.test.yml, 27025).
 */
import { encodeTreeId } from '@renderer/utils/treeIds';
import { expect } from 'vitest';
import { cachedNames, refreshCollections, refreshDatabases } from './catalogReads';
import { type IntegrationHarness, waitFor, waitForServer } from './harness';
import { MONGO_URI } from './mongo';
import { addConnection } from './profileRoutes';

export interface ConnectedCollection {
  connectionId: string;
  dbName: string;
  collectionName: string;
}

/**
 * A connection row, connected, with `dbName`/`collectionName` synced into the tree.
 *
 * The profile re-read is not sloppiness: `addConnection` broadcasts nothing, because the
 * app's writer refreshes its own window (`connectionModal.controller.ts`), so a wire-level
 * arrangement asks through the app's own accessor. The catalog refreshes (`listChildren` with
 * `refresh`) are then read back from the cache. `connect` DOES push, which is why its wait needs
 * no refetch.
 */
export async function arrangeConnection(
  harness: IntegrationHarness,
  options: { label: string; dbName: string; collectionName: string }
): Promise<ConnectedCollection> {
  const app = harness.root;
  const sidebar = app.api.ensureSidebar();
  await waitFor(() => app.api.isConnectionsLoading.peek() === false, { label: 'connections load' });

  const created = await addConnection(harness.trpc, {
    name: options.label,
    uri: MONGO_URI
  });
  const connectionId = created.id;
  await app.api.refetchConnections();
  await waitFor(() => sidebar.connections.peek()?.some((c) => c.id === connectionId) === true, {
    label: 'connection in the tree'
  });

  await harness.trpc.connectionTree.connect.mutate({ connectionId });
  await waitFor(() => sidebar.connectionStatuses.peek()?.[connectionId] === 'online', {
    label: 'connectionStatus:changed'
  });

  // The catalog routes the tree reads: the databases, then the collections,
  // listed on the server, and the collection in the cache the tree reads.
  await refreshDatabases(harness.trpc, connectionId);
  await refreshCollections(harness.trpc, connectionId, options.dbName);
  await waitForServer(
    async () =>
      (await cachedNames(harness.trpc, connectionId, options.dbName)).includes(
        options.collectionName
      ),
    { label: 'collection in the cache' }
  );

  return { connectionId, dbName: options.dbName, collectionName: options.collectionName };
}

/**
 * Double-click the collection, the way a user opens it, and hand back the tab the tree
 * ended up owning. The new key is diffed rather than assumed to be the only one, so a
 * caller can arrange a second tab.
 */
export async function openCollectionTab(
  harness: IntegrationHarness,
  target: ConnectedCollection
): Promise<string> {
  const app = harness.root;
  const before = new Set(app.api.tabs.items.peek().map((item) => item.key));
  const leaf = encodeTreeId(
    'collection',
    target.connectionId,
    target.dbName,
    target.collectionName
  );

  await app.api.ensureSidebar().onItemDoubleClick(leaf);

  await waitFor(() => app.api.tabs.items.peek().some((item) => !before.has(item.key)), {
    label: 'workspace:tab-added → a new tab member'
  });
  const added = app.api.tabs.items.peek().find((item) => !before.has(item.key));
  expect(added).toBeDefined();
  return added!.key;
}

/** The query-tab member, narrowed. The collection's api is a union across three tab kinds. */
export function queryTabMember(harness: IntegrationHarness, tabId: string) {
  const member = harness.root.api.tabs.get(tabId);
  if (!member || !('queryToolbar' in member) || !('resultViewer' in member)) {
    throw new Error(`tab ${tabId} is not a query tab member`);
  }
  return member;
}

/**
 * Type new code into the tab, the way a keystroke does, then make sure it landed.
 *
 * Two traps:
 *
 *  1. **The sidecar runs the PERSISTED code.** `onExecute` sends only the tab id, so seeding
 *     `deps.editorBuffer` alone silently re-runs the previous query: the buffer it reads
 *     (`queryToolbar.controller.ts`) feeds the write-protection check and nothing else.
 *     `onCodeChange` is the keystroke: it writes the buffer *and* persists
 *     (`queryTab.controller.ts`).
 *  2. **`tab.setCode` broadcasts nothing** (`workspaceModel.updateTabCode` only writes the
 *     row), deliberately: while the user types, the editor is the source of truth and an echo
 *     would fight the keystrokes. So there is no signal to wait on. The keystroke goes to the
 *     window's save lane, and `flushCode` resolves when the lane has saved it, which makes the
 *     following `onExecute` deterministic instead of a race with it.
 */
export async function typeQueryCode(
  harness: IntegrationHarness,
  tabId: string,
  code: string
): Promise<void> {
  const member = queryTabMember(harness, tabId);
  member.onCodeChange(code);
  // The keystroke went to the window's save lane; waiting for the lane to
  // drain is what lands it. A second, direct write would raise the code's revision under the
  // lane, and the next keystroke would meet it as another window's change.
  await member.flushCode();
}

/**
 * Execute the tab and wait for the RESULT, which arrives on `tab:execute-complete` rather
 * than from the call (`executeTab` returns `void`). Pass `code` to run something other than
 * the query the sidebar seeded.
 */
/**
 * A real query, through a real sidecar, against a real Mongo, and the first one in a file also
 * pays for the pooled connect. `waitFor`'s generic 10s default is ample on a warm machine and not
 * on a cold serial CI runner, where a `beforeAll` that times out takes every case of its file with
 * it.
 *
 * 20s rather than more: `testTimeout` is 30s, so a longer budget here would trade a named
 * condition for a bare test timeout, which reports worse. A caller inside a HOOK can pass more:
 * `hookTimeout` is 90s. This is deliberately a per-operation budget and not a raise of the global
 * `waitFor` default, which makes things worse (see `harness.ts`).
 */
const EXECUTE_TIMEOUT_MS = 20_000;

export async function executeQueryTab(
  harness: IntegrationHarness,
  tabId: string,
  options: { code?: string; until: () => boolean; label?: string; timeoutMs?: number }
): Promise<void> {
  if (options.code !== undefined) await typeQueryCode(harness, tabId, options.code);
  await queryTabMember(harness, tabId).queryToolbar.onExecute();
  await waitFor(options.until, {
    label: options.label ?? 'tab:execute-complete',
    timeoutMs: options.timeoutMs ?? EXECUTE_TIMEOUT_MS
  });
}
