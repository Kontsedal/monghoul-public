import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import type { QueryTab } from '@shared/types';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import { OperationsModel } from '@sidecar/operations/operationsModel';
import { SSHTunnelService } from '@sidecar/platform/sshTunnelService';
import {
  CONNECTION_CANCELLED,
  ConnectionPool
} from '@sidecar/providers/mongodb/client/connectionPool';
import type { ProfileResources } from '@sidecar/providers/profile/profileResources';
import {
  hasSessionPassword,
  setSessionPassword
} from '@sidecar/providers/profile/sessionPasswords';
import { STALE_PROFILE_TEXT } from '@sidecar/providers/providerUnavailable';
import { deleteConnection } from '@tests/helpers/app/profileRoutes';
import { TEST_PORTS, waitForMongo } from '@tests/helpers/servers/docker';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';
import { MongoClient } from 'mongodb';

/**
 * A profile's live resources belong to its generation: its ID and configuration revision.
 */

const URI = `mongodb://localhost:${TEST_PORTS.MONGODB_PLAIN}`;
const BLACKHOLE: ConnectionData = {
  id: 'generation-blackhole',
  name: 'Blackhole',
  uri: 'mongodb://192.0.2.1:27017',
  timeout: 30000
};

const outcome = (promise: Promise<unknown>): Promise<string> =>
  promise.then(
    () => 'resolved',
    (error) => (error as Error).message
  );

/** A promise's outcome, and whether it has settled yet. */
function watch(promise: Promise<unknown>) {
  const state = { settled: false, result: '' };
  const done = outcome(promise).then((result) => {
    state.settled = true;
    state.result = result;
    return result;
  });
  return { state, done };
}

describe('the query pool and a generation', () => {
  let pool: ConnectionPool;
  let operations: OperationsModel;

  beforeEach(async () => {
    await waitForMongo(TEST_PORTS.MONGODB_PLAIN);
    operations = new OperationsModel();
    pool = new ConnectionPool(new SSHTunnelService(), operations);
  });
  afterEach(() => pool.closeAll());

  it('a close during a connect publishes nothing, and its waiters are cancelled', async () => {
    const first = outcome(pool.getOrCreate(BLACKHOLE));
    const second = outcome(pool.getOrCreate(BLACKHOLE));
    await Bun.sleep(50);

    await pool.close(BLACKHOLE.id);

    expect(await first).toBe(CONNECTION_CANCELLED);
    expect(await second).toBe(CONNECTION_CANCELLED);
    expect(pool.has(BLACKHOLE.id)).toBe(false);
  });

  it('a close during a connect settles its operation row as cancelled', async () => {
    const attempt = outcome(pool.getOrCreate(BLACKHOLE));
    await Bun.sleep(50);

    await pool.close(BLACKHOLE.id);

    expect(await attempt).toBe(CONNECTION_CANCELLED);
    const row = operations.getAll().find((op) => op.id === `connect:${BLACKHOLE.id}`);
    expect(row?.status).toBe('cancelled');
  });

  it('a caller right after a close starts a new connect, not the cancelled one', async () => {
    const first = outcome(pool.getOrCreate(BLACKHOLE));
    await Bun.sleep(50);

    await pool.close(BLACKHOLE.id);
    const second = watch(pool.getOrCreate(BLACKHOLE));

    expect(await first).toBe(CONNECTION_CANCELLED);
    await Bun.sleep(50);
    expect(second.state.settled).toBe(false);
    await pool.close(BLACKHOLE.id);
    expect(await second.done).toBe(CONNECTION_CANCELLED);
  });

  it('two callers at one revision share one connect', async () => {
    const start = spyOn(pool as unknown as { startAttempt: () => unknown }, 'startAttempt');
    const first = outcome(pool.getOrCreate({ ...BLACKHOLE, configRevision: 2 }));
    const second = outcome(pool.getOrCreate({ ...BLACKHOLE, configRevision: 2 }));
    await Bun.sleep(50);

    expect(start).toHaveBeenCalledTimes(1);
    await pool.close(BLACKHOLE.id);
    expect([await first, await second]).toEqual([CONNECTION_CANCELLED, CONNECTION_CANCELLED]);
    start.mockRestore();
  });

  it('a newer revision that opens the same client joins the connect in flight', async () => {
    const start = spyOn(pool as unknown as { startAttempt: () => unknown }, 'startAttempt');
    const older = outcome(pool.getOrCreate({ ...BLACKHOLE, configRevision: 1 }));
    await Bun.sleep(50);

    const newer = outcome(pool.getOrCreate({ ...BLACKHOLE, configRevision: 2, resultCap: 50 }));
    await Bun.sleep(50);

    expect(start).toHaveBeenCalledTimes(1);
    // The joined connect serves revision 2 now: an edit's close below 2 keeps it.
    await pool.close(BLACKHOLE.id, 2);
    await Bun.sleep(20);
    expect(start).toHaveBeenCalledTimes(1);
    await pool.close(BLACKHOLE.id);
    expect([await older, await newer]).toEqual([CONNECTION_CANCELLED, CONNECTION_CANCELLED]);
    start.mockRestore();
  });

  it('a newer revision that opens the same client keeps it: a run policy edit', async () => {
    const profile = { id: 'generation-p', name: 'P', uri: URI, databases: [], configRevision: 1 };
    const client = await pool.getOrCreate(profile);

    const again = await pool.getOrCreate({ ...profile, configRevision: 2, resultCap: 50 });

    expect(again).toBe(client);
    // It serves revision 2 now: an edit's close below 2 keeps it, below 3 closes it.
    await pool.close(profile.id, 2);
    expect(pool.has(profile.id)).toBe(true);
    await pool.close(profile.id, 3);
    expect(pool.has(profile.id)).toBe(false);
  });

  it('a newer and an older caller in one tick: the older one, of another configuration, is refused', async () => {
    // The older caller must not get the newer client: it read a configuration an edit ended, and it
    // must not run on the new one.
    const profile = { id: 'generation-t', name: 'T', uri: URI, databases: [], configRevision: 1 };
    await pool.getOrCreate(profile);
    const newerProfile = { ...profile, configRevision: 2, timeout: 9000 };

    const newer = pool.getOrCreate(newerProfile);
    const older = outcome(pool.getOrCreate(profile));

    expect(await older).toBe(STALE_PROFILE_TEXT);
    const client = await newer;
    await Bun.sleep(50);
    expect(await pool.getOrCreate(newerProfile)).toBe(client);
  });

  it('a caller that pinged across an edit is refused, not served the old client', async () => {
    const profile = { id: 'generation-p', name: 'P', uri: URI, databases: [], configRevision: 1 };
    await pool.getOrCreate(profile);

    // The second call is inside its liveness ping when the edit lands.
    const pinged = outcome(pool.getOrCreate(profile));
    pool.raiseFloor(profile.id, 2);

    expect(await pinged).toBe(STALE_PROFILE_TEXT);
  });

  it('a caller that joined a connect across an edit is refused', async () => {
    const profile = { id: 'generation-j', name: 'J', uri: URI, databases: [], configRevision: 1 };
    const started = outcome(pool.getOrCreate(profile));
    const joined = outcome(pool.getOrCreate(profile));
    pool.raiseFloor(profile.id, 2);

    expect(await started).toBe(STALE_PROFILE_TEXT);
    expect(await joined).toBe(STALE_PROFILE_TEXT);
  });

  it("an edit's cancel of a connect says why", async () => {
    const attempt = outcome(pool.getOrCreate({ ...BLACKHOLE, configRevision: 1 }));
    await Bun.sleep(50);

    await pool.close(BLACKHOLE.id, 2);

    expect(await attempt).toBe(CONNECTION_CANCELLED);
    const row = operations.getAll().find((op) => op.id === `connect:${BLACKHOLE.id}`);
    expect(row?.progressDescription).toBe('Cancelled because the connection settings changed');
  });

  it('a late close for an older edit never lowers the floor', async () => {
    const profile = { id: 'generation-f', name: 'F', uri: URI, databases: [], configRevision: 2 };
    pool.raiseFloor(profile.id, 3);
    await pool.close(profile.id, 2);

    expect(await outcome(pool.getOrCreate(profile))).toBe(STALE_PROFILE_TEXT);
  });

  it('an older caller with the same configuration is still served: a run policy edit', async () => {
    const profile = { id: 'generation-r', name: 'R', uri: URI, databases: [], configRevision: 2 };
    const client = await pool.getOrCreate(profile);

    expect(await pool.getOrCreate({ ...profile, configRevision: 1 })).toBe(client);
  });

  it('a run captured before an edit does not connect with the new configuration', async () => {
    const profile = { id: 'generation-c', name: 'C', uri: URI, databases: [], configRevision: 1 };
    // The edit of the client at revision 2 ends revision 1, with nothing pooled.
    await pool.close(profile.id, 2);

    expect(await outcome(pool.getOrCreate(profile))).toBe(STALE_PROFILE_TEXT);
    expect(pool.has(profile.id)).toBe(false);
    const fresh = await pool.getOrCreate({ ...profile, configRevision: 2, timeout: 9000 });
    expect(pool.has(profile.id)).toBe(true);
    expect(fresh).toBeDefined();
  });

  it('a caller with a newer revision replaces the client of an older one', async () => {
    const profile = { id: 'generation-a', name: 'A', uri: URI, databases: [], configRevision: 1 };
    const older = await pool.getOrCreate(profile);

    const newer = await pool.getOrCreate({ ...profile, configRevision: 2, timeout: 9000 });

    expect(newer).not.toBe(older);
    // The same revision reuses the client, also after the old client's close event: that event
    // removes only its own entry.
    await Bun.sleep(50);
    expect(await pool.getOrCreate({ ...profile, configRevision: 2, timeout: 9000 })).toBe(newer);
    // An older caller of the old configuration neither replaces the newer client nor gets it.
    expect(await outcome(pool.getOrCreate({ ...profile, configRevision: 1 }))).toBe(
      STALE_PROFILE_TEXT
    );
    expect(await pool.getOrCreate({ ...profile, configRevision: 2, timeout: 9000 })).toBe(newer);
  });

  it('a caller with a newer revision does not join a connect in flight for an older one', async () => {
    const attempt = outcome(pool.getOrCreate({ ...BLACKHOLE, configRevision: 1 }));
    await Bun.sleep(50);

    const newer = watch(pool.getOrCreate({ ...BLACKHOLE, configRevision: 2, timeout: 20000 }));
    await Bun.sleep(50);

    expect(await attempt).toBe(CONNECTION_CANCELLED);
    // The newer caller has its own connect, still running.
    expect(newer.state.settled).toBe(false);
    await pool.close(BLACKHOLE.id);
    expect(await newer.done).toBe(CONNECTION_CANCELLED);
  });

  it('closeAll also aborts a connect in flight', async () => {
    const attempt = outcome(pool.getOrCreate(BLACKHOLE));
    await Bun.sleep(50);

    await pool.closeAll();

    expect(await attempt).toBe(CONNECTION_CANCELLED);
  });
});

describe('the profile service ends a generation', () => {
  let app: TestApp;

  beforeEach(async () => {
    await waitForMongo(TEST_PORTS.MONGODB_PLAIN);
    app = await createTestApp(`profile-generation-${Math.random().toString(36).slice(2, 8)}`);
  });
  afterEach(() => app.cleanup());

  async function connected(): Promise<ConnectionData> {
    const { profile } = await app.runtime.profileService.create({ name: 'Gen', uri: URI });
    await app.caller.connectionTree.connect({ connectionId: profile.id });
    expect(app.runtime.connectionPool.has(profile.id)).toBe(true);
    const read = await app.runtime.connectionService.getById(profile.id);
    if (!read) throw new Error('the profile did not read back');
    return read;
  }

  it('an edit that raises the revision closes the client, and the next connect opens a new one', async () => {
    const profile = await connected();
    const before = await app.runtime.connectionPool.getOrCreate(profile);

    await app.runtime.profileService.edit({ ...profile, timeout: 9000 });

    expect(app.runtime.connectionPool.has(profile.id)).toBe(false);
    await app.caller.connectionTree.connect({ connectionId: profile.id });
    const after = await app.runtime.connectionPool.getOrCreate(
      (await app.runtime.connectionService.getById(profile.id)) as ConnectionData
    );
    expect(after).not.toBe(before);
  });

  it('an edit that keeps the revision keeps the client', async () => {
    const profile = await connected();

    await app.runtime.profileService.edit({ ...profile, name: 'Renamed' });

    expect(app.runtime.connectionPool.has(profile.id)).toBe(true);
  });

  it('a disconnect closes the client and forgets the session password', async () => {
    const profile = await connected();
    setSessionPassword(profile.id, 'typed');

    await app.caller.providerProfiles.disconnect({ connectionId: profile.id });

    expect(app.runtime.connectionPool.has(profile.id)).toBe(false);
    expect(hasSessionPassword(profile.id)).toBe(false);
  });

  it('a delete closes the client and forgets the session password', async () => {
    const profile = await connected();
    setSessionPassword(profile.id, 'typed');

    await deleteConnection(app.caller, { id: profile.id });

    expect(app.runtime.connectionPool.has(profile.id)).toBe(false);
    expect(hasSessionPassword(profile.id)).toBe(false);
  });

  it('an edit of the endpoint forgets the session password; an edit of the timeout keeps it', async () => {
    const profile = await connected();
    setSessionPassword(profile.id, 'typed');

    await app.runtime.profileService.edit({ ...profile, timeout: 9000 });
    expect(hasSessionPassword(profile.id)).toBe(true);

    const read = (await app.runtime.connectionService.getById(profile.id)) as ConnectionData;
    await app.runtime.profileService.edit({ ...read, uri: `${URI}/?appName=moved` });
    expect(hasSessionPassword(profile.id)).toBe(false);
  });

  it('an edit closes the monitoring client too', async () => {
    const profile = await connected();
    const monitor = await app.runtime.monitoringClientPool.getClient(profile.id, profile);
    const closeClient = spyOn(app.runtime.clientFactory, 'closeClient');

    await app.runtime.profileService.edit({ ...profile, timeout: 9000 });

    // The edit closed it, before any poll asked again.
    expect(closeClient.mock.calls.map(([client]) => client)).toContain(monitor);
    closeClient.mockRestore();
    const read = (await app.runtime.connectionService.getById(profile.id)) as ConnectionData;
    const next = await app.runtime.monitoringClientPool.getClient(profile.id, read);
    expect(next).not.toBe(monitor);
  });

  it('a disconnect closes the monitoring client too', async () => {
    const profile = await connected();
    const monitor = await app.runtime.monitoringClientPool.getClient(profile.id, profile);

    await app.caller.providerProfiles.disconnect({ connectionId: profile.id });

    const next = await app.runtime.monitoringClientPool.getClient(profile.id, profile);
    expect(next).not.toBe(monitor);
  });

  it('the read path carries the revision, so the pools see an edit', async () => {
    const profile = await connected();
    expect(profile.configRevision).toBe(1);

    await app.runtime.profileService.edit({ ...profile, timeout: 9000 });

    const read = (await app.runtime.connectionService.getById(profile.id)) as ConnectionData;
    const stored = app.sqlite
      .query('SELECT config_revision AS revision FROM connections WHERE id = ?')
      .get(profile.id) as { revision: number };
    expect(read.configRevision).toBe(2);
    expect(stored.revision).toBe(2);
  });

  it('a run policy edit raises the revision and keeps both clients, so a running query goes on', async () => {
    const profile = await connected();
    const client = await app.runtime.connectionPool.getOrCreate(profile);
    const monitor = await app.runtime.monitoringClientPool.getClient(profile.id, profile);

    const { write } = await app.runtime.profileService.edit({
      ...profile,
      resultCap: 50,
      writeProtection: { enabled: true }
    });

    expect(write.bumped).toBe(true);
    const read = (await app.runtime.connectionService.getById(profile.id)) as ConnectionData;
    expect(read.configRevision).toBe(2);
    expect(await app.runtime.connectionPool.getOrCreate(read)).toBe(client);
    expect(await app.runtime.monitoringClientPool.getClient(profile.id, read)).toBe(monitor);
  });

  it('an edit refuses an old caller at once, before its disposal closes the old client', async () => {
    const profile = await connected();
    const service = app.runtime.profileService;
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow: ProfileResources = { dispose: () => gate };
    (service as unknown as { resources: ProfileResources }).resources = slow;

    const edit = service.edit({ ...profile, timeout: 9000 });
    await Bun.sleep(20);
    // The old client is still pooled: only the edit's floor keeps the old caller off it.
    expect(app.runtime.connectionPool.has(profile.id)).toBe(true);
    expect(await outcome(app.runtime.connectionPool.getOrCreate(profile))).toBe(STALE_PROFILE_TEXT);
    release();
    await edit;
  });

  it('the disposal runs after the critical section: a write waits for no client close', async () => {
    const service = app.runtime.profileService;
    const { profile } = await service.create({ name: 'Slow close', uri: URI });
    const { profile: other } = await service.create({ name: 'Other', uri: URI });
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const disposing: string[] = [];
    const slow: ProfileResources = {
      dispose: async (_id, reason) => {
        disposing.push(reason);
        await gate;
      }
    };
    (service as unknown as { resources: ProfileResources }).resources = slow;

    const read = (await app.runtime.connectionService.getById(profile.id)) as ConnectionData;
    const edit = service.edit({ ...read, timeout: 9000 });
    const remove = service.delete(other.id, 'keep');
    await Bun.sleep(20);
    expect(disposing).toEqual(['edit', 'delete']);

    // Both closes still wait, and a third write goes through.
    await service.create({ name: 'Third write', uri: URI });
    release();
    await Promise.all([edit, remove]);
  });
});

describe('a profile change stops the work that ran on the old client', () => {
  let app: TestApp;

  beforeEach(async () => {
    await waitForMongo(TEST_PORTS.MONGODB_PLAIN);
    app = await createTestApp(`profile-stop-${Math.random().toString(36).slice(2, 8)}`);
  });
  afterEach(() => app.cleanup());

  /** A query tab on a new profile, running a query that waits `ms` before it answers. */
  async function slowRun(ms = 1500, existing?: ConnectionData) {
    const profile =
      existing ?? (await app.runtime.profileService.create({ name: 'Stop', uri: URI })).profile;
    const tab = await app.caller.tab.addQuery({
      connectionId: profile.id,
      dbName: 'monghoul_profile_stop',
      // Driver calls all the way, so a closed client would fail it with its own error: the
      // cancel has to land first.
      code: `const end = Date.now() + ${ms}; while (Date.now() < end) { await db.collection('probe').findOne({}); } return 'answered'`,
      title: 'slow',
      panelId: app.defaultPanelId
    } as never);
    const operationId = `op-${Math.random().toString(36).slice(2, 8)}`;
    const run = app.caller.tab.execute({ id: tab.id, operationId }).catch(() => undefined);
    for (let i = 0; i < 300; i++) {
      if (app.operationsModel.getAll().some((op) => op.id === operationId)) break;
      await Bun.sleep(10);
    }
    const read = await app.runtime.connectionService.getById(profile.id);
    if (!read) throw new Error('the profile did not read back');
    const row = () => app.operationsModel.getAll().find((op) => op.id === operationId);
    const result = async () => {
      await run;
      return ((await app.caller.tab.get({ id: tab.id })) as QueryTab).result;
    };
    return { profile: read, tab, row, result };
  }

  it('a disconnect cancels a running query, and the next run connects fresh', async () => {
    const run = await slowRun();
    expect(run.row()?.status).toBe('running');

    await app.caller.providerProfiles.disconnect({ connectionId: run.profile.id });

    expect(run.row()?.status).toBe('cancelled');
    expect(run.row()?.progressDescription).toBe('Cancelled by user');
    expect((await run.result())?.value).toBeUndefined();
    expect(app.runtime.connectionPool.has(run.profile.id)).toBe(false);

    await app.caller.tab.setCode({ id: run.tab.id, code: "return 'again'" });
    await app.caller.tab.execute({ id: run.tab.id, operationId: 'op-after-disconnect' });
    expect(((await app.caller.tab.get({ id: run.tab.id })) as QueryTab).result?.value).toBe(
      'again'
    );
    expect(app.runtime.connectionPool.has(run.profile.id)).toBe(true);
  });

  it('a disconnect stops the work before it closes the client', async () => {
    const run = await slowRun();
    const service = app.runtime.profileService;
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow: ProfileResources = { dispose: () => gate };
    (service as unknown as { resources: ProfileResources }).resources = slow;

    const disconnecting = service.disconnect(run.profile.id);

    // The client is not closed yet, and the run is already cancelled.
    expect(run.row()?.status).toBe('cancelled');
    expect(run.row()?.progressDescription).toBe('Cancelled by user');
    release();
    await disconnecting;
  });

  it('an edit of the client cancels running work, with its own reason', async () => {
    const run = await slowRun();

    await app.runtime.profileService.edit({ ...run.profile, timeout: 9000 });

    expect(run.row()?.status).toBe('cancelled');
    expect(run.row()?.progressDescription).toBe(
      'Cancelled because the connection settings changed'
    );
    expect((await run.result())?.value).toBeUndefined();
  });

  it('a run that read the profile before an edit shows the stale text in its tab', async () => {
    const { profile } = await app.runtime.profileService.create({ name: 'Stale', uri: URI });
    const tab = await app.caller.tab.addQuery({
      connectionId: profile.id,
      dbName: 'monghoul_profile_stop',
      code: "return 'ran'",
      title: 'stale',
      panelId: app.defaultPanelId
    } as never);
    // The edit's floor, as if it landed after the run read revision 1.
    app.runtime.connectionPool.raiseFloor(profile.id, 2);

    await app.caller.tab.execute({ id: tab.id, operationId: 'op-stale' }).catch(() => undefined);

    const result = ((await app.caller.tab.get({ id: tab.id })) as QueryTab).result;
    expect(result?.error).toBe(STALE_PROFILE_TEXT);
    expect(result?.value).toBeUndefined();
  });

  it('a schema analysis queued before an edit opens no client of the old configuration', async () => {
    const { profile } = await app.runtime.profileService.create({ name: 'Schema', uri: URI });
    const stale = await app.runtime.connectionService.getById(profile.id);
    if (!stale) throw new Error('the profile did not read back');
    const request = { sampleSize: 10, origin: 'editor' as const, background: true };

    // Nothing pooled: the one-shot path.
    app.runtime.connectionPool.raiseFloor(profile.id, 2);
    expect(
      await outcome(app.runtime.schemaService.analyzeSchema(stale, 'db', 'coll', request))
    ).toBe(STALE_PROFILE_TEXT);

    // Pooled at the new configuration: the pooled path does not fall back to the old one.
    await app.runtime.connectionPool.getOrCreate({ ...stale, configRevision: 2, timeout: 9000 });
    expect(
      await outcome(app.runtime.schemaService.analyzeSchema(stale, 'db', 'coll2', { ...request }))
    ).toBe(STALE_PROFILE_TEXT);
  });

  it('a result cap edit cancels nothing: the running query answers', async () => {
    const run = await slowRun(300);

    await app.runtime.profileService.edit({ ...run.profile, resultCap: 50 });

    expect(run.row()?.status).toBe('running');
    expect((await run.result())?.value).toBe('answered');
  });

  it('turning write protection on stops the running query', async () => {
    const run = await slowRun();

    await app.runtime.profileService.edit({ ...run.profile, writeProtection: { enabled: true } });

    expect(run.row()?.status).toBe('cancelled');
    expect(run.row()?.progressDescription).toBe('Cancelled because write protection changed');
    expect((await run.result())?.value).toBeUndefined();
  });

  it('a protection edit that protects less stops nothing', async () => {
    const { profile } = await app.runtime.profileService.create({
      name: 'Narrowing',
      uri: URI,
      writeProtection: { enabled: true }
    } as never);
    const read = await app.runtime.connectionService.getById(profile.id);
    if (!read) throw new Error('the profile did not read back');
    const run = await slowRun(300, read);

    await app.runtime.profileService.edit({
      ...run.profile,
      writeProtection: { enabled: true, protectedDatabases: ['shop'] }
    });

    expect(run.row()?.status).toBe('running');
    expect((await run.result())?.value).toBe('answered');
  });

  it('a stricter protection stops an explain, a preview and a generated write too', async () => {
    const { profile } = await app.runtime.profileService.create({ name: 'Kinds', uri: URI });
    const read = await app.runtime.connectionService.getById(profile.id);
    if (!read) throw new Error('the profile did not read back');
    for (const kind of ['explain', 'preview', 'generatedWrite'] as const) {
      app.operationsModel.register(`${kind}-run`, () => {}, {
        kind,
        title: kind,
        connectionId: profile.id
      });
    }

    await app.runtime.profileService.edit({ ...read, writeProtection: { enabled: true } });

    for (const kind of ['explain', 'preview', 'generatedWrite']) {
      expect(app.operationsModel.getAll().find((op) => op.id === `${kind}-run`)?.status).toBe(
        'cancelled'
      );
    }
  });

  it('a run that read the profile before a stricter protection writes nothing', async () => {
    const { profile } = await app.runtime.profileService.create({ name: 'Late', uri: URI });
    const tab = await app.caller.tab.addQuery({
      connectionId: profile.id,
      dbName: 'monghoul_profile_stop',
      code: "db.collection('late_write').insertOne({ n: 1 })",
      title: 'late',
      panelId: app.defaultPanelId
    } as never);
    const mongo = new MongoClient(URI);
    await mongo.connect();
    try {
      await mongo.db('monghoul_profile_stop').collection('late_write').deleteMany({});
      // The edit lands after the run read the profile and before it registers.
      const read = await app.runtime.connectionService.getById(profile.id);
      if (!read) throw new Error('the profile did not read back');
      const model = app.mcpModels.workspaceModel;
      const original = model.setTabExecuting.bind(model);
      const spy = spyOn(model, 'setTabExecuting').mockImplementation(async (...args) => {
        spy.mockRestore();
        await app.runtime.profileService.edit({ ...read, writeProtection: { enabled: true } });
        return original(...args);
      });

      await app.caller.tab.execute({ id: tab.id, operationId: 'op-late' }).catch(() => undefined);

      expect(app.operationsModel.getAll().find((op) => op.id === 'op-late')?.status).toBe(
        'cancelled'
      );
      expect(
        await mongo.db('monghoul_profile_stop').collection('late_write').countDocuments()
      ).toBe(0);
    } finally {
      await mongo.close();
    }
  });

  it('a run after a stricter protection is guarded by the new setting', async () => {
    const { profile } = await app.runtime.profileService.create({ name: 'After', uri: URI });
    const read = await app.runtime.connectionService.getById(profile.id);
    if (!read) throw new Error('the profile did not read back');
    await app.runtime.profileService.edit({ ...read, writeProtection: { enabled: true } });
    const tab = await app.caller.tab.addQuery({
      connectionId: profile.id,
      dbName: 'monghoul_profile_stop',
      code: "db.collection('after_write').insertOne({ n: 1 })",
      title: 'after',
      panelId: app.defaultPanelId
    } as never);

    await app.caller.tab.execute({ id: tab.id, operationId: 'op-after' }).catch(() => undefined);

    const result = ((await app.caller.tab.get({ id: tab.id })) as QueryTab).result;
    expect(result?.error).toContain('Write protection blocked');
  });

  it('an edit of the client and the protection at once stops all work as a client edit', async () => {
    const run = await slowRun();
    app.operationsModel.register('export-both', () => {}, {
      kind: 'export',
      title: 'Export',
      connectionId: run.profile.id
    });

    await app.runtime.profileService.edit({
      ...run.profile,
      timeout: 9000,
      writeProtection: { enabled: true }
    });

    expect(run.row()?.progressDescription).toBe(
      'Cancelled because the connection settings changed'
    );
    expect(app.operationsModel.getAll().find((op) => op.id === 'export-both')?.status).toBe(
      'cancelled'
    );
  });

  it('a stricter protection stops the queries only, not an export', async () => {
    const run = await slowRun();
    app.operationsModel.register('export-of-profile', () => {}, {
      kind: 'export',
      title: 'Export',
      connectionId: run.profile.id
    });

    await app.runtime.profileService.edit({ ...run.profile, writeProtection: { enabled: true } });

    expect(run.row()?.status).toBe('cancelled');
    const exportRow = app.operationsModel.getAll().find((op) => op.id === 'export-of-profile');
    expect(exportRow?.status).toBe('running');
    app.operationsModel.stop('export-of-profile');
  });
});
