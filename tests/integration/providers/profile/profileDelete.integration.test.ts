import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import { FavoritesTargetError } from '@sidecar/connections/profileDelete';
import { subscribe } from '@sidecar/platform/eventBus';
import { ProfileNotFoundError } from '@sidecar/providers/profile/providerProfilesService';
import {
  hasSessionPassword,
  setSessionPassword
} from '@sidecar/providers/profile/sessionPasswords';

type EventData = { type: string; payload?: unknown };

import { logThroughOwner } from '@tests/helpers/app/logRows';
import { deleteConnection } from '@tests/helpers/app/profileRoutes';
import { rejection } from '@tests/helpers/rejection';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';

/**
 * One delete for both transports. The profile service checks, closes the tabs, cancels every
 * operation of the profile, deletes the row with its favorites choice in one transaction, then
 * closes the clients and tells every window.
 */

/** The events a delete could send: the v2 one, and the three v1 ones it replaced. */
const WATCHED_EVENTS = [
  'providerProfiles:invalidate',
  'connectionTree:invalidate',
  'favoriteQueries:invalidate',
  'pinnedCollections:invalidate'
];
/** What a delete sends now: one event, which the renderer refreshes the tree, favorites and pins on. */
const DELETE_EVENTS = ['providerProfiles:invalidate'];

let app: TestApp;
let events: EventData[];
let unsubscribe: () => void;
let prod: string;
let staging: string;

beforeEach(async () => {
  app = await createTestApp(`profile-delete-${Math.random().toString(36).slice(2, 8)}`);
  prod = seedConnection(app, { name: 'Prod', uri: 'mongodb://prod' });
  staging = seedConnection(app, { name: 'Staging', uri: 'mongodb://staging' });
  events = [];
  unsubscribe = subscribe((event) => events.push(event));
});
afterEach(() => {
  unsubscribe();
  return app.cleanup();
});

type FavoriteRow = {
  id: string;
  connection_id: string | null;
  provider_id: string | null;
  db_name: string | null;
  former_connection_name: string | null;
};
const favoriteRows = () =>
  app.sqlite
    .query(
      'SELECT id, connection_id, provider_id, db_name, former_connection_name FROM favorite_queries ORDER BY name'
    )
    .all() as FavoriteRow[];
const profileExists = (id: string) =>
  app.sqlite.query('SELECT 1 FROM connections WHERE id = ?').get(id) !== null;
const count = (sql: string, ...params: string[]) =>
  (app.sqlite.query(sql).get(...params) as { n: number }).n;
const deleteEvents = () =>
  events.map((event) => event.type).filter((type) => WATCHED_EVENTS.includes(type));

/** Two query favorites on Prod, one on Staging, and a markdown note. */
async function seedFavorites() {
  const add = (name: string, connectionId: string | undefined, dbName?: string) =>
    app.caller.favoriteQueries.add({
      name,
      connectionId,
      dbName,
      code: 'db.orders.find()',
      ...(connectionId ? {} : { type: 'markdown' as const })
    });
  await add('a Orders', prod, 'shop');
  await add('b Users', prod, 'crm');
  await add('c Staging', staging, 'shop');
  await add('d Note', undefined);
}

describe('the profile delete keeps or moves the favorites', () => {
  it('keep: the favorites stay with no connection, their database, and the deleted name', async () => {
    await seedFavorites();

    const result = await app.runtime.profileService.delete(prod, 'keep');

    expect(result).toEqual({ favoritesKept: 2, favoritesMoved: 0 });
    expect(profileExists(prod)).toBe(false);
    expect(favoriteRows().map(({ id: _id, ...row }) => row)).toEqual([
      {
        connection_id: null,
        provider_id: 'mongodb',
        db_name: 'shop',
        former_connection_name: 'Prod'
      },
      {
        connection_id: null,
        provider_id: 'mongodb',
        db_name: 'crm',
        former_connection_name: 'Prod'
      },
      {
        connection_id: staging,
        provider_id: 'mongodb',
        db_name: 'shop',
        former_connection_name: null
      },
      { connection_id: null, provider_id: null, db_name: null, former_connection_name: null }
    ]);
  });

  it('move: the favorites go to the other profile with their database, and count the same', async () => {
    await seedFavorites();
    const before = count('SELECT count(*) AS n FROM favorite_queries');

    const result = await app.runtime.profileService.delete(prod, { moveTo: staging });

    expect(result).toEqual({ favoritesKept: 0, favoritesMoved: 2 });
    expect(profileExists(prod)).toBe(false);
    expect(
      favoriteRows().map(({ connection_id, db_name, former_connection_name }) => [
        connection_id,
        db_name,
        former_connection_name
      ])
    ).toEqual([
      [staging, 'shop', null],
      [staging, 'crm', null],
      [staging, 'shop', null],
      [null, null, null]
    ]);
    expect(count('SELECT count(*) AS n FROM favorite_queries')).toBe(before);
  });

  it('the pins, cached tree and schema data of the profile go, as in v1', async () => {
    const now = Date.now();
    app.sqlite
      .query(
        'INSERT INTO pinned_collections (id, connection_id, db_name, collection_name, created_at) VALUES (?, ?, ?, ?, ?)'
      )
      .run('pin-1', prod, 'shop', 'orders', now);
    app.sqlite
      .query(
        'INSERT INTO pinned_collections (id, connection_id, db_name, collection_name, created_at) VALUES (?, ?, ?, ?, ?)'
      )
      .run('pin-2', staging, 'shop', 'orders', now);

    await app.runtime.profileService.delete(prod, 'keep');

    expect(
      app.sqlite.query('SELECT id FROM pinned_collections ORDER BY id').all() as { id: string }[]
    ).toEqual([{ id: 'pin-2' }]);
  });
});

describe('a refused delete changes nothing', () => {
  const refusals: [string, () => { moveTo: string }, string][] = [
    [
      'a move to the deleted profile',
      () => ({ moveTo: prod }),
      'The favorites cannot move to the connection that is deleted.'
    ],
    [
      'a move to a profile that does not exist',
      () => ({ moveTo: 'nowhere' }),
      'The connection to move the favorites to does not exist.'
    ],
    [
      'a move to a profile of another provider',
      () => ({ moveTo: 'pg-1' }),
      'The favorites can move only to a connection of the same provider.'
    ]
  ];

  for (const [name, choice, message] of refusals) {
    it(`${name}: no row, favorite, tab or operation changes, and no event goes`, async () => {
      seedConnection(app, {
        id: 'pg-1',
        name: 'Postgres',
        uri: 'postgres://x',
        providerId: 'postgresql'
      });
      await seedFavorites();
      const tab = await app.caller.tab.addQuery({
        connectionId: prod,
        dbName: 'shop',
        code: 'db.orders.find()',
        title: 'orders',
        panelId: app.defaultPanelId
      } as never);
      const stop = mock(() => {});
      app.operationsModel.register('export-1', stop, {
        kind: 'export',
        title: 'Export',
        connectionId: prod
      });
      const favoritesBefore = favoriteRows();
      setSessionPassword(prod, 'typed');
      events = [];

      const error = await rejection(app.runtime.profileService.delete(prod, choice()));

      expect(error).toBeInstanceOf(FavoritesTargetError);
      expect(error.message).toBe(message);
      expect(profileExists(prod)).toBe(true);
      expect(favoriteRows()).toEqual(favoritesBefore);
      expect(
        count('SELECT count(*) AS n FROM tabs WHERE id = ? AND closed_at IS NULL', tab.id)
      ).toBe(1);
      expect(stop).not.toHaveBeenCalled();
      expect(events).toEqual([]);
      // Nothing was disposed or marked deleted: the session password stays, and a new operation
      // of the profile runs.
      expect(hasSessionPassword(prod)).toBe(true);
      app.operationsModel.register('export-2', () => {}, {
        kind: 'export',
        title: 'Export',
        connectionId: prod
      });
      expect(app.operationsModel.getAll().find((op) => op.id === 'export-2')?.status).toBe(
        'running'
      );
      app.operationsModel.stop('export-1');
      app.operationsModel.stop('export-2');
    });
  }

  it('a delete of a profile that does not exist throws ProfileNotFoundError and sends nothing', async () => {
    const error = await rejection(app.runtime.profileService.delete('no-such-id', 'keep'));

    expect(error).toBeInstanceOf(ProfileNotFoundError);
    expect(events).toEqual([]);
  });

  it('a failure inside the transaction leaves the row, every favorite and every tab as they were', async () => {
    await seedFavorites();
    const tab = await app.caller.tab.addQuery({
      connectionId: prod,
      dbName: 'shop',
      code: 'db.orders.find()',
      title: 'orders',
      panelId: app.defaultPanelId
    } as never);
    const favoritesBefore = favoriteRows();
    // An assistant's request that targets the profile.
    const { approval } = await app.runtime.approvalBroker.request({
      kind: 'tool',
      toolName: 'profile_delete',
      risk: 'destructive',
      sessionId: null,
      summary: 'An AI assistant wants to delete connection prod.',
      argsPreview: {},
      rawArgs: { connectionId: prod },
      connectionId: prod
    });
    app.sqlite.exec(
      "CREATE TRIGGER block_delete BEFORE DELETE ON connections BEGIN SELECT RAISE(ABORT, 'blocked'); END"
    );

    const error = await rejection(app.runtime.profileService.delete(prod, 'keep'));

    expect(error.message).toContain('blocked');
    expect(profileExists(prod)).toBe(true);
    // The kept favorites' former name was written in the same transaction, so it rolled back too.
    expect(favoriteRows()).toEqual(favoritesBefore);
    expect(count('SELECT count(*) AS n FROM tabs WHERE id = ? AND closed_at IS NULL', tab.id)).toBe(
      1
    );
    expect(deleteEvents()).toEqual([]);
    // A failed delete rejects no request.
    expect(app.runtime.approvalBroker.get(approval.id)?.status).toBe('pending');
    // The mark was undone: a new operation of the profile runs.
    app.operationsModel.register('after-failure', () => {}, {
      kind: 'export',
      title: 'Export',
      connectionId: prod
    });
    expect(app.operationsModel.getAll().find((op) => op.id === 'after-failure')?.status).toBe(
      'running'
    );
    app.operationsModel.stop('after-failure');
    app.sqlite.exec('DROP TRIGGER block_delete');
  });
});

describe('the profile delete stops, closes and tells', () => {
  it('every operation of the profile is cancelled before the row goes, tab-less ones included', async () => {
    const rowAtStop: Record<string, boolean> = {};
    const stopper = (id: string) => () => {
      rowAtStop[id] = profileExists(prod);
    };
    const ops = app.operationsModel;
    ops.register('export', stopper('export'), {
      kind: 'export',
      title: 'Export',
      connectionId: prod
    });
    ops.register('copy-in', stopper('copy-in'), {
      kind: 'copy',
      title: 'Copy into Prod',
      connectionId: staging,
      targetConnectionId: prod
    });
    ops.register('scan', stopper('scan'), {
      kind: 'databaseMap',
      title: 'Map',
      connectionId: prod
    });
    const other = mock(() => {});
    ops.register('other', other, { kind: 'export', title: 'Other', connectionId: staging });

    await app.runtime.profileService.delete(prod, 'keep');

    expect(rowAtStop).toEqual({ export: true, 'copy-in': true, scan: true });
    expect(other).not.toHaveBeenCalled();
    expect(ops.getAll().find((op) => op.id === 'other')?.status).toBe('running');
    ops.stop('other');
  });

  it("closes the profile's monitor, user-management and map tabs, detached ones too, and keeps its query tabs", async () => {
    const query = await app.caller.tab.addQuery({
      connectionId: prod,
      dbName: 'shop',
      code: 'db.orders.find()',
      title: 'orders',
      panelId: app.defaultPanelId
    } as never);
    const other = await app.caller.tab.addQuery({
      connectionId: staging,
      dbName: 'shop',
      code: 'db.orders.find()',
      title: 'staging orders',
      panelId: app.defaultPanelId
    } as never);
    const monitor = await app.caller.tab.addClusterMonitor({
      connectionId: prod,
      title: 'monitor',
      pollIntervalMs: 5000
    });
    const users = await app.caller.tab.addUserManagement({ connectionId: prod, title: 'users' });
    const map = await app.caller.tab.openDatabaseMap({
      connectionId: prod,
      dbName: 'shop',
      title: 'map'
    });
    const otherMonitor = await app.caller.tab.addClusterMonitor({
      connectionId: staging,
      title: 'staging monitor',
      pollIntervalMs: 5000
    });
    const detached = await app.mcpModels.workspaceModel.detachTab(users.id);
    expect(detached).not.toBeNull();
    // A monitor tab closed earlier: the delete removes its row too.
    const closedEarlier = await app.caller.tab.addClusterMonitor({
      connectionId: prod,
      title: 'closed monitor',
      pollIntervalMs: 5000
    });
    await app.caller.tab.remove({ id: closedEarlier.id });
    app.sqlite.query('UPDATE tabs SET closed_at = 1000 WHERE id = ?').run(closedEarlier.id);
    events = [];

    await app.runtime.profileService.delete(prod, 'keep');

    const open = (id: string) =>
      count('SELECT count(*) AS n FROM tabs WHERE id = ? AND closed_at IS NULL', id);
    expect(open(query.id)).toBe(1);
    expect(open(other.id)).toBe(1);
    expect(open(otherMonitor.id)).toBe(1);
    expect(open(monitor.id)).toBe(0);
    expect(open(users.id)).toBe(0);
    expect(open(map.tab.id)).toBe(0);
    // The detached tab's window row goes with it. The rows of the three types go, the closed one
    // too, so Reopen closed tab cannot bring back a tab with no profile.
    expect(count('SELECT count(*) AS n FROM detached_windows WHERE tab_id = ?', users.id)).toBe(0);
    for (const id of [monitor.id, users.id, map.tab.id, closedEarlier.id]) {
      expect(count('SELECT count(*) AS n FROM tabs WHERE id = ?', id)).toBe(0);
    }
    expect(await app.caller.tab.listClosedTabs()).toEqual([]);
    // The windows re-read the closed-tab list, which lost the row closed earlier.
    expect(events).toContainEqual({ type: 'workspace:invalidate' });
    // The detached tab's close reaches every window, so its webview can close itself.
    expect(events).toContainEqual({
      type: 'workspace:invalidate',
      payload: { closedTabId: users.id }
    });
    // The query tab keeps its code.
    const kept = (await app.caller.tab.get({ id: query.id })) as Record<string, unknown>;
    expect(kept['code']).toBe('db.orders.find()');
    expect(kept['connectionId']).toBe(prod);
  });

  it('a failed tab close still ends the delete and tells every window', async () => {
    const failing = spyOn(app.mcpModels.workspaceModel, 'closeProfileTabs').mockRejectedValue(
      new Error('the disk is full')
    );
    try {
      await app.runtime.profileService.delete(prod, 'keep');
    } finally {
      failing.mockRestore();
    }

    expect(profileExists(prod)).toBe(false);
    expect(deleteEvents()).toEqual(DELETE_EVENTS);
  });

  it('purges no closed tab', async () => {
    // 100 closed tabs already: a close with the purge would leave 100 after it.
    // Seconds, as the app stores them, and older than the monitors' close.
    const now = Math.floor(Date.now() / 1000) - 1000;
    for (let i = 0; i < 100; i++) {
      app.sqlite
        .query(
          'INSERT INTO tabs (id, type, title, "order", data, closed_at, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?, ?, ?)'
        )
        .run(`closed-${i}`, 'markdown', `note ${i}`, '{"content":""}', now - i, now, now);
    }
    await app.caller.tab.addClusterMonitor({
      connectionId: prod,
      title: 'monitor',
      pollIntervalMs: 5000
    });
    const detachedMonitor = await app.caller.tab.addClusterMonitor({
      connectionId: prod,
      title: 'detached monitor',
      pollIntervalMs: 5000
    });
    await app.mcpModels.workspaceModel.detachTab(detachedMonitor.id);

    await app.runtime.profileService.delete(prod, 'keep');

    // The two monitors closed, then their rows went; a purge on either close would have dropped
    // the oldest notes first.
    expect(count('SELECT count(*) AS n FROM tabs WHERE closed_at IS NOT NULL')).toBe(100);
    expect(count("SELECT count(*) AS n FROM tabs WHERE id = 'closed-99'")).toBe(1);
  });

  it('every window gets one providerProfiles:invalidate, and no v1 event, after the row goes', async () => {
    let rowAtEvent: boolean | undefined;
    let payload: unknown;
    const off = subscribe((event) => {
      if (event.type === 'providerProfiles:invalidate') {
        rowAtEvent = profileExists(prod);
        payload = (event as { payload?: unknown }).payload;
      }
    });

    await app.runtime.profileService.delete(prod, 'keep');
    off();

    expect(deleteEvents()).toEqual(DELETE_EVENTS);
    expect(rowAtEvent).toBe(false);
    // The delete marks its push: only a delete changes the favorites and the pins.
    expect(payload).toEqual({ deleted: true });
  });
});

describe('after the delete', () => {
  it('no await sits between the cancel and the transaction: the next microtask sees no row', async () => {
    let seen: boolean | undefined;
    app.operationsModel.register(
      'export',
      () =>
        queueMicrotask(() => {
          seen = profileExists(prod);
        }),
      { kind: 'export', title: 'Export', connectionId: prod }
    );

    await app.runtime.profileService.delete(prod, 'keep');

    expect(seen).toBe(false);
  });

  it('an operation that registers after the delete is cancelled when it registers', async () => {
    await app.runtime.profileService.delete(prod, 'keep');
    const late = mock(() => {});
    const lateCopy = mock(() => {});

    app.operationsModel.register('late', late, {
      kind: 'export',
      title: 'Export',
      connectionId: prod
    });
    app.operationsModel.register('late-copy', lateCopy, {
      kind: 'copy',
      title: 'Copy into Prod',
      connectionId: staging,
      targetConnectionId: prod
    });

    expect(late).toHaveBeenCalled();
    expect(lateCopy).toHaveBeenCalled();
    const status = (id: string) => app.operationsModel.getAll().find((op) => op.id === id)?.status;
    expect([status('late'), status('late-copy')]).toEqual(['cancelled', 'cancelled']);
  });

  it('the pool opens no client for a deleted profile', async () => {
    const stale = (await app.runtime.connectionService.getById(prod)) as ConnectionData;
    await app.runtime.profileService.delete(prod, 'keep');

    const error = await rejection(app.runtime.connectionPool.getOrCreate(stale));

    expect(error).toBeInstanceOf(ProfileNotFoundError);
    expect(app.runtime.connectionPool.has(prod)).toBe(false);
  });

  it('work that the delete cancels keeps its history row, with no link to the profile', async () => {
    await app.runtime.profileService.delete(prod, 'keep');

    await logThroughOwner(app.operationLogsModel.owner, app.sqlite, {
      category: 'transfer',
      action: 'export',
      source: 'sidebar',
      connectionId: prod,
      state: 'cancelled'
    });

    expect(
      app.sqlite.query('SELECT category, action, connection_id, status FROM operation_logs').all()
    ).toEqual([
      { category: 'transfer', action: 'export', connection_id: null, status: 'cancelled' }
    ]);
  });

  it('a stop function that throws does not halt the delete', async () => {
    app.operationsModel.register(
      'bad',
      () => {
        throw new Error('stop failed');
      },
      { kind: 'export', title: 'Bad', connectionId: prod }
    );
    const good = mock(() => {});
    app.operationsModel.register('good', good, {
      kind: 'export',
      title: 'Good',
      connectionId: prod
    });

    await app.runtime.profileService.delete(prod, 'keep');

    expect(profileExists(prod)).toBe(false);
    expect(good).toHaveBeenCalled();
  });
});

describe('both transports delete through the service, keeping the favorites', () => {
  it('the tRPC route', async () => {
    await seedFavorites();

    await deleteConnection(app.caller, { id: prod });

    expect(profileExists(prod)).toBe(false);
    expect(favoriteRows().filter((row) => row.former_connection_name === 'Prod')).toHaveLength(2);
    expect(deleteEvents()).toEqual(DELETE_EVENTS);
  });

  it('the tRPC route answers NOT_FOUND for a missing profile, as before', async () => {
    const error = await rejection(deleteConnection(app.caller, { id: 'gone' }));

    expect(error.message).toBe('Connection gone not found');
  });
});
