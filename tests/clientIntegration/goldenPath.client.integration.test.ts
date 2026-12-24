/**
 * The golden path: connect → sidebar tree → collection tab → execute → edit → the document
 * actually changes in MongoDB.
 *
 * Every UI step is a CONTROLLER COMMAND (`sidebar.onItemClick`, `sidebar.onItemDoubleClick`,
 * `queryToolbar.onExecute`, the result viewer's inline-edit methods), driven exactly as a click
 * drives them. Only the world is arranged over the wire: the Mongo fixture through the driver,
 * the connection row through the tRPC client. Nothing here refetches or invalidates anything by
 * hand; every observation waits for the tree to move on its own.
 *
 * The last assertion is the one that makes this an integration test rather than a
 * simulation: the edited document is read back **out of MongoDB with the driver**.
 *
 * Needs `mongodb-plain` (docker/docker-compose.test.yml, 27025) and
 * `bun run test:client:integration`.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExportTarget } from '@renderer/results/components/exportResultDropdown/exportResultDropdown.types';
import { encodeTreeId } from '@renderer/utils/treeIds';
import {
  cachedNames,
  refreshCollections,
  refreshDatabases
} from '@tests/clientIntegration/catalogReads';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor,
  waitForServer
} from '@tests/clientIntegration/harness';
import { MONGO_URI, type SeededCollection, seedCollection } from '@tests/clientIntegration/mongo';
import { addConnection } from '@tests/clientIntegration/profileRoutes';
import { MongoClient } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const COLLECTION = 'orders';
/**
 * What `onExportLoaded` takes: the format to write and the label for its toast. It used
 * to take the view's whole `EXPORT_OPTIONS` row, `icon: React.ComponentType` included, so
 * this fixture had to fabricate a component to call a command that never reads one.
 */
const JSON_OPTION: ExportTarget = { format: 'json', label: 'JSON' };
const SEED = [
  { _id: 'o1', customer: 'ada', total: 120, status: 'open' },
  { _id: 'o2', customer: 'grace', total: 40, status: 'open' },
  { _id: 'o3', customer: 'linus', total: 999, status: 'closed' }
];

let fixture: SeededCollection;
let harness: IntegrationHarness;

beforeAll(async () => {
  fixture = await seedCollection('golden', COLLECTION, SEED);
  harness = await createIntegrationHarness();
}, 90_000);

afterAll(async () => {
  await harness?.dispose();
  await stopSharedSidecar();
  await fixture?.drop();
});

describe('the golden path, through the controller tree', () => {
  let connectionId: string;
  let tabId: string;

  it('1. adds a connection and the sidebar sees it', async () => {
    const app = harness.root;
    const sidebar = app.api.ensureSidebar();
    await waitFor(() => app.api.isConnectionsLoading.peek() === false, {
      label: 'connections load'
    });

    const created = await addConnection(harness.trpc, {
      name: 'golden-path',
      uri: MONGO_URI
    });
    connectionId = created.id;

    // The tRPC `addConnection` broadcasts NOTHING — by design: the writer refreshes its own
    // window (`connectionModal.controller.ts:478` calls `connectionsQuery.invalidate()`),
    // while the MCP tool, which has no window, broadcasts `connectionTree:invalidate`
    // instead (`mcp/tools/connectionTools.ts:65`). Arranging the row over the wire skips
    // the modal, so the refresh has to be asked for here — through the app's own accessor,
    // not a hand-rolled invalidation.
    await app.api.refetchConnections();

    await waitFor(() => sidebar.connections.peek()?.some((c) => c.id === connectionId) === true, {
      label: 'connection in the tree'
    });
    expect(sidebar.hasConnections.peek()).toBe(true);
  });

  it('2. connects, and the status dot goes online', async () => {
    const sidebar = harness.root.api.ensureSidebar();
    await harness.trpc.connectionTree.connect.mutate({ connectionId });

    await waitFor(() => sidebar.connectionStatuses.peek()?.[connectionId] === 'online', {
      label: 'connectionStatus:changed'
    });
  });

  it('3. syncs the databases and collections, and the cache the tree reads holds both', async () => {
    // The catalog routes the tree reads: a list listed on the server, then
    // the same list read from the cache.
    await refreshDatabases(harness.trpc, connectionId);
    await waitForServer(
      async () => (await cachedNames(harness.trpc, connectionId)).includes(fixture.dbName),
      { label: 'database in the cache' }
    );

    await refreshCollections(harness.trpc, connectionId, fixture.dbName);
    await waitForServer(
      async () =>
        (await cachedNames(harness.trpc, connectionId, fixture.dbName)).includes(COLLECTION),
      { label: 'collection in the cache' }
    );
  });

  it('4. expands the connection and the database, as two clicks would', async () => {
    const sidebar = harness.root.api.ensureSidebar();
    const connectionNode = `connection:${connectionId}`;
    const dbNode = encodeTreeId('db', connectionId, fixture.dbName);

    sidebar.onItemClick(connectionNode);
    sidebar.onItemClick(dbNode);

    expect(sidebar.expandedItems.peek()).toContain(connectionNode);
    expect(sidebar.expandedItems.peek()).toContain(dbNode);
    // A second click on the same node collapses it — the branch the handler's ternary is.
    sidebar.onItemClick(dbNode);
    expect(sidebar.expandedItems.peek()).not.toContain(dbNode);
  });

  it('5. double-clicks the collection and the tree owns a query tab for it', async () => {
    const app = harness.root;
    const sidebar = app.api.ensureSidebar();
    const leaf = encodeTreeId('collection', connectionId, fixture.dbName, COLLECTION);

    await sidebar.onItemDoubleClick(leaf);

    // The tab is created by the sidecar, announced by `workspace:tab-added`, and the
    // collection derives its members from the structure — so a member appearing here means
    // the whole write → push → shell → collection chain ran.
    await waitFor(() => app.api.tabs.size.peek() === 1, { label: 'tab member' });
    const item = app.api.tabs.items.peek()[0]!;
    tabId = item.key;
    expect(app.api.shell.peek()?.tabMeta[tabId]?.title).toContain(COLLECTION);
  });

  it('6. executes the tab’s query and the result viewer holds the documents', async () => {
    const member = harness.root.api.tabs.get(tabId);
    expect(member).toBeDefined();
    if (!member || !('queryToolbar' in member)) throw new Error('not a query tab member');

    // The default code the sidebar seeded (`db.orders.find()`); the toolbar falls back to
    // the record's code when no editor buffer has been seeded, which is the headless case.
    await member.queryToolbar.onExecute();

    // `executeTab` resolves as soon as the sidecar accepts the operation; the RESULT arrives
    // on `tab:execute-complete`. Before slice 2 moved the listener into the tree, this line
    // could not be written at all.
    await waitFor(() => member.resultViewer.documentCount.peek() === SEED.length, {
      label: 'execute-complete push'
    });
    expect(member.resultViewer.collectionName.peek()).toBe(COLLECTION);
    expect(member.resultViewer.isEditable.peek()).toBe(true);
  });

  it('7. edits a field through the viewer and MongoDB has the new value', async () => {
    const member = harness.root.api.tabs.get(tabId);
    if (!member || !('resultViewer' in member)) throw new Error('not a query tab member');
    const viewer = member.resultViewer;

    // WHICH document row 0 is matters, and it is not the insertion order: the default query
    // the sidebar seeds is `.find({}).sort({ _id: -1 }).limit(100)`
    // (`shared/snippetDefaults.ts:15-19`), so the newest `_id` is first. Read the id off the
    // viewer's own record rather than assuming — that also pins the property that matters
    // (the edit targets the document the user is looking at, not an index into the fixture).
    const docs = viewer.tab.peek().result?.value as Record<string, unknown>[];
    const targetId = docs[0]?.['_id'] as string;
    expect(targetId).toBe('o3');

    /**
     * Where the result stands, sampled at every await in this step.
     *
     * On CI the tab body's `result` can be `undefined` by the end of this step, and steps 8 and 9
     * then fail with it (no result, no export dropdown). The trace says at which await it goes. The
     * likely cause is a push seeding the cache with a structure-shaped tab, which `workspace.get()`
     * builds WITHOUT the `tab_results` join on purpose.
     */
    const trace: string[] = [];
    const sample = (where: string) => {
      const body = viewer.tab.peek();
      trace.push(`${where}=${body?.result === undefined ? 'GONE' : 'present'}`);
    };
    sample('before-edit');

    // The inline-edit machine, driven the way a table cell click drives it: the path is
    // `doc[<index>].<field>`, which is what `handleSaveAndClose` parses back out.
    viewer.onValueEdit('doc[0].status', 'closed');
    await waitFor(() => viewer.editingState.peek() !== null, { label: 'edit started' });

    viewer.onEditValueChange('shipped');
    harness.fakes.toasts.length = 0;
    await viewer.onSaveAndClose();

    await waitFor(() => viewer.editingState.peek() === null, { label: 'edit closed' });
    sample('after-save');
    // Every early bail-out in `handleSaveAndClose` announces itself with a warning toast
    // (no collection, no `_id`, a declined write-protection confirm), and the success path
    // says "Saved" — so the toast list is the cheapest proof of WHICH path ran.
    expect(harness.fakes.toasts).toEqual([
      { level: 'success', message: 'Saved', duration: undefined }
    ]);

    // The point of the whole file: the document really changed, in MongoDB, read back with
    // the driver rather than off any signal the app owns — and ONLY that document did.
    const client = new MongoClient(MONGO_URI);
    try {
      await client.connect();
      const all = await client
        .db(fixture.dbName)
        .collection(COLLECTION)
        .find({})
        .sort({ _id: 1 })
        .toArray();
      expect(all.map((d) => [d['_id'], d['status']])).toEqual([
        ['o1', 'open'],
        ['o2', 'open'],
        ['o3', 'shipped']
      ]);
      expect(targetId).toBe('o3');
    } finally {
      await client.close();
    }
    sample('after-mongo-read');

    // The optimistic display patch: the controller writes `tabGetQuery` itself, so the cached body
    // carries the new value here, and this file covers the optimistic half as well as the server
    // half.
    //
    // Read the body ONCE and assert on it in named steps rather than chaining through `!`. A
    // chained `viewer.tab.peek().result!.value` that throws says the result is missing but nothing
    // about WHAT the body became; the message below names it.
    const bodyAfterEdit = viewer.tab.peek();
    expect(bodyAfterEdit, 'the tab body vanished entirely after the inline edit').toBeDefined();

    sample('final');
    expect(
      bodyAfterEdit.result,
      `the tab body lost its result between the start of this step and here. ` +
        `Trace: ${trace.join(' → ')}. ` +
        `Body keys: [${Object.keys(bodyAfterEdit).join(', ')}]. ` +
        `code=${JSON.stringify(bodyAfterEdit.code)?.slice(0, 60)} ` +
        `id=${bodyAfterEdit.id}`
    ).toBeDefined();
    // **`'shipped'`, not `'closed'`.** The controller writes `tabGetQuery` itself, so the row the
    // user is looking at agrees with the database without waiting for a re-run, as it does in the
    // real window.
    expect((bodyAfterEdit.result!.value as Record<string, unknown>[])[0]?.['status']).toBe(
      'shipped'
    );
  });

  it('8. exports the loaded documents and the sidecar writes the file', async () => {
    const member = harness.root.api.tabs.get(tabId);
    if (!member || !('resultViewer' in member)) throw new Error('not a query tab member');
    const viewer = member.resultViewer;

    // The dropdown is an `attachWhen` child, gated on the same conjuncts its button's JSX is
    // (`showResultHeader`, the `resultHeader.export` debloater, a truthy result, not-small) —
    // so it exists only because step 6 actually produced a result.
    const dropdown = viewer.exportDropdown.peek();
    expect(dropdown).not.toBeNull();
    if (!dropdown) return;

    // THE ONE PLACE THIS FILE PLAYS THE BRIDGE. The dropdown's inputs are pushed and its close
    // command is a pushed command, so a headless root has to supply them, with values taken from
    // the tree's own signals, not invented.
    dropdown.setData(viewer.tab.peek().result?.value);
    dropdown.setDocumentCount(viewer.documentCount.peek());
    // The tab and the operation of the result shown: the loaded export names both.
    dropdown.setTabId(viewer.tab.peek().id);
    dropdown.setResultOperationId(viewer.tab.peek().result?.operationId ?? null);
    dropdown.setTabTitle('golden-export');
    dropdown.setRequestClose(() => {});

    const dir = mkdtempSync(join(tmpdir(), 'monghoul-export-'));
    const target = join(dir, 'orders.json');
    harness.fakes.dialog.nextSaveFile = target;
    harness.fakes.toasts.length = 0;

    try {
      await dropdown.onExportLoaded(JSON_OPTION);

      // The dialog was asked with the format and a generated base name, and the sidecar
      // wrote the file the dialog answered with — real fs, through the export procedure.
      expect(harness.fakes.dialog.savedFile.at(-1)?.fileType).toBe('json');
      expect(existsSync(target)).toBe(true);
      const written = JSON.parse(readFileSync(target, 'utf8')) as Record<string, unknown>[];
      expect(written).toHaveLength(SEED.length);
      expect(written.map((d) => d['_id']).sort()).toEqual(['o1', 'o2', 'o3']);
      expect(harness.fakes.toasts).toEqual([
        { level: 'success', message: 'Exported 3 documents to JSON', duration: undefined }
      ]);
      // The gauge is back to rest, whatever happened.
      expect(dropdown.isExporting.peek()).toBe(false);
      expect(dropdown.exportingFormat.peek()).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('9. a cancelled save dialog exports nothing and says nothing', async () => {
    // The cancel branch, which only a fake dialog can reach: `saveFile` resolving `null` must
    // leave the gauge untouched and produce no toast — the `result.cancelled` path.
    const member = harness.root.api.tabs.get(tabId);
    if (!member || !('resultViewer' in member)) throw new Error('not a query tab member');
    const dropdown = member.resultViewer.exportDropdown.peek();
    if (!dropdown) throw new Error('no export dropdown');

    harness.fakes.dialog.nextSaveFile = null;
    harness.fakes.toasts.length = 0;

    await dropdown.onExportLoaded(JSON_OPTION);

    expect(harness.fakes.toasts).toEqual([]);
    expect(dropdown.isExporting.peek()).toBe(false);
  });
});
