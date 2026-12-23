import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setBundlePath } from '@sidecar/platform/workerPaths';
import { isServiceUp, TEST_PORTS } from '@tests/helpers/servers/docker';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';
import { MongoClient } from 'mongodb';

/**
 * A write Monghoul makes to a collection marks its database's collections listing `stale`: the list
 * may have changed, so the tree shows it and re-checks it. The model's own case covers
 * `collectionWritten`; these hold its three callers, each through the route a user's action takes:
 * a query that writes, an import and a generate.
 */

const UP = await isServiceUp(TEST_PORTS.MONGODB_PLAIN);
const URI = `mongodb://localhost:${TEST_PORTS.MONGODB_PLAIN}`;
const DB = 'monghoul_collection_written';

describe.skipIf(!UP)('a write marks its collections listing stale', () => {
  let client: MongoClient;
  let app: TestApp;
  let connectionId: string;
  let workDir: string;

  beforeAll(async () => {
    // The import and generate workers run the sidecar entry, as in dataTransfer.integration.test.ts.
    setBundlePath(resolve(process.cwd(), 'src/sidecar/index.ts'));
    client = new MongoClient(URI, { serverSelectionTimeoutMS: 5000 });
    await client.connect();
    await client.db(DB).dropDatabase();
    workDir = mkdtempSync(join(tmpdir(), 'monghoul-written-'));
    app = await createTestApp('collection-written');
    connectionId = seedConnection(app, { name: 'written', uri: URI });
  });

  afterAll(async () => {
    await app?.cleanup();
    await client
      .db(DB)
      .dropDatabase()
      .catch(() => {});
    await client.close();
    rmSync(workDir, { recursive: true, force: true });
  });

  /** A complete collections listing of the database, as a refresh leaves it. */
  async function listComplete(): Promise<void> {
    await app.mcpModels.catalogModel.syncCollections({
      connectionId,
      dbName: DB,
      collections: [{ name: 'seed' }]
    });
    expect(app.mcpModels.catalogModel.getListing(connectionId, 'collections', DB).state).toBe(
      'complete'
    );
  }

  /** The mark is fired and forgotten after the write, so it is waited for. */
  async function waitForStale(): Promise<void> {
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      if (
        app.mcpModels.catalogModel.getListing(connectionId, 'collections', DB).state === 'stale'
      ) {
        return;
      }
      await Bun.sleep(50);
    }
    throw new Error('the collections listing did not turn stale');
  }

  it('a query that writes marks it', async () => {
    await listComplete();
    const tab = await app.caller.tab.addQuery({
      connectionId,
      dbName: DB,
      code: "db.collection('fromQuery').insertOne({ n: 1 })",
      title: 'write',
      panelId: app.defaultPanelId
    } as never);
    await app.caller.tab.execute({ id: tab.id, operationId: `write-${tab.id}` });
    await waitForStale();
  });

  it('an import marks it', async () => {
    await listComplete();
    const filePath = join(workDir, 'rows.csv');
    writeFileSync(filePath, 'name\nalpha\n');
    await app.caller.import.importFromCSV({
      connectionId,
      dbName: DB,
      collectionName: 'fromImport',
      grant: app.grant(filePath, 'read'),
      operationId: 'import-written'
    });
    await waitForStale();
  });

  it('a generate marks it', async () => {
    await listComplete();
    await app.caller.generate.generateDataV2({
      connectionId,
      dbName: DB,
      collectionName: 'fromGenerate',
      operationId: 'generate-written',
      count: 3,
      documentConfig: {
        fields: [
          {
            id: 'f-title',
            name: 'title',
            type: 'string',
            enabled: true,
            nullProbability: 0,
            valueConfig: { mode: 'literal', literalValue: 'x' }
          }
        ]
      }
    });
    await waitForStale();
  });
});
