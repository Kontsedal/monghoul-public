import { createTestController } from '@kontsedal/olas-core/testing';
import { providerProfilesListQuery } from '@renderer/data/queries/connections/providerProfiles';
import {
  counted,
  deleteConnectionModalController,
  favoritesChoiceOf,
  KEEP_FAVORITES,
  titlesText
} from '@renderer/features/modals/system/deleteConnectionModal/deleteConnectionModal.controller';
import { describe, expect, it, vi } from 'vitest';

/**
 * The connection delete confirmation. A fake sidecar answers the five reads; the delete answers
 * what the test says.
 */
const TABS = [
  { id: 't1', type: 'query', title: 'orders', data: {}, code: '', closedAt: null },
  { id: 't2', type: 'cluster-monitor', title: 'monitor', data: {}, code: null, closedAt: null },
  { id: 't3', type: 'user-management', title: 'users', data: {}, code: null, closedAt: null },
  { id: 't4', type: 'database-map', title: 'shop map', data: {}, code: null, closedAt: null },
  { id: 't5', type: 'query', title: 'users query', data: {}, code: '', closedAt: null }
];

const SUMMARIES = [
  { id: 'c1', name: 'Prod', providerId: 'mongodb', availability: 'available' },
  { id: 'c2', name: 'Staging', providerId: 'mongodb', availability: 'available' },
  { id: 'c3', name: 'Other', providerId: 'postgres', availability: 'available' },
  { id: 'c4', name: 'Old', providerId: 'mongodb', availability: 'unsupported' },
  // A PostgreSQL profile that needs its password typed is a profile like c3.
  { id: 'c5', name: 'Locked', providerId: 'postgres', availability: 'credentials-required' }
];

type Fetch = ReturnType<typeof vi.fn>;

function setup(
  opts: {
    del?: Fetch;
    search?: Fetch;
    pins?: Fetch;
    favorites?: Fetch;
    operations?: Fetch;
    connectionId?: string;
  } = {}
) {
  const del = opts.del ?? vi.fn(async () => ({ favoritesKept: 1, favoritesMoved: 0 }));
  const search = opts.search ?? vi.fn(async () => TABS);
  const deps = {
    trpc: {
      tab: { search: { query: search } },
      providerCatalog: {
        listPins: {
          query:
            opts.pins ??
            vi.fn(async () => [
              // MongoDB pins: the pin query keeps those.
              { id: 'p1', connectionId: 'c1', dbName: 'd', collectionName: 'a' },
              { id: 'p2', connectionId: 'c1', dbName: 'd', collectionName: 'b' },
              { id: 'p3', connectionId: 'c2', dbName: 'd', collectionName: 'c' }
            ])
        }
      },
      favoriteQueries: {
        getAll: {
          query:
            opts.favorites ??
            vi.fn(async () => [
              { id: 'f1', type: 'query', connectionId: 'c1' },
              { id: 'f2', type: 'query', connectionId: 'c2' },
              { id: 'f3', type: 'markdown' }
            ])
        }
      },
      operations: {
        listOperations: {
          query:
            opts.operations ??
            vi.fn(async () => [
              { id: 'o1', connectionId: 'c1', status: 'running' },
              { id: 'o2', connectionId: 'c1', status: 'completed' },
              { id: 'o3', connectionId: 'c2', status: 'running' },
              // A copy from c2 into c1: deleting c1 stops it too.
              { id: 'o4', connectionId: 'c2', targetConnectionId: 'c1', status: 'running' }
            ])
        }
      },
      providerProfiles: {
        list: { query: vi.fn(async () => SUMMARIES) },
        delete: { mutate: del }
      }
    },
    modals: { close: vi.fn() },
    toast: { success: vi.fn(), error: vi.fn() }
  };
  const c = createTestController(deleteConnectionModalController, {
    deps: deps as never,
    props: { connectionId: opts.connectionId ?? 'c1', connectionName: 'Prod', modalId: 'm1' }
  });
  return { c, deps, del, search };
}

const loaded = async (c: { api: { ready: { value: boolean } } }) =>
  vi.waitFor(() => expect(c.api.ready.value).toBe(true));

describe('the connection delete confirmation', () => {
  it('words a count and a list of tabs', () => {
    expect(counted(1, 'pin', 'pins')).toBe('1 pin');
    expect(counted(2, 'pin', 'pins')).toBe('2 pins');
    const six = Array.from({ length: 7 }, (_, i) => ({
      id: `${i}`,
      type: 'query',
      title: `q${i}`
    }));
    expect(titlesText(six.slice(0, 2))).toBe('q0, q1');
    expect(titlesText(six.slice(0, 5))).toBe('q0, q1, q2, q3, q4');
    expect(titlesText(six)).toBe('q0, q1, q2, q3, q4 and 2 more');
    expect(favoritesChoiceOf(KEEP_FAVORITES)).toBe('keep');
    expect(favoritesChoiceOf('c2')).toEqual({ moveTo: 'c2' });
  });

  it("counts the connection's pins, favorites, running work and open tabs, and no other's", async () => {
    const { c, search } = setup();
    expect(c.api.ready.value).toBe(false);
    await loaded(c);

    expect(search).toHaveBeenCalledWith({ connectionId: 'c1', status: 'active', limit: 500 });
    expect(c.api.pins.value).toBe(2);
    expect(c.api.favorites.value).toBe(1);
    expect(c.api.runningWork.value).toBe(2);
    expect(c.api.closingTabs.value.map((t) => t.id)).toEqual(['t2', 't3', 't4']);
    expect(c.api.keptTabs.value.map((t) => t.id)).toEqual(['t1', 't5']);
    expect(c.api.tabsFailed.value).toBe(false);
    c.dispose();
  });

  it('offers to keep the favorites, or move them to an available connection of the same provider', async () => {
    const { c } = setup();
    await loaded(c);
    await vi.waitFor(() => expect(c.api.favoritesOptions.value).toHaveLength(2));

    expect(c.api.favoritesOptions.value).toEqual([
      { value: 'keep', label: 'Keep them with no connection' },
      { value: 'c2', label: 'Move them to Staging' }
    ]);
    expect(c.api.favoritesChoice.value).toBe('keep');
    c.dispose();
  });

  it('offers a profile of the same provider that needs its password typed', async () => {
    const { c } = setup({ connectionId: 'c3' });
    await loaded(c);
    await vi.waitFor(() => expect(c.api.favoritesOptions.value).toHaveLength(2));
    expect(c.api.favoritesOptions.value).toEqual([
      { value: 'keep', label: 'Keep them with no connection' },
      { value: 'c5', label: 'Move them to Locked' }
    ]);
    c.dispose();
  });

  it('keeps the favorites by default, then closes and says so', async () => {
    const { c, deps, del } = setup();
    await loaded(c);

    await c.api.submit();

    expect(del).toHaveBeenCalledWith({ connectionId: 'c1', favorites: 'keep' });
    expect(deps.modals.close).toHaveBeenCalledWith('m1');
    expect(deps.toast.success).toHaveBeenCalledWith('Connection "Prod" deleted successfully');
    c.dispose();
  });

  it('moves the favorites to the chosen connection', async () => {
    const { c, del } = setup();
    await loaded(c);

    c.api.favoritesChoice.set('c2');
    await c.api.submit();

    expect(del).toHaveBeenCalledWith({ connectionId: 'c1', favorites: { moveTo: 'c2' } });
    c.dispose();
  });

  it('deletes nothing before the counts are read', async () => {
    const { c, del } = setup({ search: vi.fn(() => new Promise<never>(() => {})) });

    await c.api.submit();

    expect(c.api.ready.value).toBe(false);
    expect(del).not.toHaveBeenCalled();
    c.dispose();
  });

  it('says the tabs could not be read, and still lets the delete go on', async () => {
    const { c, del } = setup({
      search: vi.fn(async () => {
        throw new Error('the sidecar is restarting');
      })
    });
    await loaded(c);

    expect(c.api.tabsFailed.value).toBe(true);
    expect(c.api.closingTabs.value).toEqual([]);
    await c.api.submit();
    expect(del).toHaveBeenCalledTimes(1);
    c.dispose();
  });

  it('stays open and names the error when the sidecar refuses, and sends one delete at a time', async () => {
    let refuse: (error: Error) => void = () => {};
    const del = vi.fn(
      () =>
        new Promise((_resolve, reject) => {
          refuse = reject;
        })
    );
    const { c, deps } = setup({ del });
    await loaded(c);

    const first = c.api.submit();
    expect(c.api.deleting.value).toBe(true);
    await c.api.submit();
    expect(del).toHaveBeenCalledTimes(1);

    refuse(new Error('The connection to move the favorites to is not available.'));
    await first;

    expect(deps.modals.close).not.toHaveBeenCalled();
    expect(deps.toast.error).toHaveBeenCalledWith('Failed to delete connection', {
      detail: 'The connection to move the favorites to is not available.'
    });
    expect(c.api.deleting.value).toBe(false);
    c.dispose();
  });

  it('closes on Cancel and deletes nothing', () => {
    const { c, deps, del } = setup();
    c.api.close();
    expect(deps.modals.close).toHaveBeenCalledWith('m1');
    expect(del).not.toHaveBeenCalled();
    c.dispose();
  });

  it('keeps Delete off while the favorites or the operations are still read', async () => {
    const pending = () => vi.fn(() => new Promise<never>(() => {}));
    const noFavorites = setup({ favorites: pending() });
    const noOperations = setup({ operations: pending() });
    await vi.waitFor(() => expect(noFavorites.c.api.pins.value).toBe(2));
    await vi.waitFor(() => expect(noOperations.c.api.pins.value).toBe(2));

    expect(noFavorites.c.api.ready.value).toBe(false);
    expect(noOperations.c.api.ready.value).toBe(false);
    await noFavorites.c.api.submit();
    expect(noFavorites.del).not.toHaveBeenCalled();
    noFavorites.c.dispose();
    noOperations.c.dispose();
  });

  it('says a count could not be read, and still lets the delete go on', async () => {
    const { c, del } = setup({
      pins: vi.fn(async () => {
        throw new Error('the sidecar is restarting');
      })
    });
    await loaded(c);

    expect(c.api.countsFailed.value).toBe(true);
    await c.api.submit();
    expect(del).toHaveBeenCalledTimes(1);
    c.dispose();
  });

  it('falls back to Keep when the move target leaves the list', async () => {
    const { c, del } = setup();
    await loaded(c);
    await vi.waitFor(() => expect(c.api.favoritesOptions.value).toHaveLength(2));
    c.api.favoritesChoice.set('c2');
    expect(c.api.chosenFavorites.value).toBe('c2');

    // Another window deletes Staging.
    providerProfilesListQuery.setData(() => SUMMARIES.filter((row) => row.id !== 'c2') as never);
    expect(c.api.chosenFavorites.value).toBe('keep');
    await c.api.submit();

    expect(del).toHaveBeenCalledWith({ connectionId: 'c1', favorites: 'keep' });
    c.dispose();
  });

  it('says the connection was deleted, and turns Delete off, when another window deletes it', async () => {
    const { c, del } = setup();
    await loaded(c);

    providerProfilesListQuery.setData(() => SUMMARIES.filter((row) => row.id !== 'c1') as never);

    expect(c.api.connectionGone.value).toBe(true);
    expect(c.api.ready.value).toBe(false);
    await c.api.submit();
    expect(del).not.toHaveBeenCalled();
    c.dispose();
  });
});
