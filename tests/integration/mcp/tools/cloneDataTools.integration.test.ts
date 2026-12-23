import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { resolve } from 'node:path';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { AtomicEvent } from '@shared/events';
import { subscribe } from '@sidecar/platform/eventBus';
import { setBundlePath } from '@sidecar/platform/workerPaths';
import { activityRows, targetOf } from '@tests/helpers/app/activityRows';
import { activityOf } from '@tests/helpers/app/logRows';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';
import { MongoClient } from 'mongodb';

const URI = 'mongodb://localhost:27025';
const DB = 'monghoul_mcp_clone_test';

/**
 * `mongodb_collection_copy` and `mongodb_database_copy` — the two MCP tools that MOVE DATA. Both hand back a
 * task id and finish in the background, so what matters is not the text they return but what
 * the target server holds afterwards, what the operations registry says while it runs, and what
 * the operation log records once it stops. All three are only visible against a real server.
 */
describe('MCP clone tools', () => {
  let app: TestApp;
  let mcp: Client;
  let client: MongoClient;
  let connectionId: string;

  beforeAll(async () => {
    // `mongodb_collection_copy` runs in a worker thread and routes through `workerEntry.ts`. The app
    // sets this at boot; under the test runner `Bun.main` is the runner itself, so point it at
    // the sidecar entry by hand — same as `dataTransfer.integration.test.ts`.
    setBundlePath(resolve(process.cwd(), 'src/sidecar/index.ts'));
    client = new MongoClient(URI, { serverSelectionTimeoutMS: 5000 });
    await client.connect();
    await dropTestDatabases();
    app = await createTestApp('mcp-clone-tools');
    // Destructive tools are gated by default (2026-08-24), so an ungated harness is a deliberate
    // choice: this file drives the TOOLS, and a hold window here is a 55s wait for a human who is
    // not there. `approvalFlow.integration.test.ts` owns the gate itself.
    await app.caller.mcp.updateSettings({
      toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' }
    });
    mcp = await app.connectMCP();
    connectionId = seedConnection(app, { name: 'clone-conn', uri: URI });
  });

  afterAll(async () => {
    await app?.cleanup();
    await dropTestDatabases();
    await client.close();
  });

  async function dropTestDatabases(): Promise<void> {
    const { databases } = await client.db('admin').admin().listDatabases();
    for (const { name } of databases) {
      if (!name.startsWith(DB)) continue;
      await client
        .db(name)
        .dropDatabase()
        .catch(() => {});
    }
  }

  let counter = 0;
  const freshDb = () => {
    counter += 1;
    return `${DB}_${counter}`;
  };

  async function call(name: string, args: Record<string, unknown> = {}) {
    const result = (await mcp.callTool({ name, arguments: args })) as {
      content: Array<{ text?: string }>;
      isError?: boolean;
    };
    const text = result.content[0]?.text ?? '';
    const parsed = text.startsWith('{') ? JSON.parse(text) : undefined;
    return { text, isError: result.isError === true, json: parsed };
  }

  async function json<T = any>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    const { text, isError } = await call(name, args);
    if (isError) throw new Error(`Tool ${name} refused: ${text}`);
    return JSON.parse(text);
  }

  /**
   * Wait for a background task to leave `running`.
   *
   * These tools return a task id the moment the work is queued, so every assertion about what
   * was copied has to wait for the registry to settle the row. `operation_list` answers
   * `not_found` once the row's linger window closes, which counts as settled too.
   */
  async function settle(taskId: string, timeoutMs = 20000): Promise<Record<string, unknown>> {
    const deadline = Date.now() + timeoutMs;
    let last: Record<string, unknown> = {};
    while (Date.now() < deadline) {
      last = await json('operation_list', { operationId: taskId });
      if (last['status'] !== 'running') return last;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`Task ${taskId} never settled: ${JSON.stringify(last)}`);
  }

  /**
   * Wait for the operation log to carry a row for `dbName`.
   *
   * `settle()` is not enough on the cancel path: cancelling flips the registry row immediately,
   * while the clone's own loop is still unwinding and only writes its log entry once it stops.
   */
  async function waitForLog(dbName: string, timeoutMs = 20000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const logs = await activityRows(app.caller.operationLogs);
      const entry = logs.find((l) => targetOf(l).database === dbName && l.action === 'copy');
      if (entry) return entry;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`No copy log for ${dbName} within ${timeoutMs}ms`);
  }

  // mongodb_collection_copy

  describe('mongodb_collection_copy', () => {
    it('refuses a source connection it does not know', async () => {
      const { text, isError } = await call('mongodb_collection_copy', {
        sourceConnectionId: 'nope',
        sourceDbName: 'a',
        sourceCollectionName: 'a',
        targetConnectionId: connectionId,
        targetDbName: 'b',
        targetCollectionName: 'b'
      });

      expect(isError).toBe(true);
      expect(JSON.parse(text)).toMatchObject({
        code: 'PROFILE_NOT_FOUND',
        message: 'Source connection not found'
      });
    });

    it('refuses a target connection it does not know', async () => {
      const { text, isError } = await call('mongodb_collection_copy', {
        sourceConnectionId: connectionId,
        sourceDbName: 'a',
        sourceCollectionName: 'a',
        targetConnectionId: 'nope',
        targetDbName: 'b',
        targetCollectionName: 'b'
      });

      expect(isError).toBe(true);
      expect(JSON.parse(text)).toMatchObject({
        code: 'PROFILE_NOT_FOUND',
        message: 'Target connection not found'
      });
    });

    it('copies every document into the target collection', async () => {
      const dbName = freshDb();
      await client
        .db(dbName)
        .collection('source')
        .insertMany(Array.from({ length: 25 }, (_, i) => ({ n: i })) as never[]);

      const { operationId: taskId } = await json('mongodb_collection_copy', {
        sourceConnectionId: connectionId,
        sourceDbName: dbName,
        sourceCollectionName: 'source',
        targetConnectionId: connectionId,
        targetDbName: dbName,
        targetCollectionName: 'target'
      });
      const settled = await settle(taskId);

      expect(settled['status']).not.toBe('failed');
      expect(await client.db(dbName).collection('target').countDocuments()).toBe(25);
    });

    /**
     * The success toast is the only thing a user sees when an assistant copies a collection, so
     * it has to say who did it. Every other `toast:show` in the app answers something the user
     * themselves started; these three (here and the two in `mongodb_database_copy`) do not, and they
     * moved data.
     */
    it('marks its success toast as the AI’s', async () => {
      const dbName = freshDb();
      await client
        .db(dbName)
        .collection('source')
        .insertOne({ n: 1 } as never);

      const seen: AtomicEvent[] = [];
      const stop = subscribe((event) => seen.push(event as AtomicEvent));
      try {
        const { operationId: taskId } = await json('mongodb_collection_copy', {
          sourceConnectionId: connectionId,
          sourceDbName: dbName,
          sourceCollectionName: 'source',
          targetConnectionId: connectionId,
          targetDbName: dbName,
          targetCollectionName: 'target'
        });
        await settle(taskId);
      } finally {
        stop();
      }

      const toast = seen
        .filter(
          (event): event is Extract<AtomicEvent, { type: 'toast:show' }> =>
            event.type === 'toast:show'
        )
        // The toast built from the result: v1's worker progress 100 completed the row
        // first, so the generic "Copied source to target" won.
        .find((event) => event.payload.message.startsWith('Copied 1 documents to target'));
      expect(toast?.payload).toMatchObject({ level: 'success', source: 'mcp' });
    });

    it('honours a filter and a limit', async () => {
      const dbName = freshDb();
      await client
        .db(dbName)
        .collection('source')
        .insertMany(Array.from({ length: 30 }, (_, i) => ({ n: i, keep: i % 2 === 0 })) as never[]);

      const filtered = await json('mongodb_collection_copy', {
        sourceConnectionId: connectionId,
        sourceDbName: dbName,
        sourceCollectionName: 'source',
        targetConnectionId: connectionId,
        targetDbName: dbName,
        targetCollectionName: 'filtered',
        filter: '{"keep":true}'
      });
      await settle(filtered.operationId);

      const limited = await json('mongodb_collection_copy', {
        sourceConnectionId: connectionId,
        sourceDbName: dbName,
        sourceCollectionName: 'source',
        targetConnectionId: connectionId,
        targetDbName: dbName,
        targetCollectionName: 'limited',
        limit: 4
      });
      await settle(limited.operationId);

      expect(await client.db(dbName).collection('filtered').countDocuments()).toBe(15);
      expect(await client.db(dbName).collection('limited').countDocuments()).toBe(4);
    });

    it('registers a cancellable copy task the assistant can watch', async () => {
      const dbName = freshDb();
      await client
        .db(dbName)
        .collection('source')
        .insertMany(Array.from({ length: 10 }, (_, i) => ({ n: i })) as never[]);

      const { operationId: taskId, message } = await json('mongodb_collection_copy', {
        sourceConnectionId: connectionId,
        sourceDbName: dbName,
        sourceCollectionName: 'source',
        targetConnectionId: connectionId,
        targetDbName: dbName,
        targetCollectionName: 'watched'
      });

      expect(message).toContain(taskId);
      const running = await json('operation_list');
      const row = running.find((t: { id: string }) => t.id === taskId);
      expect(row?.kind).toBe('copy');
      expect(row?.cancellable).toBe(true);
      await settle(taskId);
    });

    it('writes an operation log entry once the copy finishes', async () => {
      const dbName = freshDb();
      await client
        .db(dbName)
        .collection('source')
        .insertMany(Array.from({ length: 12 }, (_, i) => ({ n: i })) as never[]);

      const { operationId: taskId } = await json('mongodb_collection_copy', {
        sourceConnectionId: connectionId,
        sourceDbName: dbName,
        sourceCollectionName: 'source',
        targetConnectionId: connectionId,
        targetDbName: dbName,
        targetCollectionName: 'logged'
      });
      await settle(taskId);

      const logs = await activityRows(app.caller.operationLogs);
      const entry = logs.find((l) => targetOf(l).database === dbName && l.action === 'copy');
      expect(entry?.state).toBe('success');
      expect(entry?.counts?.affected).toBe('12');
    });
  });

  // mongodb_database_copy

  describe('mongodb_database_copy', () => {
    it('refuses connections it does not know, source first', async () => {
      expect(
        (
          await call('mongodb_database_copy', {
            sourceConnectionId: 'nope',
            sourceDbName: 'a',
            targetConnectionId: connectionId,
            targetDbName: 'b'
          })
        ).json
      ).toMatchObject({ code: 'PROFILE_NOT_FOUND', message: 'Source connection not found' });

      expect(
        (
          await call('mongodb_database_copy', {
            sourceConnectionId: connectionId,
            sourceDbName: 'a',
            targetConnectionId: 'nope',
            targetDbName: 'b'
          })
        ).json
      ).toMatchObject({ code: 'PROFILE_NOT_FOUND', message: 'Target connection not found' });
    });

    it('copies every collection and rebuilds their indexes', async () => {
      const source = freshDb();
      const target = `${source}_clone`;
      await client
        .db(source)
        .collection('orders')
        .insertMany([{ n: 1 }, { n: 2 }] as never[]);
      await client.db(source).collection('orders').createIndex({ n: 1 }, { name: 'n_idx' });
      await client
        .db(source)
        .collection('orders')
        .createIndex({ n: -1 }, { name: 'uniq_idx', unique: true, sparse: true });
      await client
        .db(source)
        .collection('people')
        .insertOne({ name: 'a' } as never);

      const { operationId: taskId } = await json('mongodb_database_copy', {
        sourceConnectionId: connectionId,
        sourceDbName: source,
        targetConnectionId: connectionId,
        targetDbName: target
      });
      await settle(taskId);

      const names = (await client.db(target).listCollections().toArray()).map((c) => c.name).sort();
      expect(names).toEqual(['orders', 'people']);
      expect(await client.db(target).collection('orders').countDocuments()).toBe(2);
      const indexes = await client.db(target).collection('orders').indexes();
      expect(indexes.map((i) => i.name).sort()).toEqual(['_id_', 'n_idx', 'uniq_idx']);
      const uniq = indexes.find((i) => i.name === 'uniq_idx');
      expect(uniq?.unique).toBe(true);
      expect(uniq?.sparse).toBe(true);
    });

    it('reports the collection count in the progress it finishes on', async () => {
      const source = freshDb();
      const target = `${source}_clone`;
      await client
        .db(source)
        .collection('a')
        .insertOne({ n: 1 } as never);
      await client
        .db(source)
        .collection('b')
        .insertOne({ n: 1 } as never);

      const { operationId: taskId } = await json('mongodb_database_copy', {
        sourceConnectionId: connectionId,
        sourceDbName: source,
        targetConnectionId: connectionId,
        targetDbName: target
      });
      const settled = await settle(taskId);

      expect(settled['status']).toBe('completed');
      expect(String(settled['progressDescription'])).toContain('2 collections');
    });

    /**
     * A whole-database copy started by an assistant moves data, so it writes an operation log row
     * on success, cancel and failure, as `mongodb_collection_copy` does.
     */
    it('records the copy in the operation log', async () => {
      const source = freshDb();
      const target = `${source}_clone`;
      await client
        .db(source)
        .collection('a')
        .insertOne({ n: 1 } as never);

      const { operationId: taskId } = await json('mongodb_database_copy', {
        sourceConnectionId: connectionId,
        sourceDbName: source,
        targetConnectionId: connectionId,
        targetDbName: target
      });
      await settle(taskId);
      // The data really did move — it is only the log that is silent.
      expect(await client.db(target).collection('a').countDocuments()).toBe(1);

      const entry = await waitForLog(source);
      expect(entry.state).toBe('success');
      expect(entry.transfer?.collections).toBe('1');
      expect(entry.transfer?.destination?.database).toBe(target);
      // The activity: an assistant's copy, with the count and the destination.
      expect(activityOf(app.db, entry.logId)).toMatchObject({
        category: 'transfer',
        action: 'copy',
        origin: 'mcp',
        source: 'mcp',
        transfer: { collections: '1', destination: { profileId: connectionId, database: target } }
      });
    });

    it('records a cancelled clone as cancelled, with what it managed', async () => {
      const source = freshDb();
      const target = `${source}_clone`;
      for (const name of ['a', 'b', 'c', 'd']) {
        await client
          .db(source)
          .collection(name)
          .insertMany(Array.from({ length: 200 }, (_, i) => ({ n: i })) as never[]);
      }

      const { operationId: taskId } = await json('mongodb_database_copy', {
        sourceConnectionId: connectionId,
        sourceDbName: source,
        targetConnectionId: connectionId,
        targetDbName: target
      });
      await call('operation_cancel', { operationId: taskId });
      await settle(taskId);

      const entry = await waitForLog(source);
      expect(entry.state).toBe('cancelled');
      // Whatever it managed before the stop, not the whole database.
      expect(Number(entry.transfer?.collections)).toBeLessThan(4);
    });

    /**
     * A failed user copy writes no tally, as v1 did. An assistant's clone writes its tally on a
     * failure too, so the user can see what the assistant left on the target.
     */
    it('records a failed clone with what it copied', async () => {
      const source = freshDb();
      const target = `${source}_clone`;
      const real = app.runtime.features.transfer;
      // A clone that copies one collection and then fails, with no real worker.
      app.runtime.features.transfer = Object.assign(Object.create(real as object), {
        duplicateDatabase: async (
          _s: unknown,
          _t: unknown,
          request: {
            onCollectionStart?: (name: string) => void;
            onCollectionDone?: (name: string) => void;
          }
        ) => {
          request.onCollectionStart?.('a');
          request.onCollectionDone?.('a');
          throw new Error('target is out of disk space');
        }
      });
      try {
        const { operationId: taskId } = await json('mongodb_database_copy', {
          sourceConnectionId: connectionId,
          sourceDbName: source,
          targetConnectionId: connectionId,
          targetDbName: target
        });
        expect((await settle(taskId))['status']).toBe('failed');
        // The list shows the row once it ends.
        const entry = await waitForLog(source);
        expect(entry.state).toBe('error');
        expect(activityOf(app.db, entry.logId)).toMatchObject({
          category: 'transfer',
          action: 'copy',
          origin: 'mcp',
          source: 'mcp',
          state: 'error',
          transfer: {
            collections: '1',
            destination: { profileId: connectionId, database: target }
          }
        });
      } finally {
        app.runtime.features.transfer = real;
      }
    });

    it('stops copying collections when the task is cancelled', async () => {
      const source = freshDb();
      const target = `${source}_clone`;
      for (const name of ['a', 'b', 'c', 'd', 'e', 'f']) {
        await client
          .db(source)
          .collection(name)
          .insertMany(Array.from({ length: 200 }, (_, i) => ({ n: i })) as never[]);
      }

      const { operationId: taskId } = await json('mongodb_database_copy', {
        sourceConnectionId: connectionId,
        sourceDbName: source,
        targetConnectionId: connectionId,
        targetDbName: target
      });
      // Cancel before the copy loop can reach its second collection — the tool returns while
      // the IIFE is still opening its client.
      await call('operation_cancel', { operationId: taskId });
      const settled = await settle(taskId);

      expect(settled['status']).toBe('cancelled');
      const copied = (await client.db(target).listCollections().toArray()).length;
      expect(copied).toBeLessThan(6);
      // Whatever it managed before the cancel stays — this is a stop, not a rollback.
      const targetDbs = (await client.db('admin').admin().listDatabases()).databases.map(
        (d) => d.name
      );
      if (copied > 0) expect(targetDbs).toContain(target);
    });

    /**
     * The registry is what saves this one. `mongodb_database_copy` calls `setOnSuccess` and
     * `updateProgress(100, "Database clone completed: N collections…")` OUTSIDE its
     * `if (!cancelled)`, so a cancelled clone tries to report a full copy — and both calls are
     * dropped because `OperationsModel` ignores writes to a row that is already cancelled. The
     * lie never reaches the user, but it is one guard away from doing so, which is why the
     * status is pinned here.
     */
    it('does not report a cancelled clone as completed', async () => {
      const source = freshDb();
      const target = `${source}_clone`;
      for (const name of ['a', 'b', 'c']) {
        await client
          .db(source)
          .collection(name)
          .insertMany(Array.from({ length: 100 }, (_, i) => ({ n: i })) as never[]);
      }

      const { operationId: taskId } = await json('mongodb_database_copy', {
        sourceConnectionId: connectionId,
        sourceDbName: source,
        targetConnectionId: connectionId,
        targetDbName: target
      });
      await call('operation_cancel', { operationId: taskId });
      const settled = await settle(taskId);

      expect(settled['status']).toBe('cancelled');
      expect(String(settled['progressDescription'])).not.toContain('clone completed');
      expect(settled['progress']).not.toBe(100);
    });
  });
});
