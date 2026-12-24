import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { rejection } from '@tests/helpers/rejection';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';
import { MongoClient } from 'mongodb';

const URI = 'mongodb://localhost:27025';
const DB = 'monghoul_monitoring_test';

/**
 * The Cluster Monitor tab. Every procedure here runs an ADMIN command through a client the
 * `MonitoringClientPool` keeps warm per connection — separate from the query pool, so a monitor
 * refreshing on a timer never competes with the user's queries.
 *
 * The interesting part is the reshaping: `serverStatus` is a large, version-dependent document,
 * and the router picks a fixed set of fields out of it with `?.` all the way down. That reads as
 * safe, and it is — but it also means a renamed or missing server field silently becomes
 * `undefined` rather than failing, so the assertions below check that the fields the tab renders
 * are actually POPULATED, not merely present.
 *
 * One shared app for the file: the pool is per-app and per-connection, and `cleanup()` now
 * drains it (`cleanupFns`), so building one app rather than a dozen keeps exactly one pooled
 * client open for the run.
 */
describe('monitoring router', () => {
  let client: MongoClient;
  let app: TestApp;
  let connectionId: string;

  beforeAll(async () => {
    client = new MongoClient(URI, { serverSelectionTimeoutMS: 5000 });
    await client.connect();
    // A database only exists once it holds something.
    await client.db(DB).collection('seed').insertOne({ hello: 'world' });

    app = await createTestApp('monitoring');
    connectionId = seedConnection(app, { name: 'monitor-conn', uri: URI });
  });

  afterAll(async () => {
    await app?.cleanup();
    await client
      .db(DB)
      .dropDatabase()
      .catch(() => {});
    await client.close();
  });

  describe('getServerStatus', () => {
    it('reports the fields the monitor header renders', async () => {
      const status = await app.caller.monitoring.getServerStatus({ connectionId });

      expect(status).toBeDefined();
      expect(typeof status.uptime).toBe('number');
      expect(status.uptime).toBeGreaterThan(0);
      expect(status.version).toMatch(/^\d+\.\d+/);
    });

    it('reports connection counts', async () => {
      const status = await app.caller.monitoring.getServerStatus({ connectionId });

      // This test's own client is one of them, so the count cannot be zero.
      expect(status.connections.current).toBeGreaterThan(0);
      expect(typeof status.connections.available).toBe('number');
    });

    it('reports operation counters', async () => {
      const status = await app.caller.monitoring.getServerStatus({ connectionId });

      expect(status.opcounters).toBeDefined();
      expect(typeof status.opcounters.query).toBe('number');
      expect(typeof status.opcounters.insert).toBe('number');
    });

    it('reports null for replica-set status on a standalone server', async () => {
      // The command is expected to fail on a standalone — the router catches it and returns
      // null rather than surfacing an error the tab would have to special-case.
      const status = await app.caller.monitoring.getServerStatus({ connectionId });
      expect(status.replication).toBeNull();
    });

    it('rejects an unknown connection', async () => {
      await rejection(
        app.caller.monitoring.getServerStatus({ connectionId: 'no-such-connection' })
      );
    });

    it('serves repeated calls from the pooled client', async () => {
      // Two reads in a row must both succeed — the pool hands back the same client, and a
      // closed-after-first-use bug would only show up on the second.
      const first = await app.caller.monitoring.getServerStatus({ connectionId });
      const second = await app.caller.monitoring.getServerStatus({ connectionId });

      expect(first.version).toBe(second.version);
      expect(second.uptime).toBeGreaterThanOrEqual(first.uptime);
    });
  });

  describe('listDatabaseNames', () => {
    it('includes a user database', async () => {
      const result = await app.caller.monitoring.listDatabaseNames({ connectionId });
      expect(result.databases).toContain(DB);
    });

    it('hides the internal databases', async () => {
      const result = await app.caller.monitoring.listDatabaseNames({ connectionId });

      // admin/local/config are filtered out — the profiler picker only offers real databases.
      expect(result.databases).not.toContain('admin');
      expect(result.databases).not.toContain('local');
      expect(result.databases).not.toContain('config');
    });
  });

  describe('getCurrentOps', () => {
    it('returns the active operation list', async () => {
      const result = await app.caller.monitoring.getCurrentOps({ connectionId });
      expect(Array.isArray(result.operations)).toBe(true);
    });

    it('filters out everything below a high duration threshold', async () => {
      // Nothing on an idle test server has been running for an hour.
      const result = await app.caller.monitoring.getCurrentOps({
        connectionId,
        minDurationSecs: 3600
      });
      expect(result.operations).toEqual([]);
    });

    it('rejects a negative duration threshold', async () => {
      await rejection(app.caller.monitoring.getCurrentOps({ connectionId, minDurationSecs: -1 }));
    });
  });

  describe('killOp', () => {
    it('accepts an opid that no longer exists', async () => {
      // killOp on a finished operation is a no-op server-side, not an error — the monitor
      // fires it from a row that may have completed since the last refresh.
      const result = await app.caller.monitoring.killOp({ connectionId, opid: 999_999_999 });
      expect(result.success).toBe(true);
    });

    it("refuses a kill in protected scope, judged by the operation's own namespace", async () => {
      const protectedId = seedConnection(app, {
        name: 'monitor-protected',
        uri: URI,
        writeProtection: { enabled: true, protectedDatabases: [DB] }
      });
      // A read that runs for 3 seconds on the server, so it is in currentOp while the kill runs.
      const slow = client
        .db(DB)
        .collection('seed')
        .find({ $where: 'sleep(3000) || true' })
        .toArray()
        .catch(() => []);
      let opid: unknown;
      for (let i = 0; i < 60 && opid === undefined; i++) {
        const found = await client.db('admin').command({
          currentOp: true,
          ns: `${DB}.seed`,
          'command.filter.$where': { $exists: true }
        });
        opid = (found['inprog'] as Array<{ opid?: unknown }> | undefined)?.[0]?.opid;
        if (opid === undefined) await Bun.sleep(50);
      }
      expect(opid).toBeDefined();
      const op = opid as number;

      const error = await rejection<{ code?: string; message: string }>(
        app.caller.monitoring.killOp({ connectionId: protectedId, opid: op })
      );
      expect(error.code).toBe('FORBIDDEN');
      expect(error.message).toContain(`kill operation on "${DB}.seed"`);
      // The confirmed kill goes through, and the read ends.
      const result = await app.caller.monitoring.killOp({
        connectionId: protectedId,
        opid: op,
        bypassWriteProtection: true
      });
      expect(result.success).toBe(true);
      await slow;
    });
  });

  describe('profiler', () => {
    it('reports the default profiling level', async () => {
      const status = await app.caller.monitoring.getProfilerStatus({ connectionId, dbName: DB });

      expect(status.level).toBe(0);
      expect(typeof status.slowms).toBe('number');
    });

    it('round-trips a profiling level change', async () => {
      try {
        const set = await app.caller.monitoring.setProfilingLevel({
          connectionId,
          dbName: DB,
          level: 2
        });
        expect(set.ok).toBe(true);
        expect(set.was).toBe(0);

        const status = await app.caller.monitoring.getProfilerStatus({ connectionId, dbName: DB });
        expect(status.level).toBe(2);
      } finally {
        // Profiling is per-database server state and this container is shared — always put it
        // back, or every later test pays for the profiler writes.
        await app.caller.monitoring.setProfilingLevel({ connectionId, dbName: DB, level: 0 });
      }
    });

    it('applies a slowms threshold along with the level', async () => {
      try {
        await app.caller.monitoring.setProfilingLevel({
          connectionId,
          dbName: DB,
          level: 1,
          slowms: 250
        });

        const status = await app.caller.monitoring.getProfilerStatus({ connectionId, dbName: DB });
        expect(status.level).toBe(1);
        expect(status.slowms).toBe(250);
      } finally {
        await app.caller.monitoring.setProfilingLevel({
          connectionId,
          dbName: DB,
          level: 0,
          slowms: 100
        });
      }
    });

    it('rejects a profiling level outside 0-2', async () => {
      await rejection(
        app.caller.monitoring.setProfilingLevel({ connectionId, dbName: DB, level: 3 })
      );
    });

    it('returns captured slow queries once profiling is on', async () => {
      try {
        await app.caller.monitoring.setProfilingLevel({
          connectionId,
          dbName: DB,
          level: 2,
          slowms: 0
        });

        // Generate something for the profiler to capture.
        await client.db(DB).collection('seed').find({}).toArray();

        const data = await app.caller.monitoring.getProfilerData({ connectionId, dbName: DB });
        expect(Array.isArray(data.entries)).toBe(true);
        expect(data.entries.length).toBeGreaterThan(0);
      } finally {
        await app.caller.monitoring.setProfilingLevel({ connectionId, dbName: DB, level: 0 });
        await client
          .db(DB)
          .collection('system.profile')
          .drop()
          .catch(() => {});
      }
    });

    it('returns an empty list when the profile collection does not exist', async () => {
      const data = await app.caller.monitoring.getProfilerData({
        connectionId,
        dbName: 'monghoul_never_profiled_db'
      });
      expect(data.entries).toEqual([]);
    });

    it('rejects a limit above the ceiling', async () => {
      await rejection(
        app.caller.monitoring.getProfilerData({ connectionId, dbName: DB, limit: 501 })
      );
    });
  });
});
