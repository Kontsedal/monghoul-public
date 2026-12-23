import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { writeConfirmationDigest } from '@shared/writeConfirmation';
import type { MongoPreviewFeature } from '@sidecar/providers/mongodb/mongodbFeatures';
import { activityRows, targetOf } from '@tests/helpers/app/activityRows';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';
import { MongoClient } from 'mongodb';

const URI = 'mongodb://localhost:27025';
const DB = 'monghoul_preview_feature_test';

/**
 * The preview, Explain and generated writes as features.
 */
describe('preview and generated features', () => {
  let client: MongoClient;
  let app: TestApp;
  let connectionId: string;

  beforeAll(async () => {
    client = new MongoClient(URI);
    await client.connect();
    await client.db(DB).dropDatabase();
    await client
      .db(DB)
      .collection('items')
      .insertMany(Array.from({ length: 300 }, (_, n) => ({ n })));
  });

  afterAll(async () => {
    await client.db(DB).dropDatabase();
    await client.close();
  });

  beforeEach(async () => {
    app = await createTestApp(`preview-feature-${Math.random().toString(36).slice(2, 8)}`);
    connectionId = seedConnection(app, { name: 'preview', uri: URI });
  });

  afterEach(() => app.cleanup());

  const logs = () => activityRows(app.operationLogsModel, { connectionId });

  it('a preview and an Explain answer as before and write no log row', async () => {
    const preview = await app.caller.tab.executePreview({
      connectionId,
      dbName: DB,
      code: "db.collection('items').find()"
    });
    expect([preview.success, (preview.result as unknown[]).length, preview.hasMore]).toEqual([
      true,
      200,
      true
    ]);
    const explain = await app.caller.tab.executePreview({
      connectionId,
      dbName: DB,
      code: "db.collection('items').find({ n: 1 })",
      explain: true,
      explainVerbosity: 'queryPlanner'
    });
    expect(explain.result).toHaveProperty('queryPlanner');
    expect((explain.result as Record<string, unknown>)['executionStats']).toBeUndefined();
    expect(await logs()).toEqual([]);
    expect(
      app.operationsModel
        .getAll()
        .map((op) => op.kind)
        .filter((kind) => kind !== 'connect')
    ).toEqual(['preview', 'explain']);
  });

  it('a preview caps a cursor the code limited itself, as v1 did', async () => {
    const preview = await app.caller.tab.executePreview({
      connectionId,
      dbName: DB,
      code: "db.collection('items').find().limit(250)"
    });
    expect([(preview.result as unknown[]).length, preview.hasMore]).toEqual([200, true]);
  });

  it('a generated write logs one mutation row with its origin and collection', async () => {
    const run = (code: string) =>
      app.caller.tab.executeGenerated({ connectionId, dbName: DB, code });
    expect((await run("db.collection('gen').insertOne({ a: 1 })")).success).toBe(true);
    expect(
      (await run("db.collection('gen').updateOne({ a: 1 }, { $set: { b: 2 } })")).success
    ).toBe(true);
    expect((await run("db.collection('gen').deleteOne({ a: 1 })")).success).toBe(true);
    const written = (await logs()).map((log) => [
      log.category,
      log.action,
      log.origin,
      log.state,
      targetOf(log).collection
    ]);
    expect(written).toEqual([
      ['mutation', 'apply', 'user', 'success', 'gen'],
      ['mutation', 'apply', 'user', 'success', 'gen'],
      ['mutation', 'apply', 'user', 'success', 'gen']
    ]);
  });

  it('a generated write for another revision is refused before it runs', async () => {
    const stale = await app.caller.tab.executeGenerated({
      connectionId,
      dbName: DB,
      configRevision: 99,
      code: "db.collection('stale').insertOne({ a: 1 })"
    });
    expect(stale).toEqual({
      success: false,
      error: 'The connection changed. Run the query again'
    });
    expect(await client.db(DB).collection('stale').countDocuments()).toBe(0);
    expect(app.operationsModel.getAll().some((op) => op.kind === 'generatedWrite')).toBe(false);

    const current = await app.caller.tab.executeGenerated({
      connectionId,
      dbName: DB,
      configRevision: 1,
      code: "db.collection('stale').insertOne({ a: 1 })"
    });
    expect(current.success).toBe(true);
    await client.db(DB).collection('stale').drop();
  });

  it('a failed generated write answers inline and logs one error row', async () => {
    const result = await app.caller.tab.executeGenerated({
      connectionId,
      dbName: DB,
      code: "db.collection('gen').updateOne({ a: 1 }, { $nope: { x: 1 } })"
    });
    expect(result.success).toBe(false);
    const failed = await logs();
    expect(failed.map((log) => log.state)).toEqual(['error']);
    expect(failed[0]?.error?.message).toBe(result.error);
    expect(app.operationsModel.getAll().find((op) => op.kind === 'generatedWrite')?.status).toBe(
      'failed'
    );
  });

  it('a generated write marks its collections listing stale', async () => {
    await app.mcpModels.catalogModel.syncCollections({
      connectionId,
      dbName: DB,
      collections: [{ name: 'items' }]
    });
    await app.caller.tab.executeGenerated({
      connectionId,
      dbName: DB,
      code: "db.collection('marked').insertOne({ a: 1 })"
    });
    expect(app.mcpModels.catalogModel.getListing(connectionId, 'collections', DB).state).toBe(
      'stale'
    );
  });

  it('a protected preview runs a writing pipeline only under the digest of its code', async () => {
    const guarded = seedConnection(app, {
      name: 'guarded',
      uri: URI,
      writeProtection: { enabled: true } as never
    });
    const code = "db.collection('items').aggregate([{ $match: { n: 1 } }, { $out: 'copied' }])";
    const digestOf = (text: string) =>
      writeConfirmationDigest({
        connectionId: guarded,
        configRevision: 1,
        database: DB,
        code: text
      });
    const refused = await app.caller.tab.executePreview({
      connectionId: guarded,
      dbName: DB,
      code
    });
    expect(refused.success).toBe(false);
    const otherCode = await app.caller.tab.executePreview({
      connectionId: guarded,
      dbName: DB,
      code,
      confirmedWrite: { digest: await digestOf("db.collection('items').find()") }
    });
    expect(otherCode.success).toBe(false);
    expect(await client.db(DB).collection('copied').countDocuments()).toBe(0);
    const allowed = await app.caller.tab.executePreview({
      connectionId: guarded,
      dbName: DB,
      code,
      confirmedWrite: { digest: await digestOf(code) }
    });
    expect(allowed.success).toBe(true);
    expect(await client.db(DB).collection('copied').countDocuments()).toBe(1);
  });

  it('a failed preview still carries the logs it captured', async () => {
    const result = await app.caller.tab.executePreview({
      connectionId,
      dbName: DB,
      code: "console.log('before'); throw new Error('boom')"
    });
    expect(result.success).toBe(false);
    expect(result.logs?.some((entry) => entry.message.includes('before'))).toBe(true);
  });

  it('a generated write the scan refuses registers no operation and writes no log row', async () => {
    const guarded = seedConnection(app, {
      name: 'guarded-scan',
      uri: URI,
      writeProtection: { enabled: true } as never
    });
    const result = await app.caller.tab.executeGenerated({
      connectionId: guarded,
      dbName: DB,
      code: "db.collection('gen').deleteOne({ a: 1 })"
    });
    expect(result.error).toContain('Write protection blocked');
    expect(app.operationsModel.getAll().filter((op) => op.kind !== 'connect')).toEqual([]);
    expect(await activityRows(app.operationLogsModel, { connectionId: guarded })).toEqual([]);
  });

  it('closing the tab stops its running preview', async () => {
    const real = app.runtime.features.preview;
    let markStarted: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    app.runtime.features.preview = {
      preview: (_connection, _request, context) =>
        new Promise((_resolve, reject) => {
          markStarted();
          context.signal.addEventListener('abort', () => reject(context.signal.reason));
        })
    };
    try {
      const run = app.caller.tab.executePreview({
        connectionId,
        dbName: DB,
        code: "db.collection('items').find()",
        tabId: 'tab-preview'
      });
      await started;
      expect(app.operationsModel.stopByTabId('tab-preview')).toBe(1);
      expect((await run).error).toBe('Operation cancelled');
    } finally {
      app.runtime.features.preview = real;
    }
  });

  /** Waits until the operation of `kind` is running, then stops it through its tab. */
  async function stopWhenRunning(tabId: string, kind: string, delayMs = 0): Promise<void> {
    for (let i = 0; i < 200; i++) {
      if (app.operationsModel.getAll().some((op) => op.kind === kind && op.status === 'running')) {
        break;
      }
      await Bun.sleep(5);
    }
    if (delayMs > 0) await Bun.sleep(delayMs);
    app.operationsModel.stopByTabId(tabId);
  }

  /** A read that takes about 100 ms a document on the server: a stop lands while it runs. */
  const SLOW_READ = "db.collection('items').find({ n: { $lt: 10 }, $where: 'sleep(100) || true' })";

  it('a generated write the server finished answers success, though a stop lands after it', async () => {
    const run = app.caller.tab.executeGenerated({
      connectionId,
      dbName: DB,
      // The write finishes, the script ends, and the stop lands while its result is read.
      code: `await db.collection('s1').insertOne({ a: 1 });\nreturn ${SLOW_READ}`,
      tabId: 'tab-s1'
    });
    await stopWhenRunning('tab-s1', 'generatedWrite', 200);
    const answer = await run;
    expect(await client.db(DB).collection('s1').countDocuments({ a: 1 })).toBe(1);
    expect(answer.success).toBe(true);
    expect((await logs()).map((log) => log.state)).toEqual(['success']);
  });

  it('a stop between two generated writes is unknown, and the second write is never sent', async () => {
    const run = app.caller.tab.executeGenerated({
      connectionId,
      dbName: DB,
      code: "await db.collection('s3').insertOne({ a: 1 });\nawait new Promise((r) => setTimeout(r, 800));\nawait db.collection('s3').insertOne({ a: 2 });",
      tabId: 'tab-s3'
    });
    await stopWhenRunning('tab-s3', 'generatedWrite', 200);
    const answer = await run;
    expect(answer.success).toBe(false);
    expect(answer.error).toContain('some changes may be saved');
    expect((await logs()).map((log) => log.state)).toEqual(['unknown']);
    await Bun.sleep(900);
    expect(await client.db(DB).collection('s3').countDocuments()).toBe(1);
  });

  it('a stop that interrupts a generated write in flight is unknown', async () => {
    await client
      .db(DB)
      .collection('s4')
      .insertMany(Array.from({ length: 10 }, (_, n) => ({ n })));
    const run = app.caller.tab.executeGenerated({
      connectionId,
      dbName: DB,
      code: "await db.collection('s4').updateMany({ $where: 'sleep(100) || true' }, { $set: { seen: true } })",
      tabId: 'tab-s4'
    });
    await stopWhenRunning('tab-s4', 'generatedWrite', 200);
    const answer = await run;
    expect(answer.success).toBe(false);
    expect(answer.error).toContain('some changes may be saved');
    expect((await logs()).map((log) => log.state)).toEqual(['unknown']);
  });

  it('a stop that interrupts a read is cancelled', async () => {
    const run = app.caller.tab.executePreview({
      connectionId,
      dbName: DB,
      code: SLOW_READ,
      tabId: 'tab-r1'
    });
    await stopWhenRunning('tab-r1', 'preview', 200);
    expect((await run).error).toBe('Operation cancelled');
  });

  it('a stopped generated write that wrote nothing logs a cancelled row', async () => {
    const run = app.caller.tab.executeGenerated({
      connectionId,
      dbName: DB,
      code: "await new Promise((r) => setTimeout(r, 800));\nawait db.collection('s2').insertOne({ a: 1 });",
      tabId: 'tab-s2'
    });
    await stopWhenRunning('tab-s2', 'generatedWrite', 50);
    expect((await run).error).toBe('Operation cancelled');
    expect((await logs()).map((log) => log.state)).toEqual(['cancelled']);
    expect(await client.db(DB).collection('s2').countDocuments()).toBe(0);
  });

  it('a stopped preview still answers the logs it captured', async () => {
    const run = app.caller.tab.executePreview({
      connectionId,
      dbName: DB,
      code: "print('hello');\nawait new Promise((r) => setTimeout(r, 10000));\nreturn 1",
      tabId: 'tab-n1'
    });
    // Long enough for the script to start and print on a busy machine.
    await stopWhenRunning('tab-n1', 'preview', 1000);
    const answer = await run;
    expect(answer.error).toBe('Operation cancelled');
    expect(answer.logs?.some((entry) => entry.message.includes('hello'))).toBe(true);
  });

  it('the kernel guard refuses a protected write the text scan misses', async () => {
    const guarded = seedConnection(app, {
      name: 'guarded-kernel',
      uri: URI,
      writeProtection: { enabled: true } as never
    });
    const answer = await app.caller.tab.executeGenerated({
      connectionId: guarded,
      dbName: DB,
      code: "const m = 'insert' + 'One'; return db.collection('hidden')[m]({ x: 1 })"
    });
    expect(answer.success).toBe(false);
    expect(await client.db(DB).collection('hidden').countDocuments()).toBe(0);
  });

  it('an Explain with no verbosity answers executionStats, and a preview runs in the user sandbox', async () => {
    const explain = await app.caller.tab.executePreview({
      connectionId,
      dbName: DB,
      code: "db.collection('items').find({ n: 1 })",
      explain: true
    });
    expect(explain.result).toHaveProperty('executionStats');
    const sandbox = await app.caller.tab.executePreview({
      connectionId,
      dbName: DB,
      // The user sandbox keeps fetch; the MCP one swaps it for a function that throws at once.
      code: "try { fetch('http://127.0.0.1:1').catch(() => {}); return 'kept' } catch { return 'withdrawn' }"
    });
    expect(sandbox.result).toBe('kept');
  });

  it("a preview ends at the connection's timeout with the timeout text", async () => {
    const slow = seedConnection(app, { name: 'slow', uri: URI, timeout: 1000 });
    const answer = await app.caller.tab.executePreview({
      connectionId: slow,
      dbName: DB,
      code: 'await new Promise((r) => setTimeout(r, 3000)); return 1'
    });
    expect(answer.success).toBe(false);
    expect(answer.error).toContain('timed out');
  });

  it('a preview on a port that refuses names the refusal, not a timeout', async () => {
    // The driver retries the port until its server selection timeout, which is the preview's
    // own limit, so the limit's timer comes first and must not hide the cause.
    const dead = seedConnection(app, { name: 'dead', uri: 'mongodb://127.0.0.1:1', timeout: 1000 });
    const answer = await app.caller.tab.executePreview({
      connectionId: dead,
      dbName: DB,
      code: "db.collection('items').find()"
    });
    expect(answer.success).toBe(false);
    expect(answer.error).toContain('ECONNREFUSED');
  });

  it('a disconnect stops a running preview, which answers the cancel inline', async () => {
    const real = app.runtime.features.preview;
    let markStarted: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const waiting: MongoPreviewFeature = {
      preview: (_connection, _request, context) =>
        new Promise((_resolve, reject) => {
          markStarted();
          context.signal.addEventListener('abort', () => reject(context.signal.reason));
        })
    };
    app.runtime.features.preview = waiting;
    try {
      const run = app.caller.tab.executePreview({
        connectionId,
        dbName: DB,
        code: "db.collection('items').find()"
      });
      await started;
      await app.runtime.profileService.disconnect(connectionId);
      expect(await run).toEqual({ success: false, error: 'Operation cancelled' });
      expect(app.operationsModel.getAll()[0]?.status).toBe('cancelled');
    } finally {
      app.runtime.features.preview = real;
    }
  });

  it('a profile of a provider this build does not register is refused before any client', async () => {
    const other = seedConnection(app, { name: 'kv', uri: URI, providerId: 'test-kv' });
    const error = await app.caller.tab
      .executeGenerated({ connectionId: other, dbName: DB, code: 'return 1' })
      .catch((e: { code?: string }) => e);
    expect((error as { code?: string }).code).toBe('PRECONDITION_FAILED');
    expect(app.operationsModel.getAll()).toEqual([]);
  });
});
