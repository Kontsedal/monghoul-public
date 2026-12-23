import type { CtrlApi } from '@kontsedal/olas-core';
import type { deleteConnectionModalController } from '@renderer/features/modals/system/deleteConnectionModal/deleteConnectionModal.controller';
import {
  arrangeConnection,
  openCollectionTab,
  queryTabMember
} from '@tests/clientIntegration/arrange';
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
import { addConnection } from '@tests/clientIntegration/profileRoutes';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

/**
 * A connection delete from its confirmation, over a real sidecar: the dialog counts what goes and
 * what stays, a favorite moves or stays with no connection, the map tab closes, and the query tab
 * stays open with the connection unavailable and Run off.
 *
 * Needs `mongodb-plain` (docker/docker-compose.test.yml, 27025).
 */

type DeleteApi = CtrlApi<typeof deleteConnectionModalController>;

let harness: IntegrationHarness;
let fixture: SeededCollection;

beforeAll(async () => {
  await installModalCatalog();
  fixture = await seedDatabase('profile_delete', { orders: [{ _id: 'o1', total: 5 }] });
  harness = await createIntegrationHarness();
}, 90_000);

afterEach(async () => {
  harness.fakes.deps.modals?.closeAll();
  await waitFor(() => harness.root.api.modal.api.peek() === null, { label: 'modal disposed' });
  harness.fakes.toasts.length = 0;
});

afterAll(async () => {
  await harness?.dispose();
  await stopSharedSidecar();
  await fixture?.drop();
  resetModalCatalog();
});

const unique = (name: string) => `${name}-${Math.random().toString(36).slice(2, 8)}`;

async function openDelete(connectionId: string, connectionName: string): Promise<DeleteApi> {
  const dialog = await openModal<DeleteApi, 'delete-connection'>(harness, 'delete-connection', {
    connectionId,
    connectionName
  });
  await waitFor(() => dialog.ready.peek(), { label: 'the counts read' });
  return dialog;
}

async function submitAndClose(dialog: DeleteApi): Promise<void> {
  await dialog.submit();
  await waitFor(() => harness.root.api.modal.api.peek() === null, { label: 'the delete closing' });
}

describe('the connection delete confirmation', () => {
  it('moves a favorite, closes the map tab, and keeps the query tab open with the connection unavailable', async () => {
    const name = unique('delete-move');
    const target = await arrangeConnection(harness, {
      label: name,
      dbName: fixture.dbName,
      collectionName: 'orders'
    });
    const other = await addConnection(harness.trpc, { name: unique('move-to'), uri: MONGO_URI });
    await harness.root.api.refetchConnections();
    const queryTabId = await openCollectionTab(harness, target);
    const map = await harness.trpc.tab.openDatabaseMap.mutate({
      connectionId: target.connectionId,
      dbName: fixture.dbName,
      title: 'orders map'
    });
    const monitor = await harness.trpc.tab.addClusterMonitor.mutate({
      connectionId: target.connectionId,
      title: 'monitor',
      pollIntervalMs: 5000
    });
    await waitFor(() => harness.root.api.tabs.items.peek().some((i) => i.key === map.tab.id), {
      label: 'the map tab member'
    });
    const favorite = await harness.trpc.favoriteQueries.add.mutate({
      type: 'query',
      name: unique('moved favorite'),
      code: "db.collection('orders').find()",
      connectionId: target.connectionId,
      dbName: fixture.dbName
    });

    const dialog = await openDelete(target.connectionId, name);
    // Three reads fill the dialog: the profiles, the favorites and the tabs. Each one is waited
    // for, because CI answered the first before the favorites (run 41416048350).
    await waitFor(
      () =>
        dialog.favoritesOptions.peek().some((o) => o.value === other.id) &&
        dialog.favorites.peek() === 1 &&
        dialog.keptTabs.peek().length > 0,
      { label: 'the move target, the favorite and the tabs read' }
    );
    expect(dialog.favorites.peek()).toBe(1);
    expect(dialog.keptTabs.peek().map((t) => t.id)).toEqual([queryTabId]);
    expect(
      dialog.closingTabs
        .peek()
        .map((t) => t.id)
        .sort()
    ).toEqual([map.tab.id, monitor.id].sort());

    dialog.favoritesChoice.set(other.id);
    await submitAndClose(dialog);

    expect(harness.fakes.toasts.map((t) => t.message)).toContain(
      `Connection "${name}" deleted successfully`
    );
    const moved = (await harness.trpc.favoriteQueries.getAll.query()).find(
      (f) => f.id === favorite.id
    );
    expect(moved?.connectionId).toBe(other.id);

    // The one `providerProfiles:invalidate` reaches the query tab: it shows the connection
    // unavailable, and Run is off. The map tab leaves the workspace.
    await waitFor(() => queryTabMember(harness, queryTabId).connectionUnavailable.peek(), {
      label: 'the query tab sees its connection gone'
    });
    expect(queryTabMember(harness, queryTabId).queryToolbar.isExecuteDisabled.peek()).toBe(true);
    await waitFor(
      () =>
        !harness.root.api.tabs.items
          .peek()
          .some((item) => item.key === map.tab.id || item.key === monitor.id),
      { label: 'the map and monitor tabs closing' }
    );
    // They leave the closed-tab list too, so Reopen closed tab cannot bring them back.
    const closed = (await harness.trpc.tab.listClosedTabs.query()).map((t) => t.id);
    expect(closed).not.toContain(map.tab.id);
    expect(closed).not.toContain(monitor.id);
    expect(closed).not.toContain(queryTabId);

    // Select connection points the tab at the connection the favorite moved to.
    queryTabMember(harness, queryTabId).selectConnection(other.id);
    await waitFor(() => !queryTabMember(harness, queryTabId).connectionUnavailable.peek(), {
      label: 'the tab retargeted'
    });
    // The target write is tracked work on the tab's save lane; the sidecar has it once it lands.
    await waitForServer(
      async () =>
        ((await harness.trpc.tab.get.query({ id: queryTabId })) as { connectionId?: string })
          .connectionId === other.id,
      { label: 'the new target stored' }
    );
  });

  it('keeps a favorite with no connection by default', async () => {
    const name = unique('delete-keep');
    const created = await addConnection(harness.trpc, {
      name,
      connectionMode: 'form',
      host: '127.0.0.1',
      port: 1,
      uri: 'mongodb://127.0.0.1:1'
    } as never);
    await harness.root.api.refetchConnections();
    const favorite = await harness.trpc.favoriteQueries.add.mutate({
      type: 'query',
      name: unique('kept favorite'),
      code: "db.collection('orders').find()",
      connectionId: created.id,
      dbName: 'shop'
    });

    const dialog = await openDelete(created.id, name);
    // The favorites list is cached from the first case, so the dialog is ready with the old
    // list. The add above reaches it by the `favoriteQueries:added` push, which comes late under
    // load ("expected 1, got 0" in a full run).
    await waitFor(() => dialog.favorites.peek() === 1, { label: 'the added favorite read' });
    expect(dialog.favoritesChoice.peek()).toBe('keep');
    await submitAndClose(dialog);

    const kept = (await harness.trpc.favoriteQueries.getAll.query()).find(
      (f) => f.id === favorite.id
    );
    expect(kept).toBeDefined();
    expect(kept?.connectionId).toBeUndefined();
    await waitFor(() => !harness.root.api.connections.peek()?.some((c) => c.id === created.id), {
      label: 'the profile leaving the list'
    });
  });
});
