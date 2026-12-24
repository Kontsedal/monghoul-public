import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { refreshInWaves } from '@renderer/features/sidebar/providerTrees/sidebar.sqlListing';
import { createSidebarRowInteraction } from '@renderer/features/sidebar/sidebar.rowInteraction';
import { createUserDisconnects } from '@renderer/features/sidebar/sidebar.userDisconnects';
import { createAppEvents } from '@renderer/platform/events';
import { encodeTreeId } from '@renderer/utils/treeIds';
import { collectionChildId } from '@shared/tree/treeChildIds';
import { describe, expect, it, vi } from 'vitest';

/**
 * Refresh All (2.1.0): a connection's open levels list the server again, top level first; Shift+F5
 * and the menu take the row's connection; the palette takes every open, online connection; and a
 * DDL statement the app ran lists the open levels of its connection again by itself.
 */

function setup(options: {
  sqlConnections?: string[];
  expanded?: string[];
  online?: string[];
  refreshAll?: (connectionId: string) => Promise<boolean>;
  /** The connections the user disconnected in this window (2.2.0). */
  disconnected?: string[];
}) {
  const expanded = signal<string[]>(options.expanded ?? []);
  const statuses = signal<Record<string, string>>(
    Object.fromEntries((options.online ?? []).map((id) => [id, 'online']))
  );
  const events = createAppEvents();
  const toast = { info: vi.fn(), success: vi.fn(), error: vi.fn() };
  const sql = new Set(options.sqlConnections ?? []);
  const refreshList = vi.fn(async (_listId: string) => {});
  const sqlTrees = {
    owns: (id: string) => id.startsWith('pr:'),
    isExpandable: () => false,
    openEntry: () => false,
    refresh: vi.fn(),
    targetOf: (id: string) =>
      id.startsWith('pr:') ? { type: 'postgresqlObject', connectionId: id.slice(3) } : null,
    profileOf: (connectionId: string) =>
      sql.has(connectionId) ? { configRevision: 1, name: connectionId } : undefined,
    refreshAll: vi.fn(options.refreshAll ?? (async (id: string) => sql.has(id))),
    // A Redis entry row (`re:`) has no menu target; its tree knows its connection.
    connectionOf: (id: string) => (id.startsWith('re:') ? id.slice(3) : undefined)
  };
  const base: Record<string, unknown> = {
    catalog: { rereadDetails: vi.fn() },
    connections: signal([]),
    expandedItems: expanded,
    connectionStatuses: statuses,
    setExpandedItems: vi.fn(),
    refreshList,
    sqlTrees
  };
  const collaborators = new Proxy(base, {
    get: (target, key: string) => (key in target ? target[key] : vi.fn())
  });
  const def = defineController((ctx) => {
    const userDisconnects = createUserDisconnects(ctx, statuses);
    for (const id of options.disconnected ?? []) userDisconnects.add(id);
    base['userDisconnects'] = userDisconnects;
    return { ...createSidebarRowInteraction(ctx, collaborators as never), userDisconnects };
  });
  const c = createTestController(def, {
    deps: { events, toast } as never,
    props: undefined as never
  });
  return { api: c.api, events, toast, refreshList, sqlTrees, statuses };
}

describe('Refresh All of one connection (2.1.0)', () => {
  it('an open SQL or Redis connection goes through its tree', async () => {
    const h = setup({ sqlConnections: ['pg1'], expanded: ['connection:pg1'] });
    await h.api.refreshAll.connection('pg1');
    // The menu's Refresh All may ask for a password; only the palette and a DDL run are quiet.
    expect(h.sqlTrees.refreshAll).toHaveBeenCalledWith('pg1', false);
    expect(h.sqlTrees.refresh).not.toHaveBeenCalled();
    expect(h.refreshList).not.toHaveBeenCalled();
  });

  it('a collapsed SQL root opened before lists every level its tree keeps open (2.2.0)', async () => {
    // The levels under the root stay open while it is collapsed: they list again too, so the
    // root shows the server when it opens, not the cache.
    const h = setup({ sqlConnections: ['pg1'], expanded: ['pr:pg1:shop', 'pr:pg1:shop:sales'] });
    await h.api.refreshAll.connection('pg1');
    expect(h.sqlTrees.refreshAll).toHaveBeenCalledWith('pg1', false);
    expect(h.sqlTrees.refresh).not.toHaveBeenCalled();
  });

  it('a collapsed SQL root never opened opens and lists as its F5 does', async () => {
    const h = setup({ sqlConnections: ['pg1'], refreshAll: async () => false });
    await h.api.refreshAll.connection('pg1');
    expect(h.sqlTrees.refresh).toHaveBeenCalledWith('connection:pg1');
  });

  it('an open SQL root whose tree was never built opens and lists', async () => {
    const h = setup({
      sqlConnections: ['pg1'],
      expanded: ['connection:pg1'],
      refreshAll: async () => false
    });
    await h.api.refreshAll.connection('pg1');
    expect(h.sqlTrees.refresh).toHaveBeenCalledWith('connection:pg1');
  });

  it('a MongoDB connection lists its databases, then the index lists whose rows are open', async () => {
    const collection = encodeTreeId('collection', 'm1', 'shop', 'orders');
    const indexes = collectionChildId('indexes', collection);
    // An index list under a collapsed database stays in the expansion; it does not count.
    const hidden = collectionChildId('indexes', encodeTreeId('collection', 'm1', 'old', 'logs'));
    const h = setup({
      expanded: [
        'connection:m1',
        encodeTreeId('db', 'm1', 'shop'),
        collection,
        indexes,
        encodeTreeId('collection', 'm1', 'old', 'logs'),
        hidden,
        'connection:m2'
      ]
    });
    await h.api.refreshAll.connection('m1');
    expect(h.refreshList.mock.calls.map(([id]) => id)).toEqual(['connection:m1', indexes]);
  });

  it("Shift+F5 on a row refreshes the row's connection", async () => {
    const h = setup({ sqlConnections: ['pg1'], expanded: ['connection:pg1'] });
    h.api.refreshAll.row('pr:pg1');
    await vi.waitFor(() => expect(h.sqlTrees.refreshAll).toHaveBeenCalledWith('pg1', false));
  });

  it("Shift+F5 on a Redis entry row, which has no menu target, refreshes the row's connection (2.2.0)", async () => {
    const h = setup({ sqlConnections: ['rd1'], expanded: ['connection:rd1'] });
    h.api.refreshAll.row('re:rd1');
    await vi.waitFor(() => expect(h.sqlTrees.refreshAll).toHaveBeenCalledWith('rd1', false));
  });
});

describe('Refresh all open connections (the palette, 2.1.0)', () => {
  it('refreshes every open SQL tree, quietly, and every open online MongoDB connection', async () => {
    const h = setup({
      sqlConnections: ['pg1', 'pg2'],
      expanded: ['connection:pg1', 'connection:m1', 'connection:pg2', 'connection:m2'],
      // A SQL connection goes offline after a minute idle; its open tree still counts (o2 S1).
      online: ['pg1', 'm1']
    });
    expect(await h.api.refreshAll.open()).toBe(3);
    expect(h.sqlTrees.refreshAll.mock.calls).toEqual([
      ['pg1', true],
      ['pg2', true]
    ]);
    expect(h.refreshList).toHaveBeenCalledWith('connection:m1');
    // An open row of a disconnected connection is left alone: no connect, no password.
    expect(h.refreshList).not.toHaveBeenCalledWith('connection:m2');
    expect(h.toast.success).not.toHaveBeenCalled();
  });

  it('leaves alone a SQL connection the user disconnected and left open (2.2.0)', async () => {
    const h = setup({
      sqlConnections: ['pg1', 'pg2'],
      expanded: ['connection:pg1', 'connection:pg2'],
      // pg1: the user's Disconnect. pg2: offline after a minute idle, which still counts.
      disconnected: ['pg1']
    });
    expect(await h.api.refreshAll.open()).toBe(1);
    expect(h.sqlTrees.refreshAll.mock.calls).toEqual([['pg2', true]]);
  });

  it('refreshes it again once it is online: the user opened it, and it connected (2.2.0)', async () => {
    const h = setup({
      sqlConnections: ['pg1'],
      expanded: ['connection:pg1'],
      disconnected: ['pg1']
    });
    h.statuses.set({ pg1: 'online' });
    // A minute idle later it is offline again, and the palette still refreshes it.
    h.statuses.set({ pg1: 'offline' });
    expect(await h.api.refreshAll.open()).toBe(1);
    expect(h.sqlTrees.refreshAll).toHaveBeenCalledWith('pg1', true);
  });

  it('the menu and Shift+F5 still refresh a connection the user disconnected (2.2.0)', async () => {
    const h = setup({
      sqlConnections: ['pg1'],
      expanded: ['connection:pg1'],
      disconnected: ['pg1']
    });
    await h.api.refreshAll.connection('pg1');
    h.api.refreshAll.row('pr:pg1');
    await vi.waitFor(() => expect(h.sqlTrees.refreshAll).toHaveBeenCalledTimes(2));
    expect(h.sqlTrees.refreshAll.mock.calls).toEqual([
      ['pg1', false],
      ['pg1', false]
    ]);
  });

  it('says so when no open connection is connected', async () => {
    const h = setup({ expanded: ['connection:m1'] });
    expect(await h.api.refreshAll.open()).toBe(0);
    expect(h.refreshList).not.toHaveBeenCalled();
    expect(h.toast.info).toHaveBeenCalledWith('No open connection to refresh');
  });
});

describe('a DDL statement the app ran (2.1.0)', () => {
  it("lists the connection's open levels again, quietly", async () => {
    const h = setup({ sqlConnections: ['pg1'] });
    h.events.sqlCatalogDdl.emit({ connectionId: 'pg1' });
    await vi.waitFor(() => expect(h.sqlTrees.refreshAll).toHaveBeenCalledWith('pg1', true));
    expect(h.sqlTrees.refresh).not.toHaveBeenCalled();
  });

  it("a script's pushes coalesce: one run at a time, and one more after it", async () => {
    let release: () => void = () => {};
    const h = setup({
      sqlConnections: ['pg1'],
      refreshAll: () =>
        new Promise<boolean>((done) => {
          release = () => done(true);
        })
    });
    for (let statement = 0; statement < 5; statement++) {
      h.events.sqlCatalogDdl.emit({ connectionId: 'pg1' });
    }
    expect(h.sqlTrees.refreshAll).toHaveBeenCalledTimes(1);
    release();
    await vi.waitFor(() => expect(h.sqlTrees.refreshAll).toHaveBeenCalledTimes(2));
    release();
    await new Promise((done) => setTimeout(done, 0));
    expect(h.sqlTrees.refreshAll).toHaveBeenCalledTimes(2);
  });
});

describe('refreshInWaves', () => {
  it('starts a wave only after the wave above it ends, and skips a listing that closed', async () => {
    const order: string[] = [];
    let release: () => void = () => {};
    const open = new Map<string, { refresh: () => Promise<void> }>([
      [
        'root',
        {
          refresh: () =>
            new Promise<void>((done) => {
              order.push('root:start');
              release = () => {
                order.push('root:end');
                done();
              };
            })
        }
      ],
      ['db', { refresh: async () => void order.push('db') }],
      ['closed', { refresh: async () => void order.push('closed') }]
    ]);
    const run = refreshInWaves(
      () => open,
      (rowId) => (rowId === 'root' ? 0 : 1)
    );
    await Promise.resolve();
    expect(order).toEqual(['root:start']);
    open.delete('closed');
    release();
    await run;
    expect(order).toEqual(['root:start', 'root:end', 'db']);
  });
});
