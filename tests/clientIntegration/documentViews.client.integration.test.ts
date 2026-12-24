/**
 * The two document views, table and tree.
 *
 * Both are **T**: a view child derives everything from the documents its parent already loaded,
 * so the whole derivation pipeline (columns, sorting, pinning, expansion, flattening) needs no
 * arrangement beyond a result. Three exceptions, and they are why this is an integration test:
 *
 *  - **S**: every persisted preference goes over the wire through the ResultViewer's own
 *    handlers (`tab.setPinnedColumns` / `setTableConfig` / `setTreeConfig`), so the cases wire
 *    the pushed commands to the SAME targets the app's views hand them and then read the row
 *    back.
 *  - **C**: search runs on a Web Worker in the app (`deps.searchWorker`). The fake calls the
 *    ready callback synchronously with whatever `fakes.searchIndex` holds, and these cases put
 *    a REAL index there, built by the app's own `buildSearchIndex` over the same documents, so
 *    the matching is production's, only the thread is not.
 *  - **C** again: the tree's sticky-header preference is a `kv` entry.
 *
 * The documents are real: they come off `mongodb-plain` through the app's serializer, so the
 * cells the table formats and the rows the tree flattens carry `{$date: …}` and friends in the
 * shape production produces.
 *
 * **What this file deliberately does NOT cover: the exotic BSON types.** Binary, Decimal128,
 * Timestamp, MinKey/MaxKey, Code, a regex and a DBRef all reach `documentCodegen` and
 * `extendedJSONValues` through `bsonValues.client.integration.test.ts`, which seeds a document of every shape the
 * driver can store and drives the same views over it. What the codegen case at the bottom of
 * this file adds is the part that fixture cannot reach: these documents have STRING `_id`s, and
 * a table SELECTION is what turns several of them into one statement.
 *
 * Needs `mongodb-plain` (docker/docker-compose.test.yml, 27025) and
 * `bun run test:client:integration`.
 */
import { tabGetQuery } from '@renderer/data/queries/tab';
import type { ResultViewerApi } from '@renderer/results/resultViewer.controller';
import { ResultType, ViewType } from '@renderer/results/values/resultTypes';
import { buildSearchIndex } from '@renderer/results/values/searchUtils';
import type { TableViewApi } from '@renderer/results/views/tableView/tableView.controller';
import { DEFAULT_COL_WIDTH, ID_COL_WIDTH } from '@renderer/results/views/tableView/tableView.types';
import type { TreeViewApi } from '@renderer/results/views/treeView/treeView.controller';
import {
  arrangeConnection,
  type ConnectedCollection,
  executeQueryTab,
  openCollectionTab,
  queryTabMember
} from '@tests/clientIntegration/arrange';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor,
  waitForServer
} from '@tests/clientIntegration/harness';
import { type SeededCollection, seedCollection } from '@tests/clientIntegration/mongo';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const COLLECTION = 'records';
const DB_COLLECTION = `db.collection('${COLLECTION}')`;

/**
 * Twelve documents with a column of every kind the views have to format: a string id, a
 * category, a number, a boolean, a nested object (the cell the table can expand), an array, a
 * field that is null in a quarter of them, and a date.
 */
const SEED = Array.from({ length: 12 }, (_, i) => ({
  _id: `d${String(i).padStart(2, '0')}`,
  region: ['eu', 'us', 'apac'][i % 3] as string,
  amount: (12 - i) * 10,
  active: i % 2 === 0,
  meta: { channel: i % 2 === 0 ? 'web' : 'retail', tier: 'gold' },
  tags: ['alpha', 'beta'],
  note: i % 4 === 0 ? null : `note ${i}`,
  createdAt: new Date(Date.UTC(2026, 0, i + 1))
}));

let fixture: SeededCollection;
let harness: IntegrationHarness;
let target: ConnectedCollection;
let tabId: string;

function viewer() {
  return queryTabMember(harness, tabId).resultViewer;
}

/**
 * Switch to `view` and hand back the member with its pushed inputs wired the way the bridges
 * wire them: the page/preference commands go to the ResultViewer's own handlers, which is what
 * makes a pin or a column resize reach the tab record.
 */
async function openView<T>(view: ViewType): Promise<T> {
  return openViewFor<T>(viewer(), view);
}

/** The same, for a viewer that is not the fixture tab's (the second-tab cases). */
async function openViewFor<T>(result: ResultViewerApi, view: ViewType): Promise<T> {
  result.onViewChange(view);
  try {
    await waitFor(() => result.views.items.peek().some((m) => m.key === view), {
      label: `the ${view} member`
    });
  } catch (error) {
    /**
     * Every case in the `table view` describe fails on THIS wait on CI and none of them here, so
     * the member is not slow — it never arrives. That is the last CI-only class in this suite and
     * the failure as it stood named only the wait, which is why it survived three rounds of
     * guessing. Report what the collection and the view gate actually hold, so the next run says
     * which of the two is wrong (2026-08-19).
     */
    const keys = result.views.items.peek().map((m) => m.key);
    const supported = (result as unknown as { supportedViews?: { peek(): unknown } })
      .supportedViews;
    throw new Error(
      `${(error as Error).message}. Members present: [${keys.join(', ')}]. ` +
        `supportedViews=${JSON.stringify(supported?.peek() ?? 'n/a')}. ` +
        `documentCount=${result.documentCount.peek()}. ` +
        `hasResult=${result.tab.peek()?.result === undefined ? 'no' : 'yes'}`
    );
  }
  // The collection's api is a union across the four view controllers and the key IS the
  // discriminant, so the narrowing is sound; the pushed-command setters differ per view, hence
  // the optional shape.
  const api = result.views.items.peek().find((m) => m.key === view)?.api as unknown as T & {
    setOnPageChange?: (fn: (page: number) => void) => void;
    setOnPinnedColumnsChange?: (fn: (columns: string[]) => void) => void;
    setOnTableConfigChange?: (fn: (config: unknown) => void) => void;
    setOnTreeConfigChange?: (fn: (config: unknown) => void) => void;
  };
  api.setOnPageChange?.((page) => result.onPageChange(page));
  api.setOnPinnedColumnsChange?.((columns) => result.onPinnedColumnsChange(columns));
  api.setOnTableConfigChange?.((config) => result.onTableConfigChange(config as never));
  api.setOnTreeConfigChange?.((config) => result.onTreeConfigChange(config as never));
  return api as T;
}

/** The tab row as the sidecar holds it, narrowed to the query kind. */
async function queryRecord() {
  const record = await harness.trpc.tab.get.query({ id: tabId });
  return record?.type === 'query' ? record : undefined;
}

/**
 * Run `code` in a tab of its own and hand back the value the sidecar actually sent.
 *
 * The table can never be SWITCHED to a single document or a count — neither result type lists
 * it (`resultTypes.ts` → `SUPPORTED_VIEWS`) — so the only way those shapes reach it is the
 * bridge's own `data` push (trap 34). This is where the value for that push comes from, taken
 * off a second tab so the fixture tab's result does not move underneath the member.
 */
async function scratchResult(code: string, type: ResultType): Promise<unknown> {
  const scratchId = await openCollectionTab(harness, target);
  const scratch = queryTabMember(harness, scratchId).resultViewer;
  await executeQueryTab(harness, scratchId, {
    code,
    until: () => scratch.resultType.peek() === type,
    label: `${type} from a scratch tab`
  });
  const value = scratch.tab.peek().result?.value;
  await harness.trpc.tab.remove.mutate({ id: scratchId });
  return value;
}

const tabKeys = () => new Set(harness.root.api.tabs.items.peek().map((item) => item.key));

/** The code a document action generated, with the tab it opened closed again. */
async function generatedCode(action: () => unknown): Promise<string> {
  const before = tabKeys();
  await action();
  await waitFor(() => harness.root.api.tabs.items.peek().some((item) => !before.has(item.key)), {
    label: 'the generated tab'
  });
  const added = harness.root.api.tabs.items.peek().find((item) => !before.has(item.key))!;
  const record = await harness.trpc.tab.get.query({ id: added.key });
  await harness.trpc.tab.remove.mutate({ id: added.key });
  return record?.type === 'query' ? record.code : '';
}

beforeAll(async () => {
  fixture = await seedCollection('docviews', COLLECTION, SEED);
  harness = await createIntegrationHarness();
  target = await arrangeConnection(harness, {
    label: 'document-views',
    dbName: fixture.dbName,
    collectionName: COLLECTION
  });
  tabId = await openCollectionTab(harness, target);

  const result = viewer();
  await executeQueryTab(harness, tabId, {
    code: `${DB_COLLECTION}.find().sort({ _id: 1 })`,
    until: () => result.documentCount.peek() === SEED.length
  });
  // The search worker's product, built by the app's own indexer over the app's own documents.
  harness.fakes.searchIndex = buildSearchIndex(result.tab.peek().result?.value as unknown[]);
}, 120_000);

afterAll(async () => {
  await harness?.dispose();
  await stopSharedSidecar();
  await fixture?.drop();
});

describe('the table view', () => {
  it('derives its columns and rows from the documents on the page', async () => {
    const table = await openView<TableViewApi>(ViewType.TABLE);

    expect(table.documents.peek()).toHaveLength(SEED.length);
    // Every key any document on the page carries: `_id` first, then the rest ALPHABETICALLY —
    // not in the order Mongo returned them, because two documents need not agree on that and a
    // column that jumps between pages is worse than one in an arbitrary but stable place.
    expect(table.columns.peek()).toEqual([
      '_id',
      'active',
      'amount',
      'createdAt',
      'meta',
      'note',
      'region',
      'tags'
    ]);
    // One row entry per document while nothing is expanded, each carrying both indices — the
    // display one (what the virtualiser draws) and the original one (what an edit writes to).
    const entries = table.rowEntries.peek();
    expect(entries).toHaveLength(SEED.length);
    expect(entries.every((e) => e.type === 'data')).toBe(true);
    expect(table.displayToOriginalIndex.peek().get(0)).toBe(0);
    expect(table.maxDisplayIndex.peek()).toBe(SEED.length - 1);

    // Widths are override-over-default, and `_id` gets its own default because an ObjectId is
    // wider than a word.
    expect(table.columnWidths.peek().get('_id')).toBeGreaterThan(
      table.columnWidths.peek().get('region') ?? 0
    );

    // The responsive gauge is a pushed input, and it changes the row geometry.
    const rowHeight = table.rowHeight.peek();
    table.setIsSmall(true);
    expect(table.rowHeight.peek()).toBeLessThan(rowHeight);
    expect(table.idxWidth.peek()).toBeLessThan(40);
    table.setIsSmall(false);
  });

  it('sorts a column up, down and off again', async () => {
    const table = await openView<TableViewApi>(ViewType.TABLE);
    const amounts = () => table.sortedDocs.peek().map((d) => d['amount']);
    const seeded = amounts();

    table.handleSort('amount');
    expect(table.sortState.peek()).toEqual({ column: 'amount', direction: 'asc' });
    expect(amounts()).toEqual([...seeded].sort((a, b) => (a as number) - (b as number)));

    table.handleSort('amount');
    expect(table.sortState.peek()).toEqual({ column: 'amount', direction: 'desc' });
    expect(amounts()[0]).toBe(120);

    // A third click clears the sort rather than cycling back to ascending — the documents
    // return to the order the server sent them in.
    table.handleSort('amount');
    expect(table.sortState.peek()).toBeNull();
    expect(amounts()).toEqual(seeded);

    // Nulls sort last whichever way the column goes, so an empty cell never buries the data.
    table.handleSort('note');
    const notes = table.sortedDocs.peek().map((d) => d['note']);
    expect(notes.at(-1)).toBeNull();
    table.handleSort('note');
    expect(
      table.sortedDocs
        .peek()
        .map((d) => d['note'])
        .at(-1)
    ).toBeNull();
    table.handleSort('note');
  });

  it('pins a column to the front and persists it', async () => {
    const table = await openView<TableViewApi>(ViewType.TABLE);

    table.togglePinColumn('region');
    expect(table.columns.peek()[0]).toBe('region');
    expect(table.pinnedColumns.peek().has('region')).toBe(true);
    // The pinned block is measured left to right and starts after the row-number gutter, and
    // the last pinned column owns the scroll shadow.
    expect(table.pinnedLeftOffsets.peek().get('region')).toBe(table.idxWidth.peek());
    expect(table.lastPinnedColumn.peek()).toBe('region');

    // A second pin sits beside the first — and the pinned block keeps the TABLE's order, not
    // the order the columns were pinned in, so a pin never reshuffles what is already there.
    table.togglePinColumn('amount');
    expect(table.columns.peek().slice(0, 2)).toEqual(['amount', 'region']);
    expect(table.pinnedLeftOffsets.peek().get('amount')).toBe(table.idxWidth.peek());
    expect(table.pinnedLeftOffsets.peek().get('region')).toBe(
      table.idxWidth.peek() + (table.columnWidths.peek().get('amount') ?? 0)
    );

    // The pushed command is the ResultViewer's, so this reached the tab row over the wire.
    await waitForServer(async () => (await queryRecord())?.pinnedColumns?.length === 2, {
      label: 'tab.setPinnedColumns'
    });
    // The row stores them in the order they were pinned; the table renders them in its own.
    expect((await queryRecord())?.pinnedColumns).toEqual(['region', 'amount']);

    table.togglePinColumn('region');
    table.togglePinColumn('amount');
    expect(table.pinnedColumns.peek().size).toBe(0);
  });

  it('expands a cell into its own row, and collapses it again', async () => {
    const table = await openView<TableViewApi>(ViewType.TABLE);
    const nested = table.documents.peek()[2]?.['meta'];

    table.toggleRowExpansion(2, 'meta', nested);
    const entries = table.rowEntries.peek();
    expect(entries).toHaveLength(SEED.length + 1);
    const expanded = entries.find((e) => e.type === 'expanded');
    expect(expanded).toMatchObject({ type: 'expanded', originalIndex: 2, column: 'meta' });
    // The expanded row reads the CURRENT document rather than the value it was opened with, so
    // an edit underneath it is reflected.
    expect(expanded?.type === 'expanded' && expanded.value).toEqual(nested);
    // The display→virtual map accounts for it: row 3 is now the fourth entry, not the third.
    expect(table.displayToVirtualIndex.peek().get(3)).toBe(4);

    table.setExpandedHeights(new Map([[2, 120]]));
    expect(table.expandedHeights.peek().get(2)).toBe(120);

    table.toggleRowExpansion(2, 'meta', nested);
    expect(table.rowEntries.peek()).toHaveLength(SEED.length);
    // Closing the row drops its measured height too — otherwise the next expansion of that row
    // would open at the old size.
    expect(table.expandedHeights.peek().has(2)).toBe(false);
  });

  it('pages through the documents', async () => {
    const table = await openView<TableViewApi>(ViewType.TABLE);

    table.setPageSize(5);
    table.setTotalPages(3);
    expect(table.paginatedDocs.peek()).toHaveLength(5);
    expect(table.startIndex.peek()).toBe(0);

    table.setCurrentPage(2);
    expect(table.startIndex.peek()).toBe(5);
    expect(table.paginatedDocs.peek()[0]?.['_id']).toBe('d05');
    // Display indices continue across pages — row numbers are absolute, not per page.
    expect(table.rowEntries.peek()[0]).toMatchObject({ displayIndex: 5, originalIndex: 5 });

    table.setCurrentPage(3);
    expect(table.paginatedDocs.peek()).toHaveLength(2);

    table.setCurrentPage(1);
    table.setPageSize(100);
    table.setTotalPages(1);
  });

  it('searches with the app’s own index and dims what does not match', async () => {
    const table = await openView<TableViewApi>(ViewType.TABLE);
    expect(table.showSearch.peek()).toBe(false);
    table.toggleSearch();
    expect(table.showSearch.peek()).toBe(true);

    // The input is debounced by 250ms; committing with Enter flushes it, which is what the
    // frozen view's `setSearchTerm(searchInput)` does.
    table.handleSearchInput('apac');
    expect(table.searchInput.peek()).toBe('apac');
    table.setSearchTerm('apac');
    expect(table.searchMode.peek()).toEqual({ mode: 'text', term: 'apac' });

    const apacRows = SEED.filter((d) => d.region === 'apac').length;
    expect(table.searchMatchCount.peek()).toBe(apacRows);
    expect(table.matchingDisplayIndices.peek()).toHaveLength(apacRows);
    // Everything else is dimmed rather than filtered out — the row numbers stay stable while
    // the eye is drawn to the matches.
    expect(table.dimmedOriginalIndices.peek()?.size).toBe(SEED.length - apacRows);
    // And the match is located to the CELL — `findMatchCol` answers with the column's INDEX,
    // which is what the view scrolls to.
    const firstMatch = table.matchingDisplayIndices.peek()[0] ?? 0;
    expect(table.findMatchCol(firstMatch)).toBe(table.columns.peek().indexOf('region'));
    // `cellMatchMap` is display index → the set of matching column indices, and `cellMatchKeys`
    // is the same thing flattened to one string per row — a reference-stable key, so a row
    // re-renders only when ITS matches change.
    const regionColumn = table.columns.peek().indexOf('region');
    expect(table.cellMatchMap.peek().get(firstMatch)).toEqual(new Set([regionColumn]));
    expect(table.cellMatchKeys.peek().get(firstMatch)).toBe(String(regionColumn));

    // Clearing takes BOTH halves, and only one of them is obvious: `setSearchTerm('')` cancels a
    // PENDING debounce, so a term that has already committed survives it…
    table.setSearchTerm('');
    expect(table.searchMode.peek()).toEqual({ mode: 'text', term: 'apac' });
    // …and emptying the input is what actually clears, through the short-circuit that reads ''
    // the moment the input is empty rather than waiting out the debounce.
    table.setSearchInput('');
    expect(table.searchMode.peek()).toEqual({ mode: 'none' });
    // `null`, not an empty set: one stable identity for "nothing is dimmed", so the row
    // renderer does not re-compare a fresh set on every keystroke that clears the search.
    expect(table.dimmedOriginalIndices.peek()).toBeNull();

    // And closing the search box clears it too, so re-opening starts blank.
    table.handleSearchInput('eu');
    table.toggleSearch();
    expect(table.searchInput.peek()).toBe('');
    expect(table.showSearch.peek()).toBe(false);
  });

  it('remembers a resized and reordered column', async () => {
    const table = await openView<TableViewApi>(ViewType.TABLE);

    table.setColumnWidths((prev) => new Map(prev).set('region', 320));
    expect(table.columnWidths.peek().get('region')).toBe(320);

    const reordered = ['region', ...table.columns.peek().filter((c) => c !== 'region')];
    table.setColumnOrder(reordered);
    expect(table.columns.peek()).toEqual(reordered);

    // Both go through the same pushed `onTableConfigChange`, so the row carries the whole
    // table config rather than one field.
    await waitForServer(
      async () => (await queryRecord())?.tableConfig?.columnWidths?.['region'] === 320,
      { label: 'tab.setTableConfig' }
    );
    expect((await queryRecord())?.tableConfig?.columnOrder).toEqual(reordered);
  });

  it('takes a value or an updater in each setter the frozen view drives as state', async () => {
    const table = await openView<TableViewApi>(ViewType.TABLE);

    // A resize drag hands `(prev) => next` (the case above); an auto-fit hands the map itself.
    // Both have to land, because the override IS the map the widths computed reads over.
    table.setColumnWidths(new Map([['region', 300]]));
    expect(table.columnWidths.peek().get('region')).toBe(300);
    // …and a column the plain map left out falls back to the default rather than vanishing.
    expect(table.columnWidths.peek().get('amount')).toBe(DEFAULT_COL_WIDTH);
    table.setColumnWidths((prev) => new Map(prev).set('amount', 200));
    expect(table.columnWidths.peek().get('amount')).toBe(200);
    expect(table.columnWidths.peek().get('region')).toBe(300);

    // A drop hands the whole array (the case above); a move-by-one computes it from the
    // previous order, which is the arm that reads `columnOrder` back out.
    const order = table.columns.peek();
    table.setColumnOrder((prev) => [...(prev ?? order)].reverse());
    expect(table.columns.peek()).toEqual([...order].reverse());

    // Expanded rows and their measured heights are two maps the view merges into the same way.
    table.setExpandedRows((prev) => new Map(prev).set(1, { column: 'meta', value: null }));
    expect(table.rowEntries.peek().filter((e) => e.type === 'expanded')).toHaveLength(1);
    table.setExpandedHeights((prev) => new Map(prev).set(1, 180));
    expect(table.expandedHeights.peek().get(1)).toBe(180);
    table.setExpandedRows(new Map());
    table.setExpandedHeights(new Map());
    expect(table.rowEntries.peek()).toHaveLength(SEED.length);
    expect(table.expandedHeights.peek().size).toBe(0);

    // `setShowSearch` is the one search member the view drives as plain state — the toggle
    // command clears the input, this does not.
    table.setShowSearch((prev) => !prev);
    expect(table.showSearch.peek()).toBe(true);
    table.setShowSearch(false);
    expect(table.showSearch.peek()).toBe(false);

    // Back to the seeded shape, so the cases below start where the first one did.
    table.setColumnOrder(null);
    table.setColumnWidths(new Map());
    expect(table.columns.peek()[0]).toBe('_id');
    expect(table.columnWidths.peek().get('region')).toBe(DEFAULT_COL_WIDTH);
  });

  it('offsets nothing while nothing is pinned, and advances by a pinned _id’s own width', async () => {
    const table = await openView<TableViewApi>(ViewType.TABLE);

    // The early return: with an empty pin set there is no block to measure and no column for
    // the scroll shadow to sit on — one shared identity for "nothing is pinned".
    expect(table.pinnedColumns.peek().size).toBe(0);
    expect(table.pinnedLeftOffsets.peek().size).toBe(0);
    expect(table.lastPinnedColumn.peek()).toBeNull();

    // `_id` is the one column with a default of its own — an ObjectId is wider than a word —
    // so the column pinned beside it starts that much further right.
    table.togglePinColumn('_id');
    table.togglePinColumn('amount');
    expect(table.columns.peek().slice(0, 2)).toEqual(['_id', 'amount']);
    expect(table.columnWidths.peek().get('_id')).toBe(ID_COL_WIDTH);
    expect(table.pinnedLeftOffsets.peek().get('_id')).toBe(table.idxWidth.peek());
    expect(table.pinnedLeftOffsets.peek().get('amount')).toBe(table.idxWidth.peek() + ID_COL_WIDTH);
    expect(table.lastPinnedColumn.peek()).toBe('amount');

    table.togglePinColumn('_id');
    table.togglePinColumn('amount');
    expect(table.pinnedLeftOffsets.peek().size).toBe(0);
    expect(table.lastPinnedColumn.peek()).toBeNull();
  });

  it('keeps empty cells last, and compares booleans and dates on their own terms', async () => {
    const table = await openView<TableViewApi>(ViewType.TABLE);
    const notes = () => table.sortedDocs.peek().map((d) => d['note']);
    const ids = () => table.sortedDocs.peek().map((d) => d['_id']);
    const blank = SEED.filter((d) => d.note === null).length;

    // Ascending: the three empty cells sink to the bottom (one comparand null → the null side
    // is always the greater), and they keep the order the page had them in (both null → a tie,
    // which is what makes an empty column stop shuffling the rows under the pointer).
    table.handleSort('note');
    const filled = notes().slice(0, -blank);
    expect(filled).toHaveLength(SEED.length - blank);
    expect(filled.every((n) => n !== null)).toBe(true);
    expect(notes().slice(-blank)).toEqual([null, null, null]);
    expect(ids().slice(-blank)).toEqual(['d00', 'd04', 'd08']);
    expect(notes()[0]).toBe('note 1');

    // Descending flips the comparison but NOT the null rule — the checks happen before the
    // direction does, so an empty cell is last either way.
    table.handleSort('note');
    expect(notes()[0]).toBe('note 9');
    expect(notes().slice(-blank)).toEqual([null, null, null]);
    expect(ids().slice(-blank)).toEqual(['d00', 'd04', 'd08']);
    table.handleSort('note');

    // A boolean column is compared as a boolean rather than as "true" vs "false": true first
    // ascending, and the equal pairs tie rather than reordering.
    table.handleSort('active');
    expect(table.sortedDocs.peek()[0]?.['active']).toBe(true);
    expect(table.sortedDocs.peek().at(-1)?.['active']).toBe(false);
    expect(ids().slice(0, 2)).toEqual(['d00', 'd02']);
    table.handleSort('active');
    expect(table.sortedDocs.peek()[0]?.['active']).toBe(false);
    table.handleSort('active');

    // A date is a tagged leaf, and its sort key is the ISO string the sidecar sent — which
    // compares chronologically because that is what ISO is for.
    table.handleSort('createdAt');
    expect(ids()[0]).toBe('d00');
    table.handleSort('createdAt');
    expect(ids()[0]).toBe('d11');
    table.handleSort('createdAt');
    expect(table.sortState.peek()).toBeNull();
  });

  it('commits a typed term on the debounce, and snaps to empty without waiting', async () => {
    const table = await openView<TableViewApi>(ViewType.TABLE);
    table.toggleSearch();

    // One committed term first, so what the next one lags BEHIND is visible.
    table.handleSearchInput('apac');
    table.setSearchTerm('apac');
    expect(table.searchMode.peek()).toEqual({ mode: 'text', term: 'apac' });

    // A keystroke starts the 250ms debounce, and `setSearchInput` with TEXT leaves it running —
    // only an empty value cancels — so this term arrives on the timer rather than on a flush.
    table.handleSearchInput('e');
    table.setSearchInput((prev) => `${prev}u`);
    expect(table.searchInput.peek()).toBe('eu');
    // No dimming while the debounce runs: `searchTerm` compares the debounced value against the
    // input, so a stale one is not a search at all, and the table does not dim rows for `apac`
    // while the box reads `eu`.
    expect(table.searchMode.peek()).toEqual({ mode: 'none' });
    expect(table.dimmedOriginalIndices.peek()).toBeNull();
    await waitFor(
      () => {
        const mode = table.searchMode.peek();
        return mode.mode === 'text' && mode.term === 'eu';
      },
      { label: 'the 250ms debounce settle' }
    );
    expect(table.searchMode.peek()).toEqual({ mode: 'text', term: 'eu' });
    expect(table.searchMatchCount.peek()).toBe(SEED.filter((d) => d.region === 'eu').length);

    // A row that matches nothing has no matching cell either, and the column lookup answers
    // the first column rather than a -1 the view would scroll to.
    const matches = new Set(table.matchingDisplayIndices.peek());
    const dimmed = SEED.findIndex((_, i) => !matches.has(i));
    expect(dimmed).toBeGreaterThanOrEqual(0);
    expect(table.findMatchCol(dimmed)).toBe(0);

    // Typing again re-arms the debounce; emptying the input reads '' through the
    // short-circuit, so the search is gone before the timer would have fired.
    table.handleSearchInput('apac');
    table.setSearchInput('');
    expect(table.searchMode.peek()).toEqual({ mode: 'none' });
    expect(table.dimmedOriginalIndices.peek()).toBeNull();
    table.toggleSearch();
  });

  it('walks to the page a match is on when nothing pushed a page count', async () => {
    const table = await openView<TableViewApi>(ViewType.TABLE);
    table.setPageSize(4);
    // `totalPages` is an OPTIONAL prop the bridge pushes straight through, so it can be absent;
    // then the scan derives the page count from the result it was handed.
    table.setTotalPages(undefined);
    table.toggleSearch();
    table.handleSearchInput('note 9');
    table.setSearchTerm('note 9');
    // The count covers every page: page one is d00–d03 and holds no match, and the
    // one match, d09, is on page three.
    expect(table.searchMatchCount.peek()).toBe(1);
    expect(table.matchingDisplayIndices.peek()).toEqual([]);

    // d09 sits on page three, and the scan finds it going forwards…
    expect(table.findPageWithMatchCb(1, 'next')).toBe(3);
    // …backwards it wraps round the end instead of giving up at page one…
    expect(table.findPageWithMatchCb(1, 'prev')).toBe(3);
    // …and from the only page that holds it there is nowhere left to go.
    expect(table.findPageWithMatchCb(3, 'next')).toBeNull();

    // The page change has to declare itself a search NAVIGATION or the transition clears the
    // term on the way (trap 35); the bridge pushes that one-shot right before setCurrentPage.
    table.setSearchNavPending(true);
    table.setCurrentPage(3);
    expect(table.searchMode.peek()).toEqual({ mode: 'text', term: 'note 9' });
    expect(table.searchMatchCount.peek()).toBe(1);
    const match = table.matchingDisplayIndices.peek()[0] ?? -1;
    expect(table.findMatchCol(match)).toBe(table.columns.peek().indexOf('note'));

    // With no page command pushed there is nothing to navigate WITH, so the scan declines
    // before it looks at the term.
    table.setOnPageChange(undefined);
    expect(table.findPageWithMatchCb(1, 'next')).toBeNull();

    // …and an ordinary page change is what drops the term and closes the box.
    table.setCurrentPage(1);
    expect(table.searchMode.peek()).toEqual({ mode: 'none' });
    expect(table.showSearch.peek()).toBe(false);
    table.setPageSize(100);
    table.setTotalPages(1);
  });

  it('reduces a single document to one row and a count to none', async () => {
    const table = await openView<TableViewApi>(ViewType.TABLE);
    const loaded = viewer().tab.peek().result?.value;

    // A `findOne` result reaches the table only through the bridge's `data` push — no view
    // switch can get there (trap 34, and `SUPPORTED_VIEWS` for the reason) — and one object is
    // one row rather than no rows.
    const single = await scratchResult(
      `${DB_COLLECTION}.findOne({ _id: 'd03' })`,
      ResultType.SINGLE_DOCUMENT
    );
    table.setData(single);
    expect(table.documents.peek()).toHaveLength(1);
    expect(table.documents.peek()[0]?.['_id']).toBe('d03');
    expect(table.rowEntries.peek()).toHaveLength(1);
    expect(table.columns.peek()).toContain('region');
    // With no array behind it there is no page to scan for a match either.
    expect(table.findPageWithMatchCb(1, 'next')).toBeNull();

    // A count is a number, and a number is no rows at all — not one row holding a number.
    const count = await scratchResult(
      `${DB_COLLECTION}.countDocuments({})`,
      ResultType.COUNT_RESULT
    );
    expect(count).toBe(SEED.length);
    table.setData(count);
    expect(table.documents.peek()).toEqual([]);
    expect(table.rowEntries.peek()).toEqual([]);
    expect(table.maxDisplayIndex.peek()).toBe(-1);

    table.setData(loaded);
    expect(table.documents.peek()).toHaveLength(SEED.length);
  });

  it('starts a tab that never persisted a config unsorted and at the default widths', async () => {
    const otherTabId = await openCollectionTab(harness, target);
    const other = queryTabMember(harness, otherTabId).resultViewer;
    await executeQueryTab(harness, otherTabId, {
      code: `${DB_COLLECTION}.find().limit(3)`,
      until: () => other.documentCount.peek() === 3,
      label: 'the second tab’s result'
    });

    // The other arm of all four construction seeds. The fixture tab has been writing a table
    // config since its first resize, so the no-config side only exists on a tab nobody has
    // configured yet — which is every tab a user has just opened.
    const fresh = await openViewFor<TableViewApi>(other, ViewType.TABLE);
    expect(fresh.sortState.peek()).toBeNull();
    expect(fresh.pinnedColumns.peek().size).toBe(0);
    expect(fresh.columnOrder.peek()).toEqual(fresh.columns.peek());
    const widths = fresh.columnWidths.peek();
    expect(widths.size).toBeGreaterThan(0);
    for (const [column, width] of widths) {
      expect(width).toBe(column === '_id' ? ID_COL_WIDTH : DEFAULT_COL_WIDTH);
    }

    // The `??` beside them: pinned columns with no table config, which is what a tab pinned
    // before the config existed carries. Arranged over the wire, then refreshed through the
    // app's own handle — `tab.setPinnedColumns` broadcasts nothing (trap 23).
    await harness.trpc.tab.setPinnedColumns.mutate({
      id: otherTabId,
      pinnedColumns: ['region']
    });
    await tabGetQuery.invalidate(otherTabId);
    await waitFor(() => other.tab.peek()?.pinnedColumns?.[0] === 'region', {
      label: 'the pinned column on the record'
    });
    // Leaving the table disposes its member, so coming back builds one from the row as it is.
    await openViewFor<TreeViewApi>(other, ViewType.TREE);
    const seeded = await openViewFor<TableViewApi>(other, ViewType.TABLE);
    expect(seeded.pinnedColumns.peek().has('region')).toBe(true);
    expect(seeded.sortState.peek()).toBeNull();

    await harness.trpc.tab.remove.mutate({ id: otherTabId });
  });

  it('rebuilds itself from the config the tab already persisted', async () => {
    const table = await openView<TableViewApi>(ViewType.TABLE);
    table.togglePinColumn('region');
    table.setColumnWidths((prev) => new Map(prev).set('amount', 240));
    table.handleSort('amount');

    // The persist is one 500ms debounce over the whole config…
    await waitForServer(
      async () => {
        const config = (await queryRecord())?.tableConfig;
        return config?.sortColumn === 'amount' && config?.columnWidths?.['amount'] === 240;
      },
      { label: 'the persisted table config' }
    );
    // …and `tab.setTableConfig` broadcasts nothing either, so the RECORD the next member is
    // built from is still the old one until the app's own handle refreshes it (trap 23).
    await tabGetQuery.invalidate(tabId);
    await waitFor(() => viewer().tab.peek()?.tableConfig?.sortColumn === 'amount', {
      label: 'the refreshed tab record'
    });

    // Switching away disposes the member (the collection holds one, for the current view), so
    // coming back CONSTRUCTS a new one — and this is the tab config it constructs from.
    await openView<TreeViewApi>(ViewType.TREE);
    const rebuilt = await openView<TableViewApi>(ViewType.TABLE);
    expect(rebuilt).not.toBe(table);
    expect(rebuilt.sortState.peek()).toEqual({ column: 'amount', direction: 'asc' });
    expect(rebuilt.sortedDocs.peek()[0]?.['amount']).toBe(10);
    expect(rebuilt.columnWidths.peek().get('amount')).toBe(240);
    expect(rebuilt.pinnedColumns.peek().has('region')).toBe(true);
    expect(rebuilt.columns.peek()[0]).toBe('region');

    // Put the tab back the way it was found — on the SERVER and in the record the tree and
    // the codegen cases below build their own members from, which is two steps for the same
    // reason the two above were.
    rebuilt.togglePinColumn('region');
    rebuilt.handleSort('amount'); // desc
    rebuilt.handleSort('amount'); // off
    rebuilt.setColumnWidths(new Map());
    expect(rebuilt.sortState.peek()).toBeNull();
    await waitForServer(async () => !(await queryRecord())?.tableConfig?.sortColumn, {
      label: 'the cleared sort, persisted'
    });
    await tabGetQuery.invalidate(tabId);
    await waitFor(() => !viewer().tab.peek()?.tableConfig?.sortColumn, {
      label: 'the refreshed tab record'
    });
  });

  it('selects a row, extends the range, toggles one off and clears', async () => {
    const table = await openView<TableViewApi>(ViewType.TABLE);
    const selection = table.selection;
    const ids = () => table.getSelectedDocs(selection.selected.peek()).map((d) => d['_id']);

    // The selection is CONTROLLER state (`documentSelection.ts`, moved out of the React hook
    // so a cross-panel move keeps it), and the gestures that write it stay in React — so a
    // click, a Shift-click and a Ctrl-click are these four calls, and nothing here is a mouse.
    expect(selection.count.peek()).toBe(0);
    selection.add(0);
    selection.setAnchor(0);
    expect(selection.count.peek()).toBe(1);
    expect(selection.anchor.peek()).toBe(0);
    expect(ids()).toEqual(['d00']);

    // A Shift-click hands the whole span from the anchor, and it is ADDITIVE — a second range
    // joins the first rather than replacing it, which is what makes two Shift-clicks build up.
    selection.addRange([1, 2, 3]);
    expect(selection.count.peek()).toBe(4);
    expect(ids()).toEqual(['d00', 'd01', 'd02', 'd03']);

    // Ctrl-click is the same call both ways: off a selected row, on again for an absent one.
    selection.toggle(2);
    expect(ids()).toEqual(['d00', 'd01', 'd03']);
    selection.toggle(2);
    expect(ids()).toEqual(['d00', 'd01', 'd02', 'd03']);

    // Select-all-on-page REPLACES, so it does not depend on what was already there…
    selection.replace(table.pageDocumentIndices.peek());
    expect(selection.count.peek()).toBe(SEED.length);
    // …and replacing with nothing takes the same shared-empty path a clear does.
    selection.replace([]);
    expect(selection.count.peek()).toBe(0);
    expect(ids()).toEqual([]);

    // Escape clears the anchor along with the selection — otherwise the next Shift-click would
    // measure from a row nothing is selected on.
    selection.add(5);
    selection.setAnchor(5);
    selection.clear();
    expect(selection.count.peek()).toBe(0);
    expect(selection.anchor.peek()).toBeNull();

    // And clearing an EMPTY selection is not a change: the empty set is one shared identity,
    // so every reader that dedupes on it sees nothing happen rather than a fresh `Set`.
    const empty = selection.selected.peek();
    selection.clear();
    expect(selection.selected.peek()).toBe(empty);
  });
});

describe('the tree view', () => {
  it('flattens the documents into rows and expands a path', async () => {
    const tree = await openView<TreeViewApi>(ViewType.TREE);

    const rows = tree.flatRows.peek();
    expect(rows.length).toBeGreaterThan(0);
    // The first page's documents are seeded expanded — a tree that opens fully collapsed is
    // useless for reading a result.
    expect(rows.some((r) => r.kind === 'field')).toBe(true);
    expect(tree.pageDocumentIndices.peek()).toEqual(
      Array.from({ length: SEED.length }, (_, i) => i)
    );

    // A nested object is its own togglable path.
    const metaRow = rows.find((r) => r.kind === 'field' && r.path?.endsWith('.meta'));
    expect(metaRow).toBeDefined();
    const path = metaRow?.path ?? '';
    expect(path).not.toBe('');
    const before = tree.flatRows.peek().length;
    tree.onToggle(path);
    expect(tree.expandedPaths.peek().has(path)).toBe(true);
    expect(tree.flatRows.peek().length).toBeGreaterThan(before);

    // Collapsing takes the children with it, so re-expanding does not restore a half-open
    // subtree.
    tree.onToggle(path);
    expect(tree.flatRows.peek().length).toBe(before);
    expect([...tree.expandedPaths.peek()].some((p) => p.startsWith(`${path}.`))).toBe(false);

    tree.onCollapseAll();
    expect(tree.expandedPaths.peek().size).toBe(0);
    const collapsed = tree.flatRows.peek().length;
    tree.onExpandAll();
    expect(tree.flatRows.peek().length).toBeGreaterThan(collapsed);
  });

  it('searches the tree and highlights the fields that match', async () => {
    const tree = await openView<TreeViewApi>(ViewType.TREE);

    expect(tree.showSearch.peek()).toBe(false);
    tree.onToggleSearch();
    tree.onSearchInput('apac');
    // The tree commits on Enter through the same flush the table uses.
    tree.onFlushSearch();

    expect(tree.searchMode.peek()).toEqual({ mode: 'text', term: 'apac' });
    expect(tree.highlightTerm.peek()).toBe('apac');
    await waitFor(() => tree.matchCount.peek() > 0, { label: 'the tree search matches' });
    expect(tree.matchingFieldIndices.peek().length).toBe(tree.matchCount.peek());
    // Every matching row is a field row, and the rows around it are its ancestors — the search
    // expands what it needs to show a match.
    const rows = tree.flatRows.peek();
    for (const index of tree.matchingFieldIndices.peek()) {
      expect(rows[index]?.kind).toBe('field');
      expect(rows[index]?.highlighted).toBe(true);
    }

    tree.onSearchInput('');
    expect(tree.searchMode.peek()).toEqual({ mode: 'none' });
    expect(tree.matchCount.peek()).toBe(0);
    tree.onToggleSearch();
  });

  it('remembers the sticky headers and the key column width', async () => {
    const tree = await openView<TreeViewApi>(ViewType.TREE);

    // C — a `kv` preference, which is where the app keeps things too small for the tab row.
    expect(tree.stickyHeaders.peek()).toBe(true);
    tree.onToggleStickyHeaders();
    expect(tree.stickyHeaders.peek()).toBe(false);
    expect([...harness.fakes.kv.values()]).toContain('false');
    tree.onToggleStickyHeaders();

    // The width is debounced before it persists — a drag is a stream of values and only the
    // one it settles on is worth a row write.
    tree.onKeyColWidthChange(260);
    expect(tree.keyColWidth.peek()).toBe(260);
    await waitForServer(async () => (await queryRecord())?.treeConfig?.keyColWidth === 260, {
      label: 'tab.setTreeConfig'
    });
  });

  it('hands back the documents a selection points at', async () => {
    const tree = await openView<TreeViewApi>(ViewType.TREE);
    expect(tree.getSelectedDocs(new Set([0, 2]))).toEqual([
      expect.objectContaining({ _id: 'd00' }),
      expect.objectContaining({ _id: 'd02' })
    ]);
    expect(tree.getSelectedDocs(new Set())).toEqual([]);
  });

  it('closes a document over the fields opened inside it', async () => {
    const tree = await openView<TreeViewApi>(ViewType.TREE);
    tree.onCollapseAll();

    // A document header is a parent like any other, so its own fields are the descendants the
    // collapse has to sweep — the case above collapsed a nested object that had none open.
    tree.onToggle('doc[0]');
    tree.onToggle('doc[0].meta');
    expect(tree.expandedPaths.peek().has('doc[0].meta')).toBe(true);
    expect(tree.flatRows.peek().some((r) => r.path === 'doc[0].meta.channel')).toBe(true);

    tree.onToggle('doc[0]');
    // Both go: the child by the prefix scan, the parent by the delete after it. Otherwise
    // re-opening the document would show `meta` already open, which nothing asked for.
    expect(tree.expandedPaths.peek().has('doc[0].meta')).toBe(false);
    expect(tree.expandedPaths.peek().has('doc[0]')).toBe(false);
  });

  it('walks to the page a tree match is on, and keeps the term when it lands', async () => {
    const tree = await openView<TreeViewApi>(ViewType.TREE);

    // Nothing in this suite had ever paged the TREE — `totalPages` and the page command are
    // pushed inputs (`openView` wires the command the way the bridge does), and a page or size
    // that never changes leaves the whole reset transition cold.
    tree.setPageSize(4);
    tree.setTotalPages(3);
    expect(tree.pageDocumentIndices.peek()).toEqual([0, 1, 2, 3]);
    // The size change IS a transition: the first three documents of the new page re-seed
    // expanded, whatever was open before.
    expect([...tree.expandedPaths.peek()].sort()).toEqual(['doc[0]', 'doc[1]', 'doc[2]']);
    // With no search running there is no term to highlight — one empty string, not the
    // lagging debounced input.
    expect(tree.highlightTerm.peek()).toBe('');

    tree.onToggleSearch();
    tree.onSearchInput('note 9');
    tree.onFlushSearch();
    // d09 is on page three, so page one matches nothing — and the auto-expand effect takes its
    // "found nothing to open" arm rather than writing an unchanged set back.
    expect(tree.matchCount.peek()).toBe(0);
    expect([...tree.expandedPaths.peek()].sort()).toEqual(['doc[0]', 'doc[1]', 'doc[2]']);

    // Forwards finds it, and backwards wraps round the end rather than giving up at page one…
    expect(tree.findPageWithMatchCb(1, 'next')).toBe(3);
    expect(tree.findPageWithMatchCb(1, 'prev')).toBe(3);
    // …and from the only page that holds it there is nowhere left to go.
    expect(tree.findPageWithMatchCb(3, 'next')).toBeNull();
    // `totalPages` is optional — absent, the scan derives the page count from the result.
    tree.setTotalPages(undefined);
    expect(tree.findPageWithMatchCb(1, 'next')).toBe(3);
    tree.setTotalPages(3);

    // The scan ARMS the nav flag on a non-null answer (the view drives `onPageChange` with it
    // synchronously), and the transition consumes it: this page change keeps the term alive.
    tree.setCurrentPage(3);
    expect(tree.searchMode.peek()).toEqual({ mode: 'text', term: 'note 9' });
    expect(tree.showSearch.peek()).toBe(true);
    await waitFor(() => tree.matchCount.peek() > 0, { label: 'the match on page three' });
    const rows = tree.flatRows.peek();
    expect(rows[tree.matchingFieldIndices.peek()[0]!]?.path).toBe('doc[9].note');

    // A page change nobody armed is a USER page change, and that one drops the term and closes
    // the box — which is what stops a stale search dimming the page just turned to.
    tree.setCurrentPage(1);
    expect(tree.searchMode.peek()).toEqual({ mode: 'none' });
    expect(tree.showSearch.peek()).toBe(false);
    expect(tree.matchCount.peek()).toBe(0);

    // …which leaves the scan nothing to look for, so it declines before it reads a page…
    expect(tree.findPageWithMatchCb(1, 'next')).toBeNull();
    // …and with no page command pushed there is nothing to navigate WITH either, which it
    // answers even earlier — before it asks whether there is a term at all.
    tree.setOnPageChange(undefined);
    expect(tree.findPageWithMatchCb(1, 'next')).toBeNull();

    // Leaving the view disposes the member, so the cases below build a fresh one from the
    // ResultViewer's own page state rather than from what this case left pushed.
    await openView<TableViewApi>(ViewType.TABLE);
    await openView<TreeViewApi>(ViewType.TREE);
  });

  it('drives its own selection, which the table’s never reached', async () => {
    const tree = await openView<TreeViewApi>(ViewType.TREE);
    const selection = tree.selection;
    const ids = () => tree.getSelectedDocs(selection.selected.peek()).map((d) => d['_id']);

    // Per view, and it always was: `views` is keyed by view type, so switching disposed the
    // table's member and its selection with it. Each controller owns its own instance.
    expect(selection.count.peek()).toBe(0);

    selection.add(1);
    selection.setAnchor(1);
    selection.addRange([2, 3]);
    selection.toggle(3);
    expect(selection.anchor.peek()).toBe(1);
    expect(ids()).toEqual(['d01', 'd02']);

    // The tree resolves a selection through the page's own indices, so a document off the page
    // is not in the answer even while its index is in the set.
    selection.replace([0, 99]);
    expect(selection.count.peek()).toBe(2);
    expect(ids()).toEqual(['d00']);

    selection.clear();
    expect(selection.count.peek()).toBe(0);
    expect(ids()).toEqual([]);
  });

  it('opens a single document as a tree with no documents in it', async () => {
    const soloTabId = await openCollectionTab(harness, target);
    const solo = queryTabMember(harness, soloTabId).resultViewer;
    await executeQueryTab(harness, soloTabId, {
      code: `${DB_COLLECTION}.findOne({ _id: 'd03' })`,
      until: () => solo.resultType.peek() === ResultType.SINGLE_DOCUMENT,
      label: 'the single document'
    });

    // Unlike the table, the tree is a view a `findOne` LISTS (`SUPPORTED_VIEWS`), so this shape
    // arrives by a real view switch rather than by the bridge's `data` push — and every "not an
    // array" arm in the flattener, the page indices and the selection is on the other side of it.
    const tree = await openViewFor<TreeViewApi>(solo, ViewType.TREE);

    // The fields ARE the rows: no document header to expand, level 0, and paths rooted at the
    // empty string, so the leading dot is part of every one of them.
    const rows = tree.flatRows.peek();
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.kind === 'field' && r.level === 0)).toBe(true);
    expect(rows.map((r) => r.path)).toContain('.region');
    // No array behind it means no page to index, nothing to select and nowhere to page to.
    expect(tree.pageDocumentIndices.peek()).toEqual([]);
    expect(tree.getSelectedDocs(new Set([0]))).toEqual([]);
    expect(tree.findPageWithMatchCb(1, 'next')).toBeNull();

    const collapsed = rows.length;
    tree.onToggle('.meta');
    expect(tree.flatRows.peek().length).toBeGreaterThan(collapsed);
    tree.onToggle('.meta');
    expect(tree.flatRows.peek().length).toBe(collapsed);

    // Expand All walks the single document from the same empty root the flattener does, so the
    // paths it opens carry the leading dot the rows do and the two sets meet.
    tree.onExpandAll();
    expect([...tree.expandedPaths.peek()].sort()).toEqual(['.meta', '.tags']);
    // Everything expandable is open: `meta`'s two fields and `tags`' two items are rows now.
    expect(tree.flatRows.peek().length).toBe(collapsed + 4);
    tree.onCollapseAll();
    expect(tree.flatRows.peek().length).toBe(collapsed);

    // A search takes the same non-array arm, and the single document is put through the match
    // decision an array's document gets — so a term that IS in it highlights the field holding
    // it rather than nothing at all.
    tree.onToggleSearch();
    tree.onSearchInput('note 3');
    tree.onFlushSearch();
    expect(tree.searchMode.peek()).toEqual({ mode: 'text', term: 'note 3' });
    expect(rows.some((r) => r.path === '.note')).toBe(true); // the term is right there
    expect(tree.matchCount.peek()).toBe(1);
    const matched = tree.flatRows.peek()[tree.matchingFieldIndices.peek()[0]!];
    expect(matched?.path).toBe('.note');

    // A term that is NOT in it dims the document instead — the feedback an array's non-matching
    // header gets, rather than a tree that looks like nothing was searched.
    tree.onSearchInput('no such value');
    tree.onFlushSearch();
    expect(tree.matchCount.peek()).toBe(0);
    expect(tree.flatRows.peek().every((r) => r.dimmed)).toBe(true);

    await harness.trpc.tab.remove.mutate({ id: soloTabId });
  });
});

describe('the statements a table selection generates', () => {
  /**
   * The delete confirm is React's `useConfirm` rather than `deps.confirm` (it carries JSX
   * details), so a headless test IS its stand-in — the one place this file plays the bridge,
   * the same way `resultViewer.client.integration.test.ts` does. Answering through the third button runs the
   * flow's `onTertiary`, which opens the statement as a query instead of executing it: the
   * generated code is what these cases are about, and the fixture survives them intact.
   */
  function confirmByOpeningATab(): { previews: string[] } {
    const captured = { previews: [] as string[] };
    viewer().setConfirmDelete(async (request) => {
      captured.previews = request.idPreviews ?? [];
      request.onTertiary?.();
      return false;
    });
    return captured;
  }

  it('filters on the _id these documents actually have — a string, not an ObjectId', async () => {
    const table = await openView<TableViewApi>(ViewType.TABLE);
    const captured = confirmByOpeningATab();

    // The table's own selection is what the bulk action is handed: two rows, in the order the
    // page shows them — which is the seeded one, the case above having put the sort back.
    expect(table.sortState.peek()).toBeNull();
    const selected = table.getSelectedDocs(new Set([0, 1]));
    expect(selected.map((d) => d['_id'])).toEqual(['d00', 'd01']);

    // A `_id` that is a plain string stays a quoted string in the filter — an ObjectId
    // constructor around it would match nothing — and several of them become one `$or`.
    const bulk = await generatedCode(() => viewer().onDeleteDocuments(selected));
    expect(bulk).toContain('deleteMany(');
    expect(bulk).toContain('$or: [');
    expect(bulk).toContain(`{ _id: 'd00' }`);
    expect(bulk).toContain(`{ _id: 'd01' }`);
    expect(bulk).not.toContain('ObjectId(');
    // The confirm's preview list renders the same id the other way — quoted, not constructed.
    expect(captured.previews).toEqual([`"d00"`, `"d01"`]);

    // One document is a `deleteOne` with the same filter rather than an `$or` of one.
    const single = await generatedCode(() => viewer().onDeleteDocument(0, selected[0]!));
    expect(single).toContain(`.deleteOne({ _id: 'd00' })`);
    expect(single).not.toContain('$or');

    viewer().setConfirmDelete(null);
    // Nothing was executed: the third button opens a tab, it does not run the statement — so
    // the rows the rest of this file reads are all still there.
    expect(viewer().documentCount.peek()).toBe(SEED.length);
  });

  it('writes each value in the fixture as the constructor that restores it', async () => {
    const table = await openView<TableViewApi>(ViewType.TABLE);
    const doc = table.documents.peek()[0]!;

    const insert = await generatedCode(() => viewer().onInsertDocument(0, doc));
    // Statements are FORMATTED before they reach the tab (trap 36), so these read the way the
    // user's editor does: single quotes, unquoted identifier keys.
    expect(insert).toContain('.insertOne(');
    expect(insert).toContain(`new Date('2026-01-01T00:00:00Z')`); // the `$date` string arm
    expect(insert).toContain('note: null'); // a null cell is a null, not a missing key
    expect(insert).toContain(`channel: 'web'`); // an ordinary nested object
    expect(insert).toContain(`tags: ['alpha', 'beta']`); // an array of scalars
    expect(insert).toContain('active: true');
    expect(insert).toContain('amount: 120');
    // "Insert Document" DELETES the `_id`, as "Clone Document" does: assigning undefined would
    // survive serialization as a literal `_id: undefined` line in the user's editor.
    expect(insert).not.toContain('_id:');
    const clone = await generatedCode(() => viewer().onCloneDocument(0, doc));
    expect(clone).toContain('.insertOne(');
    expect(clone).not.toContain('_id:');
  });
});
