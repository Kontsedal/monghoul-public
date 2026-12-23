import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { registerRootQueries } from '@renderer/data/queries/rootQueries';
import { createSidebarListActions } from '@renderer/features/sidebar/providerTrees/sidebar.listActions';
import { createFakeTrpc } from '@tests/helpers/client/fakeTrpc';
import { describe, expect, it, vi } from 'vitest';

/**
 * The hover cards of the SQL and Redis rows, and the list rows' small actions: Edit and the
 * Pinned section's menu. A card's reads are keyed by the hovered row: nothing hovered reads
 * nothing, and each read is the one its row's card shows.
 */

const PG_DB = { version: 1, providerId: 'postgresql', kind: 'database', database: 'shop' } as const;
const PG_SCHEMA = { ...PG_DB, kind: 'schema', schema: 'sales' } as const;
const LITE_TABLE = { version: 1, providerId: 'sqlite', kind: 'table', name: 'notes' } as const;
const LITE_VIEW = { version: 1, providerId: 'sqlite', kind: 'view', name: 'recent' } as const;

const pgItem = (id: string, locator: typeof PG_DB | typeof PG_SCHEMA) => ({
  id,
  locator,
  kind: locator.kind,
  name: locator.kind === 'schema' ? locator.schema : locator.database,
  metadata: { kind: locator.kind }
});
const liteItem = (id: string, locator: typeof LITE_TABLE | typeof LITE_VIEW) => ({
  id,
  locator,
  kind: locator.kind,
  name: locator.name,
  metadata:
    locator.kind === 'table'
      ? { kind: 'table', tableType: 'table', columnCount: 2, withoutRowid: false, strict: true }
      : { kind: 'view', columnCount: 1 }
});

/** The rows each engine's tree answers for, by row ID. */
const ROWS: Record<string, Record<string, unknown>> = {
  postgresql: {
    'connection:pg1': { connectionId: 'pg1', connectionName: 'Analytics', listings: new Map() },
    'pr:db': {
      connectionId: 'pg1',
      connectionName: 'Analytics',
      item: pgItem('pr:db', PG_DB),
      listings: new Map(),
      groupsOf: () => []
    },
    'pr:schema': {
      connectionId: 'pg1',
      connectionName: 'Analytics',
      item: pgItem('pr:schema', PG_SCHEMA),
      listings: new Map(),
      groupsOf: () => []
    }
  },
  clickhouse: {
    'connection:ch1': { connectionId: 'ch1', connectionName: 'Events', listings: new Map() }
  },
  sqlite: {
    'connection:sq1': {
      connectionId: 'sq1',
      connectionName: 'Inventory',
      configRevision: 4,
      listings: new Map()
    },
    'sq:notes': {
      connectionId: 'sq1',
      connectionName: 'Inventory',
      configRevision: 4,
      item: liteItem('sq:notes', LITE_TABLE),
      listings: new Map()
    },
    'sq:recent': {
      connectionId: 'sq1',
      connectionName: 'Inventory',
      configRevision: 4,
      item: liteItem('sq:recent', LITE_VIEW),
      listings: new Map()
    }
  },
  redis: {
    'connection:rd1': { connectionId: 'rd1', connectionName: 'Cache', listings: new Map() }
  }
};

const SQLITE_VIEW = {
  availability: 'available',
  providerId: 'sqlite',
  config: { path: '/data/inventory.db', resultCap: 1000, queryTimeoutMs: 30_000 },
  settings: {}
};

function setup() {
  vi.useFakeTimers();
  const trpc = createFakeTrpc();
  trpc.answers.set('providerCatalog.postgresqlStats', { kind: 'database', bytes: 8192 });
  trpc.answers.set('providerProfiles.get', SQLITE_VIEW);
  trpc.answers.set('providerCatalog.sqliteDescribe', {
    columns: [],
    tableFacts: { strict: true, withoutRowid: false, foreignKeys: [], indexes: [], triggers: [] }
  });
  const asked: string[] = [];
  const engine = (name: string) => ({
    previewRowOf: (rowId: string) => {
      asked.push(`${name}:${rowId}`);
      return ROWS[name]?.[rowId] as never;
    }
  });
  const openMenu = vi.fn();
  const openRegistry = vi.fn();
  const updateCollapsedSectionsWrite = vi.fn();
  const collapsedSections = signal({ favorites: false, pinned: true, connections: false });
  const statuses = signal<Record<string, 'online' | 'offline'>>({ sq1: 'online' });
  const def = defineController((ctx) =>
    createSidebarListActions(ctx, {
      connections: signal([{ id: 'mongo1', name: 'Shop', color: '#ff0000' }] as never),
      connectionStatuses: statuses,
      collapsedSections: collapsedSections as never,
      updateCollapsedSectionsWrite,
      addTabPending: { set: vi.fn() },
      openQueryTab: vi.fn(async () => {}),
      getDefaultCode: (name) => `db.${name}.find({})`,
      openMenu,
      unpinCollectionMutation: { run: vi.fn(async () => {}) },
      openAddConnectionModalCommand: signal(null),
      postgresql: engine('postgresql'),
      clickhouse: engine('clickhouse'),
      sqlite: engine('sqlite'),
      redis: engine('redis')
    })
  );
  const root = createTestController(def, {
    deps: { trpc: trpc.client, modals: { openRegistry }, toast: { success: vi.fn() } } as never,
    props: undefined as never
  });
  registerRootQueries(trpc.client, root);
  const hover = async (itemId: string) => {
    root.api.hoveredNode.set({ itemId, rect: {} as DOMRect });
    await vi.advanceTimersByTimeAsync(0);
    return root.api.hoveredPreviewData.value;
  };
  const reads = () => trpc.calls.map((call) => [call.path, call.input]);
  const done = () => {
    root.dispose();
    vi.useRealTimers();
  };
  return {
    api: root.api,
    trpc,
    asked,
    hover,
    reads,
    openMenu,
    openRegistry,
    updateCollapsedSectionsWrite,
    statuses,
    done
  };
}

describe('the hover cards of the SQL and Redis rows', () => {
  it('nothing hovered reads nothing and shows no card', async () => {
    const { api, reads, done } = setup();
    await vi.advanceTimersByTimeAsync(0);
    expect(api.hoveredPreviewData.value).toBeNull();
    expect(reads()).toEqual([]);
    done();
  });

  it('a PostgreSQL database reads its stats, and its card shows the size', async () => {
    const { hover, reads, done } = setup();
    const card = await hover('pr:db');
    expect(reads()).toEqual([
      ['providerCatalog.postgresqlStats', { connectionId: 'pg1', locator: PG_DB }]
    ]);
    expect(card).toMatchObject({
      type: 'database',
      data: { dbName: 'shop', connectionName: 'Analytics', storageSize: 8192 }
    });
    done();
  });

  it('a PostgreSQL schema reads no stats; the PostgreSQL tree answers first and alone', async () => {
    const { hover, reads, asked, done } = setup();
    await hover('pr:schema');
    expect(reads()).toEqual([]);
    expect(asked).toEqual(['postgresql:pr:schema']);
    done();
  });

  it("a SQLite root reads the profile's view, and its card says whether it is online", async () => {
    const { api, hover, reads, statuses, done } = setup();
    const card = await hover('connection:sq1');
    expect(reads()).toEqual([['providerProfiles.get', { connectionId: 'sq1' }]]);
    expect(card).toMatchObject({
      type: 'connection',
      data: { connectionName: 'Inventory', host: '/data/inventory.db', isOnline: true }
    });
    statuses.set({});
    expect(api.hoveredPreviewData.value?.data).toMatchObject({ isOnline: false });
    done();
  });

  it('a SQLite table reads its description; a view reads none', async () => {
    const { hover, reads, asked, done } = setup();
    await hover('sq:notes');
    expect(reads()).toEqual([
      ['providerCatalog.sqliteDescribe', { connectionId: 'sq1', locator: LITE_TABLE }]
    ]);
    const before = reads().length;
    await hover('sq:recent');
    expect(reads().slice(before)).toEqual([]);
    // Each engine's tree is asked in turn until one has the row.
    expect(asked.filter((entry) => entry.endsWith('sq:recent'))).toEqual([
      'postgresql:sq:recent',
      'clickhouse:sq:recent',
      'sqlite:sq:recent'
    ]);
    done();
  });

  it("a ClickHouse and a Redis root each read their profile's view", async () => {
    const { hover, reads, done } = setup();
    await hover('connection:ch1');
    await hover('connection:rd1');
    expect(reads()).toEqual([
      ['providerProfiles.get', { connectionId: 'ch1' }],
      ['providerProfiles.get', { connectionId: 'rd1' }]
    ]);
    done();
  });

  it('a hover waits before the card shows, and a move to another row restarts the wait', async () => {
    const { api, done } = setup();
    api.startHover('pr:db', () => ({ top: 1 }) as DOMRect);
    await vi.advanceTimersByTimeAsync(599);
    expect(api.hoveredNode.value).toBeNull();
    api.startHover('pr:schema', () => ({ top: 2 }) as DOMRect);
    await vi.advanceTimersByTimeAsync(599);
    expect(api.hoveredNode.value).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(api.hoveredNode.value).toEqual({ itemId: 'pr:schema', rect: { top: 2 } });
    api.clearHover();
    expect(api.hoveredNode.value).toBeNull();
    done();
  });
});

describe('the list rows', () => {
  it("Edit names the saved query's connection with its colour, or none", () => {
    const { api, openRegistry, done } = setup();
    api.onEditFavorite({ id: 'f1', name: 'Top', description: 'd', connectionId: 'mongo1' });
    api.onEditFavorite({ id: 'f2', name: 'Loose', description: '' });
    expect(openRegistry.mock.calls).toEqual([
      [
        'edit-favorite',
        {
          favoriteQueryId: 'f1',
          currentName: 'Top',
          currentDescription: 'd',
          connectionName: 'Shop',
          connectionColor: '#ff0000'
        }
      ],
      [
        'edit-favorite',
        {
          favoriteQueryId: 'f2',
          currentName: 'Loose',
          currentDescription: '',
          connectionName: '',
          connectionColor: undefined
        }
      ]
    ]);
    done();
  });

  it('a section header flips only its own section', () => {
    const { api, updateCollapsedSectionsWrite, done } = setup();
    api.toggleSection('pinned');
    expect(updateCollapsedSectionsWrite).toHaveBeenCalledWith({
      sections: { favorites: false, pinned: false, connections: false }
    });
    done();
  });

  it('a pinned collection the listing lacks opens a menu marked unavailable; only the newest right-click opens', async () => {
    const { api, trpc, openMenu, done } = setup();
    let release: (value: unknown) => void = () => {};
    trpc.answers.set('providerCatalog.describeChildren', () => new Promise((r) => (release = r)));
    const pinned = { connectionId: 'mongo1', dbName: 'shop', collectionName: 'orders' };
    const first = api.onPinnedContextMenu(pinned, { x: 1, y: 1 });
    trpc.answers.set('providerCatalog.describeChildren', {
      items: [],
      listing: { state: 'complete' }
    });
    await api.onPinnedContextMenu(pinned, { x: 2, y: 2 });
    release({ items: [], listing: { state: 'complete' } });
    await first;
    expect(openMenu.mock.calls).toEqual([
      [
        {
          type: 'collection',
          ...pinned,
          pinned: true,
          unavailable: true,
          schema: undefined,
          sizeStats: undefined
        },
        { x: 2, y: 2 }
      ]
    ]);
    done();
  });
});
