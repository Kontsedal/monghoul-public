import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { currentTransportGeneration } from '@sidecar/mcp/transport/transportGeneration';
import { subscribe } from '@sidecar/platform/eventBus';
import { setBundlePath } from '@sidecar/platform/workerPaths';
import { activityRows } from '@tests/helpers/app/activityRows';
import { rejection } from '@tests/helpers/rejection';
import { isServiceUp, TEST_PORTS } from '@tests/helpers/servers/docker';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';
import { MongoClient } from 'mongodb';

/**
 * The database transfers and the MCP clone tools on the outer operation: admin clients under the
 * operation's signal, file names that stay in the chosen directory, and one log row per outcome.
 */
const UP = await isServiceUp(TEST_PORTS.MONGODB_PLAIN);
const PLAIN = `mongodb://127.0.0.1:${TEST_PORTS.MONGODB_PLAIN}`;
const DB = 'database_transfers';
const EXTRA = ['copy', 'back', 'big', 'bigcopy', 'case', 'caseback'].map((end) => `${DB}_${end}`);

let app: TestApp;
let profile: string;

async function drop(...names: string[]) {
  const client = new MongoClient(PLAIN);
  for (const name of names) await client.db(name).dropDatabase();
  await client.close();
}

beforeAll(async () => {
  setBundlePath(resolve(process.cwd(), 'src/sidecar/index.ts'));
  if (!UP) return;
  await drop(DB, ...EXTRA);
  const client = new MongoClient(PLAIN);
  await client
    .db(DB)
    .collection('a/../b')
    .insertMany([{ n: 1 }, { n: 2 }]);
  await client
    .db(DB)
    .collection('plain')
    .insertMany([{ n: 1 }]);
  await client.db(DB).collection('plain').createIndex({ n: 1 }, { name: 'n_1' });
  // A weighted text index, whose options the duplication must carry.
  await client
    .db(DB)
    .collection('plain')
    .createIndex({ t: 'text' }, { name: 't_text', weights: { t: 5 }, default_language: 'english' });
  // A view, so the source holds `system.views` too.
  await client.db(DB).createCollection('v', { viewOn: 'plain', pipeline: [{ $match: { n: 1 } }] });
  await client.close();
});
afterAll(async () => {
  if (UP) await drop(DB, ...EXTRA);
});
beforeEach(async () => {
  app = await createTestApp(`database-transfers-${Math.random().toString(36).slice(2, 8)}`);
  profile = (await app.runtime.profileService.create({ name: 'Plain', uri: PLAIN })).profile.id;
});
afterEach(() => app.cleanup());

const row = (id: string) => app.operationsModel.getAll().find((op) => op.id === id);
async function settled(id: string, within = 30_000) {
  const started = Date.now();
  for (;;) {
    const status = row(id)?.status;
    if (status && status !== 'running') return status;
    if (Date.now() - started > within) throw new Error(`${id} did not settle`);
    await Bun.sleep(20);
  }
}
async function logRows() {
  for (let wait = 0; wait < 100; wait++) {
    const rows = await activityRows(app.operationLogsModel, { connectionId: profile });
    if (rows.length > 0) return rows;
    await Bun.sleep(20);
  }
  return [];
}

describe.skipIf(!UP)('the database transfers', () => {
  it('a collection named `a/../b` exports inside the chosen directory and imports back by name', async () => {
    // The parent is this test's own, so only an export that escapes can put `b.json` in it.
    const dirPath = join(mkdtempSync(join(tmpdir(), 'database-transfers-')), 'out');
    mkdirSync(dirPath);
    await app.caller.connectionTree.exportDatabase({
      connectionId: profile,
      dbName: DB,
      grant: app.grant(dirPath, 'directory'),
      operationId: 'export',
      format: 'json'
    });
    expect(await settled('export')).toBe('completed');
    expect(readdirSync(dirPath).sort()).toEqual(['a%2F..%2Fb.json', 'plain.json', 'v.json']);
    expect(existsSync(join(dirPath, '..', 'b.json'))).toBe(false);

    const written = spyOn(app.mcpModels.catalogModel, 'collectionWritten');
    await app.caller.import.importDatabase({
      connectionId: profile,
      dbName: `${DB}_back`,
      grant: app.grant(dirPath, 'directory'),
      operationId: 'import',
      format: 'json'
    });
    expect(await settled('import')).toBe('completed');
    for (let wait = 0; written.mock.calls.length < 3 && wait < 100; wait++) await Bun.sleep(20);
    expect(written.mock.calls.map(([where]) => where.collectionName).sort()).toEqual([
      'a/../b',
      'plain',
      'v'
    ]);
    written.mockRestore();
    const client = new MongoClient(PLAIN);
    const names = (await client.db(`${DB}_back`).listCollections().toArray()).map((c) => c.name);
    const count = await client.db(`${DB}_back`).collection('a/../b').countDocuments();
    await client.close();
    expect([names.sort(), count]).toEqual([['a/../b', 'plain', 'v'], 2]);
  });

  it('a duplication copies the collections and indexes, marks each target, and writes one row', async () => {
    const written = spyOn(app.mcpModels.catalogModel, 'collectionWritten');
    try {
      await app.caller.connectionTree.duplicateDatabase({
        sourceConnectionId: profile,
        sourceDbName: DB,
        targetConnectionId: profile,
        targetDbName: `${DB}_copy`,
        operationId: 'dup'
      });
      expect(await settled('dup')).toBe('completed');
      for (let wait = 0; written.mock.calls.length < 3 && wait < 100; wait++) await Bun.sleep(20);
      expect(written.mock.calls.map(([where]) => where.collectionName).sort()).toEqual([
        'a/../b',
        'plain',
        'v'
      ]);
      const client = new MongoClient(PLAIN);
      const indexes = await client.db(`${DB}_copy`).collection('plain').indexes();
      const listed = await client.db(`${DB}_copy`).listCollections().toArray();
      await client.close();
      expect(indexes.map((index) => index.name).sort()).toEqual(['_id_', 'n_1', 't_text']);
      expect(indexes.find((index) => index.name === 't_text')?.weights).toEqual({ t: 5 });
      // The view is a view on the target, and `system.views` was not copied as data.
      expect(listed.find((info) => info.name === 'v')?.type).toBe('view');
      expect((await logRows()).map((log) => [log.category, log.action, log.state])).toEqual([
        ['transfer', 'copy', 'success']
      ]);
      expect(app.runtime.adminClients.size).toBe(0);
    } finally {
      written.mockRestore();
    }
  });

  it('a duplication says how many documents the target refused', async () => {
    await drop(`${DB}_copy`);
    const client = new MongoClient(PLAIN);
    const held = await client.db(DB).collection('plain').find().toArray();
    await client.db(`${DB}_copy`).collection('plain').insertMany(held);
    await client.close();
    const toasts: unknown[] = [];
    const unsubscribe = subscribe((event) => {
      if (event.type === 'toast:show') toasts.push(event.payload);
    });
    try {
      await app.caller.connectionTree.duplicateDatabase({
        sourceConnectionId: profile,
        sourceDbName: DB,
        targetConnectionId: profile,
        targetDbName: `${DB}_copy`,
        operationId: 'dup-held'
      });
      expect(await settled('dup-held')).toBe('completed');
      expect(toasts).toContainEqual({
        message: `Duplicated database ${DB} to ${DB}_copy. The target refused 1 document.`,
        level: 'warning'
      });
    } finally {
      unsubscribe();
    }
  });

  it('a duplication onto itself is refused by profile ID, on tRPC and MCP', async () => {
    const error = await rejection(
      app.caller.connectionTree.duplicateDatabase({
        sourceConnectionId: profile,
        sourceDbName: DB,
        targetConnectionId: profile,
        targetDbName: DB,
        operationId: 'self'
      })
    );
    expect([(error as { code?: string }).code, (error as Error).message]).toEqual([
      'BAD_REQUEST',
      'Cannot copy a collection to itself'
    ]);
    await app.caller.mcp.updateSettings({
      toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' }
    });
    const mcp = await app.connectMCP();
    const answer = (await mcp.callTool({
      name: 'mongodb_database_copy',
      arguments: {
        sourceConnectionId: profile,
        sourceDbName: DB,
        targetConnectionId: profile,
        targetDbName: DB
      }
    })) as { isError?: boolean; content: { text: string }[] };
    expect([answer.isError, answer.content[0]?.text]).toEqual([
      true,
      'Cannot copy a collection to itself'
    ]);
    expect(app.operationsModel.getAll()).toEqual([]);
  });

  it('a failing target leaves no admin client open', async () => {
    const down = (
      await app.runtime.profileService.create({
        name: 'Down',
        uri: 'mongodb://127.0.0.1:1',
        timeout: 500
      } as never)
    ).profile.id;
    await app.caller.connectionTree.duplicateDatabase({
      sourceConnectionId: profile,
      sourceDbName: DB,
      targetConnectionId: down,
      targetDbName: DB,
      operationId: 'down'
    });
    expect(await settled('down')).toBe('failed');
    expect(app.runtime.adminClients.size).toBe(0);
  });

  it('a stop ends a duplication within the collection it copies', async () => {
    const seed = new MongoClient(PLAIN);
    const pad = 'x'.repeat(300);
    for (let batch = 0; batch < 8; batch++) {
      await seed
        .db(`${DB}_big`)
        .collection('big')
        .insertMany(Array.from({ length: 10_000 }, (_, n) => ({ n, batch, pad })));
    }
    await seed.close();
    await app.caller.connectionTree.duplicateDatabase({
      sourceConnectionId: profile,
      sourceDbName: `${DB}_big`,
      targetConnectionId: profile,
      targetDbName: `${DB}_bigcopy`,
      operationId: 'big'
    });
    const written = spyOn(app.mcpModels.catalogModel, 'collectionWritten');
    const client = new MongoClient(PLAIN);
    const copied = () => client.db(`${DB}_bigcopy`).collection('big').countDocuments();
    for (let wait = 0; (await copied()) === 0 && wait < 500; wait++) await Bun.sleep(10);
    const stoppedAt = Date.now();
    app.operationsModel.stop('big');
    expect(await settled('big')).toBe('cancelled');
    await Bun.sleep(500);
    const after = await copied();
    await Bun.sleep(500);
    const later = await copied();
    await client.close();
    expect(Date.now() - stoppedAt).toBeLessThan(5_000);
    // The copy stopped inside the collection: nothing more landed, and not all of it did.
    expect([later === after, after < 80_000]).toEqual([true, true]);
    expect(app.runtime.adminClients.size).toBe(0);
    // The stopped run may have created the collection, so it is marked.
    expect(written.mock.calls.map(([where]) => where.collectionName)).toEqual(['big']);
    written.mockRestore();
    // A collection a stop cut short is not counted as copied.
    const cancelled = (await logRows()).find((log) => log.state === 'cancelled');
    expect(cancelled?.transfer).toMatchObject({ collections: '0' });
  }, 60_000);

  it('a stop ends a database import within the file it reads', async () => {
    const dirPath = mkdtempSync(join(tmpdir(), 'database-transfers-big-'));
    const pad = 'x'.repeat(300);
    const lines = Array.from({ length: 60_000 }, (_, n) => JSON.stringify({ n, pad })).join('\n');
    writeFileSync(join(dirPath, 'huge.json'), lines);
    const written = spyOn(app.mcpModels.catalogModel, 'collectionWritten');
    await app.caller.import.importDatabase({
      connectionId: profile,
      dbName: `${DB}_back`,
      grant: app.grant(dirPath, 'directory'),
      operationId: 'big-import',
      format: 'json'
    });
    const client = new MongoClient(PLAIN);
    const imported = () => client.db(`${DB}_back`).collection('huge').countDocuments();
    for (let wait = 0; (await imported()) === 0 && wait < 500; wait++) await Bun.sleep(10);
    app.operationsModel.stop('big-import');
    expect(await settled('big-import')).toBe('cancelled');
    await Bun.sleep(400);
    const after = await imported();
    await Bun.sleep(500);
    const later = await imported();
    await client.db(`${DB}_back`).collection('huge').drop();
    await client.close();
    expect([later === after, after < 60_000]).toEqual([true, true]);
    expect(app.runtime.adminClients.size).toBe(0);
    // The stopped import created the collection, so it is marked.
    for (let wait = 0; written.mock.calls.length < 1 && wait < 100; wait++) await Bun.sleep(20);
    expect(written.mock.calls.map(([where]) => where.collectionName)).toEqual(['huge']);
    written.mockRestore();
  }, 60_000);

  it("an MCP stop ends an assistant's database clone (MCP owner)", async () => {
    const real = app.runtime.features.transfer;
    app.runtime.features.transfer = Object.assign(Object.create(real as object), {
      duplicateDatabase: (
        _s: unknown,
        _t: unknown,
        _r: unknown,
        context: { signal: AbortSignal }
      ) =>
        new Promise((_resolve, reject) => {
          context.signal.addEventListener('abort', () => reject(context.signal.reason), {
            once: true
          });
        })
    });
    try {
      await app.caller.mcp.updateSettings({
        toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' }
      });
      const mcp = await app.connectMCP();
      const answer = (await mcp.callTool({
        name: 'mongodb_database_copy',
        arguments: {
          sourceConnectionId: profile,
          sourceDbName: DB,
          targetConnectionId: profile,
          targetDbName: `${DB}_copy`
        }
      })) as { content: { text: string }[] };
      const { operationId: taskId } = JSON.parse(answer.content[0]?.text ?? '{}') as {
        operationId: string;
      };
      expect(app.operationsModel.stopByTransportGeneration(currentTransportGeneration())).toBe(1);
      expect(await settled(taskId)).toBe('cancelled');
      // The row names the assistant as the origin.
      expect((await logRows()).map((log) => [log.state, log.origin])).toEqual([
        ['cancelled', 'mcp']
      ]);
    } finally {
      app.runtime.features.transfer = real;
    }
  });

  it('a delete of the target profile stops a running duplication', async () => {
    const target = (await app.runtime.profileService.create({ name: 'Target', uri: PLAIN })).profile
      .id;
    const real = app.runtime.features.transfer;
    app.runtime.features.transfer = Object.assign(Object.create(real as object), {
      duplicateDatabase: (
        _s: unknown,
        _t: unknown,
        _r: unknown,
        context: { signal: AbortSignal }
      ) =>
        new Promise((_resolve, reject) => {
          context.signal.addEventListener('abort', () => reject(context.signal.reason), {
            once: true
          });
        })
    });
    try {
      await app.caller.connectionTree.duplicateDatabase({
        sourceConnectionId: profile,
        sourceDbName: DB,
        targetConnectionId: target,
        targetDbName: `${DB}_copy`,
        operationId: 'to-deleted'
      });
      await app.runtime.profileService.delete(target, 'keep');
      expect(await settled('to-deleted')).toBe('cancelled');
    } finally {
      app.runtime.features.transfer = real;
    }
  });
  it('collections `Users` and `users` export to two files and import back by name', async () => {
    const seed = new MongoClient(PLAIN);
    await seed.db(`${DB}_case`).collection('Users').insertOne({ n: 1 });
    await seed
      .db(`${DB}_case`)
      .collection('users')
      .insertMany([{ n: 1 }, { n: 2 }]);
    await seed.close();
    const dirPath = mkdtempSync(join(tmpdir(), 'database-transfers-case-'));
    await app.caller.connectionTree.exportDatabase({
      connectionId: profile,
      dbName: `${DB}_case`,
      grant: app.grant(dirPath, 'directory'),
      operationId: 'case-export',
      format: 'json'
    });
    expect(await settled('case-export')).toBe('completed');
    expect(new Set(readdirSync(dirPath).map((file) => file.toLowerCase())).size).toBe(2);
    await app.caller.import.importDatabase({
      connectionId: profile,
      dbName: `${DB}_caseback`,
      grant: app.grant(dirPath, 'directory'),
      operationId: 'case-import',
      format: 'json'
    });
    expect(await settled('case-import')).toBe('completed');
    const client = new MongoClient(PLAIN);
    const back = client.db(`${DB}_caseback`);
    const counts = [
      await back.collection('Users').countDocuments(),
      await back.collection('users').countDocuments()
    ];
    await client.close();
    expect(counts).toEqual([1, 2]);
  });

  it('a duplication between two profiles with the same URI is refused, on tRPC and MCP', async () => {
    const twin = (await app.runtime.profileService.create({ name: 'Twin', uri: PLAIN })).profile.id;
    const error = await rejection(
      app.caller.connectionTree.duplicateDatabase({
        sourceConnectionId: profile,
        sourceDbName: DB,
        targetConnectionId: twin,
        targetDbName: DB,
        operationId: 'twin'
      })
    );
    expect([(error as { code?: string }).code, (error as Error).message]).toEqual([
      'BAD_REQUEST',
      'Cannot copy a collection to itself'
    ]);
    await app.caller.mcp.updateSettings({
      toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' }
    });
    const mcp = await app.connectMCP();
    const answer = (await mcp.callTool({
      name: 'mongodb_database_copy',
      arguments: {
        sourceConnectionId: profile,
        sourceDbName: DB,
        targetConnectionId: twin,
        targetDbName: DB
      }
    })) as { isError?: boolean; content: { text: string }[] };
    expect([answer.isError, answer.content[0]?.text]).toEqual([
      true,
      'Cannot copy a collection to itself'
    ]);
    expect(app.operationsModel.getAll()).toEqual([]);
  });
});
