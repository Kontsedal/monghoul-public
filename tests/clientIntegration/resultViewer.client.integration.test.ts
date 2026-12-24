/**
 * The ResultViewer: the hub and its two blocks (`resultViewer.inlineEdit.ts`,
 * `resultViewer.documentActions.ts`) and the export dropdown. It reaches further than that,
 * because every document action generates its statement through `queryTab/utils/documentCodegen`
 * and every edit round-trips through `queryTab/utils/extendedJSON`.
 *
 *  - **S** all the way into Mongo: an inline edit becomes a real `updateOne`, a delete a real
 *    `deleteOne`/`deleteMany`, and the driver is asked afterwards whether it happened.
 *  - **C** for `clipboard` (both arms), `confirm` (the write-protection prompt) and `dialog`
 *    (the export save path and its cancel).
 *  - **P** for the export-all progress modal, opened through `deps.modals.openRegistry`.
 *  - **E** for the failure halves that have a real condition: an unsupported result type, a
 *    query with no single collection, a document with no `_id`.
 *  - **F** for the failures that have none: a rejected `tab.executeGenerated` is what puts
 *    an optimistically-edited cell back, and a rejected `tab.saveChartConfig` is the chart's
 *    error toast.
 *
 * **This file plays the bridge in one place** (`playBridge`), for the command the ResultViewer's
 * own bridge installs: `confirmDelete`, which is React's `useConfirm` rather than `deps.confirm`,
 * so the recorder here IS its stand-in. Without it the whole delete flow is unreachable.
 *
 * Needs `mongodb-plain` (docker/docker-compose.test.yml, 27025) and `bun run test:client:integration`.
 */

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { tabGetQuery } from '@renderer/data/queries/tab';
import type { TrpcClient } from '@renderer/platform/deps';
import type { ExportTarget } from '@renderer/results/components/exportResultDropdown/exportResultDropdown.types';
import type { ResultViewerApi } from '@renderer/results/resultViewer.controller';
import type { EditableType } from '@renderer/results/values/documentEdit';
import { ResultType, ViewType } from '@renderer/results/values/resultTypes';
import {
  arrangeConnection,
  type ConnectedCollection,
  executeQueryTab,
  openCollectionTab,
  queryTabMember,
  typeQueryCode
} from '@tests/clientIntegration/arrange';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor,
  waitForServer
} from '@tests/clientIntegration/harness';
import { MONGO_URI, type SeededCollection, seedDatabase } from '@tests/clientIntegration/mongo';
import {
  editConnection as editProfile,
  profileRecords
} from '@tests/clientIntegration/profileRoutes';
import { Decimal128, Long, MongoClient, ObjectId, UUID } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const COLLECTION = 'docs';

/**
 * Twenty-four documents with a field of every shape the edit machine converts between, and
 * `tier` deliberately low-cardinality so the schema analyser can call it an enum.
 */
const DOCS = Array.from({ length: 24 }, (_, i) => ({
  name: `doc-${String(i).padStart(2, '0')}`,
  qty: i,
  active: i % 2 === 0,
  tags: ['alpha', 'beta'],
  meta: { channel: i % 2 === 0 ? 'web' : 'retail', tier: i % 3 === 0 ? 'gold' : 'silver' },
  when: new Date(Date.UTC(2026, 0, (i % 28) + 1)),
  note: i % 4 === 0 ? null : `note ${i}`
}));

/**
 * A result whose documents belong to no single collection. The sidecar decides
 * `result.collectionName` from the collections the SANDBOX asked for (`dbProxy.ts:154-159`:
 * one means one, zero or several mean undefined) — so a `$lookup` does not qualify (the join
 * is the server's) and two `db.collection(…)` calls do.
 */
const CROSS_COLLECTION_CODE = `const a = await db.collection('${COLLECTION}').find({}).limit(2).toArray();
const b = await db.collection('scratch').find({}).limit(2).toArray();
return a.concat(b);`;

/**
 * One document for the edit machine's awkward corners, in a collection of its own so the
 * type-conversion saves below never move the twenty-four.
 *
 * `ratio` is the one value in the whole suite that reaches the client as `{$numberDouble}`:
 * relaxed extended JSON keeps that wrapper for NaN and Infinity ONLY (trap 21), which is what
 * makes `getEditType`'s `$numberDouble` arm reachable from a real result instead of a
 * hand-built one. `items` is an array OF OBJECTS, so a path through it (`items[0].sku`) walks
 * an array in the MIDDLE of the path rather than at its end.
 */
const EDGE_DOCS = [
  {
    name: 'edge-00',
    ratio: Number.NaN,
    price: Decimal128.fromString('9.99'),
    uid: new UUID(),
    nothing: null,
    items: [{ sku: 'first' }, { sku: 'second' }],
    counter: 7,
    big: 12,
    rate: 2.5,
    exact: 1.25,
    spare: 'keep',
    flagA: false,
    flagB: true,
    flagC: false,
    when: new Date(Date.UTC(2026, 2, 3))
  }
];

/** One document per `_id` shape `formatIdForDisplay` knows how to render. */
const MIXED_IDS = [
  { _id: 'a-string', kind: 'string' },
  { _id: 42, kind: 'number' },
  { _id: true, kind: 'boolean' },
  { _id: Long.fromString('9223372036854775807'), kind: 'long' },
  { _id: Decimal128.fromString('12.5'), kind: 'decimal' },
  { _id: new UUID(), kind: 'uuid' }
];

let fixture: SeededCollection;
let harness: IntegrationHarness;
let target: ConnectedCollection;
let tabId: string;
let bridge: BridgeRecorder;

// The bridge's two commands.

interface ConfirmDeleteRequest {
  title: string;
  message: string;
  confirmLabel?: string;
  idPreviews?: string[];
  remaining?: number;
  isProtected?: boolean;
  onTertiary?: () => void;
}

interface BridgeRecorder {
  deleteRequests: ConfirmDeleteRequest[];
  /** What the stand-in answers. `'tertiary'` runs `onTertiary` and answers `false`. */
  deleteAnswer: boolean | 'tertiary';
  patches: number;
  reset(): void;
}

/**
 * `confirmDelete`
 * stands in for React's `useConfirm` (the delete confirm carries JSX details, so it is NOT
 * `deps.confirm` — that is the one this file has to model).
 */
function playBridge(api: ResultViewerApi, id: string, trpc: TrpcClient): BridgeRecorder {
  const recorder: BridgeRecorder = {
    deleteRequests: [],
    deleteAnswer: true,
    patches: 0,
    reset() {
      recorder.deleteRequests.length = 0;
      recorder.deleteAnswer = true;
      recorder.patches = 0;
    }
  };
  // The optimistic patch is the CONTROLLER's own `tabGetQuery.write`, so counting the patches
  // needs a spy on the handle, and the write itself runs for real. The handle is the root's cached
  // one, `bindFor(trpc, …)`: the controller binds through the same call, so the spy sees its
  // writes.
  const handle = bindFor(trpc, tabGetQuery);
  const realWrite = handle.write.bind(handle);
  vi.spyOn(handle, 'write').mockImplementation(((...args: unknown[]) => {
    if (args[0] === id) recorder.patches += 1;
    return (realWrite as (...a: unknown[]) => unknown)(...args);
  }) as never);
  api.setConfirmDelete(async (request) => {
    recorder.deleteRequests.push(request as ConfirmDeleteRequest);
    if (recorder.deleteAnswer === 'tertiary') {
      (request as ConfirmDeleteRequest).onTertiary?.();
      return false;
    }
    return recorder.deleteAnswer;
  });
  return recorder;
}

function viewer(): ResultViewerApi {
  return queryTabMember(harness, tabId).resultViewer;
}

/** The documents as the viewer holds them — the app's own serialization. */
function documents(): Record<string, unknown>[] {
  return (viewer().tab.peek().result?.value ?? []) as Record<string, unknown>[];
}

/** Where the document called `name` sits in the loaded page right now. */
function indexOf(name: string): number {
  const at = documents().findIndex((doc) => doc['name'] === name);
  if (at === -1) throw new Error(`no document named ${name} in the result`);
  return at;
}

/**
 * Run `code` in the tab and wait for a result that belongs to THIS execution.
 *
 * `until` alone cannot say that when the previous case left the same result behind (trap 22),
 * so the wait also holds until the toolbar's `isExecuting` is down. `onExecute` sets that flag
 * before it returns, and the flag clears only when this execution has settled. Without it, a
 * Load More can start while this run is still on the wire, and the run's result lands last.
 */
async function run(code: string, until: () => boolean, label?: string): Promise<void> {
  await executeQueryTab(harness, tabId, {
    code,
    until: () => !queryTabMember(harness, tabId).queryToolbar.isExecuting.peek() && until(),
    label
  });
}

/** The one-document `edge` collection — the fixture for the edit machine's awkward corners. */
function runEdge(): Promise<void> {
  return run(
    `db.collection('edge').find({})`,
    () => documents()[0]?.['name'] === 'edge-00',
    'the edge document'
  );
}

/**
 * The twenty-four, sorted — what every case that borrowed another collection puts back.
 *
 * The `_id` belongs in the predicate: the `$project: { _id: 0 }` result one case leaves behind
 * has this collection's name AND this many documents, so without it the wait is satisfied by
 * the result it is trying to replace (trap 22), and the next edit refuses to open.
 */
function backToTheDocuments(): Promise<void> {
  return run(
    `db.collection('${COLLECTION}').find({}).sort({ name: 1 })`,
    () =>
      viewer().collectionName.peek() === COLLECTION &&
      viewer().documentCount.peek() === DOCS.length &&
      !!documents()[0]?.['_id'],
    'back to the documents'
  );
}

async function withMongo<T>(fn: (client: MongoClient) => Promise<T>): Promise<T> {
  const client = new MongoClient(MONGO_URI);
  try {
    await client.connect();
    return await fn(client);
  } finally {
    await client.close();
  }
}

/** The tabs the viewer's document actions open — each one carries generated code. */
async function openedTabCode(before: Set<string>): Promise<string> {
  await waitFor(() => harness.root.api.tabs.items.peek().some((item) => !before.has(item.key)), {
    label: 'the generated tab'
  });
  const added = harness.root.api.tabs.items.peek().find((item) => !before.has(item.key))!;
  const record = await harness.trpc.tab.get.query({ id: added.key });
  return record?.type === 'query' ? record.code : '';
}

const tabKeys = () => new Set(harness.root.api.tabs.items.peek().map((item) => item.key));

/**
 * Wait until the loaded documents stop changing.
 *
 * The only thing that rewrites them behind the test's back is the SSE stream, and there is no
 * event for "every queued event is delivered", so quiescence is the signal. Used before an
 * optimistic patch, which a push landing on top of would silently undo.
 */
async function settled(quietMs = 300, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let last = documents();
  let since = Date.now();
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 50));
    const now = documents();
    if (now !== last) {
      last = now;
      since = Date.now();
    } else if (Date.now() - since >= quietMs) {
      return;
    }
  }
  throw new Error('The loaded documents never stopped changing');
}

/** `waitFor` for a condition only the sidecar can answer (it takes a sync predicate). */

/** The tab row as the sidecar holds it, narrowed to the query kind. */
async function queryRecord() {
  const record = await harness.trpc.tab.get.query({ id: tabId });
  return record?.type === 'query' ? record : undefined;
}

/** Patch the connection row, then make the tree see it (`editConnection` broadcasts nothing). */
async function editConnection(patch: Record<string, unknown>): Promise<void> {
  const all = (await profileRecords(harness.trpc)) as unknown as Record<string, any>[];
  const row = all.find((c) => c['id'] === target.connectionId)!;
  await editProfile(harness.trpc, {
    id: target.connectionId,
    name: row['name'],
    uri: row['uri'],
    ...patch
  } as never);
  await harness.root.api.refetchConnections();
}

beforeAll(async () => {
  fixture = await seedDatabase('resultviewer', {
    [COLLECTION]: DOCS,
    mixedIds: MIXED_IDS,
    edge: EDGE_DOCS,
    scratch: DOCS.slice(0, 6)
  });
  harness = await createIntegrationHarness();
  target = await arrangeConnection(harness, {
    label: 'result-viewer',
    dbName: fixture.dbName,
    collectionName: COLLECTION
  });
  tabId = await openCollectionTab(harness, target);
  bridge = playBridge(viewer(), tabId, harness.trpc);

  await run(
    `db.collection('${COLLECTION}').find({}).sort({ name: 1 })`,
    () => viewer().documentCount.peek() === DOCS.length,
    'the seeded documents'
  );
}, 120_000);

afterAll(async () => {
  await harness?.dispose();
  await stopSharedSidecar();
  await fixture?.drop();
});

describe('what the hub derives from the record', () => {
  it('counts, paginates and decides what may be edited', async () => {
    const result = viewer();
    expect(result.resultType.peek()).toBe(ResultType.DOCUMENTS_LIST);
    expect(result.documentCount.peek()).toBe(DOCS.length);
    expect(result.collectionName.peek()).toBe(COLLECTION);
    expect(result.isEditable.peek()).toBe(true);
    // Every view the debloater leaves visible for a documents result.
    expect(result.supportedViews.peek()).toContain(ViewType.TABLE);
    expect(result.supportedViews.peek()).toContain(ViewType.TREE);

    // The page size is persisted, and a change resets to page one.
    result.onPageChange(2);
    expect(result.currentPage.peek()).toBe(2);
    result.onPageSizeChange(10);
    expect(result.pageSize.peek()).toBe(10);
    expect(result.currentPage.peek()).toBe(1);
    expect(result.totalPages.peek()).toBe(3);
    await waitForServer(async () => (await queryRecord())?.pageSize === 10, {
      label: 'tab.setPageSize'
    });
    result.onPageSizeChange(50);
  });

  it('counts a single document as one page, and an unsupported result as uneditable', async () => {
    const result = viewer();
    await run(
      `db.collection('${COLLECTION}').findOne({ name: 'doc-00' })`,
      () => result.resultType.peek() === ResultType.SINGLE_DOCUMENT,
      'a single document'
    );
    expect(result.documentCount.peek()).toBe(1);
    expect(result.totalPages.peek()).toBe(1);
    expect(result.isEditable.peek()).toBe(true);

    // A count is a number: nothing to edit, and the views collapse to the raw one.
    await run(
      `db.collection('${COLLECTION}').countDocuments({})`,
      () => result.resultType.peek() === ResultType.COUNT_RESULT,
      'a count'
    );
    expect(result.documentCount.peek()).toBe(1);
    expect(result.isEditable.peek()).toBe(false);
    // The edit machine refuses to open on a result type that cannot be edited, and says why.
    harness.fakes.toasts.length = 0;
    result.onValueEdit('doc[0].qty', 5);
    expect(result.editingState.peek()).toBeNull();
    expect(harness.fakes.toasts).toEqual([
      expect.objectContaining({
        level: 'info',
        message: 'Editing unavailable',
        detail: 'This result cannot be edited'
      })
    ]);

    await run(
      `db.collection('${COLLECTION}').find({}).sort({ name: 1 })`,
      () => result.documentCount.peek() === DOCS.length,
      'back to the documents'
    );
  });

  it('switches view, persists it, and restores it when the next result lands', async () => {
    const result = viewer();
    result.onViewChange(ViewType.TREE);
    expect(result.currentView.peek()).toBe(ViewType.TREE);
    await waitFor(() => result.views.items.peek().some((m) => m.key === ViewType.TREE), {
      label: 'the tree member'
    });
    // The view-reset effect reads the RECORD, not the signal, so the persist has to land
    // first — otherwise the next result falls through to the default view.
    await waitForServer(async () => (await queryRecord())?.viewType === ViewType.TREE, {
      label: 'tab.setViewType'
    });

    // A new result restores the PERSISTED view rather than the default.
    await run(
      `db.collection('${COLLECTION}').find({ qty: { $lt: 5 } })`,
      () => viewer().documentCount.peek() === 5,
      'a smaller result'
    );
    expect(viewer().currentView.peek()).toBe(ViewType.TREE);
    expect(viewer().currentPage.peek()).toBe(1);
  });

  it('takes the app-wide default view when the tab has none of its own', async () => {
    const result = viewer();
    harness.fakes.toasts.length = 0;
    result.onSetDefaultResultView('table');
    expect(harness.fakes.toasts.at(-1)).toMatchObject({ message: 'Default view set to Table' });
    await waitFor(() => result.defaultResultView.peek() === 'table', {
      label: 'uiState.setDefaultResultView'
    });

    // A tab with no persisted view of its own follows it — so this needs a fresh tab.
    const otherTabId = await openCollectionTab(harness, target);
    const other = queryTabMember(harness, otherTabId).resultViewer;
    await executeQueryTab(harness, otherTabId, {
      code: `db.collection('${COLLECTION}').find({}).limit(3)`,
      until: () => other.documentCount.peek() === 3,
      label: 'the second tab’s result'
    });
    expect(other.currentView.peek()).toBe(ViewType.TABLE);

    harness.fakes.toasts.length = 0;
    result.onSetDefaultResultView(null);
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      message: 'Default view reset to auto-detect'
    });
    await harness.trpc.tab.remove.mutate({ id: otherTabId });
  });

  it('leaves window fullscreen on Escape unless a field has the focus', () => {
    const member = queryTabMember(harness, tabId);
    const result = viewer();

    // Not fullscreen: the handler returns before it can do anything.
    result.handleEscapeExitFullscreen(false);
    expect(member.resultFullscreen.peek()).toBeNull();

    member.onResultFullscreenChange('window');
    expect(result.isWindowFullscreen.peek()).toBe(true);
    expect(result.isFullscreen.peek()).toBe(true);
    // A focused input owns the key, so the result stays fullscreen.
    result.handleEscapeExitFullscreen(true);
    expect(member.resultFullscreen.peek()).toBe('window');
    // …and so does an open cell editor.
    result.onValueEdit('doc[0].name', documents()[0]?.['name']);
    expect(result.editingState.peek()).not.toBeNull();
    result.handleEscapeExitFullscreen(false);
    expect(member.resultFullscreen.peek()).toBe('window');

    result.onCancelEdit();
    result.handleEscapeExitFullscreen(false);
    expect(member.resultFullscreen.peek()).toBeNull();

    // `tab` fullscreen is fullscreen without being the window's.
    member.onResultFullscreenChange('tab');
    expect(result.isFullscreen.peek()).toBe(true);
    expect(result.isWindowFullscreen.peek()).toBe(false);
    member.onResultFullscreenChange(null);
  });

  it('toggles the preview drawer, and debounces the width it persists', async () => {
    const result = viewer();
    const record = async () => (await queryRecord())?.previewDrawer;

    result.onTogglePreview();
    expect(result.previewOpen.peek()).toBe(true);
    await waitForServer(async () => (await record())?.open === true, {
      label: 'tab.setPreviewDrawer'
    });

    // The width persists on a 300ms trailing edge — three drags, one write.
    result.onPreviewWidthChange(420);
    result.onPreviewWidthChange(480);
    result.onPreviewWidthChange(520);
    expect(result.previewWidth.peek()).toBe(520);
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect((await record())?.width).toBe(520);

    result.onFocusedDocChange(documents()[1] ?? null, 1);
    expect(result.previewDocIndex.peek()).toBe(1);
    result.onFocusedDocChange(null, null);
    expect(result.previewDoc.peek()).toBeNull();

    result.onTogglePreview();
    expect(result.previewOpen.peek()).toBe(false);
  });

  it('loads more, and asks the sidecar for everything when the limit is zero', async () => {
    const result = viewer();
    await run(
      `db.collection('${COLLECTION}').find({})`,
      () => viewer().documentCount.peek() === DOCS.length,
      'every document'
    );

    // `onLoadMore` re-runs the tab with an explicit `resultLimit`, which is the SIDECAR's cap
    // rather than the query's — so asking for ten of twenty-four gives ten, with more left.
    viewer().onLoadMore(10);
    await waitFor(() => viewer().documentCount.peek() === 10, { label: 'load more (10)' });
    expect(viewer().isLoadingMore.peek()).toBe(false);
    expect(viewer().tab.peek().result?.hasMore).toBe(true);

    // Zero means "no limit", which the controller sends as ten million.
    viewer().onLoadMore(0);
    await waitFor(() => viewer().documentCount.peek() === DOCS.length, {
      label: 'load more (all)'
    });
    expect(result.currentPage.peek()).toBe(1);
  });

  it('settles a Load More on the mutation’s SUCCESS side, not only its failure one', async () => {
    const result = viewer();
    await run(
      `db.collection('${COLLECTION}').find({})`,
      () => viewer().documentCount.peek() === DOCS.length,
      'every document'
    );
    harness.fakes.toasts.length = 0;

    // `.then(onOk, onOk)` clears the gauge from BOTH directions, so the gauge alone cannot
    // say which one ran. Three things together can: the member is a `ctx.child` and its api
    // is the same object afterwards (so the mutation was never disposed out from under the
    // run), the gauge went up and came down on THAT object, and `trpcMutation`'s
    // `Failed to execute query` — the only thing the rejection half leaves behind — never
    // fired. A real `tab.execute` against `mongodb-plain` is what makes it the success side.
    result.onLoadMore(6);
    expect(result.isLoadingMore.peek()).toBe(true);
    await waitFor(() => viewer().documentCount.peek() === 6, { label: 'load more (6)' });
    await waitFor(() => result.isLoadingMore.peek() === false, { label: 'the load-more settle' });
    expect(viewer()).toBe(result);
    expect(result.tab.peek().result?.hasMore).toBe(true);
    expect(harness.fakes.toasts).toEqual([]);

    result.onLoadMore(0);
    await waitFor(() => viewer().documentCount.peek() === DOCS.length, {
      label: 'back to every document'
    });

    // And the other direction, which is the one with no real trigger: `tab.execute` REJECTING
    // is not the same event as a query coming back with an error (F, the standing case for
    // this seam). The gauge comes down from the rejection handler, and `trpcMutation`'s
    // `Failed to execute query` is what says so.
    harness.fakes.toasts.length = 0;
    harness.faults.failNext('tab.execute', new Error('the socket hung up'));
    result.onLoadMore(6);
    expect(result.isLoadingMore.peek()).toBe(true);
    await waitFor(() => result.isLoadingMore.peek() === false, { label: 'the failed settle' });
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'Failed to execute query',
      detail: 'the socket hung up'
    });
    // Nothing ran, so the loaded documents are the ones from before.
    expect(viewer().documentCount.peek()).toBe(DOCS.length);
    harness.faults.clear();
  });
});

describe('the inline edit machine', () => {
  beforeAll(async () => {
    await run(
      `db.collection('${COLLECTION}').find({}).sort({ name: 1 })`,
      () => viewer().documentCount.peek() === DOCS.length,
      'the seeded documents'
    );
  });

  it('converts the edited value between every type it offers', () => {
    const result = viewer();
    result.onValueEdit('doc[0].name', documents()[0]?.['name']);
    const state = () => result.editingState.peek()!;
    expect(state().currentType).toBe('string');
    expect(state().value).toBe('doc-00');

    // null drops the value entirely.
    result.onEditTypeChange('null');
    expect(state().value).toBeNull();
    // …and back to a string, from null, is the empty string rather than "null".
    result.onEditTypeChange('string');
    expect(state().value).toBe('');

    // boolean reads a string as a word, then keeps a boolean as itself.
    result.onEditValueChange('TRUE');
    result.onEditTypeChange('boolean');
    expect(state().value).toBe(true);
    result.onEditTypeChange('boolean');
    expect(state().value).toBe(true);
    // Anything else is coerced.
    result.onEditTypeChange('int32');
    result.onEditValueChange(0);
    result.onEditTypeChange('boolean');
    expect(state().value).toBe(false);

    // A date takes a parseable value, and falls back to NOW when it cannot.
    result.onEditTypeChange('string');
    result.onEditValueChange('2026-03-04T00:00:00.000Z');
    result.onEditTypeChange('date');
    expect(state().value).toBe('2026-03-04T00:00:00.000Z');
    result.onEditTypeChange('string');
    result.onEditValueChange('not a date');
    result.onEditTypeChange('date');
    expect(String(state().value)).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    // An empty value gets NOW too.
    result.onEditTypeChange('string');
    result.onEditValueChange('');
    result.onEditTypeChange('date');
    expect(String(state().value)).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    // An objectId is lower-cased only when it IS one.
    result.onEditTypeChange('string');
    result.onEditValueChange('AABBCCDDEEFF001122334455');
    result.onEditTypeChange('objectId');
    expect(state().value).toBe('aabbccddeeff001122334455');
    result.onEditValueChange('nope');
    result.onEditTypeChange('objectId');
    expect(state().value).toBe('nope');
    expect(state().error).toBeDefined();

    // A numeric type keeps a parseable value and empties an unparseable one.
    result.onEditTypeChange('string');
    result.onEditValueChange('17');
    result.onEditTypeChange('int32');
    expect(state().value).toBe('17');
    result.onEditTypeChange('string');
    result.onEditValueChange('seventeen');
    result.onEditTypeChange('double');
    expect(state().value).toBe('');

    result.onCancelEdit();
    expect(result.editingState.peek()).toBeNull();
    // With no editor open both writers are no-ops rather than throws.
    result.onEditValueChange('x');
    result.onEditTypeChange('string');
    expect(result.editingState.peek()).toBeNull();
  });

  it('saves an edited field to MongoDB and patches the loaded documents', async () => {
    const result = viewer();
    const at = indexOf('doc-01');
    const before = documents()[at] as Record<string, unknown>;
    const id = (before['_id'] as { $oid: string }).$oid;

    // The fixture's own execution pushes `tab:execute-start` (and `-complete`) carrying the
    // sidecar's record, and those pushes OVERWRITE the cached tab wholesale. They have to land
    // before the edit; arriving after the optimistic patch, they look exactly like the patch not
    // surviving. There is no positive signal for "the stream has caught up", so this waits for the
    // cached documents to stop changing.
    await settled();

    harness.fakes.toasts.length = 0;
    bridge.reset();
    result.onValueEdit(`doc[${at}].name`, before['name']);
    result.onEditValueChange('renamed-by-the-viewer');

    // The patch is applied SYNCHRONOUSLY, before the write leaves — that is what makes the
    // cell change under the pointer.
    const saving = result.onSaveAndClose();
    expect(bridge.patches).toBeGreaterThan(0);
    expect(documents()[at]?.['name']).toBe('renamed-by-the-viewer');
    await saving;

    // And it is still there afterwards. A late `tab:execute-start` from the fixture's own run would
    // overwrite the cached tab with the sidecar's record; the wait above keeps that out, and
    // nothing in the save path refetches or invalidates anything.
    expect(documents()[at]?.['name']).toBe('renamed-by-the-viewer');
    expect(harness.fakes.toasts.at(-1)).toMatchObject({ level: 'success', message: 'Saved' });
    expect(result.editingState.peek()).toBeNull();
    expect(result.isSaving.peek()).toBe(false);
    // …and the sidecar really wrote it, to the document the cell belonged to.
    const stored = await withMongo((client) =>
      client
        .db(fixture.dbName)
        .collection(COLLECTION)
        .findOne({ _id: new ObjectId(id) })
    );
    expect(stored?.['name']).toBe('renamed-by-the-viewer');
  });

  it('writes a nested field and an array element through the same path walk', async () => {
    const result = viewer();
    const at = indexOf('doc-02');

    result.onValueEdit(`doc[${at}].meta.channel`, 'web');
    result.onEditValueChange('kiosk');
    const savingNested = result.onSaveAndClose();
    expect((documents()[at]?.['meta'] as Record<string, unknown>)?.['channel']).toBe('kiosk');
    await savingNested;

    result.onValueEdit(`doc[${at}].tags[1]`, 'beta');
    result.onEditValueChange('gamma');
    const savingArray = result.onSaveAndClose();
    expect((documents()[at]?.['tags'] as unknown[])?.[1]).toBe('gamma');
    await savingArray;

    const stored = await withMongo((client) =>
      client.db(fixture.dbName).collection(COLLECTION).findOne({ name: 'doc-02' })
    );
    expect((stored?.['meta'] as Record<string, unknown>)?.['channel']).toBe('kiosk');
    expect((stored?.['tags'] as unknown[])?.[1]).toBe('gamma');
  });

  it('rolls the cell back when the write fails', async () => {
    const result = viewer();
    const at = indexOf('doc-03');
    const before = documents()[at]?.['qty'];
    harness.fakes.toasts.length = 0;
    harness.faults.failNext('tab.executeGenerated', new Error('the disk went away'));

    result.onValueEdit(`doc[${at}].qty`, before);
    result.onEditValueChange('999');
    const saving = result.onSaveAndClose();
    // Optimistic first…
    expect(documents()[at]?.['qty']).not.toEqual(before);
    await saving;

    // The reason shows under the open field, not in a toast. A write failure is `writeError`, so
    // Save tries again; `error` is a value refusal.
    expect(result.editingState.peek()).toMatchObject({
      value: '999',
      writeError: 'the disk went away'
    });
    expect(harness.fakes.toasts.some((t) => t.message === 'Failed to save')).toBe(false);
    result.onCancelEdit();
    // …then the rollback patch puts the original back.
    expect(documents()[at]?.['qty']).toEqual(before);
    harness.faults.clear();
  });

  it('asks first on a write-protected connection, and honours a no', async () => {
    const result = viewer();
    await editConnection({ writeProtection: { enabled: true } });
    // The edit made a new revision of the profile, so the rows read before it cannot be edited
    // until the query runs again.
    await waitFor(() => !result.writeAuthority.peek().ok, { label: 'the old rows refused' });
    expect(result.writeAuthority.peek()).toMatchObject({
      reason: 'The connection changed. Run the query again to edit'
    });
    await backToTheDocuments();
    harness.fakes.confirm.asked.length = 0;
    harness.fakes.confirm.answer = false;
    harness.fakes.toasts.length = 0;

    const at = indexOf('doc-04');
    result.onValueEdit(`doc[${at}].name`, documents()[at]?.['name']);
    result.onEditValueChange('should-not-land');
    await result.onSaveAndClose();

    expect(harness.fakes.confirm.asked.at(-1)).toMatchObject({
      title: 'Write-Protected Connection'
    });
    expect(result.editingState.peek()).toBeNull();
    expect(documents()[at]?.['name']).toBe('doc-04');
    expect(harness.fakes.toasts).toEqual([]);

    // A yes goes through, and the bypass flag is what makes the sidecar accept it.
    harness.fakes.confirm.answer = true;
    result.onValueEdit(`doc[${at}].name`, documents()[at]?.['name']);
    result.onEditValueChange('protected-but-saved');
    await result.onSaveAndClose();
    expect(harness.fakes.toasts.at(-1)).toMatchObject({ message: 'Saved' });
    const stored = await withMongo((client) =>
      client
        .db(fixture.dbName)
        .collection(COLLECTION)
        .countDocuments({ name: 'protected-but-saved' })
    );
    expect(stored).toBe(1);

    await editConnection({ writeProtection: { enabled: false } });
    // Another revision: the cases below edit rows read after it.
    await backToTheDocuments();
  });

  it('refuses to open on a document with no _id, and to save without one', async () => {
    // An aggregation that projects `_id` away: the machine cannot address the document.
    await run(
      `db.collection('${COLLECTION}').aggregate([{ $project: { _id: 0, name: 1 } }])`,
      () => viewer().documentCount.peek() === DOCS.length && !documents()[0]?.['_id'],
      'documents with no _id'
    );
    harness.fakes.toasts.length = 0;
    viewer().onValueEdit('doc[0].name', documents()[0]?.['name']);
    expect(viewer().editingState.peek()).toBeNull();
    // The refusal says why.
    expect(harness.fakes.toasts).toEqual([
      // Rows with no `_id` are not a document list, so the result cannot be edited at all.
      expect.objectContaining({
        message: 'Editing unavailable',
        detail: 'This result cannot be edited'
      })
    ]);
    // Saving with no editor open closes quietly rather than throwing.
    harness.fakes.toasts.length = 0;
    await viewer().onSaveAndClose();
    expect(harness.fakes.toasts).toEqual([]);

    // A query that TOUCHES two collections has no single collection to edit against — the
    // sidecar tracks the collections the sandbox asked for, so a $lookup does not count
    // (the join is the server's) but two `db.collection(…)` calls do.
    await run(
      CROSS_COLLECTION_CODE,
      () => viewer().collectionName.peek() === undefined,
      'a two-collection result'
    );
    harness.fakes.toasts.length = 0;
    viewer().onValueEdit('doc[0].name', documents()[0]?.['name']);
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'info',
      message: 'Editing unavailable',
      detail: 'The result is not from one collection'
    });

    await run(
      `db.collection('${COLLECTION}').find({}).sort({ name: 1 })`,
      () => viewer().documentCount.peek() === DOCS.length && !!documents()[0]?.['_id'],
      'back to the documents'
    );
  });

  it('offers the schema’s enum values for the field being edited', async () => {
    const result = viewer();
    // Forced rather than inferred: the ratio rule (distinct/count ≤ 0.2) is about the
    // fixture's shape, and this case is about the WALK, not about the analyser. "Always" is
    // saved with the collection, so it is set before the analysis that applies it.
    await harness.trpc.connectionTree.editSchemaCuration.mutate({
      connectionId: target.connectionId,
      dbName: fixture.dbName,
      collectionName: COLLECTION,
      edit: { kind: 'setMode', path: ['meta', 'tier'], mode: 'always' }
    });
    await harness.trpc.connectionTree.analyzeSchema.mutate({
      connectionId: target.connectionId,
      dbName: fixture.dbName,
      collectionName: COLLECTION,
      sampleSize: 50
    });
    await waitFor(
      () => {
        result.onValueEdit('doc[0].meta.tier', 'gold');
        const values = result.editingEnumValues.peek();
        result.onCancelEdit();
        return Array.isArray(values) && values.length > 0;
      },
      { label: 'the analysed enum values' }
    );

    result.onValueEdit('doc[0].meta.tier', 'gold');
    expect(result.editingEnumValues.peek()).toEqual(expect.arrayContaining(['gold', 'silver']));
    result.onCancelEdit();

    // A field with no enum, and a path that walks off the schema, both answer nothing.
    result.onValueEdit('doc[0].qty', 0);
    expect(result.editingEnumValues.peek()).toBeUndefined();
    result.onCancelEdit();
    result.onValueEdit('doc[0].meta.nope.deeper', 'x');
    expect(result.editingEnumValues.peek()).toBeUndefined();
    result.onCancelEdit();
  });

  it('refuses every value its validator rejects, and lets nothing reach the wire', async () => {
    const result = viewer();
    const at = indexOf('doc-07');
    const originalQty = documents()[at]?.['qty'];
    const state = () => result.editingState.peek()!;
    result.onValueEdit(`doc[${at}].qty`, originalQty);

    /** Choose a type, then type into it — the two writers the editor's UI has. */
    const typed = (type: EditableType, value: unknown): string | undefined => {
      result.onEditTypeChange(type);
      result.onEditValueChange(value);
      return state().error;
    };

    // Empty is not an error for any of the four numeric types: `convertToType` turns it into
    // zero on the way out, which the case further down saves for real.
    expect(typed('int32', '')).toBeUndefined();
    expect(typed('long', '')).toBeUndefined();
    expect(typed('double', '')).toBeUndefined();
    expect(typed('decimal128', '')).toBeUndefined();

    // One rejection per type that has a validator, in its own words.
    expect(typed('int32', 'abc')).toBe('Must be a valid integer');
    expect(typed('int32', '99999999999')).toBe('Value out of Int32 range (±2.1 billion)');
    expect(typed('long', '12.5')).toBe('Must be a valid integer');
    expect(typed('double', 'abc')).toBe('Must be a valid number');
    expect(typed('decimal128', 'abc')).toBe('Must be a valid decimal number');
    expect(typed('date', 'not-a-date')).toBe('Invalid date format (use ISO 8601)');
    expect(typed('objectId', 'zz')).toBe('Invalid ObjectId format (must be 24 hex characters)');
    expect(typed('objectId', '')).toBe('ObjectId is required');
    // Choosing objectId while the input is ALREADY empty takes the `prev.value || ''` arm of
    // the type switch, which is a different line from typing the empty string into it.
    result.onEditTypeChange('objectId');
    expect(state()).toMatchObject({ value: '', error: 'ObjectId is required' });
    // `boolean`, `null` and `string` have no validator at all — whatever is typed stands, and
    // it is `convertToType` at save time that decides what it means.
    expect(typed('boolean', 'maybe')).toBeUndefined();
    expect(typed('string', 'anything')).toBeUndefined();

    // The error is what stops the save: `getCurrentEditInfo` answers 'refused' while one is set, so
    // no statement is generated, no call and no toast, and the editor stays open with its text.
    // (Which is also why `convertToType`'s OWN error arms are unreachable from here: the validator
    // refuses the same values one step earlier. They belong to `documentEdit.client.test.ts`.)
    expect(typed('objectId', 'zz')).toBeDefined();
    harness.fakes.toasts.length = 0;
    const generated = () =>
      harness.faults.observed.filter((o) => o.path === 'tab.executeGenerated');
    const callsBefore = generated().length;
    await result.onSaveAndClose();
    expect(result.editingState.peek()).toMatchObject({ value: 'zz' });
    result.onCancelEdit();
    expect(harness.fakes.toasts).toEqual([]);
    expect(generated()).toHaveLength(callsBefore);
    expect(documents()[at]?.['qty']).toEqual(originalQty);
  });

  it('rolls the cell back when the server refuses the write without throwing', async () => {
    const result = viewer();
    const at = indexOf('doc-05');
    const originalId = documents()[at]?.['_id'];
    harness.fakes.toasts.length = 0;

    // `executeGenerated` NEVER rejects: it catches and answers `{success: false, error}`
    // (`previewProcedures.ts`), so the SOFT failure — not the rejection the case above
    // injects — is the shape a real refusal has. Editing `_id` produces one for real, because
    // Mongo will not modify an immutable field.
    result.onValueEdit(`doc[${at}]._id`, originalId);
    expect(result.editingState.peek()?.currentType).toBe('objectId');
    result.onEditValueChange('0123456789abcdef01234567');
    const saving = result.onSaveAndClose();
    expect(documents()[at]?.['_id']).toEqual({ $oid: '0123456789abcdef01234567' });
    await saving;

    expect(result.editingState.peek()?.writeError).toEqual(
      expect.stringContaining('immutable field')
    );
    result.onCancelEdit();
    expect(documents()[at]?.['_id']).toEqual(originalId);

    // The other half of `result.error || 'Update failed'` needs a `{success: false}` carrying
    // no message, which the sidecar never sends — every failure it answers has one. F, for
    // the fallback string alone.
    const qtyAt = indexOf('doc-05');
    const originalQty = documents()[qtyAt]?.['qty'];
    harness.fakes.toasts.length = 0;
    harness.faults.answerNext('tab.executeGenerated', { success: false });
    result.onValueEdit(`doc[${qtyAt}].qty`, originalQty);
    result.onEditValueChange('4242');
    await result.onSaveAndClose();
    expect(result.editingState.peek()?.writeError).toBe('Update failed');
    result.onCancelEdit();
    expect(documents()[qtyAt]?.['qty']).toEqual(originalQty);
    harness.faults.clear();
  });

  it('reads the edit type off every leaf a real result can carry', async () => {
    const result = viewer();
    await runEdge();

    // Relaxed extended JSON keeps `$numberDouble` for NaN and Infinity ONLY (trap 21): every
    // finite double arrives as a plain number, which is why this arm needs a NaN to exist.
    expect(documents()[0]?.['ratio']).toEqual({ $numberDouble: 'NaN' });
    result.onValueEdit('doc[0].ratio', documents()[0]?.['ratio']);
    expect(result.editingState.peek()).toMatchObject({ currentType: 'double', value: 'NaN' });
    result.onCancelEdit();

    /** What the machine decides a field is, from the value the sidecar actually sent. */
    const typeOf = (field: string): string | undefined => {
      result.onValueEdit(`doc[0].${field}`, (documents()[0] as Record<string, unknown>)[field]);
      const type = result.editingState.peek()?.currentType;
      result.onCancelEdit();
      return type;
    };
    expect(typeOf('price')).toBe('decimal128');
    expect(typeOf('when')).toBe('date');
    expect(typeOf('nothing')).toBe('null');
    expect(typeOf('flagB')).toBe('boolean');
    expect(typeOf('counter')).toBe('int32');
    expect(typeOf('rate')).toBe('double');
    expect(typeOf('name')).toBe('string');
    // A `$binary` (the UUID) is a tagged leaf the switch has no case for, so it falls through
    // to `string` — the only arm of that switch a real result reaches besides the six above.
    expect(documents()[0]?.['uid']).toMatchObject({ $binary: expect.anything() });
    expect(typeOf('uid')).toBe('string');

    // A sub-document and an array are not tagged leaves at all, so the switch never runs and
    // both land on `string` — what the editor offers for a cell holding a whole object.
    const items = documents()[0]?.['items'] as Record<string, unknown>[];
    result.onValueEdit('doc[0].items[0]', items[0]);
    expect(result.editingState.peek()?.currentType).toBe('string');
    result.onCancelEdit();
    expect(typeOf('items')).toBe('string');
  });

  it('walks an array element on the way to the field, and gives up on a path that lies', async () => {
    const result = viewer();
    await runEdge();
    const items = () => documents()[0]?.['items'] as Record<string, unknown>[];
    const storedItems = async () =>
      (
        await withMongo((client) =>
          client.db(fixture.dbName).collection('edge').findOne({ name: 'edge-00' })
        )
      )?.['items'] as Record<string, unknown>[];

    // `items[0].sku` puts the array in the MIDDLE of the walk — the patch has to index into
    // it and keep going, which the `tags[1]` edit above (an array at the END) never asks for.
    result.onValueEdit('doc[0].items[0].sku', items()[0]?.['sku']);
    result.onEditValueChange('third');
    const saving = result.onSaveAndClose();
    expect(items()[0]?.['sku']).toBe('third');
    await saving;
    expect((await storedItems())[0]?.['sku']).toBe('third');
    expect((await storedItems())[1]?.['sku']).toBe('second');

    // Four paths that do not describe this document. Each one gives the patch's walk a
    // different way to fail — a non-numeric index mid-walk and at the end, and a primitive
    // mid-walk and at the end — and the patch answers each by handing the tab back
    // untouched. Mongo refuses all four for the same reason, so the failure is the server's
    // and the rollback has nothing to put back.
    for (const lie of ['items.nope.sku', 'items.nope', 'name.a.b', 'name.deeper']) {
      harness.fakes.toasts.length = 0;
      result.onValueEdit(`doc[0].${lie}`, 'x');
      result.onEditValueChange('y');
      await result.onSaveAndClose();
      // The server's reason shows under the open field as `writeError`, so Save tries again.
      expect(result.editingState.peek()?.writeError).toEqual(expect.any(String));
      result.onCancelEdit();
    }
    expect((await storedItems())[0]?.['sku']).toBe('third');
    const untouched = await withMongo((client) =>
      client.db(fixture.dbName).collection('edge').countDocuments({ name: 'edge-00' })
    );
    expect(untouched).toBe(1);
  });

  it('converts an empty number to zero and a word to a boolean on the way to Mongo', async () => {
    const result = viewer();
    await runEdge();

    /** Open the editor on a field, choose a type, type a value, and let the save land. */
    const save = async (field: string, type: EditableType, value: unknown): Promise<void> => {
      result.onValueEdit(`doc[0].${field}`, (documents()[0] as Record<string, unknown>)[field]);
      result.onEditTypeChange(type);
      result.onEditValueChange(value);
      await result.onSaveAndClose();
    };

    // Empty is zero for every numeric type, each in its own BSON spelling.
    await save('counter', 'int32', '');
    await save('big', 'long', '');
    await save('rate', 'double', '');
    await save('exact', 'decimal128', '');
    // A boolean reads the WORD rather than the truthiness — until the word is neither, and
    // then it is the truthiness after all.
    await save('flagA', 'boolean', 'yes');
    await save('flagB', 'boolean', 'no');
    await save('flagC', 'boolean', 'maybe');
    // A typed-out date round-trips through `new Date(...)` on both sides of the wire…
    await save('when', 'date', '2027-01-02T03:04:05.000Z');
    const dated = await withMongo((client) =>
      client.db(fixture.dbName).collection('edge').findOne({ name: 'edge-00' })
    );
    expect((dated!['when'] as Date).toISOString()).toBe('2027-01-02T03:04:05.000Z');
    // …and the `null` TYPE drops the field's value outright, whatever was in the input.
    await save('spare', 'null', null);
    // An emptied DATE is the one refusal `convertToType` owns alone: `validateValue` lets ''
    // through, the conversion answers `{value: null, error: 'Date is required'}`, and the save
    // now surfaces that on the open editor rather than dropping it and writing the null. The
    // empty NUMERICS above are not this case — they convert to 0 with no error and do save.
    harness.fakes.toasts.length = 0;
    const generated = () =>
      harness.faults.observed.filter((o) => o.path === 'tab.executeGenerated');
    const callsBefore = generated().length;
    await save('when', 'date', '');
    expect(result.editingState.peek()).toMatchObject({ value: '', error: 'Date is required' });
    expect(harness.fakes.toasts).toEqual([]);
    expect(generated()).toHaveLength(callsBefore);
    result.onCancelEdit();

    const stored = await withMongo((client) =>
      client.db(fixture.dbName).collection('edge').findOne({ name: 'edge-00' })
    );
    expect(stored?.['counter']).toBe(0);
    expect(Number(stored?.['big'])).toBe(0);
    expect(stored?.['rate']).toBe(0);
    expect(String(stored?.['exact'])).toBe('0');
    expect(stored?.['flagA']).toBe(true);
    expect(stored?.['flagB']).toBe(false);
    expect(stored?.['flagC']).toBe(true);
    expect(stored?.['spare']).toBeNull();
    // Still the date typed out above — the emptied save never reached the wire.
    expect((stored!['when'] as Date).toISOString()).toBe('2027-01-02T03:04:05.000Z');

    await backToTheDocuments();
  });

  it('closes an open editor when the result changes under it, and writes nothing', async () => {
    const result = viewer();

    // A new result closes the editor and says so: its cell may hold another document now.
    result.onValueEdit('doc[0].name', documents()[0]?.['name']);
    expect(result.editingState.peek()).not.toBeNull();
    result.onEditValueChange('never-lands');
    harness.fakes.toasts.length = 0;
    await run(
      `db.collection('${COLLECTION}').aggregate([{ $project: { _id: 0, name: 1 } }])`,
      // The count belongs in the predicate: while the execution is in flight the result is
      // empty, and `documents()[0]` is `undefined` then too (trap 26's family).
      () => viewer().documentCount.peek() === DOCS.length && !documents()[0]?.['_id'],
      'documents with no _id'
    );
    expect(result.editingState.peek()).toBeNull();
    expect(harness.fakes.toasts).toContainEqual(
      expect.objectContaining({
        level: 'info',
        message: 'The edit was not saved',
        detail: 'The result changed. Run the query again'
      })
    );
    await result.onSaveAndClose();

    // The same for a run that leaves no single collection.
    await backToTheDocuments();
    result.onValueEdit('doc[0].name', documents()[0]?.['name']);
    result.onEditValueChange('never-lands-either');
    expect(result.editingState.peek()).not.toBeNull();
    await run(
      CROSS_COLLECTION_CODE,
      // Two documents from each half — and the count is what says the concat has LANDED,
      // rather than the execution having merely cleared the previous result (whose
      // `collectionName` is undefined while it is in flight too).
      () => viewer().collectionName.peek() === undefined && viewer().documentCount.peek() === 4,
      'a two-collection result'
    );
    expect(result.editingState.peek()).toBeNull();
    await result.onSaveAndClose();

    const leaked = await withMongo((client) =>
      client
        .db(fixture.dbName)
        .collection(COLLECTION)
        .countDocuments({ name: { $in: ['never-lands', 'never-lands-either'] } })
    );
    expect(leaked).toBe(0);
    await backToTheDocuments();
  });

  it('edits a document whose _id is a Decimal128 or a UUID', async () => {
    const result = viewer();
    // `mixedIds` carries a Decimal128 and a UUID `_id`. v1 refused both: it rebuilt the filter
    // from a string. The filter is built from the `_id` value itself now, as a delete's is.
    await run(
      `db.collection('mixedIds').find({ kind: { $in: ['decimal', 'uuid'] } }).sort({ kind: 1 })`,
      () => viewer().documentCount.peek() === 2 && viewer().collectionName.peek() === 'mixedIds',
      'the decimal and the uuid ids'
    );
    for (const at of [0, 1]) {
      const kind = documents()[at]?.['kind'] as string;
      result.onValueEdit(`doc[${at}].kind`, kind);
      expect(result.editingState.peek()).not.toBeNull();
      result.onEditValueChange(`${kind}-edited`);
      await result.onSaveAndClose();
      expect(harness.fakes.toasts.at(-1)).toMatchObject({ message: 'Saved' });
    }
    const edited = await withMongo((client) =>
      client
        .db(fixture.dbName)
        .collection('mixedIds')
        .countDocuments({ kind: { $in: ['decimal-edited', 'uuid-edited'] } })
    );
    expect(edited).toBe(2);
    await withMongo((client) =>
      client
        .db(fixture.dbName)
        .collection('mixedIds')
        .updateMany({ kind: { $regex: '-edited$' } }, [
          { $set: { kind: { $replaceOne: { input: '$kind', find: '-edited', replacement: '' } } } }
        ])
    );

    await backToTheDocuments();
  });
});

describe('the document actions', () => {
  it('copies a key and a value, and says so when the clipboard refuses', async () => {
    const result = viewer();
    harness.fakes.toasts.length = 0;
    await result.onCopyKey('meta.channel');
    await result.onCopyValue('web');
    expect(harness.fakes.clipboard.written).toEqual(['meta.channel', 'web']);
    expect(harness.fakes.toasts.map((t) => t.message)).toEqual([
      'Key copied to clipboard',
      'Value copied to clipboard'
    ]);

    harness.fakes.clipboard.failWith = new Error('no clipboard here');
    harness.fakes.toasts.length = 0;
    await result.onCopyKey('meta.channel');
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'Failed to copy to clipboard'
    });
    harness.fakes.clipboard.failWith = null;
  });

  it('opens a generated tab for every menu action that writes one', async () => {
    const result = viewer();
    const doc = documents()[0] as Record<string, unknown>;

    let before = tabKeys();
    result.onEditDocument(0, doc);
    expect(await openedTabCode(before)).toContain('updateOne');

    before = tabKeys();
    result.onEditField(doc, 'qty', 0);
    expect(await openedTabCode(before)).toContain('$set');

    before = tabKeys();
    result.onInsertDocument(0, doc);
    expect(await openedTabCode(before)).toContain('insertOne');

    before = tabKeys();
    result.onCloneDocument(0, doc);
    expect(await openedTabCode(before)).toContain('insertOne');

    before = tabKeys();
    result.onFilterByValue('meta.channel', 'web');
    expect(await openedTabCode(before)).toContain("'meta.channel'");

    before = tabKeys();
    result.onUnsetField(doc, 'note');
    expect(await openedTabCode(before)).toContain('$unset');

    before = tabKeys();
    result.onUnsetFieldAll('note');
    expect(await openedTabCode(before)).toContain('updateMany');
  });

  it('says nothing can be done when the result has no single collection', async () => {
    await run(
      CROSS_COLLECTION_CODE,
      () => viewer().collectionName.peek() === undefined,
      'a two-collection result'
    );
    const doc = documents()[0] as Record<string, unknown>;
    const before = tabKeys();
    harness.fakes.toasts.length = 0;

    // Three warn…
    viewer().onEditDocument(0, doc);
    viewer().onEditField(doc, 'name', 'x');
    viewer().onInsertDocument(0, doc);
    expect(await viewer().onDeleteDocument(0, doc)).toEqual({ deleted: false });
    expect(harness.fakes.toasts.map((t) => t.level)).toEqual([
      'warning',
      'warning',
      'warning',
      'warning'
    ]);

    // …and four just return.
    viewer().onFilterByValue('name', 'x');
    viewer().onUnsetField(doc, 'name');
    viewer().onUnsetFieldAll('name');
    viewer().onCloneDocument(0, doc);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(tabKeys()).toEqual(before);

    await run(
      `db.collection('${COLLECTION}').find({}).sort({ name: 1 })`,
      () => viewer().documentCount.peek() === DOCS.length,
      'back to the documents'
    );
  });

  it('deletes a document for real, after the confirm the bridge owns', async () => {
    const result = viewer();
    bridge.reset();
    harness.fakes.toasts.length = 0;

    // A no leaves everything alone.
    bridge.deleteAnswer = false;
    const at = indexOf('doc-06');
    const doc = documents()[at] as Record<string, unknown>;
    const loaded = documents().length;
    expect(await result.onDeleteDocument(at, doc)).toEqual({ deleted: false });
    expect(bridge.deleteRequests.at(-1)).toMatchObject({
      title: 'Delete document?',
      confirmLabel: 'Delete'
    });
    // An ObjectId `_id` renders as the shell constructor in the preview list.
    expect(bridge.deleteRequests.at(-1)?.idPreviews?.[0]).toContain('ObjectId(');
    expect(documents()).toHaveLength(loaded);

    // The third button opens the delete as a query instead of running it.
    const before = tabKeys();
    bridge.deleteAnswer = 'tertiary';
    expect(await result.onDeleteDocument(at, doc)).toEqual({ deleted: false });
    expect(await openedTabCode(before)).toContain('deleteOne');

    // And a yes deletes it, optimistically first and in Mongo second.
    bridge.deleteAnswer = true;
    const name = doc['name'] as string;
    expect(await result.onDeleteDocument(at, doc)).toEqual({ deleted: true });
    expect(harness.fakes.toasts.at(-1)).toMatchObject({ message: 'Deleted document' });
    expect(documents().some((d) => d['name'] === name)).toBe(false);
    const remaining = await withMongo((client) =>
      client.db(fixture.dbName).collection(COLLECTION).countDocuments({ name })
    );
    expect(remaining).toBe(0);
  });

  it('deletes several at once, and puts them back when the write fails', async () => {
    const result = viewer();
    bridge.reset();
    harness.fakes.toasts.length = 0;

    const docs = documents().slice(0, 2);
    const names = docs.map((d) => d['name'] as string);
    harness.faults.failNext('tab.executeGenerated', new Error('the disk went away again'));
    expect(await result.onDeleteDocuments(docs)).toEqual({ deleted: false });
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'Failed to delete',
      detail: 'the disk went away again'
    });
    // The snapshot was restored, so the rows the user was looking at are back.
    expect(documents().filter((d) => names.includes(d['name'] as string))).toHaveLength(2);
    harness.faults.clear();

    expect(await result.onDeleteDocuments(docs)).toEqual({ deleted: true });
    expect(bridge.deleteRequests.at(-1)).toMatchObject({
      title: 'Delete 2 documents?',
      confirmLabel: 'Delete 2'
    });
    expect(harness.fakes.toasts.at(-1)).toMatchObject({ message: 'Deleted 2 documents' });
    const left = await withMongo((client) =>
      client
        .db(fixture.dbName)
        .collection(COLLECTION)
        .countDocuments({ name: { $in: names } })
    );
    expect(left).toBe(0);

    // An empty list never even asks.
    bridge.reset();
    expect(await result.onDeleteDocuments([])).toEqual({ deleted: false });
    expect(bridge.deleteRequests).toEqual([]);
  });

  it('renders every kind of _id in the confirm’s preview list', async () => {
    // A collection whose documents carry one `_id` of each shape the formatter knows.
    await run(
      `db.collection('mixedIds').find({}).sort({ kind: -1 })`,
      () => viewer().documentCount.peek() === MIXED_IDS.length,
      'the mixed-id documents'
    );
    bridge.reset();
    bridge.deleteAnswer = false;

    const docs = documents();
    expect(await viewer().onDeleteDocuments(docs)).toEqual({ deleted: false });
    const request = bridge.deleteRequests.at(-1)!;
    const previews = (request.idPreviews ?? []).join(' ');
    expect(previews).toContain('"a-string"');
    expect(previews).toContain('42');
    expect(previews).toContain('Decimal128(');
    // Relaxed Extended JSON renders an int64 as a plain number, so the sidecar restores int64 after
    // serializing (`providers/mongodb/client/mongoSerialization.ts`): a Long `_id` arrives whole, and the delete
    // filter built from it matches. A UUID `_id` comes back as binary subtype 04 in both modes, so
    // the formatter reads that shape rather than printing the raw blob at the user.
    expect(previews).toContain('Long("9223372036854775807")');
    expect(previews).not.toContain('9223372036854776000');
    expect(previews).toContain('UUID(');
    expect(previews).not.toContain('$binary');
    // The list is capped at five, and the rest are counted rather than listed.
    expect(request.idPreviews).toHaveLength(5);
    expect(request.remaining).toBe(1);
    expect(request.isProtected).toBe(false);

    // A document with no `_id` at all is refused before the confirm: its filter would be `{}`,
    // which matches every document.
    bridge.reset();
    harness.fakes.toasts.length = 0;
    expect(await viewer().onDeleteDocuments([{ name: 'no id here' }])).toEqual({ deleted: false });
    expect(bridge.deleteRequests).toEqual([]);
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'warning',
      message: 'Cannot delete',
      detail: 'This document has no _id'
    });

    await run(
      `db.collection('${COLLECTION}').find({}).sort({ name: 1 })`,
      () => documents()[0]?.['name'] !== undefined,
      'back to the documents'
    );
  });

  it('puts the document back when the delete comes back unsuccessful rather than rejected', async () => {
    const result = viewer();
    bridge.reset();
    harness.fakes.toasts.length = 0;
    const doc = documents()[0] as Record<string, unknown>;
    const name = doc['name'] as string;
    const loaded = documents().length;

    // F, `answerNext`, and the reason: `executeGenerated` answers `{success: false, error}`
    // for anything that fails (`previewProcedures.ts`) rather than rejecting, but no
    // generated DELETE can be made to fail against a healthy standalone — the flow passes
    // `bypassWriteProtection: true` by construction, and a filter that matches nothing still
    // succeeds. The REJECTED half is the case above; this is the soft one, and it is the
    // shape a real server-side delete failure actually has.
    harness.faults.answerNext('tab.executeGenerated', {
      success: false,
      error: 'not authorized on this collection'
    });
    expect(await result.onDeleteDocument(0, doc)).toEqual({ deleted: false });
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'Failed to delete',
      detail: 'not authorized on this collection'
    });
    // The optimistic removal is undone from the snapshot, so the row is back where it was…
    expect(documents()).toHaveLength(loaded);
    expect(documents()[0]?.['name']).toBe(name);
    // …and nothing was deleted, because nothing ever reached the sidecar.
    const survived = await withMongo((client) =>
      client.db(fixture.dbName).collection(COLLECTION).countDocuments({ name })
    );
    expect(survived).toBe(1);

    // A document the loaded result no longer holds — a stale selection. The optimistic filter
    // takes nothing out, so there is no snapshot to restore when the refusal arrives; and this
    // refusal carries no message, which is the `'Delete failed'` fallback's only reader.
    harness.faults.answerNext('tab.executeGenerated', { success: false });
    harness.fakes.toasts.length = 0;
    const ghost = { _id: { $oid: '0123456789abcdef01234567' }, name: 'never-seeded' };
    expect(await result.onDeleteDocument(0, ghost)).toEqual({ deleted: false });
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'Failed to delete',
      detail: 'Delete failed'
    });
    expect(documents()).toHaveLength(loaded);
    harness.faults.clear();

    // And with no `confirmDelete` command installed at all — the state a headless tree is in
    // until this file plays the bridge — the `?? false` answers for the user and the flow
    // stops before it can generate anything.
    result.setConfirmDelete(null);
    bridge.reset();
    expect(await result.onDeleteDocument(0, doc)).toEqual({ deleted: false });
    expect(bridge.deleteRequests).toEqual([]);
    expect(documents()).toHaveLength(loaded);
    bridge = playBridge(result, tabId, harness.trpc);

    // The tertiary button on a BULK confirm opens the generated `deleteMany` as a query under
    // the plural title — the singular half of that ternary is the single-delete case above.
    bridge.deleteAnswer = 'tertiary';
    const before = tabKeys();
    expect(await result.onDeleteDocuments(documents().slice(0, 2))).toEqual({ deleted: false });
    expect(await openedTabCode(before)).toContain('deleteMany');
    expect(documents()).toHaveLength(loaded);
  });

  it('reports a chart config the sidecar fails to save', async () => {
    harness.fakes.toasts.length = 0;
    // F: a save that fails has no cheap real condition.
    harness.faults.failNext('tab.saveChartConfig', new Error('disk full'));
    viewer().onChartConfigSave({
      chartType: 'bar',
      xAxisField: 'meta.channel',
      yAxisField: 'qty',
      aggregation: 'sum'
    } as never);
    await waitFor(
      () =>
        harness.fakes.toasts.some((t) => t.message === 'Failed to save chart config' && !!t.detail),
      { label: 'the failed save' }
    );
  });
});

describe('the export dropdown', () => {
  // Its own arrangement: every case here reads the LOADED documents, and the cases above
  // leave whatever result they needed behind.
  beforeAll(async () => {
    await run(
      `db.collection('${COLLECTION}').find({}).sort({ name: 1 })`,
      () => documents()[0]?.['name'] !== undefined,
      'the documents to export'
    );
  });

  /** What the command takes — `format` and `label`, which is all it ever read. */
  const optionFor = (format: 'json' | 'csv' | 'excel'): ExportTarget => ({
    format,
    label: format.toUpperCase()
  });

  /** The dropdown child, with the inputs the bridge pushes taken off the tree's own signals. */
  function dropdown() {
    const result = viewer();
    const child = result.exportDropdown.peek();
    if (!child) throw new Error('no export dropdown');
    child.setData(result.tab.peek().result?.value);
    child.setDocumentCount(result.documentCount.peek());
    child.setTabId(result.tab.peek().id);
    child.setTabCode(result.tab.peek().code);
    // The operation of the result shown: the loaded export names it.
    child.setResultOperationId(result.tab.peek().result?.operationId ?? null);
    child.setTabTitle('result-viewer');
    child.setHasMore(result.tab.peek().result?.hasMore ?? false);
    child.setRequestClose(() => {});
    return child;
  }

  it('gates itself on what the result can offer', () => {
    const child = dropdown();
    expect(child.isDisabled.peek()).toBe(false);
    expect(child.canExportAll.peek()).toBe(true);

    // The scope's cost is stated the same way whatever is loaded: `hasMore` only reports the
    // app's result cap, so it cannot tell a fully-loaded result from a `.limit(10)` over a
    // million matches, and the tooltip no longer claims the re-run is redundant.
    child.setHasMore(false);
    expect(child.allTooltip.peek()).toContain('.limit(), .skip() and the loaded-result cap');
    child.setHasMore(true);
    expect(child.allTooltip.peek()).toContain('.limit(), .skip() and the loaded-result cap');
    // A result that is not a document stream cannot be re-run for everything at all.
    child.setResultIsIterable(false);
    expect(child.allTooltip.peek()).toContain('Available after a find or aggregate');
    expect(child.canExportAll.peek()).toBe(false);
    child.setResultIsIterable(true);

    // No documents, or a disabled parent, and the button is dead either way.
    child.setDocumentCount(0);
    expect(child.isDisabled.peek()).toBe(true);
    child.setDocumentCount(5);
    child.setDisabled(true);
    expect(child.isDisabled.peek()).toBe(true);
    child.setDisabled(false);
  });

  it('writes a CSV and an Excel file through the sidecar', async () => {
    const child = dropdown();
    const dir = mkdtempSync(join(tmpdir(), 'monghoul-rv-export-'));
    try {
      const csv = join(dir, 'docs.csv');
      harness.fakes.dialog.nextSaveFile = csv;
      harness.fakes.toasts.length = 0;
      await child.onExportLoaded(optionFor('csv'));
      expect(existsSync(csv)).toBe(true);
      expect(readFileSync(csv, 'utf8').split('\n')[0]).toContain('name');
      expect(harness.fakes.toasts.at(-1)).toMatchObject({
        level: 'success',
        message: expect.stringContaining('Exported')
      });
      expect(child.isExporting.peek()).toBe(false);

      const xlsx = join(dir, 'docs.xlsx');
      harness.fakes.dialog.nextSaveFile = xlsx;
      harness.fakes.toasts.length = 0;
      await child.onExportLoaded(optionFor('excel'));
      expect(existsSync(xlsx)).toBe(true);
      expect(harness.fakes.toasts.at(-1)).toMatchObject({
        level: 'success',
        message: expect.stringContaining('Exported')
      });
      expect(child.exportingFormat.peek()).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('re-runs the query for an export-all, asking first when the query looks destructive', async () => {
    const child = dropdown();
    const dir = mkdtempSync(join(tmpdir(), 'monghoul-rv-all-'));
    try {
      harness.fakes.modals.opened.length = 0;
      harness.fakes.dialog.nextSaveFile = join(dir, 'all.json');
      await child.onExportAll(optionFor('json'));
      // The streaming export is a progress modal, opened by registry id.
      expect(harness.fakes.modals.opened.at(-1)).toMatchObject({
        id: 'export-query-progress',
        props: { tabId, format: 'json' }
      });

      // A cancelled dialog opens nothing.
      harness.fakes.modals.opened.length = 0;
      harness.fakes.dialog.nextSaveFile = null;
      await child.onExportAll(optionFor('json'));
      expect(harness.fakes.modals.opened).toEqual([]);
      harness.fakes.dialog.nextSaveFile = join(dir, 'all.json');

      // A query that could WRITE gets a confirm first, because the export re-runs it.
      await typeQueryCode(harness, tabId, `db.collection('scratch').deleteMany({ qty: -1 })`);
      child.setTabCode(`db.collection('scratch').deleteMany({ qty: -1 })`);
      harness.fakes.confirm.asked.length = 0;
      harness.fakes.confirm.answer = false;
      harness.fakes.modals.opened.length = 0;
      await child.onExportAll(optionFor('json'));
      expect(harness.fakes.confirm.asked.at(-1)).toMatchObject({ title: 'Re-run this query?' });
      expect(harness.fakes.modals.opened).toEqual([]);

      harness.fakes.confirm.answer = true;
      await child.onExportAll(optionFor('json'));
      expect(harness.fakes.modals.opened.at(-1)).toMatchObject({ id: 'export-query-progress' });

      // With no tab id or no code there is nothing to re-run.
      harness.fakes.modals.opened.length = 0;
      child.setTabCode(undefined);
      await child.onExportAll(optionFor('json'));
      child.setTabId(undefined);
      await child.onExportAll(optionFor('json'));
      expect(harness.fakes.modals.opened).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
