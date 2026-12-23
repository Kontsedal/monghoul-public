import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { toMongoProfileInput } from '@shared/providers/mongodb/mongoProfileInput';
import { ConnectionsRepository } from '@sidecar/connections/connectionsRepository';
import { subscribe } from '@sidecar/platform/eventBus';
import { ConnectionService } from '@sidecar/providers/mongodb/catalog/connectionService';
import {
  ProfileNameTakenError,
  ProfileNotFoundError
} from '@sidecar/providers/profile/providerProfilesService';
import { addConnection, editConnection } from '@tests/helpers/app/profileRoutes';
import { rejection } from '@tests/helpers/rejection';
import { readSources, sampleSource } from '@tests/helpers/sourceCode';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';

/**
 * The one owner of profile writes. Each case runs against a real test store, because the race it
 * closes is between awaits on that store.
 */

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`profile-service-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

const rows = () =>
  (app.sqlite.query('SELECT name FROM connections ORDER BY name').all() as { name: string }[]).map(
    (row) => row.name
  );

describe('the profile service', () => {
  it('two concurrent creates of one name leave one row', async () => {
    const service = app.runtime.profileService;

    const results = await Promise.allSettled([
      service.create({ name: 'Shared', uri: 'mongodb://a' }),
      service.create({ name: 'Shared', uri: 'mongodb://b' })
    ]);

    const refused = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(refused.length).toBe(1);
    expect(refused[0]?.reason).toBeInstanceOf(ProfileNameTakenError);
    expect(rows()).toEqual(['Shared']);
  });

  it('a rename to a taken name changes nothing', async () => {
    const service = app.runtime.profileService;
    seedConnection(app, { name: 'Taken', uri: 'mongodb://a' });
    const { profile } = await service.create({ name: 'Mine', uri: 'mongodb://b' });
    const before = app.sqlite.query('SELECT * FROM connections ORDER BY id').all();

    const error = await rejection(service.edit({ ...profile, name: 'Taken' }));

    expect(error).toBeInstanceOf(ProfileNameTakenError);
    expect(app.sqlite.query('SELECT * FROM connections ORDER BY id').all()).toEqual(before);
  });

  it('an edit of a profile that does not exist answers not found', async () => {
    const error = await rejection(
      app.runtime.profileService.edit({ id: 'missing', name: 'X', uri: 'mongodb://x' })
    );
    expect(error).toBeInstanceOf(ProfileNotFoundError);
  });

  it('an edit keeps the cached database tree', async () => {
    const service = app.runtime.profileService;
    const { profile } = await service.create({ name: 'Mine', uri: 'mongodb://a' });
    app.sqlite
      .query(
        "INSERT INTO databases (id, connection_id, name, created_at, updated_at) VALUES ('d1', ?, 'shop', 1, 1)"
      )
      .run(profile.id);

    await service.edit({ ...profile, name: 'Renamed' });

    expect(app.sqlite.query('SELECT name FROM databases').all()).toEqual([{ name: 'shop' }]);
  });

  it('a concurrent rename and create of one name leave one row, and the loser gets the typed error', async () => {
    const service = app.runtime.profileService;
    const { profile } = await service.create({ name: 'Mine', uri: 'mongodb://a' });

    const results = await Promise.allSettled([
      service.edit({ ...profile, name: 'Wanted' }),
      service.create({ name: 'Wanted', uri: 'mongodb://b' })
    ]);

    const refused = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(refused.length).toBe(1);
    expect(refused[0]?.reason).toBeInstanceOf(ProfileNameTakenError);
    expect(rows().filter((name) => name === 'Wanted')).toEqual(['Wanted']);
  });

  it('an edit, a create and a delete wait for the write before them', async () => {
    const service = app.runtime.profileService;
    const { profile } = await service.create({ name: 'Mine', uri: 'mongodb://a' });
    // Hold the next create inside the section, at its first read.
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    // The cap's count is the first read inside the section; the codec answers it.
    const count = spyOn(ConnectionsRepository.prototype, 'count').mockImplementationOnce(
      async () => {
        await gate;
        return 1;
      }
    );
    const order: string[] = [];

    const held = service
      .create({ name: 'Held', uri: 'mongodb://b' })
      .then(() => order.push('create'));
    const others = [
      service.edit({ ...profile, color: '#000000' }).then(() => order.push('edit')),
      service.create({ name: 'Second', uri: 'mongodb://c' }).then(() => order.push('create 2')),
      // A delete of a missing profile is refused inside the section, after the writes before it.
      service
        .delete('no-such-id', 'keep')
        .catch((error: Error) => order.push(`delete ${error.name}`))
    ];
    await Bun.sleep(20);
    expect(order).toEqual([]);

    release();
    await Promise.all([held, ...others]);
    count.mockRestore();

    expect(order).toEqual(['create', 'edit', 'create 2', 'delete ProfileNotFoundError']);
  });

  it('an edit returns the profile as it was before the edit', async () => {
    const service = app.runtime.profileService;
    const { profile } = await service.create({
      name: 'Before',
      uri: 'mongodb://a',
      color: '#111111'
    });

    const { previous } = await service.edit({ ...profile, name: 'After', color: '#222222' });

    expect([previous.name, previous.color]).toEqual(['Before', '#111111']);
  });

  it('a write that fails does not block the next one', async () => {
    const service = app.runtime.profileService;
    seedConnection(app, { name: 'Taken', uri: 'mongodb://a' });

    const [failed, next] = await Promise.allSettled([
      service.create({ name: 'Taken', uri: 'mongodb://b' }),
      service.create({ name: 'Free name', uri: 'mongodb://c' })
    ]);

    expect(failed.status).toBe('rejected');
    expect(next.status).toBe('fulfilled');
    expect(rows()).toEqual(['Free name', 'Taken']);
  });

  it('the tRPC routes and the MCP tools apply the rules through the service, as before', async () => {
    seedConnection(app, { name: 'Taken', uri: 'mongodb://a' });
    // A direct call, not one that waits for the user's approval.
    await app.caller.mcp.updateSettings({
      toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' }
    });
    const mcp = await app.connectMCP();

    const viaTrpc = await rejection<{ code: string; message: string }>(
      addConnection(app, { name: 'Taken', uri: 'mongodb://b' })
    );
    const viaMcp = await mcp.callTool({
      name: 'profile_create',
      arguments: { profile: toMongoProfileInput({ name: 'Taken', uri: 'mongodb://c' }) }
    });

    // Each transport words the service's error as it did before the service existed.
    expect([viaTrpc.code, viaTrpc.message]).toEqual([
      'CONFLICT',
      'Connection with name Taken already exists'
    ]);
    expect((viaMcp as { content: { text: string }[] }).content[0]?.text).toBe(
      'Connection "Taken" already exists'
    );
    expect(rows()).toEqual(['Taken']);

    const events: string[] = [];
    const unsubscribe = subscribe((event) => events.push(event.type));
    await mcp.callTool({
      name: 'profile_create',
      arguments: {
        profile: toMongoProfileInput({
          name: 'Added',
          uri: 'mongodb://d',
          color: '#123456',
          timeout: 7000
        })
      }
    });
    unsubscribe();
    expect(
      app.sqlite.query("SELECT color, timeout FROM connections WHERE name = 'Added'").get()
    ).toEqual({ color: '#123456', timeout: 7000 });
    expect(events).toContain('connectionTree:invalidate');

    const missing = await rejection<{ code: string; message: string }>(
      editConnection(app.caller, { id: 'missing', name: 'X', uri: 'mongodb://x' })
    );
    expect([missing.code, missing.message]).toEqual(['NOT_FOUND', 'Connection missing not found']);
  });
});

describe('the transports hold no profile rule', () => {
  it('the connection service offers reads and the test, and no profile write', () => {
    // So a route or a tool that holds it cannot write a profile past the profile service.
    const methods = Object.getOwnPropertyNames(ConnectionService.prototype)
      .filter((name) => name !== 'constructor')
      .sort();
    expect(methods).toEqual([
      'allIds',
      'getById',
      'getCollections',
      'getDatabases',
      'getIndexes',
      'list',
      'testConnection'
    ]);
  });

  it('only the profile service runs a connection test', () => {
    const runsTest = (file: ReturnType<typeof sampleSource>) =>
      file.calls.some((name) => /(^|\.)connectionService\.testConnection$/.test(name));
    const callers = readSources('src/sidecar')
      .filter(runsTest)
      .map((file) => file.name);
    // The control is the one caller the rule allows.
    expect(callers).toEqual(['src/sidecar/providers/profile/providerProfilesService.ts']);
    expect(
      runsTest(
        sampleSource('src/sidecar/x.ts', 'await deps.connectionService.testConnection(input);')
      )
    ).toBe(true);
  });
});
