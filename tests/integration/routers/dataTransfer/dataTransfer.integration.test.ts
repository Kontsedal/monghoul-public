import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { OperationInfo } from '@shared/operations';
import { setBundlePath } from '@sidecar/platform/workerPaths';
import { TelemetryEvents } from '@sidecar/telemetry';
import { activityRows, targetOf } from '@tests/helpers/app/activityRows';
import { rejection } from '@tests/helpers/rejection';
import { spyTelemetry } from '@tests/helpers/telemetrySpy';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';
import { MongoClient, ObjectId } from 'mongodb';

const URI = 'mongodb://localhost:27025';
const DB = 'monghoul_datatransfer_test';

/**
 * Export, import and generate all run their real work in a WORKER THREAD, and all three are
 * fire-and-forget from the router's point of view: the mutation returns immediately and the
 * outcome only ever shows up on the operations registry. So these tests do what the app does —
 * kick the mutation off, then wait on the operation — and then check the side effect for real
 * (documents in Mongo, bytes on disk).
 *
 * The workers spawn `Bun.main` with a `workerType` in their `workerData`, which `index.ts`
 * routes to `workerEntry.ts`. In the app that path is set at boot; here `setBundlePath` points
 * it at the source entry, which is exactly what dev mode does — so this is the real worker,
 * not a stand-in.
 */
describe('data transfer routers', () => {
  let client: MongoClient;
  let app: TestApp;
  let connectionId: string;
  let workDir: string;

  beforeAll(async () => {
    // Dev mode does `setBundlePath(Bun.main)`; under the test runner Bun.main is the runner, so
    // point it at the sidecar entry the workers actually need.
    setBundlePath(resolve(process.cwd(), 'src/sidecar/index.ts'));

    client = new MongoClient(URI, { serverSelectionTimeoutMS: 5000 });
    await client.connect();
    workDir = mkdtempSync(join(tmpdir(), 'monghoul-datatransfer-'));

    app = await createTestApp('data-transfer');
    connectionId = seedConnection(app, { name: 'transfer-conn', uri: URI });
  });

  afterAll(async () => {
    await app?.cleanup();
    await client
      .db(DB)
      .dropDatabase()
      .catch(() => {});
    await client.close();
    try {
      rmSync(workDir, { recursive: true, force: true });
    } catch {}
  });

  let counter = 0;
  /** A fresh operation id and collection name per case, so nothing collides. */
  function ids(label: string) {
    counter += 1;
    return { operationId: `op-${label}-${counter}`, collectionName: `${label}_${counter}` };
  }

  /**
   * Wait for a background operation to reach a terminal state.
   *
   * Settled operations are dropped from the registry on a timer
   * (`scheduleOperationRemoval`), so "the id is gone" is a completion signal too — but only
   * once it has been seen, otherwise a poll that starts too early would read the gap before
   * the row is registered as success.
   */
  /**
   * Wait for the operation log to carry the export row for `collectionName`.
   *
   * `waitForOperation` is not enough: it settles on the registry row, which flips before the
   * completion hook has written the log entry.
   */
  async function waitForExportLog(collectionName: string, timeoutMs = 20_000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const logs = await activityRows(app.caller.operationLogs, {
        categories: ['transfer'],
        actions: ['export']
      });
      const entry = logs.find((l) => targetOf(l).collection === collectionName);
      if (entry) return entry;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`No export log for ${collectionName} within ${timeoutMs}ms`);
  }

  async function waitForOperation(operationId: string, timeoutMs = 30_000): Promise<OperationInfo> {
    const deadline = Date.now() + timeoutMs;
    let lastSeen: OperationInfo | undefined;

    while (Date.now() < deadline) {
      const operations = await app.caller.operations.listOperations();
      const current = operations.find((o) => o.id === operationId);

      if (current) {
        lastSeen = current;
        if (current.status !== 'running') return current;
      } else if (lastSeen) {
        return lastSeen;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(
      `Operation ${operationId} did not settle in ${timeoutMs}ms (last seen: ${JSON.stringify(lastSeen)})`
    );
  }

  async function seedDocs(collectionName: string, docs: Record<string, unknown>[]) {
    await client
      .db(DB)
      .collection(collectionName)
      .insertMany(docs as never[]);
  }

  const literalString = (name: string, value: string) => ({
    id: `f-${name}`,
    name,
    type: 'string' as const,
    enabled: true,
    nullProbability: 0,
    valueConfig: { mode: 'literal' as const, literalValue: value }
  });

  // generate — preview (no worker, no database)

  describe('generate.generatePreviewV2', () => {
    it('returns the requested number of documents', async () => {
      const result = await app.caller.generate.generatePreviewV2({
        count: 3,
        documentConfig: { fields: [literalString('title', 'hello')] }
      });

      expect(result.success).toBe(true);
      expect(result.count).toBe(3);
      expect(result.documents).toHaveLength(3);
      expect(result.documents[0]).toEqual({ title: 'hello' });
    });

    it('skips fields that are disabled', async () => {
      const result = await app.caller.generate.generatePreviewV2({
        count: 1,
        documentConfig: {
          fields: [
            literalString('kept', 'yes'),
            { ...literalString('dropped', 'no'), enabled: false }
          ]
        }
      });

      expect(result.documents[0]).toEqual({ kept: 'yes' });
    });

    it('serializes an ObjectId as $oid rather than a raw instance', async () => {
      const result = await app.caller.generate.generatePreviewV2({
        count: 1,
        documentConfig: {
          fields: [{ id: 'f1', name: 'ref', type: 'objectId', enabled: true, nullProbability: 0 }]
        }
      });

      // The preview is rendered as JSON in the modal, so BSON has to be flattened to the
      // extended-JSON shape on the way out — a raw ObjectId would stringify to `{}`.
      const ref = (result.documents[0] as Record<string, any>)['ref'];
      expect(Object.keys(ref)).toEqual(['$oid']);
      expect(ObjectId.isValid(ref.$oid)).toBe(true);
    });

    it('serializes a Date as $date', async () => {
      const result = await app.caller.generate.generatePreviewV2({
        count: 1,
        documentConfig: {
          fields: [{ id: 'f1', name: 'when', type: 'date', enabled: true, nullProbability: 0 }]
        }
      });

      const when = (result.documents[0] as Record<string, any>)['when'];
      expect(Object.keys(when)).toEqual(['$date']);
      expect(Number.isNaN(Date.parse(when.$date))).toBe(false);
    });

    it('serializes nested objects and arrays recursively', async () => {
      const result = await app.caller.generate.generatePreviewV2({
        count: 1,
        documentConfig: {
          fields: [
            {
              id: 'f1',
              name: 'meta',
              type: 'object',
              enabled: true,
              nullProbability: 0,
              children: [
                {
                  id: 'f2',
                  name: 'createdAt',
                  type: 'date',
                  enabled: true,
                  nullProbability: 0
                }
              ]
            },
            {
              id: 'f3',
              name: 'refs',
              type: 'array',
              enabled: true,
              nullProbability: 0,
              arrayConfig: { minLength: 2, maxLength: 2, elementType: 'objectId' }
            }
          ]
        }
      });

      const doc = result.documents[0] as Record<string, any>;
      expect(Object.keys(doc['meta']['createdAt'])).toEqual(['$date']);
      expect(doc['refs']).toHaveLength(2);
      expect(Object.keys(doc['refs'][0])).toEqual(['$oid']);
    });

    it('rejects a count above the preview ceiling', async () => {
      await rejection(
        app.caller.generate.generatePreviewV2({
          count: 101,
          documentConfig: { fields: [literalString('a', 'b')] }
        })
      );
    });

    it('rejects a count below one', async () => {
      await rejection(
        app.caller.generate.generatePreviewV2({
          count: 0,
          documentConfig: { fields: [literalString('a', 'b')] }
        })
      );
    });

    it('accepts an empty field list and returns empty documents', async () => {
      const result = await app.caller.generate.generatePreviewV2({
        count: 2,
        documentConfig: { fields: [] }
      });

      expect(result.documents).toEqual([{}, {}]);
    });
  });

  // generate — the real worker

  describe('generate.generateDataV2', () => {
    it('inserts the generated documents and settles the operation', async () => {
      const { operationId, collectionName } = ids('gen');

      await app.caller.generate.generateDataV2({
        connectionId,
        dbName: DB,
        collectionName,
        operationId,
        count: 25,
        documentConfig: { fields: [literalString('title', 'generated')] }
      });

      const operation = await waitForOperation(operationId);
      expect(operation.status).toBe('completed');

      const collection = client.db(DB).collection(collectionName);
      expect(await collection.countDocuments()).toBe(25);
      expect((await collection.findOne({}))!['title']).toBe('generated');
    });

    it('rejects an unknown connection before starting any work', async () => {
      const { operationId, collectionName } = ids('genbad');

      await rejection(
        app.caller.generate.generateDataV2({
          connectionId: 'no-such-connection',
          dbName: DB,
          collectionName,
          operationId,
          count: 5,
          documentConfig: { fields: [literalString('a', 'b')] }
        })
      );

      expect(await client.db(DB).collection(collectionName).countDocuments()).toBe(0);
    });

    it('rejects a count above the hard ceiling', async () => {
      const { operationId, collectionName } = ids('genmax');

      await rejection(
        app.caller.generate.generateDataV2({
          connectionId,
          dbName: DB,
          collectionName,
          operationId,
          count: 100_001,
          documentConfig: { fields: [literalString('a', 'b')] }
        })
      );
    });
  });

  // export

  describe('export.exportToJSON', () => {
    let sourceCollection: string;

    beforeEach(async () => {
      const { collectionName } = ids('src');
      sourceCollection = collectionName;
      await seedDocs(sourceCollection, [
        { name: 'alpha', score: 1 },
        { name: 'beta', score: 2 },
        { name: 'gamma', score: 3 }
      ]);
    });

    it('writes every document as a JSON array', async () => {
      const { operationId } = ids('expjson');
      const filePath = join(workDir, `${operationId}.json`);

      await app.caller.export.exportToJSON({
        connectionId,
        dbName: DB,
        collectionName: sourceCollection,
        grant: app.grant(filePath, 'write'),
        operationId,
        jsonFormat: 'array'
      });

      const operation = await waitForOperation(operationId);
      expect(operation.status).toBe('completed');

      const parsed = JSON.parse(readFileSync(filePath, 'utf-8'));
      expect(parsed).toHaveLength(3);
      expect(parsed.map((d: any) => d.name).sort()).toEqual(['alpha', 'beta', 'gamma']);
    });

    it('writes one document per line in ndjson mode', async () => {
      const { operationId } = ids('expndjson');
      const filePath = join(workDir, `${operationId}.ndjson`);

      await app.caller.export.exportToJSON({
        connectionId,
        dbName: DB,
        collectionName: sourceCollection,
        grant: app.grant(filePath, 'write'),
        operationId,
        jsonFormat: 'ndjson'
      });

      await waitForOperation(operationId);

      const lines = readFileSync(filePath, 'utf-8').trim().split('\n');
      expect(lines).toHaveLength(3);
      // Each line has to parse ON ITS OWN — that is the whole contract of ndjson.
      for (const line of lines) {
        expect(() => JSON.parse(line)).not.toThrow();
      }
    });

    it('honours a limit', async () => {
      const { operationId } = ids('explimit');
      const filePath = join(workDir, `${operationId}.json`);

      await app.caller.export.exportToJSON({
        connectionId,
        dbName: DB,
        collectionName: sourceCollection,
        grant: app.grant(filePath, 'write'),
        operationId,
        jsonFormat: 'array',
        limit: 2
      });

      await waitForOperation(operationId);
      expect(JSON.parse(readFileSync(filePath, 'utf-8'))).toHaveLength(2);
    });

    it('honours a filter', async () => {
      const { operationId } = ids('expfilter');
      const filePath = join(workDir, `${operationId}.json`);

      await app.caller.export.exportToJSON({
        connectionId,
        dbName: DB,
        collectionName: sourceCollection,
        grant: app.grant(filePath, 'write'),
        operationId,
        jsonFormat: 'array',
        filter: JSON.stringify({ name: 'beta' })
      });

      await waitForOperation(operationId);

      const parsed = JSON.parse(readFileSync(filePath, 'utf-8'));
      expect(parsed).toHaveLength(1);
      expect(parsed[0].name).toBe('beta');
    });

    it('writes an operation log entry', async () => {
      const { operationId } = ids('explog');
      const filePath = join(workDir, `${operationId}.json`);

      await app.caller.export.exportToJSON({
        connectionId,
        dbName: DB,
        collectionName: sourceCollection,
        grant: app.grant(filePath, 'write'),
        operationId,
        jsonFormat: 'array'
      });
      await waitForOperation(operationId);

      // Polled, not read once: `waitForOperation` returns when the REGISTRY row leaves `running`,
      // and the log row is written by the operation's own completion hook behind it. Reading once
      // passed here and failed on CI with `Received: undefined` (2026-08-19). Same reason
      // `cloneDataTools.integration.test.ts` has a `waitForLog`.
      const entry = await waitForExportLog(sourceCollection);
      expect(entry.state).toBe('success');
    });

    it('exports an empty collection as an empty array', async () => {
      const { operationId, collectionName } = ids('expempty');
      await client.db(DB).createCollection(collectionName);
      const filePath = join(workDir, `${operationId}.json`);

      await app.caller.export.exportToJSON({
        connectionId,
        dbName: DB,
        collectionName,
        grant: app.grant(filePath, 'write'),
        operationId,
        jsonFormat: 'array'
      });
      await waitForOperation(operationId);

      expect(JSON.parse(readFileSync(filePath, 'utf-8'))).toEqual([]);
    });
  });

  describe('export.exportToCSV', () => {
    it('writes a header row followed by the documents', async () => {
      const { operationId, collectionName } = ids('expcsv');
      await seedDocs(collectionName, [
        { name: 'alpha', score: 1 },
        { name: 'beta', score: 2 }
      ]);
      const filePath = join(workDir, `${operationId}.csv`);

      await app.caller.export.exportToCSV({
        connectionId,
        dbName: DB,
        collectionName,
        grant: app.grant(filePath, 'write'),
        operationId
      });

      const operation = await waitForOperation(operationId);
      expect(operation.status).toBe('completed');

      const lines = readFileSync(filePath, 'utf-8').trim().split('\n');
      expect(lines.length).toBe(3);
      expect(lines[0]).toContain('name');
      expect(lines.join('\n')).toContain('alpha');
    });

    /**
     * The BOM, through the real WORKER and then back in through the real import.
     *
     * Both halves matter and neither is visible from a unit test. The worker has its own options
     * bag, so a flag added to the writer and not forwarded there ships as "works in the loaded
     * results, not for a collection". And an import that does not strip the mark puts every row
     * under a first column called `\ufeffname`, which looks identical to `name` and which nothing
     * matching on `name` finds. So the export is re-imported and the field is read by its plain
     * name.
     */
    it('leads the file with a UTF-8 BOM that its own import reads back', async () => {
      const { operationId, collectionName } = ids('expcsvbom');
      await seedDocs(collectionName, [{ name: 'Львів', note: '表' }]);
      const filePath = join(workDir, `${operationId}.csv`);

      await app.caller.export.exportToCSV({
        connectionId,
        dbName: DB,
        collectionName,
        grant: app.grant(filePath, 'write'),
        operationId
      });
      expect((await waitForOperation(operationId)).status).toBe('completed');

      // Bytes: `readFileSync(path, 'utf-8')` strips the mark and `trim()` eats it, so no
      // string-level assertion in this file can see whether it was written.
      const bytes = readFileSync(filePath);
      expect(bytes.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
      expect(bytes.toString('utf8')).toContain('Львів');

      const importOp = `${operationId}-back`;
      const target = `${collectionName}-back`;
      await app.caller.import.importFromCSV({
        connectionId,
        dbName: DB,
        collectionName: target,
        grant: app.grant(filePath, 'read'),
        operationId: importOp
      });
      expect((await waitForOperation(importOp)).status).toBe('completed');

      const doc = await client.db(DB).collection(target).findOne({});
      expect(doc!['name']).toBe('Львів');
      expect(doc!['note']).toBe('表');
    });

    it('omits the BOM when the caller turns it off', async () => {
      const { operationId, collectionName } = ids('expcsvnobom');
      await seedDocs(collectionName, [{ name: 'alpha' }]);
      const filePath = join(workDir, `${operationId}.csv`);

      await app.caller.export.exportToCSV({
        connectionId,
        dbName: DB,
        collectionName,
        grant: app.grant(filePath, 'write'),
        operationId,
        csvBom: false
      });
      expect((await waitForOperation(operationId)).status).toBe('completed');

      const bytes = readFileSync(filePath);
      expect(bytes.subarray(0, 3)).not.toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
      // The header itself is the first thing in the file — `_id` here, since a collection export
      // carries it. The point is that nothing precedes it.
      const text = bytes.toString('utf8');
      expect(text).toMatch(/^_id/);
      expect(text.slice(0, 200)).toContain('name');
    });

    /**
     * The whole-collection export runs in a WORKER. Collections are schemaless, so a field that
     * only some documents have is the normal case, and its values must reach the file even when the
     * first document lacks the field. Driven through the real worker here, because a unit test of
     * `exportWriters` cannot see what the worker writes.
     */
    it('keeps a field that only later documents have', async () => {
      const { operationId, collectionName } = ids('expcsvhetero');
      await seedDocs(collectionName, [
        { name: 'alpha' },
        { name: 'beta', email: 'beta@example.com' },
        { name: 'gamma', nickname: 'g' }
      ]);
      const filePath = join(workDir, `${operationId}.csv`);

      await app.caller.export.exportToCSV({
        connectionId,
        dbName: DB,
        collectionName,
        grant: app.grant(filePath, 'write'),
        operationId
      });
      expect((await waitForOperation(operationId)).status).toBe('completed');

      const contents = readFileSync(filePath, 'utf-8');
      const [header] = contents.trim().split('\n');
      expect(header).toContain('email');
      expect(header).toContain('nickname');
      expect(contents).toContain('beta@example.com');
      expect(contents).toContain('gamma');
    });

    it('keeps a late field in an XLSX export too', async () => {
      const { operationId, collectionName } = ids('expxlsxhetero');
      await seedDocs(collectionName, [
        { name: 'alpha' },
        { name: 'beta', email: 'beta@example.com' }
      ]);
      const filePath = join(workDir, `${operationId}.xlsx`);

      await app.caller.export.exportToExcel({
        connectionId,
        dbName: DB,
        collectionName,
        grant: app.grant(filePath, 'write'),
        operationId
      });
      expect((await waitForOperation(operationId)).status).toBe('completed');

      const ExcelJS = (await import('exceljs')).default;
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.readFile(filePath);
      const sheet = workbook.worksheets[0]!;
      expect((sheet.getRow(1).values as unknown[]).slice(1)).toContain('email');
      expect((sheet.getRow(3).values as unknown[]).slice(1)).toContain('beta@example.com');
    });

    it('uses a custom delimiter', async () => {
      const { operationId, collectionName } = ids('expcsvdelim');
      await seedDocs(collectionName, [{ name: 'alpha', score: 1 }]);
      const filePath = join(workDir, `${operationId}.csv`);

      await app.caller.export.exportToCSV({
        connectionId,
        dbName: DB,
        collectionName,
        grant: app.grant(filePath, 'write'),
        operationId,
        csvDelimiter: ';'
      });
      await waitForOperation(operationId);

      expect(readFileSync(filePath, 'utf-8')).toContain(';');
    });
  });

  // import

  describe('telemetry', () => {
    it('generate, export and import name the engine as `provider`, as the SQL engines do', async () => {
      const telemetry = spyTelemetry();
      try {
        const generated = ids('telgen');
        await app.caller.generate.generateDataV2({
          connectionId,
          dbName: DB,
          collectionName: generated.collectionName,
          operationId: generated.operationId,
          count: 5,
          documentConfig: { fields: [literalString('title', 'generated')] }
        });
        await waitForOperation(generated.operationId);
        expect(await telemetry.next(TelemetryEvents.DATA_GENERATED)).toEqual({
          provider: 'mongodb',
          doc_count_bucket: '<100'
        });

        const exported = ids('telexp');
        const filePath = join(workDir, `${exported.operationId}.json`);
        await app.caller.export.exportToJSON({
          connectionId,
          dbName: DB,
          collectionName: generated.collectionName,
          grant: app.grant(filePath, 'write'),
          operationId: exported.operationId,
          jsonFormat: 'array'
        });
        await waitForOperation(exported.operationId);
        expect(await telemetry.next(TelemetryEvents.EXPORT_COMPLETED)).toMatchObject({
          provider: 'mongodb',
          format: 'json',
          doc_count_bucket: '<100'
        });

        const imported = ids('telimp');
        await app.caller.import.importFromJSON({
          connectionId,
          dbName: DB,
          collectionName: imported.collectionName,
          grant: app.grant(filePath, 'read'),
          operationId: imported.operationId
        });
        await waitForOperation(imported.operationId);
        expect(await telemetry.next(TelemetryEvents.IMPORT_COMPLETED)).toMatchObject({
          provider: 'mongodb',
          format: 'json',
          doc_count_bucket: '<100'
        });
      } finally {
        telemetry.restore();
      }
    });
  });

  describe('import.importFromJSON', () => {
    it('inserts every document from a JSON array file', async () => {
      const { operationId, collectionName } = ids('impjson');
      const filePath = join(workDir, `${operationId}.json`);
      writeFileSync(
        filePath,
        JSON.stringify([
          { name: 'one', score: 1 },
          { name: 'two', score: 2 }
        ])
      );

      await app.caller.import.importFromJSON({
        connectionId,
        dbName: DB,
        collectionName,
        grant: app.grant(filePath, 'read'),
        operationId
      });

      const operation = await waitForOperation(operationId);
      expect(operation.status).toBe('completed');
      expect(await client.db(DB).collection(collectionName).countDocuments()).toBe(2);
    });

    it('reads an ndjson file too', async () => {
      const { operationId, collectionName } = ids('impndjson');
      const filePath = join(workDir, `${operationId}.ndjson`);
      writeFileSync(filePath, '{"name":"one"}\n{"name":"two"}\n{"name":"three"}\n');

      await app.caller.import.importFromJSON({
        connectionId,
        dbName: DB,
        collectionName,
        grant: app.grant(filePath, 'read'),
        operationId
      });
      await waitForOperation(operationId);

      expect(await client.db(DB).collection(collectionName).countDocuments()).toBe(3);
    });

    it('appends to an existing collection with the insert strategy', async () => {
      const { operationId, collectionName } = ids('impappend');
      await seedDocs(collectionName, [{ name: 'existing' }]);
      const filePath = join(workDir, `${operationId}.json`);
      writeFileSync(filePath, JSON.stringify([{ name: 'added' }]));

      await app.caller.import.importFromJSON({
        connectionId,
        dbName: DB,
        collectionName,
        grant: app.grant(filePath, 'read'),
        operationId,
        writeStrategy: 'insert'
      });
      await waitForOperation(operationId);

      expect(await client.db(DB).collection(collectionName).countDocuments()).toBe(2);
    });

    it('replaces the collection with the drop-insert strategy', async () => {
      const { operationId, collectionName } = ids('impdrop');
      await seedDocs(collectionName, [{ name: 'old' }, { name: 'older' }]);
      const filePath = join(workDir, `${operationId}.json`);
      writeFileSync(filePath, JSON.stringify([{ name: 'fresh' }]));

      await app.caller.import.importFromJSON({
        connectionId,
        dbName: DB,
        collectionName,
        grant: app.grant(filePath, 'read'),
        operationId,
        writeStrategy: 'drop-insert'
      });
      await waitForOperation(operationId);

      const collection = client.db(DB).collection(collectionName);
      expect(await collection.countDocuments()).toBe(1);
      expect((await collection.findOne({}))!['name']).toBe('fresh');
    });

    /**
     * The JSON read is STREAMED (`jsonValueStream.ts`): a scanner finds where each top-level value
     * starts and ends, and `EJSON.parse` reads them one at a time. These three are what a scanner
     * gets wrong, and each failure mode is silent, which is why they are asserted against the
     * documents that landed rather than against the operation status.
     */
    it('keeps Extended JSON types through the streaming read', async () => {
      const { operationId, collectionName } = ids('impejson');
      const filePath = join(workDir, `${operationId}.json`);
      const oid = '507f1f77bcf86cd799439011';
      writeFileSync(
        filePath,
        JSON.stringify([
          {
            _id: { $oid: oid },
            when: { $date: '2026-08-23T00:00:00.000Z' },
            price: { $numberDecimal: '123.45' }
          }
        ])
      );

      await app.caller.import.importFromJSON({
        connectionId,
        dbName: DB,
        collectionName,
        grant: app.grant(filePath, 'read'),
        operationId
      });
      await waitForOperation(operationId);

      const doc = await client.db(DB).collection(collectionName).findOne({});
      expect(doc!['_id'].toString()).toBe(oid);
      expect(doc!['when']).toBeInstanceOf(Date);
      expect(doc!['price'].toString()).toBe('123.45');
    });

    /**
     * A `$numberLong` above 2^53 lands exact: `EJSON.parse(text)` defaults to relaxed mode, which
     * answers a JS number, and `9007199254740993` would be stored as `…92`. Asserted against the
     * SERVER's copy rather than the parse, because what matters is that the value that is durable
     * is the right one. `ejsonImport.ts` holds the mechanism and the parity cases.
     */
    it('stores a $numberLong above 2^53 exactly', async () => {
      const { operationId, collectionName } = ids('implong');
      const filePath = join(workDir, `${operationId}.json`);
      writeFileSync(
        filePath,
        JSON.stringify([
          { label: 'exact', big: { $numberLong: '9007199254740993' } },
          // Beside it, an ordinary integer: it must still arrive as a plain number, which is the
          // half a blanket canonical parse would have broken.
          { label: 'plain', small: 42 }
        ])
      );

      await app.caller.import.importFromJSON({
        connectionId,
        dbName: DB,
        collectionName,
        grant: app.grant(filePath, 'read'),
        operationId
      });
      await waitForOperation(operationId);

      const collection = client.db(DB).collection(collectionName);
      const exact = await collection.findOne({ label: 'exact' });
      expect(exact!['big'].toString()).toBe('9007199254740993');
      const plain = await collection.findOne({ label: 'plain' });
      expect(plain!['small']).toBe(42);
      expect(typeof plain!['small']).toBe('number');
    });

    it('does not split a document on a brace inside a string value', async () => {
      // A depth counter that forgets it is inside a string cuts `{"note":"}"}` in half. The
      // count is the assertion: getting this wrong yields a different number of documents.
      const { operationId, collectionName } = ids('impbrace');
      const filePath = join(workDir, `${operationId}.json`);
      writeFileSync(
        filePath,
        JSON.stringify([{ note: '} { [ ]' }, { note: 'a " quote' }, { note: 'plain' }])
      );

      await app.caller.import.importFromJSON({
        connectionId,
        dbName: DB,
        collectionName,
        grant: app.grant(filePath, 'read'),
        operationId
      });
      await waitForOperation(operationId);

      const collection = client.db(DB).collection(collectionName);
      expect(await collection.countDocuments()).toBe(3);
      expect(await collection.countDocuments({ note: '} { [ ]' })).toBe(1);
    });

    it('skips a malformed document and imports the rest', async () => {
      // A bad document does not fail a JSON import, as a bad row does not fail a CSV one: a
      // resident read that threw on the first bad document would lose the whole file with it.
      const { operationId, collectionName } = ids('impbad');
      const filePath = join(workDir, `${operationId}.ndjson`);
      writeFileSync(filePath, '{"n":1}\n{"n":}\n{"n":3}\n');

      await app.caller.import.importFromJSON({
        connectionId,
        dbName: DB,
        collectionName,
        grant: app.grant(filePath, 'read'),
        operationId
      });
      const operation = await waitForOperation(operationId);

      expect(operation.status).toBe('completed');
      expect(await client.db(DB).collection(collectionName).countDocuments()).toBe(2);
    });

    it('fails the operation when the file does not exist', async () => {
      const { operationId, collectionName } = ids('impmissing');

      await app.caller.import.importFromJSON({
        connectionId,
        dbName: DB,
        collectionName,
        grant: app.grant(join(workDir, 'does-not-exist.json'), 'read'),
        operationId
      });

      const operation = await waitForOperation(operationId);
      expect(operation.status).toBe('failed');
      expect(await client.db(DB).collection(collectionName).countDocuments()).toBe(0);
    });
  });

  describe('import.importFromCSV', () => {
    it('imports rows using the header as field names', async () => {
      const { operationId, collectionName } = ids('impcsv');
      const filePath = join(workDir, `${operationId}.csv`);
      writeFileSync(filePath, 'name,score\nalpha,1\nbeta,2\n');

      await app.caller.import.importFromCSV({
        connectionId,
        dbName: DB,
        collectionName,
        grant: app.grant(filePath, 'read'),
        operationId,
        csvHasHeader: true
      });

      const operation = await waitForOperation(operationId);
      expect(operation.status).toBe('completed');

      const docs = await client.db(DB).collection(collectionName).find({}).toArray();
      expect(docs).toHaveLength(2);
      expect(docs.map((d) => d['name']).sort()).toEqual(['alpha', 'beta']);
    });

    it('infers numbers when type inference is on', async () => {
      const { operationId, collectionName } = ids('impcsvtypes');
      const filePath = join(workDir, `${operationId}.csv`);
      writeFileSync(filePath, 'name,score\nalpha,42\n');

      await app.caller.import.importFromCSV({
        connectionId,
        dbName: DB,
        collectionName,
        grant: app.grant(filePath, 'read'),
        operationId,
        csvHasHeader: true,
        typeInference: true
      });
      await waitForOperation(operationId);

      const doc = await client.db(DB).collection(collectionName).findOne({});
      expect(typeof doc!['score']).toBe('number');
      expect(doc!['score']).toBe(42);
    });

    it('keeps values as strings when type inference is off', async () => {
      const { operationId, collectionName } = ids('impcsvstrings');
      const filePath = join(workDir, `${operationId}.csv`);
      writeFileSync(filePath, 'name,score\nalpha,42\n');

      await app.caller.import.importFromCSV({
        connectionId,
        dbName: DB,
        collectionName,
        grant: app.grant(filePath, 'read'),
        operationId,
        csvHasHeader: true,
        typeInference: false
      });
      await waitForOperation(operationId);

      const doc = await client.db(DB).collection(collectionName).findOne({});
      expect(typeof doc!['score']).toBe('string');
    });

    it('honours a custom delimiter', async () => {
      const { operationId, collectionName } = ids('impcsvdelim');
      const filePath = join(workDir, `${operationId}.csv`);
      writeFileSync(filePath, 'name;score\nalpha;1\n');

      await app.caller.import.importFromCSV({
        connectionId,
        dbName: DB,
        collectionName,
        grant: app.grant(filePath, 'read'),
        operationId,
        csvHasHeader: true,
        csvDelimiter: ';'
      });
      await waitForOperation(operationId);

      const doc = await client.db(DB).collection(collectionName).findOne({});
      expect(doc!['name']).toBe('alpha');
    });

    /**
     * More rows than one insert batch, which no other case here has: every other CSV case is one or
     * two rows, so the batch loop and its tail flush are not both exercised end to end elsewhere.
     *
     * The CSV read is a STREAM: it accumulates from an async iterator, flushes at 1,000, and
     * flushes the remainder after the loop. An off-by-one there loses or duplicates a whole batch,
     * and 2,500 rows is the smallest count that catches a dropped tail (500 left over) as well as a
     * broken boundary.
     */
    it('imports more rows than one insert batch, tail included', async () => {
      const { operationId, collectionName } = ids('impcsvbatches');
      const filePath = join(workDir, `${operationId}.csv`);
      const rows = Array.from({ length: 2500 }, (_, i) => `row-${i},${i}`).join('\n');
      writeFileSync(filePath, `name,n\n${rows}\n`);

      await app.caller.import.importFromCSV({
        connectionId,
        dbName: DB,
        collectionName,
        grant: app.grant(filePath, 'read'),
        operationId,
        csvHasHeader: true
      });

      const operation = await waitForOperation(operationId);
      expect(operation.status).toBe('completed');

      const collection = client.db(DB).collection(collectionName);
      expect(await collection.countDocuments()).toBe(2500);
      // The ends specifically: a lost tail and a lost first batch both leave the count wrong, but
      // only naming the boundary rows says WHICH.
      expect(await collection.findOne({ name: 'row-0' })).not.toBeNull();
      expect(await collection.findOne({ name: 'row-999' })).not.toBeNull();
      expect(await collection.findOne({ name: 'row-1000' })).not.toBeNull();
      expect(await collection.findOne({ name: 'row-2499' })).not.toBeNull();
    });
  });

  // The round trip — the property that actually matters to a user

  describe('export then import', () => {
    it('restores the same documents into a new collection', async () => {
      const source = ids('rtsrc');
      await seedDocs(source.collectionName, [
        { name: 'alpha', score: 1, tags: ['x', 'y'] },
        { name: 'beta', score: 2, nested: { deep: true } }
      ]);

      const exportOp = ids('rtexp');
      const filePath = join(workDir, `${exportOp.operationId}.json`);
      await app.caller.export.exportToJSON({
        connectionId,
        dbName: DB,
        collectionName: source.collectionName,
        grant: app.grant(filePath, 'write'),
        operationId: exportOp.operationId,
        jsonFormat: 'array'
      });
      await waitForOperation(exportOp.operationId);

      const importOp = ids('rtimp');
      await app.caller.import.importFromJSON({
        connectionId,
        dbName: DB,
        collectionName: importOp.collectionName,
        grant: app.grant(filePath, 'read'),
        operationId: importOp.operationId
      });
      await waitForOperation(importOp.operationId);

      const restored = await client
        .db(DB)
        .collection(importOp.collectionName)
        .find({})
        .sort({ name: 1 })
        .toArray();

      expect(restored).toHaveLength(2);
      expect(restored[0]!['name']).toBe('alpha');
      expect(restored[0]!['tags']).toEqual(['x', 'y']);
      expect(restored[1]!['nested']).toEqual({ deep: true });
    });
  });

  /**
   * `import.scanDirectory` is what the directory-import dialog counts files with, and it had no
   * case. It is the one procedure in this router that does no Mongo work at all — it reads a
   * directory and filters by extension — which is also why every way it can be wrong is silent:
   *
   * - a format's extension list that misses a spelling reports **0 files** for a directory full
   *   of data, and the dialog then offers nothing to import;
   * - the comparison is against a lower-cased extension, so `DATA.JSON` (what Windows tools and
   *   Excel exports routinely produce) is only found because of that `toLowerCase()`;
   * - the `catch` swallows everything and returns an empty result, so a typo'd path is
   *   indistinguishable from an empty directory — which is the behaviour, but it means no test
   *   above it can tell the two apart either.
   */
  describe('import.scanDirectory', () => {
    let scanDir: string;

    beforeAll(() => {
      scanDir = mkdtempSync(join(tmpdir(), 'monghoul-scan-'));
      for (const name of [
        'users.json',
        'orders.jsonl',
        'events.ndjson',
        'archive.json.gz',
        'people.csv',
        'tabbed.tsv',
        'book.xlsx',
        'legacy.xls',
        'UPPER.JSON',
        'notes.txt',
        'README',
        'archive.zip'
      ]) {
        writeFileSync(join(scanDir, name), '');
      }
    });

    afterAll(() => {
      rmSync(scanDir, { recursive: true, force: true });
    });

    it('finds every json spelling, including gzip and upper case', async () => {
      // `.jsonl` and `.ndjson` are the two line-delimited spellings the importer accepts, and
      // `.gz` is how a large export arrives. Dropping any one of them hides those files from a
      // dialog that is otherwise working.
      const result = await app.caller.import.scanDirectory({
        grant: app.grant(scanDir, 'directory'),
        format: 'json'
      });

      expect(result.files.sort()).toEqual([
        'UPPER.JSON',
        'archive.json.gz',
        'events.ndjson',
        'orders.jsonl',
        'users.json'
      ]);
      expect(result.count).toBe(5);
    });

    it('finds csv and tsv, and nothing else', async () => {
      const result = await app.caller.import.scanDirectory({
        grant: app.grant(scanDir, 'directory'),
        format: 'csv'
      });

      expect(result.files.sort()).toEqual(['people.csv', 'tabbed.tsv']);
    });

    it('finds both excel spellings', async () => {
      // `.xls` is the pre-2007 format; the importer still reads it, so the scan has to offer it.
      const result = await app.caller.import.scanDirectory({
        grant: app.grant(scanDir, 'directory'),
        format: 'excel'
      });

      expect(result.files.sort()).toEqual(['book.xlsx', 'legacy.xls']);
    });

    it('ignores files with no extension and unrelated ones', async () => {
      // `extname('README')` is the empty string, which must not match — an extension list
      // containing `''` would sweep in every file in the directory.
      const json = await app.caller.import.scanDirectory({
        grant: app.grant(scanDir, 'directory'),
        format: 'json'
      });
      const csv = await app.caller.import.scanDirectory({
        grant: app.grant(scanDir, 'directory'),
        format: 'csv'
      });

      for (const result of [json, csv]) {
        expect(result.files).not.toContain('README');
        expect(result.files).not.toContain('notes.txt');
        expect(result.files).not.toContain('archive.zip');
      }
    });

    it('reports an empty directory as zero files rather than failing', async () => {
      const empty = mkdtempSync(join(tmpdir(), 'monghoul-scan-empty-'));
      try {
        const result = await app.caller.import.scanDirectory({
          grant: app.grant(empty, 'directory'),
          format: 'json'
        });

        expect(result).toEqual({ count: 0, files: [] });
      } finally {
        rmSync(empty, { recursive: true, force: true });
      }
    });

    it('reports a path that does not exist the same way, without throwing', async () => {
      // The swallowed error. It keeps a typo'd path from surfacing as a red toast mid-dialog,
      // at the cost of looking identical to an empty directory — pinned so the tradeoff is a
      // decision rather than a surprise.
      const result = await app.caller.import.scanDirectory({
        grant: app.grant(join(scanDir, 'no-such-subdir'), 'directory'),
        format: 'json'
      });

      expect(result).toEqual({ count: 0, files: [] });
    });

    it('counts what it lists', async () => {
      // `count` and `files` are computed from the same array, and the dialog shows the count
      // while importing the list — so a disagreement imports a different number than it promised.
      const result = await app.caller.import.scanDirectory({
        grant: app.grant(scanDir, 'directory'),
        format: 'json'
      });

      expect(result.count).toBe(result.files.length);
    });
  });

  /** The Excel import path. */
  describe('import.importFromExcel', () => {
    it('rejects a connection id that does not exist before touching the file', async () => {
      // `requireConnection` runs before the worker is started, so a stale connection id fails
      // fast instead of spawning a worker that cannot connect.
      const error = await rejection(
        app.caller.import.importFromExcel({
          connectionId: 'not-a-connection',
          dbName: DB,
          collectionName: 'excel_missing_conn',
          grant: app.grant(join(workDir, 'nothing.xlsx'), 'read'),
          operationId: 'op-excel-missing-conn'
        })
      );

      expect([(error as { code?: string }).code, error.message]).toEqual([
        'NOT_FOUND',
        'Connection not-a-connection not found'
      ]);
    });
  });

  // export.exportToCollection — the Mongo-to-Mongo copy

  describe('export.exportToCollection', () => {
    it('copies documents into the target collection', async () => {
      const { operationId, collectionName } = ids('copy_src');
      await seedDocs(collectionName, [{ n: 1 }, { n: 2 }]);
      const target = `${collectionName}_target`;

      await app.caller.export.exportToCollection({
        sourceConnectionId: connectionId,
        sourceDbName: DB,
        sourceCollectionName: collectionName,
        targetConnectionId: connectionId,
        targetDbName: DB,
        targetCollectionName: target,
        operationId
      });

      await waitForOperation(operationId);
      const copied = await client.db(DB).collection(target).find().toArray();
      expect(copied.map((d) => d['n']).sort()).toEqual([1, 2]);
    });

    /**
     * This copy runs in a WORKER THREAD on the raw driver, so `providers/mongodb/script/dbProxy/writeGuard.ts` (the
     * query sandbox's proxy) never sees it, and the procedure calls the guard itself, as the eight
     * administration procedures in `connectionTree.ts` do. Without it, a user could set a
     * connection write-protected and copy a collection into it from the Export dialog without a
     * word.
     */
    describe('a write-protected target', () => {
      let protectedConnectionId: string;

      beforeAll(() => {
        protectedConnectionId = seedConnection(app, {
          name: 'transfer-protected',
          uri: URI,
          writeProtection: { enabled: true }
        });
      });

      it('refuses the copy, and starts no worker', async () => {
        const { operationId, collectionName } = ids('copy_protected');
        await seedDocs(collectionName, [{ n: 1 }]);
        const target = `${collectionName}_target`;

        const error = await rejection(
          app.caller.export.exportToCollection({
            sourceConnectionId: connectionId,
            sourceDbName: DB,
            sourceCollectionName: collectionName,
            targetConnectionId: protectedConnectionId,
            targetDbName: DB,
            targetCollectionName: target,
            operationId
          })
        );

        // FORBIDDEN, not BAD_REQUEST: the renderer tells "you may not" from "that failed".
        expect((error as { code?: string }).code).toBe('FORBIDDEN');
        expect(String((error as Error).message)).toContain('write-protected');
        // Refused BEFORE the operation is registered, so nothing appears in the tray and no
        // collection is created on the target by a first write.
        expect(await app.caller.operations.listOperations()).not.toContainEqual(
          expect.objectContaining({ id: operationId })
        );
        expect((await client.db(DB).listCollections({ name: target }).toArray()).length).toBe(0);
      });

      it('goes ahead once the user has confirmed', async () => {
        const { operationId, collectionName } = ids('copy_bypass');
        await seedDocs(collectionName, [{ n: 7 }]);
        const target = `${collectionName}_target`;

        await app.caller.export.exportToCollection({
          sourceConnectionId: connectionId,
          sourceDbName: DB,
          sourceCollectionName: collectionName,
          targetConnectionId: protectedConnectionId,
          targetDbName: DB,
          targetCollectionName: target,
          operationId,
          bypassWriteProtection: true
        });

        await waitForOperation(operationId);
        expect(await client.db(DB).collection(target).countDocuments()).toBe(1);
      });

      /**
       * Copying OUT of a protected connection is untouched — it writes nothing to the protected
       * side, and "copy production down to a scratch instance before doing something risky" is
       * the workflow the feature's own description recommends.
       */
      it('says nothing about a protected SOURCE', async () => {
        const { operationId, collectionName } = ids('copy_from_protected');
        await seedDocs(collectionName, [{ n: 9 }]);
        const target = `${collectionName}_target`;

        await app.caller.export.exportToCollection({
          sourceConnectionId: protectedConnectionId,
          sourceDbName: DB,
          sourceCollectionName: collectionName,
          targetConnectionId: connectionId,
          targetDbName: DB,
          targetCollectionName: target,
          operationId
        });

        await waitForOperation(operationId);
        expect(await client.db(DB).collection(target).countDocuments()).toBe(1);
      });
    });
  });
});
