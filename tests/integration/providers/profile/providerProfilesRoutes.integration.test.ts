import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { toMongoProfileInput } from '@shared/providers/mongodb/mongoProfileInput';
import { TREE_ID_SEPARATOR } from '@shared/tree/treeIdSeparator';
import { subscribe } from '@sidecar/platform/eventBus';
import { PROFILE_CONFLICT_MESSAGE } from '@sidecar/providers/profile/providerProfilesShared';
import { getTelemetry, TelemetryEvents } from '@sidecar/telemetry';
import { providerErrorCode } from '@sidecar/trpc';
import { connectionRows } from '@tests/helpers/app/connectionLogs';
import { pinCollection } from '@tests/helpers/app/pins';
import { addConnection, testConnection } from '@tests/helpers/app/profileRoutes';
import { rejection } from '@tests/helpers/rejection';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';

/**
 * The providerProfiles routes and the events they send.
 */

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`profile-routes-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

type TrpcError = { code: string; message: string };

describe('providerProfiles.list', () => {
  it('lists every row as a safe summary: no configuration and no secret, any provider', async () => {
    await addConnection(app, {
      name: 'Prod',
      uri: 'mongodb://app:hunter2@db.example:27017',
      color: '#ff0000'
    });
    seedConnection(app, {
      id: 'kv-1',
      name: 'Cache',
      uri: 'kv://cache',
      providerId: 'test-kv',
      sortOrder: 9
    });

    const listed = await app.caller.providerProfiles.list();

    expect(listed.map((row) => Object.keys(row).sort())).toEqual([
      ['availability', 'color', 'configRevision', 'id', 'name', 'providerId', 'sortOrder'],
      ['availability', 'color', 'configRevision', 'id', 'name', 'providerId', 'sortOrder']
    ]);
    expect(JSON.stringify(listed)).not.toContain('hunter2');
    expect(listed.map((row) => [row.name, row.providerId, row.availability, row.color])).toEqual([
      ['Prod', 'mongodb', 'available', '#ff0000'],
      ['Cache', 'test-kv', 'unsupported', null]
    ]);
  });
});

describe('providerProfiles.list order', () => {
  it('lists the profiles in their stored sort order', async () => {
    seedConnection(app, { id: 'c', name: 'Third', uri: 'mongodb://c', sortOrder: 2 });
    seedConnection(app, { id: 'a', name: 'First', uri: 'mongodb://a', sortOrder: 0 });
    seedConnection(app, { id: 'b', name: 'Second', uri: 'mongodb://b', sortOrder: 1 });

    expect((await app.caller.providerProfiles.list()).map((row) => row.id)).toEqual([
      'a',
      'b',
      'c'
    ]);
  });
});

describe('providerProfiles.create and update', () => {
  it('create answers the summary at revision 1, and a taken name keeps its old text', async () => {
    const summary = await app.caller.providerProfiles.create({
      profile: toMongoProfileInput({ name: 'One', uri: 'mongodb://h' })
    });
    expect([summary.name, summary.configRevision, summary.availability]).toEqual([
      'One',
      1,
      'available'
    ]);

    const error = await rejection<TrpcError>(
      app.caller.providerProfiles.create({
        profile: toMongoProfileInput({ name: 'One', uri: 'mongodb://other' })
      })
    );
    expect([error.code, error.message]).toEqual([
      'CONFLICT',
      'Connection with name One already exists'
    ]);
  });

  it('a save at the current revision writes and answers the new revision', async () => {
    const created = await addConnection(app, { name: 'Rev', uri: 'mongodb://h' });

    const summary = await app.caller.providerProfiles.update({
      connectionId: created.id,
      expectedConfigRevision: 1,
      profile: toMongoProfileInput({ name: 'Rev', uri: 'mongodb://h', timeout: 9000 })
    });

    expect(summary.configRevision).toBe(2);
  });

  it('a save over a newer revision changes nothing and answers the conflict text', async () => {
    const created = await addConnection(app, { name: 'Stale', uri: 'mongodb://h' });
    await app.caller.providerProfiles.update({
      connectionId: created.id,
      expectedConfigRevision: 1,
      profile: toMongoProfileInput({ name: 'Stale', uri: 'mongodb://h', timeout: 9000 })
    });
    const before = app.sqlite.query('SELECT * FROM connections WHERE id = ?').get(created.id);

    const error = await rejection<TrpcError>(
      app.caller.providerProfiles.update({
        connectionId: created.id,
        expectedConfigRevision: 1,
        profile: toMongoProfileInput({ name: 'Renamed', uri: 'mongodb://elsewhere' })
      })
    );

    expect([error.code, error.message]).toEqual(['CONFLICT', PROFILE_CONFLICT_MESSAGE]);
    expect(PROFILE_CONFLICT_MESSAGE).toBe(
      'The connection changed in another window. Reopen it to see the change.'
    );
    expect(app.sqlite.query('SELECT * FROM connections WHERE id = ?').get(created.id)).toEqual(
      before
    );
  });

  it('a stale revision carries the stable code, so a caller need not match the text', async () => {
    const created = await addConnection(app, { name: 'Coded', uri: 'mongodb://h' });
    await app.caller.providerProfiles.update({
      connectionId: created.id,
      expectedConfigRevision: 1,
      profile: toMongoProfileInput({ name: 'Coded', uri: 'mongodb://h', timeout: 9000 })
    });

    const error = await rejection<TrpcError & { cause?: unknown }>(
      app.caller.providerProfiles.update({
        connectionId: created.id,
        expectedConfigRevision: 1,
        profile: toMongoProfileInput({ name: 'Coded', uri: 'mongodb://h' })
      })
    );

    // The error formatter puts this in the error's data as `appCode` on the wire.
    expect(providerErrorCode(error.cause)).toBe('PROFILE_CONFLICT');
    expect(providerErrorCode(new Error('other'))).toBeUndefined();
  });

  it('refuses a revision below 1 and a Test with no saved field', async () => {
    // The test itself succeeds here, so only the input check can refuse.
    const test = spyOn(app.runtime.profileService, 'test').mockImplementation(async () => {});
    const created = await addConnection(app, { name: 'Z', uri: 'mongodb://h' });
    const zero = await rejection<TrpcError>(
      app.caller.providerProfiles.update({
        connectionId: created.id,
        expectedConfigRevision: 0,
        profile: toMongoProfileInput({ name: 'Z', uri: 'mongodb://h' })
      })
    );
    const noSaved = await rejection<TrpcError>(
      app.caller.providerProfiles.test({
        operationId: 'op-1',
        profile: toMongoProfileInput({ name: 'Z', uri: 'mongodb://h' })
      } as never)
    );

    expect([zero.code, noSaved.code]).toEqual(['BAD_REQUEST', 'BAD_REQUEST']);
    expect(test).not.toHaveBeenCalled();
    test.mockRestore();
  });

  it('reports a create, and a write protection change, to telemetry as the old routes did', async () => {
    const track = spyOn(getTelemetry(), 'track');

    const first = await addConnection(app, { name: 'T1', uri: 'mongodb+srv://h' });
    await addConnection(app, { name: 'T2', uri: 'mongodb://h' });
    const created = track.mock.calls.filter(
      ([event]) => event === TelemetryEvents.CONNECTION_CREATED
    );
    expect(created.map(([, props]) => [props?.['is_first_ever'], props?.['is_srv']])).toEqual([
      [true, true],
      [false, false]
    ]);
    // The engine, as a SQL profile's events name theirs.
    expect(created.map(([, props]) => props?.['provider'])).toEqual(['mongodb', 'mongodb']);

    track.mockClear();
    await app.caller.providerProfiles.update({
      connectionId: first.id,
      expectedConfigRevision: 1,
      profile: toMongoProfileInput({ name: 'Renamed', uri: 'mongodb+srv://h' })
    });
    await app.caller.providerProfiles.update({
      connectionId: first.id,
      expectedConfigRevision: 1,
      profile: toMongoProfileInput({
        name: 'Renamed',
        uri: 'mongodb+srv://h',
        writeProtection: { enabled: true }
      })
    });
    const protection = track.mock.calls.filter(
      ([event]) => event === TelemetryEvents.WRITE_PROTECTION_CONFIGURED
    );
    // The rename is not a protection change; the second save is.
    expect(protection.map(([, props]) => props)).toEqual([{ provider: 'mongodb', enabled: true }]);

    track.mockClear();
    await app.caller.providerProfiles.delete({ connectionId: first.id, favorites: 'keep' });
    const deleted = track.mock.calls.filter(
      ([event]) => event === TelemetryEvents.CONNECTION_DELETED
    );
    expect(deleted.map(([, props]) => props)).toEqual([{ provider: 'mongodb' }]);
    track.mockRestore();
  });

  it('a save of a missing profile answers its old NOT_FOUND text', async () => {
    const error = await rejection<TrpcError>(
      app.caller.providerProfiles.update({
        connectionId: 'gone',
        expectedConfigRevision: 1,
        profile: toMongoProfileInput({ name: 'X', uri: 'mongodb://h' })
      })
    );

    expect([error.code, error.message]).toEqual(['NOT_FOUND', 'Connection gone not found']);
  });

  it('refuses an input that is not strict: an unknown key, or a missing field', async () => {
    const profile = toMongoProfileInput({ name: 'S', uri: 'mongodb://h' });
    const unknownKey = await rejection<TrpcError>(
      app.caller.providerProfiles.create({ profile: { ...profile, id: 'mine' } as never })
    );
    const { color: _color, ...missing } = profile;
    const missingField = await rejection<TrpcError>(
      app.caller.providerProfiles.create({ profile: missing as never })
    );

    expect([unknownKey.code, missingField.code]).toEqual(['BAD_REQUEST', 'BAD_REQUEST']);
    expect((await app.caller.providerProfiles.list()).length).toBe(0);
  });
});

describe('providerProfiles.test', () => {
  it("an edit's Test takes the stored proxy and TLS key passwords on the server", async () => {
    const created = await addConnection(app, {
      name: 'Proxied',
      connectionMode: 'uri',
      uri: 'mongodb://127.0.0.1:1/?proxyHost=socks.example&proxyPassword=hunter2&tlsCertificateKeyFilePassword=tlspass'
    });
    const test = spyOn(app.runtime.profileService, 'test').mockImplementation(async () => {});

    await testConnection(
      app.caller,
      { name: 'Proxied', uri: 'mongodb://127.0.0.1:1/?proxyHost=socks.example' },
      created.id
    );
    await testConnection(app.caller, {
      name: 'Unsaved',
      uri: 'mongodb://127.0.0.1:1/?proxyHost=socks.example'
    });

    const [saved, unsaved] = test.mock.calls.map(([payload]) => payload);
    expect([saved?.proxyPassword, saved?.tlsCertificateKeyFilePassword]).toEqual([
      'hunter2',
      'tlspass'
    ]);
    expect([unsaved?.proxyPassword, unsaved?.tlsCertificateKeyFilePassword]).toEqual([
      undefined,
      undefined
    ]);
    test.mockRestore();
  });

  it('a Test of a saved profile that was deleted meanwhile answers its NOT_FOUND text', async () => {
    const test = spyOn(app.runtime.profileService, 'test').mockImplementation(async () => {});

    const error = await rejection<TrpcError>(
      testConnection(app.caller, { name: 'Gone', uri: 'mongodb://h' }, 'gone')
    );

    expect([error.code, error.message]).toEqual(['NOT_FOUND', 'Connection gone not found']);
    expect(test).not.toHaveBeenCalled();
    test.mockRestore();
  });

  it('a failed test answers BAD_REQUEST with the driver message', async () => {
    const test = spyOn(app.runtime.profileService, 'test').mockImplementation(async () => {
      throw new Error('Authentication failed.');
    });

    const error = await rejection<TrpcError>(
      testConnection(app.caller, { name: 'Bad', uri: 'mongodb://h' })
    );

    expect([error.code, error.message]).toEqual(['BAD_REQUEST', 'Authentication failed.']);
    test.mockRestore();
  });

  it('an unsaved test writes one connection.test row: no profile, no host, no secret', async () => {
    const test = spyOn(app.runtime.profileService, 'test').mockImplementation(async () => {});
    await testConnection(app.caller, {
      name: 'Draft',
      uri: 'mongodb://app_user:hunter2-pass@db.internal.example:27017',
      operationId: 'op-draft'
    });
    test.mockImplementation(async () => {
      throw new Error('getaddrinfo ENOTFOUND db.internal.example');
    });
    await rejection(
      testConnection(app.caller, {
        name: 'Draft',
        uri: 'mongodb://app_user:hunter2-pass@db.internal.example:27017',
        operationId: 'op-draft-2'
      })
    );
    test.mockRestore();

    const rows = await connectionRows(app.caller);
    expect(rows.map((row) => [row.operationId, row.state, row.error?.phase])).toEqual([
      ['test:op-draft-2', 'error', 'resolving'],
      ['test:op-draft', 'success', undefined]
    ]);
    for (const row of rows) {
      expect(row).toMatchObject({
        providerId: 'mongodb',
        category: 'connection',
        action: 'test',
        origin: 'user',
        source: 'connection-form',
        connectionId: null,
        parentOperationId: null,
        targetSnapshot: { kind: 'unsaved-test', version: 1, providerId: 'mongodb', label: 'Draft' }
      });
      for (const secret of ['hunter2-pass', 'app_user', 'db.internal.example', '27017']) {
        expect(row.text).not.toContain(secret);
      }
    }
  });

  it('a saved test names its profile; a deleted profile writes no row', async () => {
    const created = await addConnection(app, { name: 'Saved', uri: 'mongodb://127.0.0.1:1' });
    const test = spyOn(app.runtime.profileService, 'test').mockImplementation(async () => {});
    await testConnection(app.caller, { name: 'Saved', uri: 'mongodb://127.0.0.1:1' }, created.id);
    await rejection(testConnection(app.caller, { name: 'Gone', uri: 'mongodb://h' }, 'gone'));
    test.mockRestore();

    const rows = await connectionRows(app.caller);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      connectionId: created.id,
      state: 'success',
      targetSnapshot: { kind: 'saved', profileId: created.id, label: 'Saved' }
    });
  });

  it('a test whose log write fails still answers as before', async () => {
    const begin = spyOn(app.operationLogsModel.owner, 'begin').mockImplementation(() => {
      throw new Error('disk I/O error');
    });
    const test = spyOn(app.runtime.profileService, 'test').mockImplementation(async () => {});
    await testConnection(app.caller, { name: 'Good', uri: 'mongodb://h' });
    test.mockRestore();
    begin.mockRestore();
    expect(await connectionRows(app.caller)).toEqual([]);
  });

  it('the test event names the engine as `provider`, on success and on failure', async () => {
    const track = spyOn(getTelemetry(), 'track');
    const test = spyOn(app.runtime.profileService, 'test').mockImplementation(async () => {});
    await testConnection(app.caller, { name: 'Good', uri: 'mongodb://h' });
    test.mockImplementation(async () => {
      throw new Error('Authentication failed.');
    });
    await rejection(testConnection(app.caller, { name: 'Bad', uri: 'mongodb://h' }));
    const tested = track.mock.calls.filter(
      ([event]) => event === TelemetryEvents.CONNECTION_TESTED
    );
    expect(tested.map(([, props]) => [props?.['provider'], props?.['success']])).toEqual([
      ['mongodb', true],
      ['mongodb', false]
    ]);
    test.mockRestore();
    track.mockRestore();
  });
});

describe('providerProfiles.disconnect and delete', () => {
  it('disconnect answers NOT_FOUND for a missing profile and tells every window it went offline', async () => {
    const created = await addConnection(app, { name: 'D', uri: 'mongodb://h' });
    const events: unknown[] = [];
    const off = subscribe((event) => events.push(event));

    await app.caller.providerProfiles.disconnect({ connectionId: created.id });
    off();
    const missing = await rejection<TrpcError>(
      app.caller.providerProfiles.disconnect({ connectionId: 'gone' })
    );

    expect(events).toContainEqual({
      type: 'connectionStatus:changed',
      payload: { connectionId: created.id, status: 'offline' }
    });
    expect(missing.code).toBe('NOT_FOUND');
  });

  it('delete takes the favorites choice; a bad move target answers BAD_REQUEST with its text', async () => {
    const created = await addConnection(app, { name: 'Del', uri: 'mongodb://h' });

    const error = await rejection<TrpcError>(
      app.caller.providerProfiles.delete({
        connectionId: created.id,
        favorites: { moveTo: 'nowhere' }
      })
    );
    expect([error.code, error.message]).toEqual([
      'BAD_REQUEST',
      'The connection to move the favorites to does not exist.'
    ]);

    expect(
      await app.caller.providerProfiles.delete({ connectionId: created.id, favorites: 'keep' })
    ).toEqual({ favoritesKept: 0, favoritesMoved: 0 });
    expect((await app.caller.providerProfiles.list()).length).toBe(0);
  });

  it('the delete sends one event, and the three v1 events are gone (the renderer moved)', async () => {
    const created = await addConnection(app, { name: 'Ev', uri: 'mongodb://h' });
    const types: string[] = [];
    const off = subscribe((event) => types.push(event.type));

    await app.caller.providerProfiles.delete({ connectionId: created.id, favorites: 'keep' });
    off();

    const invalidations = types.filter((type) => type.endsWith(':invalidate'));
    expect(invalidations).toEqual(['providerProfiles:invalidate']);
  });

  describe('the sidebar state of a deleted profile', () => {
    const RS = TREE_ID_SEPARATOR;

    /** Two profiles, each with a stored node, a pin and expansion IDs, and one folder. */
    async function arrange() {
      const a = await addConnection(app, { name: 'A', uri: 'mongodb://a' });
      const b = await addConnection(app, { name: 'B', uri: 'mongodb://b' });
      for (const id of [a.id, b.id]) {
        await pinCollection(app, { connectionId: id, dbName: 'shop', collectionName: 'orders' });
      }
      const section = { section: 'connections' } as const;
      const folder = await app.caller.sidebarTree.createFolder({ ...section, name: 'Prod' });
      // A move of a placeholder stores the node, so both profiles have one.
      const placeholders = (await app.caller.sidebarTree.getBySection(section)).filter(
        (n) => n.itemId
      );
      await app.caller.sidebarTree.moveNode({
        id: placeholders[0]!.id,
        parentId: folder.id,
        siblingIds: [placeholders[0]!.id]
      });
      await app.caller.sidebarTree.moveNode({
        id: placeholders[1]!.id,
        parentId: null,
        siblingIds: [folder.id, placeholders[1]!.id]
      });
      const ofA = [
        `connection:${a.id}`,
        `db:${a.id}${RS}shop`,
        `collection:${a.id}${RS}shop${RS}orders`,
        `collection:${a.id}${RS}shop${RS}orders:indexes`,
        `indexes:collection:${a.id}${RS}shop${RS}orders`
      ];
      // Not A's: B's rows, the folder, and an ID that starts with A's ID but names another one.
      const others = [`connection:${b.id}`, `db:${b.id}${RS}shop`, folder.id, `db:${a.id}0${RS}x`];
      // Stored directly: a save through the route drops an ID of a profile that does not exist
      // and the look-alike ID above names one.
      await app.caller.uiState.get();
      app.sqlite
        .query('UPDATE ui_state SET expanded_tree_items = ?')
        .run(JSON.stringify([...ofA, ...others]));
      return { a, b, folder, others };
    }

    const nodes = () =>
      app.sqlite
        .query(
          'SELECT section, item_id AS itemId FROM sidebar_tree_nodes ORDER BY section, item_id'
        )
        .all() as Array<{ section: string; itemId: string | null }>;

    it('the delete removes its node, its pins’ nodes and its expansion IDs, and only those', async () => {
      const { a, b, others } = await arrange();
      const pinOfB = (await app.caller.providerCatalog.listPins()).find(
        (p) => p.connectionId === b.id
      );

      await app.caller.providerProfiles.delete({ connectionId: a.id, favorites: 'keep' });

      expect(nodes()).toEqual([
        { section: 'connections', itemId: null },
        { section: 'connections', itemId: b.id },
        { section: 'pinned', itemId: pinOfB!.id }
      ]);
      expect((await app.caller.uiState.get()).expandedTreeItems).toEqual(others);
    });

    it('a stored value that is not a list of IDs does not block a delete', async () => {
      for (const value of ['{"a":1}', '[1,null,"connection:x"]']) {
        const created = await addConnection(app, {
          name: `S${value.length}`,
          uri: 'mongodb://h'
        });
        app.sqlite.query('UPDATE ui_state SET expanded_tree_items = ?').run(value);

        await app.caller.providerProfiles.delete({ connectionId: created.id, favorites: 'keep' });

        expect((await app.caller.providerProfiles.list()).map((p) => p.id)).not.toContain(
          created.id
        );
      }
    });

    it('a save of the expansion IDs drops those of a deleted profile', async () => {
      const { a, b, folder } = await arrange();
      await app.caller.providerProfiles.delete({ connectionId: a.id, favorites: 'keep' });

      // A window that still shows A writes its whole list back.
      await app.caller.uiState.updateExpandedTreeItems({
        items: [`connection:${a.id}`, `db:${a.id}${RS}shop`, `connection:${b.id}`, folder.id]
      });

      expect((await app.caller.uiState.get()).expandedTreeItems).toEqual([
        `connection:${b.id}`,
        folder.id
      ]);
    });

    it('a delete that fails in its transaction leaves the nodes and the IDs', async () => {
      const { a } = await arrange();
      const before = { nodes: nodes(), ui: (await app.caller.uiState.get()).expandedTreeItems };
      // The second write of the step fails, after the first has run in the same transaction.
      const fail = spyOn(app.mcpModels.uiStateModel, 'forgetProfileIn').mockImplementation(() => {
        throw new Error('disk full');
      });

      await rejection(
        app.caller.providerProfiles.delete({ connectionId: a.id, favorites: 'keep' })
      );
      fail.mockRestore();

      expect(nodes()).toEqual(before.nodes);
      expect((await app.caller.uiState.get()).expandedTreeItems).toEqual(before.ui);
      expect((await app.caller.providerProfiles.list()).map((p) => p.id)).toContain(a.id);
    });
  });
});

describe('the old profile routes are gone', () => {
  it('connectionTree answers no profile write, list or disconnect any more', async () => {
    const tree = app.caller.connectionTree as unknown as Record<
      string,
      (input?: unknown) => Promise<unknown>
    >;
    for (const route of [
      'addConnection',
      'editConnection',
      'deleteConnection',
      'testConnection',
      'reorderConnections',
      'list',
      'disconnect'
    ]) {
      const error = await rejection<TrpcError>(tree[route]!({}));
      expect({ route, code: error.code }).toEqual({ route, code: 'NOT_FOUND' });
    }
  });
});
