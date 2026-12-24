import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { takeRedisIntent } from '@renderer/features/redis/browser/redisBrowserIntents';
import { keyNamePasteText } from '@renderer/features/redis/keyActions/redisKeyClipboard';
import {
  buildContextMenuSections,
  type ContextMenuActions,
  isMenuTargetLive,
  isMenuTargetOnline,
  sidebarActionHandlers
} from '@renderer/features/sidebar/menu/sidebar.menu';
import { isRedisTarget } from '@renderer/features/sidebar/menu/sidebar.redisMenu';
import { createRedisMenu } from '@renderer/features/sidebar/menu/sidebar.redisMenuActions';
import type { PinnedResource } from '@renderer/features/sidebar/sidebar.resourcePins';
import type {
  ContextMenuTarget,
  RedisMenuTarget
} from '@renderer/features/sidebar/sidebar.targets';
import type { ActionMenuRow } from '@renderer/workspace/providers/actionMenu';
import { describe, expect, it, vi } from 'vitest';

/**
 * The Redis rows' menus and their handlers: the root's Connect, Refresh, Edit and Delete; a
 * database's Browse Keys, Copy Name and Refresh; a pin's Open, Copy Name, Unpin and Reveal in
 * Connection Tree. An entry row has no menu.
 */

const base = { connectionId: 'rd1', configRevision: 1 };
const ROOT: Extract<RedisMenuTarget, { type: 'redisRoot' }> = {
  type: 'redisRoot',
  ...base,
  connectionName: 'Sessions',
  rowId: 'connection:rd1'
};
const DATABASE: Extract<RedisMenuTarget, { type: 'redisDatabase' }> = {
  type: 'redisDatabase',
  ...base,
  rowId: 'pr:db15',
  locator: { version: 1, providerId: 'redis', kind: 'database', database: 15 }
};
const PIN: Extract<RedisMenuTarget, { type: 'redisPin' }> = {
  type: 'redisPin',
  ...base,
  pinId: 'pp:session',
  locator: {
    version: 1,
    providerId: 'redis',
    kind: 'key',
    database: 0,
    key: { base64: 'c2Vzc2lvbjo0Mg==' }
  },
  // The sidecar's name is cut at its length; Copy Name writes the whole key.
  displayName: 'db0 session:4…'
};

const INPUTS = {
  isOnline: false,
  isPinned: false,
  snippets: []
};

const ACTIONS = new Proxy({} as ContextMenuActions, {
  get: (_, name) =>
    name === 'postgresql' || name === 'clickhouse' || name === 'sqlite' || name === 'redis'
      ? new Proxy({}, { get: () => vi.fn() })
      : vi.fn()
});

const ids = (target: ContextMenuTarget, inputs = INPUTS) =>
  buildContextMenuSections(target, inputs, ACTIONS).flatMap((section) =>
    section.items.map((row: ActionMenuRow) => row.id)
  );

describe('the rows of each Redis row kind', () => {
  it('the root: Connect or Disconnect, Refresh Databases, Cluster Monitor, Edit, Delete', () => {
    expect(ids(ROOT)).toEqual([
      'connect',
      'refresh',
      'refresh-all',
      'cluster-monitor',
      'edit',
      'delete'
    ]);
    expect(ids(ROOT, { ...INPUTS, isOnline: true })).toEqual([
      'disconnect',
      'refresh',
      'refresh-all',
      'cluster-monitor',
      'edit',
      'delete'
    ]);
    const rows = buildContextMenuSections(ROOT, INPUTS, ACTIONS).flatMap((s) => s.items);
    expect(rows.find((row) => row.id === 'refresh')).toMatchObject({
      label: 'Refresh Databases',
      shortcut: 'F5'
    });
    // A Redis root is a SQL root for the statuses: online gives Disconnect.
    expect(isMenuTargetOnline(ROOT, { rd1: 'online' })).toBe(true);
  });

  it('a database: Browse Keys, Export Keys, Import Keys, Copy Name, Refresh; a pin: Open, Copy Name, Unpin, Reveal', () => {
    expect(ids(DATABASE)).toEqual(['browse', 'export-keys', 'import-keys', 'copy-name', 'refresh']);
    // Export Keys is the database's only: the root and a pin have none.
    expect(ids(ROOT)).not.toContain('export-keys');
    expect(ids(PIN)).toEqual(['open', 'copy-name', 'unpin']);
    expect(
      ids(PIN, {
        ...INPUTS,
        redis: { pinIds: new Set(), canReveal: true }
      } as typeof INPUTS)
    ).toEqual(['open', 'copy-name', 'unpin', 'reveal']);
    const rows = (target: ContextMenuTarget) =>
      buildContextMenuSections(target, INPUTS, ACTIONS).flatMap((s) => s.items);
    expect(rows(DATABASE)[0]?.label).toBe('Browse Keys');
    expect(rows(DATABASE)[1]?.label).toBe('Export Keys');
    expect(rows(PIN)[0]?.label).toBe('Open');
    expect([ROOT, DATABASE, PIN].every(isRedisTarget)).toBe(true);
  });

  it('each row reaches its own Redis handler', () => {
    const redis = {
      editProfile: vi.fn(),
      deleteProfile: vi.fn(),
      refresh: vi.fn(),
      copyIdentifier: vi.fn(),
      unpin: vi.fn(),
      browse: vi.fn(),
      reveal: vi.fn(),
      openClusterMonitor: vi.fn(),
      exportKeys: vi.fn()
    };
    const connectSqlRoot = vi.fn();
    const disconnect = vi.fn();
    const handlers = sidebarActionHandlers({
      ...ACTIONS,
      redis,
      connectSqlRoot,
      disconnect
    } as unknown as ContextMenuActions);
    const run = (id: string, target: ContextMenuTarget) =>
      (handlers as Record<string, (t: ContextMenuTarget) => unknown>)[id]?.(target);
    run('profile.connect', ROOT);
    run('profile.disconnect', ROOT);
    run('profile.edit', ROOT);
    run('profile.delete', ROOT);
    run('catalog.refresh', ROOT);
    run('catalog.refresh', DATABASE);
    run('catalog.copyIdentifier', DATABASE);
    run('catalog.copyIdentifier', PIN);
    run('pins.unpin', PIN);
    run('redis.keys.open', DATABASE);
    run('redis.keys.open', PIN);
    run('pins.revealInTree', PIN);
    run('clusterMonitor.open', ROOT);
    run('redis.keys.export', DATABASE);
    expect(redis.openClusterMonitor).toHaveBeenCalledWith(ROOT);
    expect(redis.exportKeys.mock.calls).toEqual([[DATABASE]]);
    expect(redis.browse.mock.calls).toEqual([[DATABASE], [PIN]]);
    expect(redis.reveal).toHaveBeenCalledWith(PIN);
    expect(connectSqlRoot).toHaveBeenCalledWith(ROOT);
    expect(disconnect).toHaveBeenCalledWith({
      type: 'connection',
      connectionId: 'rd1',
      connectionName: 'Sessions'
    });
    expect(redis.editProfile).toHaveBeenCalledWith(ROOT);
    expect(redis.deleteProfile).toHaveBeenCalledWith(ROOT);
    expect(redis.refresh.mock.calls).toEqual([[ROOT], [DATABASE]]);
    expect(redis.copyIdentifier.mock.calls).toEqual([[DATABASE], [PIN]]);
    expect(redis.unpin).toHaveBeenCalledWith(PIN);
  });

  it('a Redis target is live by its tree; with no tree, never', () => {
    const live = () => true;
    expect(isMenuTargetLive(DATABASE, [], () => false, live, live)).toBe(true);
    expect(isMenuTargetLive(DATABASE, [], () => false)).toBe(false);
  });
});

function setup(pins: PinnedResource[] = []) {
  const tree = {
    profileOf: vi.fn(() => ({ configRevision: 1, name: 'Sessions' })),
    refresh: vi.fn(() => true),
    isLive: vi.fn(() => true),
    revealOf: vi.fn(async () => ({ open: ['connection:rd1'], row: 'pr:db0' }))
  };
  const expandItems = vi.fn();
  const setFocused = vi.fn();
  const open = vi.fn(async () => ({ tab: { id: 'kt-pin' }, existed: true }));
  const unpinResource = vi.fn(async () => {});
  const closeMenu = vi.fn();
  const editConnection = vi.fn();
  const deleteConnection = vi.fn();
  const writeText = vi.fn(async () => {});
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn() };
  const openRegistry = vi.fn();
  const deps = {
    trpc: { redisTabs: { open: { mutate: open } } },
    modals: { openRegistry },
    clipboard: { writeText },
    toast
  } as never;
  const resourcePins = signal<readonly PinnedResource[]>(pins);
  const def = defineController((ctx) =>
    createRedisMenu(ctx, {
      tree,
      resourcePins,
      unpinResource,
      closeMenu,
      editConnection,
      deleteConnection,
      expandItems,
      setFocused
    })
  );
  const menu = createTestController(def, { deps, props: undefined as never }).api;
  return {
    menu,
    tree,
    closeMenu,
    editConnection,
    deleteConnection,
    writeText,
    unpinResource,
    resourcePins,
    toast,
    open,
    expandItems,
    setFocused,
    openRegistry
  };
}

const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

describe('what the Redis menu rows do', () => {
  it('Edit and Delete reuse the connection rows by the profile ID', () => {
    const t = setup();
    t.menu.actions.editProfile(ROOT);
    t.menu.actions.deleteProfile(ROOT);
    const connection = { type: 'connection', connectionId: 'rd1', connectionName: 'Sessions' };
    expect(t.editConnection).toHaveBeenCalledWith(connection);
    expect(t.deleteConnection).toHaveBeenCalledWith(connection);
  });

  it('Refresh lists the databases again through the tree, from the root or a database', () => {
    const t = setup();
    t.menu.actions.refresh(DATABASE);
    t.menu.actions.refresh(ROOT);
    expect(t.closeMenu).toHaveBeenCalledTimes(2);
    expect(t.tree.refresh.mock.calls).toEqual([['pr:db15'], ['connection:rd1']]);
  });

  it("Copy Name writes a database's index and a pinned key's whole text", async () => {
    const t = setup();
    t.menu.actions.copyIdentifier(DATABASE);
    t.menu.actions.copyIdentifier(PIN);
    await settle();
    expect(t.writeText.mock.calls).toEqual([['15'], ['session:42']]);
    expect(t.toast.success).toHaveBeenCalledWith('Copied to clipboard');
    // The pinned key's raw name pastes into a key field as the same key.
    const keyed = { ...PIN, locator: { ...PIN.locator, key: { base64: btoa('a\\b') } } };
    t.menu.actions.copyIdentifier(keyed);
    await settle();
    expect(keyNamePasteText('a\\b')).toBe('a\\\\b');
    // A database's index is no key name.
    t.menu.actions.copyIdentifier(DATABASE);
    await settle();
    expect(keyNamePasteText('a\\b')).toBeNull();
  });

  it('a key copies as it is; a key that is not UTF-8 copies as base64; an empty key copies nothing', async () => {
    const t = setup();
    const keyed = (base64: string) => ({ ...PIN, locator: { ...PIN.locator, key: { base64 } } });
    // A backslash and a newline stay as they are: `a\\b` then a line break.
    t.menu.actions.copyIdentifier(keyed(btoa('a\\b\nc')));
    // The bytes ff 00 61 are no UTF-8 text.
    t.menu.actions.copyIdentifier(keyed('/wBh'));
    t.menu.actions.copyIdentifier(keyed(''));
    await settle();
    expect(t.writeText.mock.calls).toEqual([['a\\b\nc'], ['/wBh']]);
    expect(t.toast.success.mock.calls).toEqual([
      ['Copied to clipboard'],
      ['Copied as base64: the key is not UTF-8 text']
    ]);
    expect(t.toast.info).toHaveBeenCalledWith('The key is empty.');
  });

  it("Open on a pin opens its database's key browser with the key; Browse Keys opens the database", async () => {
    const t = setup();
    t.menu.actions.browse(PIN);
    await settle();
    expect(t.closeMenu).toHaveBeenCalled();
    // The pin's key goes to the route, which says it to the window that shows the tab (review
    // rd9 N4): nothing is marked here.
    expect(t.open).toHaveBeenCalledWith({
      connectionId: 'rd1',
      database: 0,
      key: 'c2Vzc2lvbjo0Mg=='
    });
    expect(takeRedisIntent('kt-pin')).toBeUndefined();
    t.menu.actions.browse(DATABASE);
    await settle();
    expect(t.open).toHaveBeenLastCalledWith({ connectionId: 'rd1', database: 15 });
    expect(takeRedisIntent('kt-pin')).toBeUndefined();
  });

  it('Export Keys opens the export window on the database, every key of any type', () => {
    const t = setup();
    t.menu.actions.exportKeys(DATABASE);
    expect(t.closeMenu).toHaveBeenCalled();
    expect(t.openRegistry).toHaveBeenCalledWith('export-collection', {
      connectionId: 'rd1',
      dbName: '15',
      collectionName: 'db15',
      redis: { database: 15, pattern: '*', type: '', source: 'sidebar' }
    });
  });

  it("Reveal in Connection Tree opens the pin's path and focuses its database row", async () => {
    const t = setup();
    t.menu.actions.reveal(PIN);
    await settle();
    expect(t.tree.revealOf).toHaveBeenCalledWith('rd1', PIN.locator);
    expect(t.expandItems).toHaveBeenCalledWith(['connection:rd1']);
    expect(t.setFocused).toHaveBeenCalledWith('pr:db0');
    // A database the filter hides says so and opens nothing.
    t.tree.revealOf.mockResolvedValueOnce({
      hidden: 'db0 has no keys, so the list does not show it.'
    } as never);
    t.expandItems.mockClear();
    t.menu.actions.reveal(PIN);
    await settle();
    expect(t.expandItems).not.toHaveBeenCalled();
    expect(t.toast.info).toHaveBeenCalledWith('db0 session:4… is hidden in the tree', {
      detail:
        "db0 has no keys, so the list does not show it. Change it in the connection's options."
    });
  });

  it('Unpin removes the pin by its ID; a failure says so', async () => {
    const t = setup();
    t.menu.actions.unpin(PIN);
    expect(t.unpinResource).toHaveBeenCalledWith('pp:session');
    t.unpinResource.mockRejectedValueOnce(new Error('gone'));
    t.menu.actions.unpin(PIN);
    await settle();
    expect(t.toast.error).toHaveBeenCalledWith('Could not unpin', { detail: 'gone' });
  });

  it('a pin is live while the pin list holds it; a row while its tree does', () => {
    const t = setup();
    expect(t.menu.isLive(PIN)).toBe(false);
    t.resourcePins.set([{ id: 'pp:session' } as PinnedResource]);
    expect(t.menu.isLive(PIN)).toBe(true);
    t.tree.isLive.mockReturnValueOnce(false);
    expect(t.menu.isLive(DATABASE)).toBe(false);
    expect(t.menu.inputsOf(ROOT)).toMatchObject({ canReveal: true });
    expect(t.menu.inputsOf(ROOT).pinIds.has('pp:session')).toBe(true);
  });
});
