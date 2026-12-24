/**
 * The palette and the sidebar menus with the saved-work readers.
 *
 * A saved query whose connection the user deleted, with "keep", is read over the real sidecar:
 * Ctrl+K lists it as "No connection (was <name>)", Enter opens the connection picker rather than a
 * tab, and Mod+Enter opens it to assign. Its sidebar row's menu offers its five items, and Copy
 * Query copies its code.
 */

import { arrangeConnection } from '@tests/clientIntegration/arrange';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor
} from '@tests/clientIntegration/harness';
import { type SeededCollection, seedDatabase } from '@tests/clientIntegration/mongo';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const NAME = 'Lost receipts';
const CODE = 'db.receipts.find({ lost: true })';
const CONNECTION = 'readers-archive';

let fixture: SeededCollection;
let harness: IntegrationHarness;
let favoriteId: string;
let uninstall: () => void;

beforeAll(async () => {
  fixture = await seedDatabase('saved-work-readers', { receipts: [{ _id: 1, lost: true }] });
  harness = await createIntegrationHarness({ isolate: true });
  // The shared write modules open their modals through the module-level service.
  uninstall = harness.fakes.installModalService();
  const target = await arrangeConnection(harness, {
    label: CONNECTION,
    dbName: fixture.dbName,
    collectionName: 'receipts'
  });
  const favorite = await harness.trpc.favoriteQueries.add.mutate({
    name: NAME,
    connectionId: target.connectionId,
    dbName: fixture.dbName,
    code: CODE
  });
  favoriteId = favorite.id;
  await harness.trpc.providerProfiles.delete.mutate({
    connectionId: target.connectionId,
    favorites: 'keep'
  });
}, 120_000);

afterAll(async () => {
  uninstall?.();
  await harness?.dispose();
  await fixture?.drop();
  await stopSharedSidecar();
});

describe('Ctrl+K with a saved query of a deleted connection', () => {
  it('lists it as "No connection (was …)", and Enter opens the picker, not a tab', async () => {
    const palette = harness.root.api.ensureCommandPalette();
    palette.open();
    palette.setSearch(NAME);
    const rows = () =>
      Object.values(palette.grouped.peek())
        .flat()
        .map((scored) => scored.result);
    // The row can show before the profile list read that learns of the delete lands, so the wait
    // is for the name the delete gives it, not for the row. A name that never comes still fails, at
    // the wait.
    await waitFor(
      () =>
        rows().some(
          (r) =>
            r.kind === 'favorite' &&
            r.favorite.id === favoriteId &&
            r.connectionName === `No connection (was ${CONNECTION})`
        ),
      { label: 'the saved query in Ctrl+K, named as having no connection' }
    );
    const row = rows().find((r) => r.kind === 'favorite' && r.favorite.id === favoriteId);
    expect(row?.connectionName).toBe(`No connection (was ${CONNECTION})`);

    const tabsBefore = harness.root.api.tabs.items.peek().length;
    harness.fakes.modals.opened.length = 0;
    palette.select(row!.id);
    await waitFor(() => harness.fakes.modals.opened.length > 0, { label: 'the picker' });
    expect(harness.fakes.modals.opened.at(-1)).toEqual({
      id: 'pick-connection',
      props: { purpose: 'open', favoriteId }
    });
    expect(harness.root.api.tabs.items.peek().length).toBe(tabsBefore);
  }, 60_000);

  it('Mod+Enter opens the picker to assign', async () => {
    const palette = harness.root.api.ensureCommandPalette();
    palette.open();
    palette.setSearch(NAME);
    await waitFor(() => palette.selectedId.peek() === `favorite:${favoriteId}`, {
      label: 'the saved query selected'
    });
    harness.fakes.modals.opened.length = 0;
    palette.runAction('secondary');
    await waitFor(() => harness.fakes.modals.opened.length > 0, { label: 'the picker' });
    expect(harness.fakes.modals.opened.at(-1)).toEqual({
      id: 'pick-connection',
      props: { purpose: 'assign', favoriteId }
    });
  }, 60_000);
});

describe('the sidebar menu of that saved query', () => {
  it('offers its five items, and Copy Query copies its code', async () => {
    const sidebar = harness.root.api.ensureSidebar();
    await waitFor(() => sidebar.favoriteQueries.peek().some((f) => f.id === favoriteId), {
      label: 'the saved query in the sidebar'
    });
    const favorite = sidebar.favoriteQueries.peek().find((f) => f.id === favoriteId);
    sidebar.onFavoriteContextMenu(favorite, { x: 1, y: 2 });
    const items = sidebar.menuSections.peek().flatMap((section) => section.items);
    expect(items.map((item) => item.id)).toEqual([
      'open',
      'assign-connection',
      'copy-query',
      'edit',
      'delete'
    ]);

    harness.fakes.clipboard.written.length = 0;
    items.find((item) => item.id === 'copy-query')?.onClick?.();
    await waitFor(() => harness.fakes.clipboard.written.includes(CODE), { label: 'the copy' });
  }, 60_000);
});
