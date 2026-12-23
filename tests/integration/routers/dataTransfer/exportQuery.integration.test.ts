import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import type { OperationInfo } from '@shared/operations';
import { activityRows, targetOf } from '@tests/helpers/app/activityRows';
import { activityOf } from '@tests/helpers/app/logRows';
import { rejection } from '@tests/helpers/rejection';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';
import { MongoClient } from 'mongodb';

const URI = 'mongodb://localhost:27025';
const DB = 'monghoul_export_query_test';

/**
 * `export.exportQuery` — "export ALL matching documents", the streaming counterpart of the
 * export-what-is-loaded path. It re-runs the tab's saved code server-side with `bypassLimits`,
 * so the `.limit()` the user put in their query to keep the result panel readable is stripped
 * and every matching document reaches the file.
 *
 * That contract is the point of the feature and it spans three modules: the router, the
 * export service's streaming loop, and `StreamFeature.open` (`providers/mongodb/script/streamFeature.ts`) with its
 * limit-dropping db proxy. Only an end-to-end run exercises the whole chain; the unit test
 * beside it (`src/sidecar/dataTransfer/export/__tests__/exportQueryStream.unit.test.ts`) fakes the stream handle.
 *
 * Unlike the collection exports, this one runs IN-PROCESS (no worker), so no `setBundlePath`.
 */
describe('export.exportQuery', () => {
  let app: TestApp;
  let client: MongoClient;
  let connectionId: string;
  let protectedConnectionId: string;
  let workDir: string;

  beforeAll(async () => {
    client = new MongoClient(URI, { serverSelectionTimeoutMS: 5000 });
    await client.connect();
    await client
      .db(DB)
      .dropDatabase()
      .catch(() => {});
    await client
      .db(DB)
      .collection('events')
      .insertMany(
        Array.from({ length: 60 }, (_, i) => ({
          n: i,
          kind: i % 3 === 0 ? 'click' : 'view'
        })) as never[]
      );

    workDir = mkdtempSync(join(tmpdir(), 'monghoul-exportquery-'));
    app = await createTestApp('export-query');
    connectionId = seedConnection(app, { name: 'export-query-conn', uri: URI });
    protectedConnectionId = seedConnection(app, {
      name: 'export-query-conn-protected',
      uri: URI,
      writeProtection: { enabled: true }
    });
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

  /** See `dataTransfer.integration.test.ts` — a settled row lingers, then disappears; both are terminal. */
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
    throw new Error(`Operation ${operationId} did not settle in ${timeoutMs}ms`);
  }

  /** Create a query tab holding `code`, stream-export it, and return the file path. */
  async function exportQuery(
    code: string,
    input: Partial<Parameters<typeof app.caller.export.exportQuery>[0]> & {
      format?: 'json' | 'csv' | 'xlsx';
      /** Which saved connection the tab points at. Defaults to the unprotected one. */
      connectionId?: string;
    } = {}
  ) {
    counter += 1;
    const format = input.format ?? 'json';
    const tab = await app.caller.tab.addQuery({
      connectionId: input.connectionId ?? connectionId,
      dbName: DB,
      code,
      title: `export-${counter}`,
      panelId: app.defaultPanelId
    });
    const operationId = `op-export-query-${counter}`;
    const filePath = join(workDir, `out-${counter}.${format}`);

    await app.caller.export.exportQuery({
      tabId: tab.id,
      format,
      grant: app.grant(filePath, 'write'),
      operationId,
      ...input
    });
    const operation = await waitForOperation(operationId);
    return { filePath, operation, tabId: tab.id, operationId };
  }

  const readJSON = (p: string) => JSON.parse(readFileSync(p, 'utf8')) as Array<Record<string, any>>;

  // The contract: limits are stripped

  it('exports every matching document, ignoring the .limit() in the query', async () => {
    const { filePath, operation } = await exportQuery(
      "db.collection('events').find({ kind: 'view' }).limit(5)"
    );

    expect(operation.status).toBe('completed');
    // 40 of the 60 are `view`; the .limit(5) the user wrote for the result panel is dropped.
    expect(readJSON(filePath)).toHaveLength(40);
  });

  it('ignores .skip() too, so nothing is silently missing from the front', async () => {
    const { filePath } = await exportQuery("db.collection('events').find().skip(50)");

    const docs = readJSON(filePath);
    expect(docs).toHaveLength(60);
    expect(docs.map((d) => d['n']).includes(0)).toBe(true);
  });

  it('strips an outer $limit stage from an aggregation', async () => {
    const { filePath } = await exportQuery(
      "db.collection('events').aggregate([{ $match: { kind: 'click' } }, { $limit: 2 }])"
    );

    expect(readJSON(filePath)).toHaveLength(20);
  });

  it('honours the query filter itself — only limits are dropped', async () => {
    const { filePath } = await exportQuery("db.collection('events').find({ kind: 'click' })");

    const docs = readJSON(filePath);
    expect(docs).toHaveLength(20);
    expect(docs.every((d) => d['kind'] === 'click')).toBe(true);
  });

  it('exports an array result, not just a cursor', async () => {
    const { filePath } = await exportQuery(
      "db.collection('events').find({ kind: 'click' }).toArray()"
    );
    expect(readJSON(filePath)).toHaveLength(20);
  });

  // Formats

  it('writes NDJSON when asked, one document per line', async () => {
    const { filePath } = await exportQuery("db.collection('events').find({ kind: 'click' })", {
      jsonFormat: 'ndjson'
    });

    const lines = readFileSync(filePath, 'utf8').trim().split(/\r?\n/);
    expect(lines).toHaveLength(20);
    expect(JSON.parse(lines[0]!)).toHaveProperty('kind', 'click');
  });

  it('writes canonical EJSON when asked, so BSON types survive', async () => {
    const { filePath } = await exportQuery("db.collection('events').find({ n: 0 })", {
      ejsonMode: 'canonical'
    });

    expect(readJSON(filePath)[0]!['n']).toEqual({ $numberInt: '0' });
  });

  it('writes CSV with a header row', async () => {
    const { filePath } = await exportQuery("db.collection('events').find({ kind: 'click' })", {
      format: 'csv'
    });

    const lines = readFileSync(filePath, 'utf8').trim().split(/\r?\n/);
    expect(lines[0]).toContain('kind');
    expect(lines).toHaveLength(21); // header + 20 documents
  });

  it('writes TSV as a CSV with tabs, and the operation names TSV', async () => {
    const { filePath, operation } = await exportQuery(
      "db.collection('events').find({ kind: 'click' })",
      { format: 'csv', csvDelimiter: '\t' }
    );
    const lines = readFileSync(filePath, 'utf8').trim().split(/\r?\n/);
    expect(lines[0]).toContain('\tkind');
    expect(lines).toHaveLength(21);
    expect(operation.title).toBe('Export query results to TSV');
  });

  it('gzips the output when compress is set', async () => {
    const { filePath } = await exportQuery("db.collection('events').find({ kind: 'click' })", {
      jsonFormat: 'ndjson',
      compress: true
    });

    const lines = gunzipSync(readFileSync(filePath)).toString('utf8').trim().split('\n');
    expect(lines).toHaveLength(20);
  });

  // Reporting

  it('records a success operation log with the document count', async () => {
    await exportQuery("db.collection('events').find({ n: { $lt: 7 } })");

    const logs = await activityRows(app.caller.operationLogs, {
      categories: ['transfer'],
      actions: ['export'],
      states: ['success'],
      connectionId
    });
    const entry = logs.find((l) => l.counts?.returned === '7');

    expect(entry).toBeDefined();
    expect(targetOf(entry!).database).toBe(DB);
  });

  it("records the export as from the query tab, with the file's name", async () => {
    const { filePath } = await exportQuery("db.collection('events').find({ n: { $lt: 4 } })");

    const logs = await activityRows(app.caller.operationLogs, {
      categories: ['transfer'],
      actions: ['export'],
      states: ['success'],
      connectionId
    });
    const entry = logs.find((l) => l.counts?.returned === '4');

    expect(entry).toBeDefined();
    // The query export starts in its tab; a collection export starts in the sidebar.
    expect(activityOf(app.db, entry!.logId)).toMatchObject({
      category: 'transfer',
      action: 'export',
      origin: 'user',
      source: 'tab',
      counts: { returned: '4' },
      transfer: { format: 'json', fileName: basename(filePath) }
    });
  });

  it('rejects an unknown tab before starting any work', async () => {
    await rejection(
      app.caller.export.exportQuery({
        tabId: 'no-such-tab',
        format: 'json',
        grant: app.grant(join(workDir, 'never.json'), 'write'),
        operationId: 'op-export-query-missing'
      })
    );
  });

  it('settles the operation as failed when the query itself is broken', async () => {
    const { operation } = await exportQuery(
      "db.collection('events').aggregate([{ $noSuchStage: {} }])"
    );

    expect(operation.status).toBe('failed');
    expect(operation.progressDescription).toContain('$noSuchStage');
  });

  /**
   * The export re-runs the tab's code, so it goes through the write guard like every other sandbox
   * path. Nothing here requires the tab to have a result: **a tab that was never executed can be
   * exported**, which is exactly what MCP's review mode produces (`query_execute` files a tab for
   * the user to approve and runs nothing). Without the guard, an assistant could write a
   * destructive statement and have it execute the moment someone pressed Export instead of Run.
   *
   * The assertion is on the DOCUMENTS, not on the operation status: a guard that reported a failure
   * while the delete went through would satisfy any check on the status alone.
   */
  describe('write protection', () => {
    async function seedGuarded(): Promise<void> {
      await client
        .db(DB)
        .collection('guarded')
        .deleteMany({})
        .catch(() => {});
      await client
        .db(DB)
        .collection('guarded')
        .insertMany([{ n: 1 }, { n: 2 }] as never[]);
    }

    it('refuses a destructive export on a protected connection, and the data survives', async () => {
      await seedGuarded();

      const { operation } = await exportQuery("db.collection('guarded').deleteMany({})", {
        connectionId: protectedConnectionId
      });

      expect(operation.status).toBe('failed');
      expect(await client.db(DB).collection('guarded').countDocuments()).toBe(2);
    });

    it('refuses a spelling the source-text scan cannot see', async () => {
      // The guard is at the driver proxy, so a method name assembled at runtime is stopped when it
      // becomes a real call — which is the whole reason enforcement moved there.
      await seedGuarded();

      const { operation } = await exportQuery(
        "const c = db.collection('guarded'); const f = 'delete' + 'Many'; return c[f]({})",
        { connectionId: protectedConnectionId }
      );

      expect(operation.status).toBe('failed');
      expect(await client.db(DB).collection('guarded').countDocuments()).toBe(2);
    });

    it('still exports a read on the same protected connection', async () => {
      // The guard must not turn write protection into "cannot export", which would be a worse bug
      // than the one it fixes.
      const { filePath, operation } = await exportQuery(
        "db.collection('events').find({ kind: 'click' })",
        { connectionId: protectedConnectionId }
      );

      expect(operation.status).toBe('completed');
      expect(readJSON(filePath).length).toBeGreaterThan(0);
    });
  });

  it('exports an empty result as an empty array rather than failing', async () => {
    const { filePath, operation } = await exportQuery(
      "db.collection('events').find({ kind: 'nothing-matches' })"
    );

    expect(operation.status).toBe('completed');
    expect(readJSON(filePath)).toEqual([]);
  });
});
