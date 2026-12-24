/**
 * The five export and import modals. Every file these cases write is written by the sidecar and
 * read back off disk; every document they import is read back out of MongoDB with the driver.
 *
 * This file holds the JSON and CSV file exports, the collection imports and all the form logic.
 * `dataTransferRoundTrips.client.integration.test.ts` holds Excel out and back in, the Mongo-to-Mongo collection
 * copy, and the database export → import round trip through a real directory.
 *
 * Three mechanics worth knowing before adding cases here:
 *
 *  1. **A finished task closes the modal itself** (`longTask`, 500ms after the poll reports a
 *     terminal status), so most cases end with the member gone rather than with a flag. The
 *     export modals close on `failed` and `cancelled` too.
 *  2. **`handleExport` starts the task BEFORE validating**, so an invalid submit flashes the
 *     progress bar on and off (a quirk this file pins).
 *  3. **`prefillTarget` sets the destination at construction**: "Copy Collection" opens with
 *     `destination === 'collection'` already set.
 *
 * Needs `mongodb-plain` (docker/docker-compose.test.yml, 27025) and `bun run test:client:integration`
 *.
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CtrlApi } from '@kontsedal/olas-core';
import type { exportCollectionController } from '@renderer/features/modals/dataTransfer/exportCollectionModal/exportCollectionModal.controller';
import type { exportDatabaseController } from '@renderer/features/modals/dataTransfer/exportDatabaseModal/exportDatabaseModal.controller';
import type { exportQueryProgressController } from '@renderer/features/modals/dataTransfer/exportQueryProgressModal/exportQueryProgressModal.controller';
import type { importCollectionController } from '@renderer/features/modals/dataTransfer/importCollectionModal/importCollectionModal.controller';
import type { importDatabaseController } from '@renderer/features/modals/dataTransfer/importDatabaseModal/importDatabaseModal.controller';
import type { importIntoCollectionController } from '@renderer/features/modals/dataTransfer/importIntoCollectionModal/importIntoCollectionModal.controller';
import {
  arrangeConnection,
  type ConnectedCollection,
  openCollectionTab
} from '@tests/clientIntegration/arrange';
import { refreshCollections } from '@tests/clientIntegration/catalogReads';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor
} from '@tests/clientIntegration/harness';
import {
  installModalCatalog,
  openModal,
  resetModalCatalog
} from '@tests/clientIntegration/modalCatalog';
import { MONGO_URI, type SeededCollection, seedDatabase } from '@tests/clientIntegration/mongo';
import { MongoClient } from 'mongodb';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

type ExportCollectionApi = CtrlApi<typeof exportCollectionController>;
type ExportDatabaseApi = CtrlApi<typeof exportDatabaseController>;
type ImportCollectionApi = CtrlApi<typeof importCollectionController>;
type ImportIntoCollectionApi = CtrlApi<typeof importIntoCollectionController>;
type ImportDatabaseApi = CtrlApi<typeof importDatabaseController>;
type ExportQueryProgressApi = CtrlApi<typeof exportQueryProgressController>;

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

const jsonFile = () => join(tempDir, 'import-orders.json');
const csvFile = () => join(tempDir, 'import-orders.csv');
const tsvFile = () => join(tempDir, 'import-orders.tsv');

async function withMongo<T>(fn: (client: MongoClient) => Promise<T>): Promise<T> {
  const client = new MongoClient(MONGO_URI);
  try {
    await client.connect();
    return await fn(client);
  } finally {
    await client.close();
  }
}

/** How many times `path` crossed the wire — for the whole FILE (trap 31). */
function wireCalls(path: string): number {
  return harness.faults.observed.filter((op) => op.path === path).length;
}

/** Close whatever modal is open, so the next case constructs a fresh member. */
async function closeModal(id: string, h: IntegrationHarness = harness): Promise<void> {
  if (h.root.api.modal.api.peek() === null) return;
  h.fakes.deps.modals?.close(id);
  await waitFor(() => h.root.api.modal.api.peek() === null, { label: `${id} disposed` });
}

/** Wait for the long task to close the modal, which is how these five report success. */
async function waitForSelfClose(h: IntegrationHarness = harness): Promise<void> {
  await waitFor(() => h.root.api.modal.api.peek() === null, {
    label: 'the modal closing itself',
    timeoutMs: 30_000
  });
}

beforeAll(async () => {
  fixture = await seedDatabase('datatransfer', {
    [COLLECTION]: SEED,
    [SECOND]: [{ _id: 'i1', total: 5 }]
  });
  tempDir = mkdtempSync(join(tmpdir(), 'monghoul-transfer-'));
  await installModalCatalog();
  harness = await createIntegrationHarness();
  target = await arrangeConnection(harness, {
    label: 'data-transfer',
    dbName: fixture.dbName,
    collectionName: COLLECTION
  });
  // The database export modal reads the collection list off the synced tree, so both
  // collections have to be there.
  await refreshCollections(harness.trpc, target.connectionId, fixture.dbName);
  await harness.root.api.refetchConnections();
}, 180_000);

beforeEach(() => {
  harness.faults.clear();
  harness.fakes.toasts.length = 0;
  harness.fakes.dialog.nextSaveFile = join(tempDir, 'default.json');
  harness.fakes.dialog.nextOpenFile = join(tempDir, 'default.json');
  harness.fakes.dialog.nextOpenDirectory = tempDir;
});

/**
 * Empty the stack after every case, whatever it left behind. `close(id)` pops only that id, so a
 * case that fails before its own close leaves its modal open, and every later `closeModal()` or
 * `waitForSelfClose()` then times out: three failing assertions would show as twelve reds.
 */
afterEach(async () => {
  harness.fakes.deps.modals?.closeAll();
  await waitFor(() => harness.root.api.modal.api.peek() === null, {
    label: 'an empty modal stack'
  });
});

afterAll(async () => {
  resetModalCatalog();
  await harness?.dispose();
  await stopSharedSidecar();
  await fixture?.drop();
  rmSync(tempDir, { recursive: true, force: true });
});

describe('exporting a collection', () => {
  const open = async (prefillTarget?: { connectionId: string; dbName: string }) =>
    await openModal<ExportCollectionApi, 'export-collection'>(harness, 'export-collection', {
      connectionId: target.connectionId,
      dbName: fixture.dbName,
      collectionName: COLLECTION,
      ...(prefillTarget ? { prefillTarget } : {})
    });

  it('keeps the file path in step with the destination and the compression box', async () => {
    const modal = await open();
    // No prefilled target means the file half, and nothing to export until a path is chosen.
    expect(modal.destination.peek()).toBe('json');
    expect(modal.canExport.peek()).toBe(false);

    const jsonPath = join(tempDir, 'orders.json');
    harness.fakes.dialog.nextSaveFile = jsonPath;
    await modal.handleBrowseFile();
    expect(harness.fakes.dialog.savedFile.at(-1)?.fileType).toBe('json');
    expect(modal.filePath.peek()).toBe(jsonPath);
    expect(modal.canExport.peek()).toBe(true);

    // The pick's grant covers the path the user chose, so a compression toggle clears the pick
    // rather than rewriting its extension. A toggle to the value already held
    // keeps it.
    modal.setCompress(false);
    expect(modal.filePath.peek()).toBe(jsonPath);
    modal.setCompress(true);
    expect([modal.filePath.peek(), modal.canExport.peek()]).toEqual(['', false]);

    // A compressed export asks the dialog for the compound extension.
    await modal.handleBrowseFile();
    expect(harness.fakes.dialog.savedFile.at(-1)?.fileType).toBe('json.gz');
    expect(modal.filePath.peek()).toBe(jsonPath);
    modal.setCompress(false);

    // Changing the destination drops the path, since a CSV path is not a JSON one…
    modal.handleDestinationChange('csv');
    expect(modal.destination.peek()).toBe('csv');
    expect(modal.filePath.peek()).toBe('');
    await modal.handleBrowseFile();
    expect(harness.fakes.dialog.savedFile.at(-1)?.fileType).toBe('csv');
    // …and re-choosing the destination it already has changes nothing.
    modal.handleDestinationChange('csv');
    expect(modal.filePath.peek()).not.toBe('');

    // A cancelled dialog leaves the path exactly as it was.
    const chosen = modal.filePath.peek();
    harness.fakes.dialog.nextSaveFile = null;
    await modal.handleBrowseFile();
    expect(modal.filePath.peek()).toBe(chosen);

    await closeModal('export-collection');
  }, 60_000);

  it('writes a real JSON file through the sidecar and closes when the task ends', async () => {
    const modal = await open();
    const path = join(tempDir, 'orders-export.json');
    harness.fakes.dialog.nextSaveFile = path;
    await modal.handleBrowseFile();
    modal.limit.set('2');
    modal.filter.set('{ "region": "eu" }');
    modal.prettyPrint.set(true);

    void modal.handleExport();
    await waitFor(() => modal.isExporting.peek() === true, { label: 'the export starting' });
    expect(modal.exportProgress.peek()?.description).toBe('Starting export...');

    await waitForSelfClose();
    expect(existsSync(path)).toBe(true);
    const written = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>[];
    // The filter and the limit both reached the sidecar: two `eu` documents, not three.
    expect(written).toHaveLength(2);
    expect(written.every((doc) => doc['region'] === 'eu')).toBe(true);
  }, 90_000);

  it('exports CSV with the delimiter the form holds', async () => {
    const modal = await open();
    modal.handleDestinationChange('csv');
    const path = join(tempDir, 'orders-export.csv');
    harness.fakes.dialog.nextSaveFile = path;
    await modal.handleBrowseFile();
    modal.csvDelimiter.set(';');

    void modal.handleExport();
    await waitForSelfClose();

    const text = readFileSync(path, 'utf8');
    expect(text.split('\n')[0]).toContain(';');
    expect(text).toContain('o1');
  }, 90_000);

  it('refuses an export with no file chosen — after starting the task', async () => {
    const modal = await open();
    expect(modal.filePath.peek()).toBe('');

    await modal.handleExport();

    // The quirk this pins: `start()` runs before the validation, so the bar flashes on and off.
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'Please select a file location'
    });
    expect(modal.isExporting.peek()).toBe(false);
    expect(harness.root.api.modal.api.peek()).not.toBeNull();

    await closeModal('export-collection');
  }, 60_000);

  it('opens straight into the copy form when a target is prefilled, and copies', async () => {
    // "Copy Collection" from a context menu — `prefillTarget` sets the destination at
    // construction.
    const modal = await open({ connectionId: target.connectionId, dbName: fixture.dbName });
    expect(modal.destination.peek()).toBe('collection');
    expect(modal.targetConnectionId.peek()).toBe(target.connectionId);
    expect(modal.targetDbName.peek()).toBe(fixture.dbName);
    expect(modal.targetCollectionName.peek()).toBe(COLLECTION);
    expect(modal.canExport.peek()).toBe(true);
    // The dropdowns are built off the connection tree.
    expect(modal.connectionOptions.peek()).toEqual([
      { value: target.connectionId, label: 'data-transfer' }
    ]);
    expect(modal.targetDatabaseOptions.peek().map((option) => option.value)).toContain(
      fixture.dbName
    );

    // The empty-target guard, which only this destination can reach.
    modal.targetCollectionName.set('');
    await modal.handleExport();
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'Please enter a target collection name'
    });

    // And the write itself, with the upsert mode and the indexes.
    modal.targetCollectionName.set('orders_copy_prefilled');
    modal.writeMode.set('upsert');
    modal.toggleCopyIndexes();
    expect(modal.copyIndexes.peek()).toBe(true);
    void modal.handleExport();
    await waitForSelfClose();
    const copied = await withMongo((client) =>
      client.db(fixture.dbName).collection('orders_copy_prefilled').countDocuments({})
    );
    expect(copied).toBe(SEED.length);
  }, 90_000);
});

describe('exporting a database', () => {
  const open = async () =>
    await openModal<ExportDatabaseApi, 'export-database'>(harness, 'export-database', {
      connectionId: target.connectionId,
      dbName: fixture.dbName
    });

  it('selects, searches and de-selects the collections it found', async () => {
    const modal = await open();
    expect(modal.mode.peek()).toBe('files');
    // The list comes off the database's cached list, sorted. The modal reads
    // it after it opens.
    await waitFor(() => modal.availableCollections.peek().length > 0, {
      label: 'the cached collection list'
    });
    expect(modal.availableCollections.peek()).toEqual([COLLECTION, SECOND].sort());
    // Everything is selected by default — the state is the EXCLUSIONS, so an empty exclusion set
    // is "all", which is what lets the export omit the list entirely.
    expect(modal.allSelected.peek()).toBe(true);
    expect(modal.canExport.peek()).toBe(false); // no directory yet

    modal.toggleCollection(SECOND);
    expect(modal.allSelected.peek()).toBe(false);
    expect([...modal.selectedCollections.peek()]).toEqual([COLLECTION]);
    modal.toggleCollection(SECOND);
    expect(modal.allSelected.peek()).toBe(true);

    modal.deselectAll();
    expect(modal.selectedCollections.peek().size).toBe(0);
    // Nothing selected is nothing to export, whatever the directory says.
    expect(modal.canExport.peek()).toBe(false);
    modal.selectAll();
    expect(modal.allSelected.peek()).toBe(true);

    // The search filters the list without changing the selection.
    modal.collectionSearch.set('inv');
    expect(modal.filteredCollections.peek()).toEqual([SECOND]);
    modal.collectionSearch.set('   ');
    expect(modal.filteredCollections.peek()).toEqual([COLLECTION, SECOND].sort());
    modal.collectionSearch.set('');

    const dir = join(tempDir, 'db-export');
    mkdirSync(dir, { recursive: true });
    harness.fakes.dialog.nextOpenDirectory = dir;
    await modal.browseDirectory();
    expect(modal.dirPath.peek()).toBe(dir);
    expect(modal.canExport.peek()).toBe(true);

    // A cancelled directory dialog leaves the choice alone.
    harness.fakes.dialog.nextOpenDirectory = null;
    await modal.browseDirectory();
    expect(modal.dirPath.peek()).toBe(dir);

    await closeModal('export-database');
  }, 60_000);

  it('refuses both modes with nothing to write to', async () => {
    const modal = await open();
    await modal.handleExport();
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'Please select a directory to export to'
    });

    modal.mode.set('database');
    modal.targetDbName.set('');
    await modal.handleExport();
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'Please enter a target database name'
    });
    // Neither guard started a task.
    expect(modal.isExporting.peek()).toBe(false);

    await closeModal('export-database');
  }, 60_000);
});

describe('importing into a collection', () => {
  beforeAll(() => {
    writeFileSync(
      jsonFile(),
      JSON.stringify([
        { name: 'imported-1', qty: 1 },
        { name: 'imported-2', qty: 2 }
      ])
    );
    writeFileSync(csvFile(), 'name,qty\ncsv-1,1\ncsv-2,2\n');
    writeFileSync(tsvFile(), 'name\tqty\ntsv-1\t1\n');
  });

  it('detects the format from the file it was handed, and suggests a name', async () => {
    const modal = await openModal<ImportCollectionApi, 'import-collection'>(
      harness,
      'import-collection',
      { connectionId: target.connectionId, dbName: fixture.dbName }
    );
    expect(modal.canImport.peek()).toBe(false);

    harness.fakes.dialog.nextOpenFile = csvFile();
    await modal.browseFile();
    expect(modal.filePath.peek()).toBe(csvFile());
    // The extension picks the format, and the BASENAME suggests the collection — the regression
    // case for the fix beside it: `extractCollectionName` split on `/` only, so on Windows
    // (where the dialog answers a backslash path) the suggestion was the entire path.
    expect(modal.form.format.peek()).toBe('csv');
    expect(modal.collectionName.peek()).toBe('import-orders');
    expect(modal.canImport.peek()).toBe(true);

    // A `.tsv` also sets the delimiter, which is the one format-specific side effect.
    harness.fakes.dialog.nextOpenFile = tsvFile();
    await modal.browseFile();
    expect(modal.form.csvDelimiter.peek()).toBe('\t');
    // …and a name the user already typed is never overwritten by a later pick.
    modal.collectionName.set('typed-by-hand');
    harness.fakes.dialog.nextOpenFile = jsonFile();
    await modal.browseFile();
    expect(modal.form.format.peek()).toBe('json');
    expect(modal.collectionName.peek()).toBe('typed-by-hand');

    // A cancelled dialog changes nothing at all.
    harness.fakes.dialog.nextOpenFile = null;
    await modal.browseFile();
    expect(modal.filePath.peek()).toBe(jsonFile());

    // The format switch takes every format.
    modal.onFormatChange('excel');
    expect(modal.form.format.peek()).toBe('excel');
    modal.onFormatChange('csv');
    expect(modal.form.format.peek()).toBe('csv');

    await closeModal('import-collection');
  }, 60_000);

  it('imports a real JSON file into a new collection', async () => {
    const modal = await openModal<ImportCollectionApi, 'import-collection'>(
      harness,
      'import-collection',
      { connectionId: target.connectionId, dbName: fixture.dbName }
    );
    harness.fakes.dialog.nextOpenFile = jsonFile();
    await modal.browseFile();
    modal.collectionName.set('imported_json');

    void modal.handleImport();
    await waitFor(() => modal.isImporting.peek() === true, { label: 'the import starting' });
    await waitForSelfClose();

    const docs = await withMongo((client) =>
      client.db(fixture.dbName).collection('imported_json').find({}).toArray()
    );
    expect(docs).toHaveLength(2);
    expect(docs.map((doc) => doc['name']).sort()).toEqual(['imported-1', 'imported-2']);
  }, 90_000);

  it('imports CSV with a header, and refuses without a file or a name', async () => {
    const modal = await openModal<ImportCollectionApi, 'import-collection'>(
      harness,
      'import-collection',
      { connectionId: target.connectionId, dbName: fixture.dbName }
    );

    // Both guards first — neither starts a task.
    await modal.handleImport();
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'Please select a file to import'
    });
    harness.fakes.dialog.nextOpenFile = csvFile();
    await modal.browseFile();
    modal.collectionName.set('');
    await modal.handleImport();
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'Please enter a collection name'
    });
    expect(modal.isImporting.peek()).toBe(false);

    modal.collectionName.set('imported_csv');
    modal.form.csvHasHeader.set(true);
    modal.form.typeInference.set(true);
    void modal.handleImport();
    await waitForSelfClose();

    const docs = await withMongo((client) =>
      client.db(fixture.dbName).collection('imported_csv').find({}).toArray()
    );
    expect(docs).toHaveLength(2);
    // Type inference turned the CSV's text into a number.
    expect(typeof docs[0]?.['qty']).toBe('number');
  }, 90_000);

  it('appends to an existing collection through the into-collection modal', async () => {
    const modal = await openModal<ImportIntoCollectionApi, 'import-into-collection'>(
      harness,
      'import-into-collection',
      {
        connectionId: target.connectionId,
        dbName: fixture.dbName,
        collectionName: SECOND
      }
    );
    // The collection is fixed here — that is the whole difference from the modal above.
    expect(modal.collectionName).toBe(SECOND);
    expect(modal.canImport.peek()).toBe(false);

    harness.fakes.dialog.nextOpenFile = jsonFile();
    await modal.browseFile();
    expect(modal.canImport.peek()).toBe(true);

    void modal.handleImport();
    await waitForSelfClose();

    const docs = await withMongo((client) =>
      client.db(fixture.dbName).collection(SECOND).find({}).toArray()
    );
    // One seeded document plus the two imported ones.
    expect(docs).toHaveLength(3);
  }, 90_000);

  it('appends a TSV, and refuses an empty file path', async () => {
    const modal = await openModal<ImportIntoCollectionApi, 'import-into-collection'>(
      harness,
      'import-into-collection',
      {
        connectionId: target.connectionId,
        dbName: fixture.dbName,
        collectionName: SECOND
      }
    );
    // The guard first — this modal's collection is fixed, so the file is the only thing missing.
    await modal.handleImport();
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'Please select a file to import'
    });

    // A cancelled dialog leaves the empty path, and a `.tsv` sets both the format and the tab
    // delimiter — the CSV arm of the same switch the JSON case took.
    harness.fakes.dialog.nextOpenFile = null;
    await modal.browseFile();
    expect(modal.filePath.peek()).toBe('');
    harness.fakes.dialog.nextOpenFile = tsvFile();
    await modal.browseFile();
    expect(modal.form.format.peek()).toBe('csv');
    expect(modal.form.csvDelimiter.peek()).toBe('	');
    modal.form.csvHasHeader.set(true);

    void modal.handleImport();
    await waitForSelfClose();
    const docs = await withMongo((client) =>
      client.db(fixture.dbName).collection(SECOND).find({ name: 'tsv-1' }).toArray()
    );
    expect(docs).toHaveLength(1);
  }, 90_000);

  it('scans a directory before it will import a database', async () => {
    const dir = join(tempDir, 'db-import');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'alpha.json'), JSON.stringify([{ _id: 'a1', v: 1 }]));
    writeFileSync(join(dir, 'beta.json'), JSON.stringify([{ _id: 'b1', v: 2 }]));

    const modal = await openModal<ImportDatabaseApi, 'import-database'>(
      harness,
      'import-database',
      { connectionId: target.connectionId, dbName: '' }
    );
    // Opened with no database, so the selector is offered — and its options come off the tree.
    expect(modal.showDbSelector).toBe(true);
    expect(modal.availableDatabases.peek()).toContain(fixture.dbName);
    expect(modal.canImport.peek()).toBe(false);

    // The guards, before anything is chosen.
    await modal.handleImport();
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'Please select a directory containing files to import'
    });

    // A cancelled directory dialog leaves the empty path, so the guard above still applies.
    harness.fakes.dialog.nextOpenDirectory = null;
    await modal.browseDirectory();
    expect(modal.dirPath.peek()).toBe('');

    harness.fakes.dialog.nextOpenDirectory = dir;
    await modal.browseDirectory();
    // The scan is a real query keyed on the directory AND the format — two files, two
    // collections-to-be.
    await waitFor(() => (modal.dirScan.data.peek()?.count ?? 0) === 2, {
      label: 'the directory scan'
    });
    expect(modal.canImport.peek()).toBe(false); // still no database name

    modal.dbName.set('');
    await modal.handleImport();
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'Please enter or select a database name'
    });

    modal.dbName.set(`${fixture.dbName}_imported`);
    expect(modal.canImport.peek()).toBe(true);

    // A format change re-keys the scan, and these files are not CSV.
    modal.form.format.set('csv');
    await waitFor(() => (modal.dirScan.data.peek()?.count ?? 0) === 0, {
      label: 'the re-keyed scan'
    });
    expect(modal.canImport.peek()).toBe(false);

    await closeModal('import-database');
  }, 90_000);
});

describe('the streaming query-export progress modal (P · S · E)', () => {
  /**
   * The one modal in this folder whose job is started by REACT, not by its own construction:
   * `index.tsx` calls `startExport()` behind a `startedRef`, because a construction-time start
   * would enqueue the export twice under StrictMode (the note at the top of its controller). So
   * every case here opens the modal and then calls `startExport()` itself — which is why the
   * controller sat at 0% while `resultViewer.client.integration.test.ts` had already proven the OPEN.
   */
  let exportTabId: string;

  const open = async (
    format: 'json' | 'csv' | 'xlsx',
    filePath: string,
    options?: {
      jsonFormat?: 'array' | 'ndjson';
      prettyPrint?: boolean;
      ejsonMode?: 'canonical' | 'relaxed';
    },
    tabId = exportTabId
  ) =>
    await openModal<ExportQueryProgressApi, 'export-query-progress'>(
      harness,
      'export-query-progress',
      {
        tabId,
        format,
        filePath,
        grant: await harness.sidecar.grant(filePath, 'write'),
        ...(options ? { options } : {})
      }
    );

  beforeAll(async () => {
    // A real query tab: `export.exportQuery` re-runs the tab's PERSISTED code server-side, so
    // there is no export without one.
    exportTabId = await openCollectionTab(harness, target);
  }, 60_000);

  it('streams the tab’s own query to disk and closes itself when the task ends', async () => {
    const filePath = join(tempDir, 'streamed.json');
    const modal = await open('json', filePath);
    expect(modal.format).toBe('json');
    expect(modal.filePath).toBe(filePath);
    expect(modal.modalId).toBe('export-query-progress');
    expect(modal.isRunning.peek()).toBe(false);
    expect(modal.progress.peek()).toBeNull();
    // Cancelling before there is anything to cancel is a no-op that never reaches the wire —
    // `longTask.cancel`'s `id === null` guard.
    const cancelsBefore = wireCalls('operations.cancelTask');
    modal.cancel();
    expect(wireCalls('operations.cancelTask')).toBe(cancelsBefore);

    await modal.startExport();
    // The seed `start()` set is what the bar shows until the first poll answers.
    expect(modal.isRunning.peek()).toBe(true);
    expect(modal.progress.peek()).toEqual({ progress: 0, description: 'Starting export…' });

    // The task's terminal status closes the modal 500ms later — this modal closes on `failed`
    // and `cancelled` as well as `completed`, so an export that dies does not leave a stuck bar.
    await waitForSelfClose();
    await waitFor(() => existsSync(filePath), { label: 'the exported file' });
    const written = JSON.parse(readFileSync(filePath, 'utf8')) as unknown[];
    expect(written).toHaveLength(SEED.length);
    // A real success toast, broadcast by the sidecar's own operation registry.
    expect(harness.fakes.toasts.some((toast) => toast.message === 'Export to JSON completed')).toBe(
      true
    );
  }, 90_000);

  it('passes the options it was opened with through to the sidecar', async () => {
    const filePath = join(tempDir, 'streamed.ndjson');
    // The other arm of `props.options ?? {}` — omitted above, supplied here, and the FORMAT of
    // the file on disk is what proves it crossed the wire rather than being dropped.
    const modal = await open('json', filePath, { jsonFormat: 'ndjson', prettyPrint: false });
    await modal.startExport();
    await waitForSelfClose();

    await waitFor(() => existsSync(filePath), { label: 'the exported file' });
    const lines = readFileSync(filePath, 'utf8').trim().split('\n');
    expect(lines).toHaveLength(SEED.length);
    expect(JSON.parse(lines[0]!)).toHaveProperty('_id');
  }, 90_000);

  it('reports an enqueue the sidecar refuses, and closes rather than hanging', async () => {
    // E, not F: a progress modal opened for a tab that is not a query tab is a real refusal
    // (`exportQuery` → `tab?.type !== 'query'` → NOT_FOUND), and it is the one failure here that
    // does not go through `trpcMutation` — the controller toasts, resets the task, and closes,
    // because a progress dialog for a job that never started is just a stuck bar.
    const markdown = await harness.trpc.tab.addMarkdown.mutate({
      title: 'not a query',
      content: '# notes'
    });
    const filePath = join(tempDir, 'never-written.json');
    const modal = await open('json', filePath, undefined, markdown.id);

    await modal.startExport();
    // The sidecar's refusal travels as the toast's `detail`, not inside its message.
    expect(harness.fakes.toasts.at(-1)).toMatchObject({ level: 'error', message: 'Export failed' });
    expect(harness.fakes.toasts.at(-1)?.detail).toContain(markdown.id);
    expect(modal.isRunning.peek()).toBe(false);
    expect(modal.progress.peek()).toBeNull();
    await waitFor(() => harness.root.api.modal.api.peek() === null, {
      label: 'the modal closing itself'
    });
    expect(existsSync(filePath)).toBe(false);
  }, 90_000);
});
