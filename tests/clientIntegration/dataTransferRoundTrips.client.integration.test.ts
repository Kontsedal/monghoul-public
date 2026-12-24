/**
 * The longer export / import paths (slice 22b): Excel out and back in, the Mongo-to-Mongo
 * collection copy, and the database export -> import round trip through a real directory.
 * `dataTransferModals.client.integration.test.ts` holds the file exports, the collection imports and the form logic.
 *
 * Needs `mongodb-plain` (docker/docker-compose.test.yml, 27025) and `bun run test:client:integration`
 *.
 */

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CtrlApi } from '@kontsedal/olas-core';
import type { exportCollectionController } from '@renderer/features/modals/dataTransfer/exportCollectionModal/exportCollectionModal.controller';
import type { exportDatabaseController } from '@renderer/features/modals/dataTransfer/exportDatabaseModal/exportDatabaseModal.controller';
import type { importCollectionController } from '@renderer/features/modals/dataTransfer/importCollectionModal/importCollectionModal.controller';
import type { importDatabaseController } from '@renderer/features/modals/dataTransfer/importDatabaseModal/importDatabaseModal.controller';
import { arrangeConnection, type ConnectedCollection } from '@tests/clientIntegration/arrange';
import { refreshCollections } from '@tests/clientIntegration/catalogReads';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor,
  waitForServer
} from '@tests/clientIntegration/harness';
import {
  installModalCatalog,
  openModal,
  resetModalCatalog
} from '@tests/clientIntegration/modalCatalog';
import { MONGO_URI, type SeededCollection, seedDatabase } from '@tests/clientIntegration/mongo';
import { MongoClient } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

type ExportCollectionApi = CtrlApi<typeof exportCollectionController>;
type ExportDatabaseApi = CtrlApi<typeof exportDatabaseController>;
type ImportCollectionApi = CtrlApi<typeof importCollectionController>;
type ImportDatabaseApi = CtrlApi<typeof importDatabaseController>;

const COLLECTION = 'orders';
const SECOND = 'invoices';

const SEED = [
  { _id: 'o1', region: 'eu', amount: 10 },
  { _id: 'o2', region: 'us', amount: 20 },
  { _id: 'o3', region: 'eu', amount: 30 }
];

let fixture: SeededCollection;
let harness: IntegrationHarness;
let target: ConnectedCollection;
let tempDir: string;

async function withMongo<T>(fn: (client: MongoClient) => Promise<T>): Promise<T> {
  const client = new MongoClient(MONGO_URI);
  try {
    await client.connect();
    return await fn(client);
  } finally {
    await client.close();
  }
}

async function closeModal(id: string): Promise<void> {
  if (harness.root.api.modal.api.peek() === null) return;
  harness.fakes.deps.modals?.close(id);
  await waitFor(() => harness.root.api.modal.api.peek() === null, { label: `${id} disposed` });
}

/** Wait for the long task to close the modal, which is how these modals report success. */
async function waitForSelfClose(): Promise<void> {
  await waitFor(() => harness.root.api.modal.api.peek() === null, {
    label: 'the modal closing itself',
    timeoutMs: 30_000
  });
}

/** Poll the filesystem until the sidecar has written `name` into `dir`. */
async function waitForFile(dir: string, name: string): Promise<void> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (readdirSync(dir).includes(name)) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`${name} was never written into ${dir}`);
}

/** Poll MongoDB until `dbName` holds `collectionName`. */
async function waitForNamedCollection(dbName: string, collectionName: string): Promise<void> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const names = await withMongo(async (client) =>
      (await client.db(dbName).listCollections().toArray()).map((c) => c.name)
    );
    if (names.includes(collectionName)) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`${dbName} never received ${collectionName}`);
}

beforeAll(async () => {
  fixture = await seedDatabase('datatransferroundtrips', {
    [COLLECTION]: SEED,
    [SECOND]: [{ _id: 'i1', total: 5 }]
  });
  tempDir = mkdtempSync(join(tmpdir(), 'monghoul-transfer-round-trips-'));
  await installModalCatalog();
  harness = await createIntegrationHarness();
  target = await arrangeConnection(harness, {
    label: 'data-transfer-round-trips',
    dbName: fixture.dbName,
    collectionName: COLLECTION
  });
  await refreshCollections(harness.trpc, target.connectionId, fixture.dbName);
  await harness.root.api.refetchConnections();
}, 240_000);

beforeEach(() => {
  harness.faults.clear();
  harness.fakes.toasts.length = 0;
});

afterAll(async () => {
  resetModalCatalog();
  await harness?.dispose();
  await stopSharedSidecar();
  await fixture?.drop();
  rmSync(tempDir, { recursive: true, force: true });
});

describe('Excel, the collection copy and the database round trip', () => {
  it('exports Excel and imports it back', async () => {
    const path = join(tempDir, 'orders.xlsx');
    const modal = await openModal<ExportCollectionApi, 'export-collection'>(
      harness,
      'export-collection',
      {
        connectionId: target.connectionId,
        dbName: fixture.dbName,
        collectionName: COLLECTION
      }
    );
    modal.handleDestinationChange('excel');
    expect(modal.destination.peek()).toBe('excel');
    harness.fakes.dialog.nextSaveFile = path;
    await modal.handleBrowseFile();
    expect(harness.fakes.dialog.savedFile.at(-1)?.fileType).toBe('excel');

    void modal.handleExport();
    await waitForSelfClose();
    expect(existsSync(path)).toBe(true);
    expect(readFileSync(path).length).toBeGreaterThan(0);

    // …and back in.
    const back = await openModal<ImportCollectionApi, 'import-collection'>(
      harness,
      'import-collection',
      { connectionId: target.connectionId, dbName: fixture.dbName }
    );
    harness.fakes.dialog.nextOpenFile = path;
    await back.browseFile();
    expect(back.form.format.peek()).toBe('excel');
    back.collectionName.set('orders_from_excel');

    void back.handleImport();
    await waitForSelfClose();
    const docs = await withMongo((client) =>
      client.db(fixture.dbName).collection('orders_from_excel').find({}).toArray()
    );
    expect(docs).toHaveLength(SEED.length);
  }, 180_000);

  it('copies a collection into another one', async () => {
    const modal = await openModal<ExportCollectionApi, 'export-collection'>(
      harness,
      'export-collection',
      {
        connectionId: target.connectionId,
        dbName: fixture.dbName,
        collectionName: COLLECTION
      }
    );
    modal.handleDestinationChange('collection');
    expect(modal.destination.peek()).toBe('collection');
    modal.targetCollectionName.set('orders_copy_round_trip');
    modal.limit.set('2');

    void modal.handleExport();
    await waitForSelfClose();

    const docs = await withMongo((client) =>
      client.db(fixture.dbName).collection('orders_copy_round_trip').find({}).toArray()
    );
    expect(docs).toHaveLength(2);
  }, 120_000);

  it('exports a database to files and imports the directory back', async () => {
    const dir = join(tempDir, 'db-export');
    mkdirSync(dir, { recursive: true });

    const exporter = await openModal<ExportDatabaseApi, 'export-database'>(
      harness,
      'export-database',
      {
        connectionId: target.connectionId,
        dbName: fixture.dbName
      }
    );
    harness.fakes.dialog.nextOpenDirectory = dir;
    await exporter.browseDirectory();
    // One collection deselected, so the export sends an explicit list rather than omitting it.
    exporter.toggleCollection(SECOND);
    expect(exporter.allSelected.peek()).toBe(false);
    void exporter.handleExport();

    // These two wait on the SIDECAR's own output rather than on the modal's self-close: the
    // close is a `longTask` property already pinned by the single-collection cases above, and a
    // whole-database transfer is slow enough that waiting on the files is both faster and a
    // stronger assertion.
    // One file per collection, written one at a time — so the wait is for the file this case
    // cares about rather than for the first one to appear.
    await waitForFile(dir, `${COLLECTION}.json`);
    expect(readdirSync(dir).some((name) => name.startsWith(SECOND))).toBe(false);
    await closeModal('export-database');

    const importer = await openModal<ImportDatabaseApi, 'import-database'>(
      harness,
      'import-database',
      {
        connectionId: target.connectionId,
        dbName: ''
      }
    );
    harness.fakes.dialog.nextOpenDirectory = dir;
    await importer.browseDirectory();
    await waitFor(() => (importer.dirScan.data.peek()?.count ?? 0) > 0, {
      label: 'the scan of the exported directory'
    });
    const roundTripDb = `${fixture.dbName}_roundtrip`;
    importer.dbName.set(roundTripDb);

    void importer.handleImport();
    await waitForNamedCollection(roundTripDb, COLLECTION);
    await closeModal('import-database');
    await withMongo((client) => client.db(roundTripDb).dropDatabase());
  }, 240_000);

  it('imports a directory of CSVs, where the delimiter and header travel with it', async () => {
    const dir = join(tempDir, 'csv-import');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'csvpeople.csv'), ['name;qty', 'row-1;1', 'row-2;2', ''].join('\n'));

    const modal = await openModal<ImportDatabaseApi, 'import-database'>(
      harness,
      'import-database',
      {
        connectionId: target.connectionId,
        dbName: ''
      }
    );
    harness.fakes.dialog.nextOpenDirectory = dir;
    await modal.browseDirectory();
    // The format is what the scan is keyed on, so switching it re-scans — and only then does the
    // directory hold anything importable.
    modal.form.format.set('csv');
    await waitFor(() => (modal.dirScan.data.peek()?.count ?? 0) === 1, { label: 'the CSV scan' });
    modal.form.csvDelimiter.set(';');
    modal.form.csvHasHeader.set(true);
    const csvDb = `${fixture.dbName}_csvimport`;
    modal.dbName.set(csvDb);

    void modal.handleImport();
    await waitForNamedCollection(csvDb, 'csvpeople');
    await closeModal('import-database');

    const docs = await withMongo((client) =>
      client.db(csvDb).collection('csvpeople').find({}).toArray()
    );
    expect(docs).toHaveLength(2);
    // The delimiter reached the sidecar: two columns, not one field per row.
    expect(Object.keys(docs[0] ?? {}).sort()).toEqual(['_id', 'name', 'qty']);
    expect(docs[0]?.['qty']).toBe(1);
    // With type inference on (the default), an identifier column stays text: the CSV parser's
    // date detection is V8's lenient `Date.parse`, which would store the STRING `row-1` as a date.
    expect(docs[0]?.['name']).toBe('row-1');
    await withMongo((client) => client.db(csvDb).dropDatabase());
  }, 180_000);

  it('logs a cancelled database import as cancelled, not as a successful partial one', async () => {
    // The in-process database import handles a cancel with a flag its per-file loop reads, and it
    // must not RETURN its partial result afterwards, or the route's onSuccess writes a `success`
    // operation log for a run the user cut short. It settles as cancelled.
    const dir = join(tempDir, 'cancelled-db-import');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'alpha.json'), JSON.stringify([{ _id: 'a1', v: 1 }]));
    writeFileSync(join(dir, 'beta.json'), JSON.stringify([{ _id: 'b1', v: 2 }]));

    // The route registers the task BEFORE its mutation resolves (`runBackgroundOperation`),
    // so a cancel issued now is guaranteed to land while the import runs — here, before the
    // directory scan, which `setStopFn`'s already-cancelled arm turns into an immediate stop.
    const cancelledDb = `${fixture.dbName}_cancelled_import`;
    const operationId = `round-trip-db-import-cancel-${process.pid}`;
    await harness.trpc.import.importDatabase.mutate({
      connectionId: target.connectionId,
      dbName: cancelledDb,
      grant: await harness.sidecar.grant(dir, 'directory'),
      operationId,
      format: 'json'
    });
    expect((await harness.trpc.operations.cancelTask.mutate({ operationId })).stopped).toBe(true);

    // The verdict lands in the OPERATION LOG as `cancelled`, not `success`.
    await waitForServer(
      async () => {
        // The canonical list: a cancelled transfer import of this database.
        const page = await harness.trpc.operationLogs.listActivities.query({
          filter: {
            mode: 'all',
            states: ['cancelled'],
            categories: ['transfer'],
            actions: ['import'],
            target: { database: cancelledDb }
          }
        });
        return page.rows.length > 0;
      },
      { label: 'the cancelled import in the operation log' }
    );
    const successRows = await harness.trpc.operationLogs.listActivities.query({
      filter: { mode: 'all', states: ['success'], target: { database: cancelledDb } }
    });
    expect(successRows.rows).toEqual([]);
    // Whether any collection landed is TIMING — the flag is read between files, so a file the
    // cancel caught in flight completes (the documented keep-what-was-written semantics). No
    // assertion on the database itself, only the cleanup.
    await withMongo((client) => client.db(cancelledDb).dropDatabase());
  }, 60_000);

  it('duplicates a database into another name', async () => {
    const copyDb = `${fixture.dbName}_copy`;
    const modal = await openModal<ExportDatabaseApi, 'export-database'>(
      harness,
      'export-database',
      {
        connectionId: target.connectionId,
        dbName: fixture.dbName,
        prefillTarget: { connectionId: target.connectionId }
      }
    );
    // A prefilled target opens the copy mode, with the suggested `_copy` name.
    expect(modal.mode.peek()).toBe('database');
    expect(modal.targetDbName.peek()).toBe(copyDb);

    void modal.handleExport();
    await waitForNamedCollection(copyDb, COLLECTION);
    await closeModal('export-database');
    await withMongo((client) => client.db(copyDb).dropDatabase());
  }, 180_000);
});
