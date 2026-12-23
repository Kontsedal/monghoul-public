import { signal } from '@kontsedal/olas-core';
import {
  type ContextMenuActions,
  sidebarActionHandlers
} from '@renderer/features/sidebar/menu/sidebar.menu';
import { createSqlTrees } from '@renderer/features/sidebar/providerTrees/sidebar.sqlTrees';
import { createResourcePinActions } from '@renderer/features/sidebar/sidebar.resourcePinActions';
import type { PinnedResource } from '@renderer/features/sidebar/sidebar.resourcePins';
import type {
  ClickhouseMenuTarget,
  PostgresqlMenuTarget
} from '@renderer/features/sidebar/sidebar.targets';
import type { ClickhouseLocator } from '@shared/providers/clickhouse/clickhouseLocator';
import { describe, expect, it, vi } from 'vitest';

/**
 * The SQL trees behind one API and the menus' dispatch by engine: each action of a ClickHouse
 * target reaches ClickHouse's handler and no PostgreSQL one, the reverse too; a status row is live
 * by its own engine's tree; a profile edit ends a captured target; a database pin's click reveals
 * its row.
 */

const CH_TABLE: Exclude<ClickhouseLocator, { kind: 'database' }> = {
  version: 1,
  providerId: 'clickhouse',
  kind: 'table',
  database: 'events',
  name: 'hits'
};
const CH_DB: Extract<ClickhouseLocator, { kind: 'database' }> = {
  version: 1,
  providerId: 'clickhouse',
  kind: 'database',
  database: 'events'
};

/** A ContextMenuActions bag of spies: one per engine's handler, the MongoDB ones too. */
function spies() {
  const clickhouse = new Map<string, ReturnType<typeof vi.fn>>();
  const postgresql = new Map<string, ReturnType<typeof vi.fn>>();
  const bag = (map: Map<string, ReturnType<typeof vi.fn>>) =>
    new Proxy(
      {},
      {
        get: (_, name: string) => {
          if (!map.has(name)) map.set(name, vi.fn());
          return map.get(name);
        }
      }
    );
  const actions = new Proxy({} as ContextMenuActions, {
    get: (_, name: string) =>
      name === 'clickhouse' ? bag(clickhouse) : name === 'postgresql' ? bag(postgresql) : vi.fn()
  });
  const called = (map: Map<string, ReturnType<typeof vi.fn>>) =>
    [...map].filter(([, fn]) => fn.mock.calls.length > 0).map(([name]) => name);
  return { actions, clickhouse: () => called(clickhouse), postgresql: () => called(postgresql) };
}

const base = { connectionId: 'ch1', configRevision: 2 };
const CH_TARGETS: Array<[string, ClickhouseMenuTarget, string]> = [
  [
    'profile.edit',
    { type: 'clickhouseRoot', ...base, connectionName: 'E', rowId: 'r' },
    'editProfile'
  ],
  [
    'profile.delete',
    { type: 'clickhouseRoot', ...base, connectionName: 'E', rowId: 'r' },
    'deleteProfile'
  ],
  [
    'catalog.refresh',
    { type: 'clickhouseDatabase', ...base, rowId: 'd', locator: CH_DB },
    'refresh'
  ],
  [
    'catalog.copyIdentifier',
    { type: 'clickhouseObject', ...base, rowId: 'o', locator: CH_TABLE, label: 'hits' },
    'copyIdentifier'
  ],
  [
    'catalog.browse',
    { type: 'clickhouseObject', ...base, rowId: 'o', locator: CH_TABLE, label: 'hits' },
    'browse'
  ],
  [
    'catalog.openDetails',
    { type: 'clickhouseObject', ...base, rowId: 'o', locator: CH_TABLE, label: 'hits' },
    'openDetails'
  ],
  [
    'pins.pin',
    { type: 'clickhouseObject', ...base, rowId: 'o', locator: CH_TABLE, label: 'hits' },
    'pin'
  ],
  [
    'pins.unpin',
    {
      type: 'clickhousePin',
      ...base,
      pinId: 'pp:x',
      locator: CH_TABLE,
      displayName: 'x',
      unavailable: false
    },
    'unpin'
  ],
  [
    'pins.revealInTree',
    {
      type: 'clickhousePin',
      ...base,
      pinId: 'pp:x',
      locator: CH_TABLE,
      displayName: 'x',
      unavailable: false
    },
    'reveal'
  ]
];

describe('the menus dispatch by engine', () => {
  it.each(CH_TARGETS)(
    '%s on a ClickHouse target reaches ClickHouse only',
    (id, target, handler) => {
      const bag = spies();
      sidebarActionHandlers(bag.actions)[id]?.(target);
      expect(bag.clickhouse()).toEqual([handler]);
      expect(bag.postgresql()).toEqual([]);
    }
  );

  it('a PostgreSQL target reaches PostgreSQL only; a status row reaches the shared handler', () => {
    const bag = spies();
    const pgObject: PostgresqlMenuTarget = {
      type: 'postgresqlObject',
      connectionId: 'pg1',
      configRevision: 1,
      rowId: 'o',
      locator: {
        version: 1,
        providerId: 'postgresql',
        kind: 'table',
        database: 'shop',
        schema: 'sales',
        name: 'orders'
      },
      label: 'orders'
    };
    sidebarActionHandlers(bag.actions)['catalog.browse']?.(pgObject);
    sidebarActionHandlers(bag.actions)['catalog.retry']?.({
      type: 'catalogStatus',
      ...base,
      rowId: 's',
      listId: 'l',
      action: 'retry'
    });
    expect(bag.clickhouse()).toEqual([]);
    expect(bag.postgresql()).toEqual(['browse', 'runStatus']);
  });
});

function fakeTree(owner: string, revision: number, connectionId: string) {
  return {
    roots: signal(new Map()),
    profileCount: signal(1),
    owns: (rowId: string) => rowId.startsWith(owner),
    isExpandable: () => false,
    refresh: vi.fn((rowId: string) => rowId.startsWith(owner)),
    targetOf: (rowId: string) =>
      rowId.startsWith(owner) ? ({ type: `${owner}Object`, rowId } as never) : null,
    isLive: vi.fn((target: { configRevision: number }) => target.configRevision === revision),
    profileOf: (id: string) =>
      id === connectionId ? { configRevision: revision, name: owner } : undefined,
    loadMore: vi.fn(),
    previewRowOf: () => undefined,
    revealOf: vi.fn(async () => ({ open: [owner], row: owner })),
    memberOf: () => undefined
  };
}

describe('the SQL trees behind one API', () => {
  it("each call reaches the row's own tree; a status row is live by its connection's tree", async () => {
    const postgresql = fakeTree('postgresql', 1, 'pg1');
    const clickhouse = fakeTree('clickhouse', 2, 'ch1');
    const trees = createSqlTrees(postgresql as never, clickhouse as never);
    expect(trees.targetOf('clickhouse-row')).toMatchObject({ type: 'clickhouseObject' });
    expect(trees.refresh('clickhouse-row')).toBe(true);
    expect(clickhouse.refresh).toHaveBeenCalledWith('clickhouse-row');
    const status = {
      type: 'catalogStatus',
      configRevision: 2,
      rowId: 's',
      listId: 'l',
      action: 'retry'
    } as const;
    expect(trees.isLive({ ...status, connectionId: 'ch1' })).toBe(true);
    expect(clickhouse.isLive).toHaveBeenCalledTimes(1);
    expect(postgresql.isLive).not.toHaveBeenCalled();
    // A profile edit raises the revision: the captured target is no longer live.
    expect(trees.isLive({ ...status, connectionId: 'ch1', configRevision: 1 })).toBe(false);
    await trees.revealOf('ch1', CH_TABLE);
    expect(clickhouse.revealOf).toHaveBeenCalledWith('ch1', CH_TABLE);
    expect(postgresql.revealOf).not.toHaveBeenCalled();
  });
});

describe('a pin click', () => {
  const pin = (locator: ClickhouseLocator, unavailable = false): PinnedResource => ({
    id: 'pp:x',
    providerId: 'clickhouse',
    connectionId: 'ch1',
    connectionName: 'Events',
    displayName: 'x',
    kind: locator.kind,
    unavailable,
    locator
  });
  const run = (resource: PinnedResource) => {
    const bag = spies();
    createResourcePinActions({
      resourcePins: signal([resource]),
      sqlTrees: { profileOf: () => ({ configRevision: 2, name: 'Events' }) },
      openMenu: vi.fn(),
      menuActions: () => bag.actions
    }).onOpenPinnedResource('pp:x');
    return bag.clickhouse();
  };

  it('a database pin reveals its row; an object pin browses, or opens its details when gone', () => {
    expect(run(pin(CH_DB))).toEqual(['reveal']);
    expect(run(pin(CH_DB, true))).toEqual(['reveal']);
    expect(run(pin(CH_TABLE))).toEqual(['browse']);
    expect(run(pin(CH_TABLE, true))).toEqual(['openDetails']);
  });
});
