/**
 * The connection picker of a saved query with no connection. Open opens a tab on the pick that
 * never runs the query, and keeps the pick when "Keep this connection" is on; Assign keeps the pick
 * and opens nothing; Cancel writes nothing.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { providerProfilesListQuery } from '@renderer/data/queries/connections/providerProfiles';
import { favoriteQueriesQuery } from '@renderer/data/queries/favoriteQueries';
import * as sidebarTree from '@renderer/data/queries/sidebarTree';
import { tabGetQuery } from '@renderer/data/queries/tab';
import { pickConnectionModalController } from '@renderer/features/modals/query/pickConnectionModal/pickConnectionModal.controller';
import { consumeFreshTab } from '@renderer/utils/freshTabs';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

const FAVORITE = {
  id: 'fav-q',
  type: 'query',
  name: 'Orders',
  code: 'db.orders.find({})',
  dbName: 'shop',
  providerId: 'mongodb',
  formerConnectionName: 'Prod',
  createdAt: '2026-10-15T00:00:00.000Z'
};
const PROFILES = [
  { id: 'c1', providerId: 'mongodb', name: 'Local', color: '#22c55e' },
  { id: 'c2', providerId: 'mongodb', name: 'Staging' },
  // A PostgreSQL connection: a MongoDB saved query never moves to it.
  { id: 'pg1', providerId: 'postgresql', name: 'Analytics' },
  { id: 'sq1', providerId: 'sqlite', name: 'Local file' }
];

/** Every write, in order. */
let order: string[] = [];
let spies: MockInstance[] = [];

beforeEach(() => {
  order = [];
  spies = [
    vi.spyOn(favoriteQueriesQuery, 'invalidate').mockImplementation(async () => {
      order.push('invalidate:favorites');
    }),
    vi.spyOn(sidebarTree, 'refreshSidebarSection').mockImplementation(async () => {
      order.push('refresh:sidebar');
    }),
    vi.spyOn(tabGetQuery, 'replace').mockImplementation((() => {}) as never)
  ];
});
afterEach(() => {
  for (const spy of spies) spy.mockRestore();
});

function make(
  purpose: 'open' | 'assign',
  opts: {
    favorite?: Record<string, unknown> | null;
    profiles?: unknown[];
    assignFails?: boolean;
    detachedTabId?: string;
  } = {}
) {
  const never = () => new Promise<never>(() => {});
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  const modals = { close: vi.fn(), closeAll: vi.fn(), openRegistry: vi.fn() };
  const trpc = {
    favoriteQueries: {
      getAll: { query: vi.fn(never) },
      assignConnection: {
        mutate: vi.fn(async (input: unknown) => {
          order.push(`assign:${JSON.stringify(input)}`);
          if (opts.assignFails) throw new Error('refused');
          return {};
        })
      },
      updateLastUsed: { mutate: vi.fn(async () => ({})) }
    },
    providerProfiles: { list: { query: vi.fn(never) } },
    tab: {
      addQuery: {
        mutate: vi.fn(async (input: unknown) => {
          order.push(`tab:${JSON.stringify(input)}`);
          return { id: 'tab-picked' };
        })
      }
    },
    redisTabs: {
      openConsole: {
        mutate: vi.fn(async (input: unknown) => {
          order.push(`console:${JSON.stringify(input)}`);
          return { tab: { id: 'console-picked' } };
        })
      }
    }
  };
  const platform = { focusWindow: vi.fn(async (_id: string) => {}) };
  const deps = {
    trpc,
    toast,
    modals,
    platform,
    detachedTabId: opts.detachedTabId ?? null,
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => 0
  } as unknown as Record<string, unknown>;
  const c = createTestController(pickConnectionModalController, {
    deps: deps as never,
    props: { purpose, favoriteId: 'fav-q', modalId: 'm1' }
  });
  favoriteQueriesQuery.setData(
    () => (opts.favorite === null ? [] : [opts.favorite ?? FAVORITE]) as never
  );
  providerProfilesListQuery.setData(() => (opts.profiles ?? PROFILES) as never);
  return { c, trpc, toast, modals, platform };
}

describe('pickConnectionModalController', () => {
  it('fills the saved database and needs a pick when there are several connections', () => {
    const { c } = make('open');
    expect(c.api.dbName.value).toBe('shop');
    expect(c.api.connections.value.map((x) => x.id)).toEqual(['c1', 'c2']);
    expect(c.api.canSubmit.value).toBe(false);
    c.api.connectionId.set('c2');
    expect(c.api.canSubmit.value).toBe(true);
    c.dispose();
  });

  it('picks the one connection there is', () => {
    const { c } = make('open', { profiles: [PROFILES[0]] });
    expect(c.api.pickedConnection.value?.id).toBe('c1');
    expect(c.api.canSubmit.value).toBe(true);
    c.dispose();
  });

  it('lists the connections of the saved query own database type only', () => {
    const pg = make('open', { favorite: { ...FAVORITE, providerId: 'postgresql' } });
    expect(pg.c.api.connections.value.map((row) => row.id)).toEqual(['pg1']);
    pg.c.dispose();
    // A SQLite saved query moves to a SQLite connection.
    const sq = make('open', { favorite: { ...FAVORITE, providerId: 'sqlite' } });
    expect(sq.c.api.connections.value.map((row) => row.id)).toEqual(['sq1']);
    sq.c.dispose();
    const { c } = make('open', { favorite: { ...FAVORITE, providerId: 'redis' } });
    expect(c.api.connections.value).toEqual([]);
    expect(c.api.canSubmit.value).toBe(false);
    c.dispose();
    // A payload this build cannot read moves nowhere, even on its own database type.
    const unread = make('open', {
      favorite: { ...FAVORITE, providerId: 'postgresql', unavailable: true }
    });
    expect(unread.c.api.connections.value).toEqual([]);
    expect(unread.c.api.canSubmit.value).toBe(false);
    unread.c.dispose();
  });

  it('a Redis saved query lists Redis connections and needs a database index', () => {
    const { c } = make('open', {
      profiles: [...PROFILES, { id: 'rd1', providerId: 'redis', name: 'Sessions' }],
      favorite: { ...FAVORITE, providerId: 'redis', dbName: '3' }
    });
    expect(c.api.connections.value.map((row) => row.id)).toEqual(['rd1']);
    expect(c.api.canSubmit.value).toBe(true);
    for (const name of ['shop', '01', '', '70000']) {
      c.api.setDbName(name);
      expect(c.api.canSubmit.value, name).toBe(false);
    }
    c.api.setDbName('15');
    expect(c.api.canSubmit.value).toBe(true);
    // The sidebar's name of a database reads as its number.
    c.api.setDbName(' DB7 ');
    expect(c.api.canSubmit.value).toBe(true);
    // A Redis favorite is a saved command, and its words say so.
    expect(c.api.intro.value).toBe(
      '"Orders" has no connection. It was saved on Prod. Choose a connection to open it on. The command does not run until you run it.'
    );
    c.dispose();
  });

  it('a moved Redis favorite opens a console linked to it; an open with no move links none', async () => {
    const redis = {
      ...FAVORITE,
      providerId: 'redis',
      dbName: '3',
      connectionId: null,
      request: { kind: 'command', providerId: 'redis', database: '3', text: 'GET a' }
    };
    const profiles = [...PROFILES, { id: 'rd1', providerId: 'redis', name: 'Sessions' }];
    const moved = make('open', { profiles, favorite: redis });
    moved.c.api.setDbName('db5');
    await moved.c.api.submit();
    expect(order).toEqual([
      'assign:{"id":"fav-q","connectionId":"rd1","dbName":"5"}',
      'invalidate:favorites',
      'refresh:sidebar',
      'console:{"connectionId":"rd1","database":5,"text":"GET a","title":"Orders","favoriteId":"fav-q"}'
    ]);
    moved.c.dispose();

    order = [];
    const once = make('open', { profiles, favorite: redis });
    once.c.api.keepConnection.set(false);
    await once.c.api.submit();
    expect(order).toEqual([
      'console:{"connectionId":"rd1","database":3,"text":"GET a","title":"Orders"}'
    ]);
    once.c.dispose();
  });

  it('needs a database for a PostgreSQL saved query, whose request names one', () => {
    const { c } = make('open', { favorite: { ...FAVORITE, providerId: 'postgresql' } });
    expect(c.api.pickedConnection.value?.id).toBe('pg1');
    expect(c.api.canSubmit.value).toBe(true);
    c.api.setDbName('  ');
    expect(c.api.canSubmit.value).toBe(false);
    c.dispose();
  });

  it('Open with Keep on assigns the pick, then opens a tab that does not auto-run', async () => {
    const { c, modals } = make('open');
    c.api.connectionId.set('c2');
    c.api.setDbName('sales');
    await c.api.submit();

    expect(order).toEqual([
      'assign:{"id":"fav-q","connectionId":"c2","dbName":"sales"}',
      'invalidate:favorites',
      'refresh:sidebar',
      expect.stringMatching(/^tab:.*"connectionId":"c2","dbName":"sales".*"favoriteId":"fav-q"/)
    ]);
    expect(consumeFreshTab('tab-picked')).toBe(false);
    expect(modals.close).toHaveBeenCalledWith('m1');
    c.dispose();
  });

  it('Open with Keep off opens the tab and assigns nothing', async () => {
    const { c, trpc } = make('open');
    c.api.connectionId.set('c1');
    c.api.keepConnection.set(false);
    await c.api.submit();

    expect(trpc.favoriteQueries.assignConnection.mutate).not.toHaveBeenCalled();
    expect(trpc.tab.addQuery.mutate).toHaveBeenCalledTimes(1);
    c.dispose();
  });

  it('Assign keeps the pick and opens no tab', async () => {
    const { c, trpc, toast } = make('assign');
    c.api.connectionId.set('c1');
    await c.api.submit();

    expect(order[0]).toBe('assign:{"id":"fav-q","connectionId":"c1","dbName":"shop"}');
    expect(trpc.tab.addQuery.mutate).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith('"Orders" now runs on Local');
    c.dispose();
  });

  it('a refused assign opens no tab and keeps the picker open', async () => {
    const { c, trpc, modals } = make('open', { assignFails: true });
    c.api.connectionId.set('c1');
    await c.api.submit();

    expect(trpc.tab.addQuery.mutate).not.toHaveBeenCalled();
    expect(modals.close).not.toHaveBeenCalled();
    expect(c.api.submitting.value).toBe(false);
    c.dispose();
  });

  it('says where a saved query runs now and picks that connection', () => {
    const { c } = make('assign', { favorite: { ...FAVORITE, connectionId: 'c2' } });
    expect(c.api.pickedConnection.value?.id).toBe('c2');
    expect(c.api.intro.value).toBe('"Orders" runs on Staging. Choose the connection it runs on.');
    c.dispose();
  });

  it('says a saved query with no connection lost one, and asks to open it', () => {
    const { c } = make('open');
    expect(c.api.intro.value).toBe(
      '"Orders" has no connection. It was saved on Prod. Choose a connection to open it on. The query does not run until you run it.'
    );
    expect(c.api.emptyText.value).toBeNull();
    c.dispose();
  });

  it('explains an empty list: no connection, another database type, a gone favorite', () => {
    const none = make('open', { profiles: [] });
    expect(none.c.api.emptyText.value).toBe(
      'There is no connection to choose. Add a connection first.'
    );
    none.c.dispose();
    const other = make('open', { favorite: { ...FAVORITE, providerId: 'cassandra' } });
    expect(other.c.api.emptyText.value).toBe(
      'This version of Monghoul cannot open a saved query of this database type.'
    );
    other.c.dispose();
    const gone = make('open', { favorite: null });
    expect(gone.c.api.intro.value).toBe('The saved query is gone.');
    expect(gone.c.api.emptyText.value).toBeNull();
    expect(gone.c.api.canSubmit.value).toBe(false);
    gone.c.dispose();
  });

  it('trims the database and submits once while a submit is in flight', async () => {
    const { c, trpc } = make('assign');
    c.api.connectionId.set('c1');
    c.api.setDbName('  sales  ');
    await Promise.all([c.api.submit(), c.api.submit()]);
    expect(trpc.favoriteQueries.assignConnection.mutate).toHaveBeenCalledTimes(1);
    expect(order[0]).toBe('assign:{"id":"fav-q","connectionId":"c1","dbName":"sales"}');
    c.dispose();
  });

  it('brings the main window forward after an open from a detached window', async () => {
    const { c, platform } = make('open', { detachedTabId: 'tab-detached' });
    c.api.connectionId.set('c1');
    await c.api.submit();
    expect(platform.focusWindow).toHaveBeenCalledWith('main');
    c.dispose();
  });

  it('Cancel writes nothing and opens nothing', () => {
    const { c, trpc, modals } = make('open');
    c.api.close();
    expect(modals.close).toHaveBeenCalledWith('m1');
    expect(trpc.favoriteQueries.assignConnection.mutate).not.toHaveBeenCalled();
    expect(trpc.tab.addQuery.mutate).not.toHaveBeenCalled();
    c.dispose();
  });
});
