import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { currentTransportGeneration } from '@sidecar/mcp/transport/transportGeneration';
import { endInterruptedLogs } from '@sidecar/operations/operationLogsService';
import { subscribe } from '@sidecar/platform/eventBus';
import { setBundlePath } from '@sidecar/platform/workerPaths';
import { activityRows } from '@tests/helpers/app/activityRows';
import { activityOf } from '@tests/helpers/app/logRows';
import { rejection } from '@tests/helpers/rejection';
import { isServiceUp, TEST_PORTS } from '@tests/helpers/servers/docker';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';
import { MongoClient } from 'mongodb';

/**
 * The collection transfer routes on the outer operation: each resolves the `transfer` feature and
 * validates both profiles by ID before any worker, owns one operation, and writes one log row,
 * cancelled included.
 */
const UP = await isServiceUp(TEST_PORTS.MONGODB_PLAIN);
const PLAIN = `mongodb://127.0.0.1:${TEST_PORTS.MONGODB_PLAIN}`;
const DB = 'transfer_routes';
const FILE = join(tmpdir(), 'transfer-routes-never-read.json');

let app: TestApp;
let source: string;
let target: string;

beforeAll(async () => {
  setBundlePath(resolve(process.cwd(), 'src/sidecar/index.ts'));
  if (!UP) return;
  const client = new MongoClient(PLAIN);
  await client.db(DB).dropDatabase();
  await client
    .db(DB)
    .collection('from')
    .insertMany(Array.from({ length: 5 }, (_, n) => ({ n })));
  await client.close();
});
afterAll(async () => {
  if (!UP) return;
  const client = new MongoClient(PLAIN);
  await client.db(DB).dropDatabase();
  await client.close();
});
beforeEach(async () => {
  app = await createTestApp(`transfer-routes-${Math.random().toString(36).slice(2, 8)}`);
  source = (await app.runtime.profileService.create({ name: 'Source', uri: PLAIN })).profile.id;
  target = (await app.runtime.profileService.create({ name: 'Target', uri: PLAIN })).profile.id;
});
afterEach(() => app.cleanup());

const row = (id: string) => app.operationsModel.getAll().find((op) => op.id === id);

async function settled(id: string) {
  const started = Date.now();
  for (;;) {
    const status = row(id)?.status;
    if (status && status !== 'running') return status;
    if (Date.now() - started > 20_000) throw new Error(`${id} did not settle`);
    await Bun.sleep(20);
  }
}

async function logRows(connectionId: string, atLeast = 1) {
  const started = Date.now();
  for (;;) {
    const rows = await activityRows(app.operationLogsModel, { connectionId });
    if (rows.length >= atLeast || Date.now() - started > 5_000) return rows;
    await Bun.sleep(20);
  }
}

describe.skipIf(!UP)('the collection transfer routes', () => {
  const at = () => ({ connectionId: source, dbName: DB, collectionName: 'from' });
  const copy = (over: Record<string, string> = {}) => ({
    sourceConnectionId: source,
    sourceDbName: DB,
    sourceCollectionName: 'from',
    targetConnectionId: target,
    targetDbName: DB,
    targetCollectionName: 'to',
    ...over
  });

  it('a cancel right after the start ends each transfer cancelled, with one cancelled row', async () => {
    const starts: [string, string, () => Promise<unknown>][] = [
      [
        'export',
        'c-export',
        () =>
          app.caller.export.exportToJSON({
            ...at(),
            grant: app.grant(FILE, 'write'),
            operationId: 'c-export'
          })
      ],
      [
        'import',
        'c-import',
        () =>
          app.caller.import.importFromJSON({
            ...at(),
            grant: app.grant(FILE, 'read'),
            operationId: 'c-import'
          })
      ],
      [
        'copy',
        'c-copy',
        () => app.caller.export.exportToCollection({ ...copy(), operationId: 'c-copy' })
      ],
      [
        'generate',
        'c-generate',
        () =>
          app.caller.generate.generateDataV2({
            ...at(),
            operationId: 'c-generate',
            count: 10,
            documentConfig: { fields: [] }
          })
      ]
    ];
    const written = spyOn(app.mcpModels.catalogModel, 'collectionWritten');
    const statuses: [string, string][] = [];
    for (const [name, id, start] of starts) {
      await start();
      app.operationsModel.stop(id);
      statuses.push([name, await settled(id)]);
    }
    expect(statuses).toEqual(starts.map(([name]) => [name, 'cancelled']));
    const rows = (await logRows(source, 4)).map((log) => [log.action, log.state]).sort();
    // Generate writes its log row too (v1 wrote none).
    expect(rows).toEqual([
      ['copy', 'cancelled'],
      ['export', 'cancelled'],
      ['generate', 'cancelled'],
      ['import', 'cancelled']
    ]);
    // A stopped import, copy and generate may have created their collection (review gaps).
    for (let wait = 0; written.mock.calls.length < 3 && wait < 100; wait++) await Bun.sleep(20);
    const marks = written.mock.calls.map(
      ([where]) => `${where.connectionId}/${where.collectionName}`
    );
    written.mockRestore();
    expect(marks.sort()).toEqual([`${source}/from`, `${source}/from`, `${target}/to`].sort());
  });

  it('a copy and a generate run to the end; each marks its target collection written', async () => {
    const written = spyOn(app.mcpModels.catalogModel, 'collectionWritten');
    const toasts: string[] = [];
    const unsubscribe = subscribe((event) => {
      const payload = event.payload as { message?: string } | undefined;
      if (event.type === 'toast:show' && payload?.message) toasts.push(payload.message);
    });
    try {
      await app.caller.export.exportToCollection({ ...copy(), operationId: 'ok-copy' });
      expect(await settled('ok-copy')).toBe('completed');
      await app.caller.generate.generateDataV2({
        ...at(),
        collectionName: 'generated',
        operationId: 'ok-generate',
        count: 4,
        documentConfig: { fields: [] }
      });
      expect(await settled('ok-generate')).toBe('completed');
      // The log hook marks the collection after the row settles.
      for (let wait = 0; written.mock.calls.length < 2 && wait < 100; wait++) await Bun.sleep(20);
      expect(
        written.mock.calls.map(([where]) => [where.connectionId, where.collectionName])
      ).toEqual([
        [target, 'to'],
        [source, 'generated']
      ]);
      const client = new MongoClient(PLAIN);
      const counts = [
        await client.db(DB).collection('to').countDocuments(),
        await client.db(DB).collection('generated').countDocuments()
      ];
      await client.close();
      expect(counts).toEqual([5, 4]);
      const logs = await logRows(source, 2);
      expect(logs.map((log) => [log.action, log.state]).sort()).toEqual([
        ['copy', 'success'],
        ['generate', 'success']
      ]);
      const copyLog = logs.find((log) => log.action === 'copy')!;
      const generateLog = logs.find((log) => log.action === 'generate')!;
      // The generation's row: the collection and the count it wrote.
      expect(activityOf(app.db, generateLog.logId)).toMatchObject({
        category: 'transfer',
        action: 'generate',
        source: 'sidebar',
        counts: { affected: '4' }
      });
      // The activity: the copied count and the destination.
      expect(activityOf(app.db, copyLog.logId)).toMatchObject({
        category: 'transfer',
        action: 'copy',
        source: 'sidebar',
        counts: { affected: '5' },
        transfer: { destination: { profileId: target, database: DB, collection: 'to' } }
      });
      // The toasts built from the results: the worker's own progress 100 did not complete the
      // rows first.
      expect(toasts).toContain('Copied 5 documents to to');
      expect(toasts).toContain('Generated 4 documents in generated');
    } finally {
      unsubscribe();
      written.mockRestore();
    }
  });

  it('a failed import marks its collection written and shows its failure toast', async () => {
    const written = spyOn(app.mcpModels.catalogModel, 'collectionWritten');
    const toasts: string[] = [];
    const unsubscribe = subscribe((event) => {
      const payload = event.payload as { level?: string; message?: string } | undefined;
      if (event.type === 'toast:show' && payload?.level === 'error') {
        toasts.push(payload.message ?? '');
      }
    });
    try {
      await app.caller.import.importFromJSON({
        ...at(),
        collectionName: 'imported',
        grant: app.grant(FILE, 'read'),
        operationId: 'f-import'
      });
      expect(await settled('f-import')).toBe('failed');
      for (let wait = 0; written.mock.calls.length < 1 && wait < 100; wait++) await Bun.sleep(20);
      expect(written.mock.calls.map(([where]) => where.collectionName)).toEqual(['imported']);
      expect((await logRows(source)).map((log) => [log.action, log.state])).toEqual([
        ['import', 'error']
      ]);
      // The route returned at the start, so the toast is the user's only notice.
      expect(toasts.filter((text) => text.startsWith('Import to imported failed'))).toHaveLength(1);
      // An export that cannot write its file fails the same way, with its own toast.
      await app.caller.export.exportToJSON({
        ...at(),
        grant: app.grant(join(tmpdir(), 'no-such-directory-m05s08', 'from.json'), 'write'),
        operationId: 'f-export'
      });
      expect(await settled('f-export')).toBe('failed');
      expect(toasts.filter((text) => text.startsWith('Export from to JSON failed'))).toHaveLength(
        1
      );
    } finally {
      unsubscribe();
      written.mockRestore();
    }
  });

  it('a copy onto itself is refused by profile ID, on tRPC and MCP', async () => {
    const error = await rejection(
      app.caller.export.exportToCollection({
        ...copy({ targetConnectionId: source, targetCollectionName: 'from' }),
        operationId: 'self'
      })
    );
    expect([(error as { code?: string }).code, (error as Error).message]).toEqual([
      'BAD_REQUEST',
      'Cannot copy a collection to itself'
    ]);
    // The database tools are gated by default; this case drives the tool, not the gate.
    await app.caller.mcp.updateSettings({
      toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' }
    });
    const mcp = await app.connectMCP();
    const answer = (await mcp.callTool({
      name: 'mongodb_collection_copy',
      arguments: copy({ targetConnectionId: source, targetCollectionName: 'from' })
    })) as { isError?: boolean; content: { text: string }[] };
    expect([answer.isError, answer.content[0]?.text]).toEqual([
      true,
      'Cannot copy a collection to itself'
    ]);
    expect(app.operationsModel.getAll()).toEqual([]);
  });

  it('a copy between two profiles with the same URI is refused, on tRPC and MCP', async () => {
    // `source` and `target` are two profiles with one URI.
    const error = await rejection(
      app.caller.export.exportToCollection({
        ...copy({ targetCollectionName: 'from' }),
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
      name: 'mongodb_collection_copy',
      arguments: copy({ targetCollectionName: 'from' })
    })) as { isError?: boolean; content: { text: string }[] };
    expect([answer.isError, answer.content[0]?.text]).toEqual([
      true,
      'Cannot copy a collection to itself'
    ]);
    expect(app.operationsModel.getAll()).toEqual([]);
  });

  it('a missing target, or a profile of another provider, is refused before any operation', async () => {
    const missing = await rejection(
      app.caller.export.exportToCollection({
        ...copy({ targetConnectionId: 'gone' }),
        operationId: 'x1'
      })
    );
    expect((missing as { code?: string }).code).toBe('NOT_FOUND');
    const other = seedConnection(app, { name: 'kv', uri: PLAIN, providerId: 'test-kv' });
    const there = { connectionId: other, dbName: DB, collectionName: 'from' };
    const codes = [];
    for (const call of [
      () =>
        app.caller.export.exportToCSV({
          ...there,
          grant: app.grant(FILE, 'write'),
          operationId: 'x2'
        }),
      () =>
        app.caller.export.exportToJSON({
          ...there,
          grant: app.grant(FILE, 'write'),
          operationId: 'x3'
        }),
      () =>
        app.caller.import.importFromCSV({
          ...there,
          grant: app.grant(FILE, 'read'),
          operationId: 'x4'
        }),
      () =>
        app.caller.import.importFromJSON({
          ...there,
          grant: app.grant(FILE, 'read'),
          operationId: 'x5'
        }),
      () =>
        app.caller.generate.generateDataV2({
          ...there,
          operationId: 'x6',
          count: 1,
          documentConfig: { fields: [] }
        }),
      () =>
        app.caller.export.exportToCollection({
          ...copy({ targetConnectionId: other }),
          operationId: 'x7'
        })
    ]) {
      codes.push(((await rejection(call())) as { code?: string }).code);
    }
    expect(codes).toEqual(Array.from({ length: 6 }, () => 'PRECONDITION_FAILED'));
    expect(app.operationsModel.getAll()).toEqual([]);
  });

  it('a delete of the target profile stops a running copy', async () => {
    await app.caller.export.exportToCollection({ ...copy(), operationId: 'd-copy' });
    await app.runtime.profileService.delete(target, 'keep');
    expect(await settled('d-copy')).toBe('cancelled');
  });

  it("a database export's stop ends the collection worker in flight", async () => {
    const seed = new MongoClient(PLAIN);
    const pad = 'x'.repeat(400);
    for (let batch = 0; batch < 6; batch++) {
      await seed
        .db(`${DB}_big`)
        .collection('big')
        .insertMany(Array.from({ length: 10_000 }, (_, n) => ({ n, batch, pad })));
    }
    await seed.close();
    try {
      const dirPath = mkdtempSync(join(tmpdir(), 'transfer-db-export-'));
      await app.caller.connectionTree.exportDatabase({
        connectionId: source,
        dbName: `${DB}_big`,
        grant: app.grant(dirPath, 'directory'),
        operationId: 'db-export',
        format: 'json'
      });
      // The worker writes a part file, and `big.json` appears only when it is whole.
      const part = () => readdirSync(dirPath).find((name) => name.endsWith('.part'));
      const size = () => {
        const name = part();
        return name ? statSync(join(dirPath, name)).size : 0;
      };
      const started = Date.now();
      while (size() === 0 && Date.now() - started < 15_000) await Bun.sleep(10);
      expect(size()).toBeGreaterThan(0);
      app.operationsModel.stop('db-export');
      expect(await settled('db-export')).toBe('cancelled');
      // A worker that kept running would hold its part file or finish `big.json`.
      await Bun.sleep(600);
      expect(readdirSync(dirPath)).toEqual([]);
      expect((await logRows(source)).map((log) => [log.action, log.state])).toEqual([
        ['export', 'cancelled']
      ]);
    } finally {
      const drop = new MongoClient(PLAIN);
      await drop.db(`${DB}_big`).dropDatabase();
      await drop.close();
    }
  }, 60_000);

  it("an MCP stop ends an assistant's clone, and leaves a user's copy", async () => {
    const real = app.runtime.features.transfer;
    // A copy that waits for its stop, so the case does not race a real worker.
    app.runtime.features.transfer = Object.assign(Object.create(real as object), {
      copyCollection: (_s: unknown, _t: unknown, _r: unknown, context: { signal: AbortSignal }) =>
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
        name: 'mongodb_collection_copy',
        arguments: copy()
      })) as {
        content: { text: string }[];
      };
      const { operationId: taskId } = JSON.parse(answer.content[0]?.text ?? '{}') as {
        operationId: string;
      };
      await app.caller.export.exportToCollection({
        ...copy({ targetCollectionName: 'user-copy' }),
        operationId: 'user-copy'
      });
      expect(app.operationsModel.stopByTransportGeneration(currentTransportGeneration())).toBe(1);
      expect(await settled(taskId)).toBe('cancelled');
      expect(row('user-copy')?.status).toBe('running');
      app.operationsModel.stop('user-copy');
    } finally {
      app.runtime.features.transfer = real;
    }
  });

  it('a generation stopped after a saved batch logs the exact count it wrote', async () => {
    const id = 'partial-generate';
    await app.caller.generate.generateDataV2({
      ...at(),
      collectionName: 'partial',
      operationId: id,
      count: 100_000,
      documentConfig: { fields: [] }
    });
    // Progress 1 comes after the first batch of 1,000 is acknowledged.
    const until = Date.now() + 15_000;
    while ((row(id)?.progress ?? 0) < 1 && Date.now() < until) await Bun.sleep(5);
    expect(row(id)?.status).toBe('running');
    app.operationsModel.stop(id);
    expect(await settled(id)).toBe('cancelled');
    const logs = await logRows(source);
    const generated = logs.find((log) => log.action === 'generate')!;
    const activity = activityOf(app.db, generated.logId);
    const client = new MongoClient(PLAIN);
    const saved = await client.db(DB).collection('partial').countDocuments();
    await client.close();
    const affected = Number(activity.counts?.affected);
    expect(activity.state).toBe('cancelled');
    expect(affected).toBeGreaterThanOrEqual(1000);
    // The Stop asks the worker to end after its batch in flight, so the count is exact and the
    // outcome known. Terminated at once, the worker could have saved a batch the row did
    // not count, or left the outcome unknown.
    expect(activity.writeOutcome).toBeUndefined();
    expect(saved).toBe(affected);
  });

  it("a cancelled copy's row keeps its transfer facts and its destination", async () => {
    const real = app.runtime.features.transfer;
    // A copy that waits for its stop, so the case does not race a real worker.
    app.runtime.features.transfer = Object.assign(Object.create(real as object), {
      copyCollection: (_s: unknown, _t: unknown, _r: unknown, context: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          context.signal.addEventListener('abort', () => reject(context.signal.reason), {
            once: true
          });
        })
    });
    try {
      await app.caller.export.exportToCollection({ ...copy(), operationId: 'stopped-copy' });
      app.operationsModel.stop('stopped-copy');
      expect(await settled('stopped-copy')).toBe('cancelled');
      const logs = await logRows(source);
      expect(logs.map((log) => [log.action, log.state])).toEqual([['copy', 'cancelled']]);
      // Documents copied before the stop stay on the target, so the row says where.
      expect(activityOf(app.db, logs[0]!.logId)).toMatchObject({
        category: 'transfer',
        action: 'copy',
        source: 'sidebar',
        state: 'cancelled',
        transfer: {
          destination: { profileId: target, label: 'Target', database: DB, collection: 'to' }
        }
      });
    } finally {
      app.runtime.features.transfer = real;
    }
  });

  it('the start ends the row of a copy that was still running interrupted, and its late end changes nothing', async () => {
    const real = app.runtime.features.transfer;
    // A copy that waits for its stop: its row stays running, as a sidecar that stopped leaves it.
    app.runtime.features.transfer = Object.assign(Object.create(real as object), {
      copyCollection: (_s: unknown, _t: unknown, _r: unknown, context: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          context.signal.addEventListener('abort', () => reject(context.signal.reason), {
            once: true
          });
        })
    });
    try {
      await app.caller.export.exportToCollection({ ...copy(), operationId: 'left-running' });
      const logId = (
        app.sqlite
          .query("SELECT id FROM operation_logs WHERE operation_id = 'left-running'")
          .get() as { id: string }
      ).id;
      expect(activityOf(app.db, logId).state).toBe('running');

      // The sweep the start runs (`app.ts`) before any new work begins a row.
      endInterruptedLogs(app.operationLogsModel.owner);
      const swept = activityOf(app.db, logId);
      expect(swept).toMatchObject({ state: 'interrupted', durationMs: null, source: 'sidebar' });
      expect(swept.detailUnavailable).toBeUndefined();
      expect(
        JSON.parse(
          (
            app.sqlite
              .query('SELECT activity_metadata AS m FROM operation_logs WHERE id = ?')
              .get(logId) as { m: string }
          ).m
        ).reason
      ).toBe('restart');

      // The copy's own end comes later and finds a terminal row: the first terminal state stands.
      app.operationsModel.stop('left-running');
      expect(await settled('left-running')).toBe('cancelled');
      expect(activityOf(app.db, logId).state).toBe('interrupted');
      // The list reads the same state.
      const [listed] = await logRows(source);
      expect(listed).toMatchObject({ logId, state: 'interrupted' });
    } finally {
      app.runtime.features.transfer = real;
    }
  });
});
