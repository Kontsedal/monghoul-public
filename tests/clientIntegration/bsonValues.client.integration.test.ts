/**
 * Every BSON type, end to end.
 *
 * `queryTab/utils/` is not a feature — it is the value layer five features share, and its
 * residue is **value-shape arms**: `extendedJSON` / `extendedJSONValues` (what a type is called
 * and what its raw text is), `documentCodegen` (the statement a menu action writes),
 * `pathUtils` (the cell a click names), `resultTypes` (what the whole result is) and
 * `searchUtils` (what a term matches). None of them can be reached by naming a feature; they
 * are reached by putting a document of the right SHAPE through a view. So this file seeds one
 * collection with a field of every BSON type the driver can store and drives the tree, the
 * table, the document actions and the inline editor over it.
 *
 * **The premise, and it is measured rather than assumed (the first case):** the sidecar
 * serializes with `EJSON.serialize(…, { relaxed: true })` (`providers/mongodb/client/mongoSerialization.ts:32`),
 * and relaxed Extended JSON is lossy in specific ways. An Int32, a Long and a Double all arrive
 * as plain JSON numbers (the Long lossily); a `BSONSymbol` arrives as a string; a DBRef and a
 * code-with-scope arrive as ordinary two-key objects. What survives as a tagged leaf is
 * `$oid`, `$date` (an ISO string, or `{$numberLong}` for a pre-1970 date), `$numberDecimal`,
 * `$numberDouble` (only for NaN / Infinity), `$binary`, `$regularExpression`, `$timestamp`,
 * `$minKey`, `$maxKey` and `$code`. That list is exactly what these utilities can be shown, so
 * it is what this file drives — and the arms for `$numberLong`, `$numberInt`, `$symbol`,
 * `$ref`, `$undefined` and the legacy `$regex` are unreachable from a real result (trap 21).
 *
 *  - **S** throughout: every value comes off `mongodb-plain` through the app's own serializer,
 *    and the generated statements are executed and read back with the driver.
 *  - **C** for the search worker — this file hands in one it controls, so the SAME searches run
 *    once against a real index (built by the app's own `buildSearchIndex`) and once against the
 *    synchronous `deepMatchesSearch` fallback the composable uses while a build is in flight.
 *  - **E** for the refusals with a real condition: a document whose `_id` is not an ObjectId,
 *    a value the editor's own validator rejects.
 *
 * Needs `mongodb-plain` (docker/docker-compose.test.yml, 27025) and `bun run test:client:integration`.
 */

import type { AppDeps } from '@renderer/platform/deps';
import type { ResultViewerApi } from '@renderer/results/resultViewer.controller';
import { ResultType, ViewType } from '@renderer/results/values/resultTypes';
import { buildSearchIndex } from '@renderer/results/values/searchUtils';
import type { TableViewApi } from '@renderer/results/views/tableView/tableView.controller';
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
  waitFor
} from '@tests/clientIntegration/harness';
import { MONGO_URI, type SeededCollection, seedDatabase } from '@tests/clientIntegration/mongo';
import {
  Binary,
  BSONRegExp,
  BSONSymbol,
  Code,
  DBRef,
  Decimal128,
  Long,
  MaxKey,
  MinKey,
  MongoClient,
  ObjectId,
  Timestamp,
  UUID
} from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const VALUES = 'values';
const RUNNABLE = 'runnable';
const EDITS = 'edits';
const IDS = 'ids';
const SPARSE = 'sparse';

/**
 * Fixed IDs for the searched documents: a random one can hold a searched text, such as `2026`, and
 * then its column matches too.
 */
const fixedId = (last: string) => new ObjectId(`65a1b2c3d4e5f6a7b8c9d0${last}`);
const REF_ID = fixedId('ff');
const WHEN = new Date('2026-02-03T04:05:06.000Z');
/** Before the epoch on purpose: relaxed EJSON writes THIS one as `{$date: {$numberLong}}`. */
const ANCIENT = new Date('1930-05-05T00:00:00.000Z');

/**
 * Twelve documents, each with a field of every BSON type the driver can store — plus the two
 * shapes that are NOT single-key Extended JSON (`scoped`, a code-with-scope, and `ref`, a
 * DBRef), because "this is an ordinary object" is a branch of its own in every one of these
 * utilities. `marker` puts one distinctive word on the last document, which is what the
 * cross-page search needs.
 */
const VALUE_DOCS = Array.from({ length: 12 }, (_, i) => ({
  _id: fixedId(String(i).padStart(2, '0')),
  label: `row-${String(i).padStart(2, '0')}`,
  marker: i === 11 ? 'zebra' : 'plain',
  count: 40 + i,
  ratio: 1.5,
  odd: Number.NaN,
  huge: Long.fromString('9007199254740993'),
  price: Decimal128.fromString('12.5'),
  flag: i % 2 === 0,
  empty: null,
  when: WHEN,
  ancient: ANCIENT,
  blob: new Binary(Buffer.from('hello'), 0),
  ticket: new UUID(),
  pattern: new BSONRegExp('^ab', 'i'),
  stamp: new Timestamp({ t: 1700000000, i: 3 }),
  lowest: new MinKey(),
  highest: new MaxKey(),
  fn: new Code('function () { return 1; }'),
  scoped: new Code('function () { return x; }', { x: 1 }),
  sym: new BSONSymbol('sym-value'),
  ref: new DBRef('others', REF_ID),
  nested: { channel: 'web', deep: { level: 2 } },
  list: [1, 'two'],
  objects: [{ k: 'first' }, { k: 'second' }],
  blanks: [] as unknown[],
  hollow: {},
  'odd key': 'quoted'
}));

/**
 * The clone-and-run fixture: every type a generated statement can both WRITE and store. The
 * two left out are the ones relaxed EJSON flattens into `$`-prefixed plain objects — a
 * code-with-scope and a DBRef — which the codegen emits verbatim and the server then refuses
 * for storage. Pinned in the shapes case rather than here.
 */
const RUNNABLE_DOC = {
  _id: new ObjectId(),
  name: 'the original',
  count: 7,
  ratio: 1.5,
  odd: Number.NaN,
  price: Decimal128.fromString('12.5'),
  flag: true,
  empty: null,
  when: WHEN,
  ancient: ANCIENT,
  blob: new Binary(Buffer.from('hello'), 0),
  ticket: new UUID(),
  pattern: new BSONRegExp('^ab', 'i'),
  stamp: new Timestamp({ t: 1700000000, i: 3 }),
  lowest: new MinKey(),
  highest: new MaxKey(),
  fn: new Code('function () { return "quoted"; }'),
  nested: { channel: 'web' },
  list: [1, 'two'],
  objects: [{ k: 'first' }],
  blanks: [] as unknown[],
  hollow: {},
  'odd key': 'quoted'
};

/** One document per `_id` shape the path helpers have to turn into a filter. */
const ID_DOCS = [
  { _id: 'string-id', kind: 'text' },
  { _id: 7, kind: 'number' },
  { _id: new ObjectId(), kind: 'oid' },
  { _id: Decimal128.fromString('12.5'), kind: 'decimal' }
];

/** Two documents that do not agree on their fields — the empty cell is a shape of its own. */
const SPARSE_DOCS = [{ tag: 'has-all', extra: 'here' }, { tag: 'missing-extra' }];

/** Plain documents for the edit machine — kept apart so an edit never disturbs the shapes. */
const EDIT_DOCS = Array.from({ length: 6 }, (_, i) => ({
  _id: new ObjectId(),
  name: `edit-${i}`,
  value: 'seed',
  n: 1,
  nested: { inner: 'x' },
  list: ['a', 'b']
}));

let fixture: SeededCollection;
let harness: IntegrationHarness;
let target: ConnectedCollection;
let tabId: string;

/** The search worker this file controls — see the header (C). */
let indexAnswers = true;
const searchWorker: AppDeps['searchWorker'] = {
  build: (docs, onReady) => {
    // Production's own indexer over the app's own documents: only the thread is different.
    if (indexAnswers) onReady(buildSearchIndex(docs));
    return () => {};
  }
};

function viewer(): ResultViewerApi {
  return queryTabMember(harness, tabId).resultViewer;
}

/** The documents as the viewer holds them — the app's own serialization. */
function documents(): Record<string, unknown>[] {
  return (viewer().tab.peek().result?.value ?? []) as Record<string, unknown>[];
}

async function run(code: string, until: () => boolean, label?: string): Promise<void> {
  await executeQueryTab(harness, tabId, { code, until, label });
}

/** Run `code` and wait for the result type it produces — the detector IS the assertion. */
async function runFor(code: string, type: ResultType): Promise<void> {
  await run(code, () => viewer().resultType.peek() === type, `${type} from ${code}`);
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

/** What MongoDB itself calls the stored type — the only honest end of a round trip. */
async function storedTypes(
  collection: string,
  filter: Record<string, unknown>,
  fields: string[]
): Promise<Record<string, string>> {
  const projection = Object.fromEntries(fields.map((f) => [f, { $type: `$${f}` }]));
  const [row] = await withMongo((client) =>
    client
      .db(fixture.dbName)
      .collection(collection)
      .aggregate([{ $match: filter }, { $project: projection }])
      .toArray()
  );
  if (!row) throw new Error(`no document matched ${JSON.stringify(filter)}`);
  return row as unknown as Record<string, string>;
}

const tabKeys = () => new Set(harness.root.api.tabs.items.peek().map((item) => item.key));

/** The tab a document action opened, and the code it carries. */
async function openedTab(before: Set<string>): Promise<{ id: string; code: string }> {
  await waitFor(() => harness.root.api.tabs.items.peek().some((item) => !before.has(item.key)), {
    label: 'the generated tab'
  });
  const added = harness.root.api.tabs.items.peek().find((item) => !before.has(item.key))!;
  const record = await harness.trpc.tab.get.query({ id: added.key });
  return { id: added.key, code: record?.type === 'query' ? record.code : '' };
}

/** The code a document action generates, with the tab it opened closed again. */
async function generated(action: () => void): Promise<string> {
  const before = tabKeys();
  action();
  const tab = await openedTab(before);
  await harness.trpc.tab.remove.mutate({ id: tab.id });
  return tab.code;
}

/**
 * Switch to `view` and wire the pushed commands the way the bridges do (`documentViews.client.integration.test.ts`
 * → `openView`, verbatim: the page command is what `findPageWithMatchCb` needs).
 */
async function openView<T>(view: ViewType): Promise<T> {
  const result = viewer();
  result.onViewChange(view);
  await waitFor(() => result.views.items.peek().some((m) => m.key === view), {
    label: `the ${view} member`
  });
  const api = result.views.items.peek().find((m) => m.key === view)?.api as unknown as T & {
    setData: (data: unknown) => void;
    setOnPageChange?: (fn: (page: number) => void) => void;
  };
  // `data` is a PUSHED input on both views — seeded at construction and kept live by the
  // bridge — so a member that outlives a new query still holds the old documents until
  // something pushes. This is that push (`tableView.bridge.ts` / `treeView.bridge.ts`).
  api.setData(result.tab.peek().result?.value);
  api.setOnPageChange?.((page) => result.onPageChange(page));
  return api as T;
}

/** The whole result, as one lower-cased blob per field, keyed by column. */
function cellMatches(table: TableViewApi, row: number): string[] {
  const columns = table.columns.peek();
  const matched = table.cellMatchMap.peek().get(row) ?? new Set<number>();
  return [...matched].map((c) => columns[c]!).sort();
}

/** Commit a table search term past its debounce, the way Enter does. */
function search(table: TableViewApi, term: string): void {
  table.handleSearchInput(term);
  table.setSearchTerm(term);
}

beforeAll(async () => {
  fixture = await seedDatabase('bsonvalues', {
    [VALUES]: VALUE_DOCS,
    [RUNNABLE]: [RUNNABLE_DOC],
    [EDITS]: EDIT_DOCS,
    [IDS]: ID_DOCS,
    [SPARSE]: SPARSE_DOCS
  });
  harness = await createIntegrationHarness({ deps: { searchWorker } });
  target = await arrangeConnection(harness, {
    label: 'bson-values',
    dbName: fixture.dbName,
    collectionName: VALUES
  });
  tabId = await openCollectionTab(harness, target);

  await run(
    `db.collection('${VALUES}').find({}).sort({ label: 1 })`,
    () => viewer().documentCount.peek() === VALUE_DOCS.length,
    'the seeded values'
  );
}, 120_000);

afterAll(async () => {
  await harness?.dispose();
  await stopSharedSidecar();
  await fixture?.drop();
});

describe('what a real result actually carries', () => {
  it('tags ten BSON types and flattens the rest', () => {
    const doc = documents()[0]!;

    // Tagged leaves — one key, starting with `$`, which is what `isExtendedJSONType` means.
    expect(doc['_id']).toEqual({ $oid: expect.stringMatching(/^[0-9a-f]{24}$/) });
    expect(doc['when']).toEqual({ $date: '2026-02-03T04:05:06Z' });
    // Relaxed EJSON only writes an ISO string for dates inside [1970, 9999]; anything else
    // falls back to the canonical form, which is the only way `{$date: {$numberLong}}` — and
    // the nested-extraction arm behind it — is reachable at all.
    expect(doc['ancient']).toEqual({ $date: { $numberLong: String(ANCIENT.getTime()) } });
    expect(doc['price']).toEqual({ $numberDecimal: '12.5' });
    expect(doc['odd']).toEqual({ $numberDouble: 'NaN' });
    expect(doc['blob']).toEqual({ $binary: { base64: 'aGVsbG8=', subType: '00' } });
    expect(doc['ticket']).toMatchObject({ $binary: { subType: '04' } });
    expect(doc['pattern']).toEqual({ $regularExpression: { pattern: '^ab', options: 'i' } });
    expect(doc['stamp']).toEqual({ $timestamp: { t: 1700000000, i: 3 } });
    expect(doc['lowest']).toEqual({ $minKey: 1 });
    expect(doc['highest']).toEqual({ $maxKey: 1 });
    expect(doc['fn']).toEqual({ $code: 'function () { return 1; }' });

    // An Int32 and a Double stay plain numbers (relaxed Extended JSON), and neither can lose
    // anything. A Long keeps every digit: the sidecar restores int64 after serializing, so
    // `{$numberLong}` reaches the client, and an Edit or Delete on a Long `_id` builds a filter
    // that matches.
    expect(doc['count']).toBe(40);
    expect(doc['ratio']).toBe(1.5);
    expect(doc['huge']).toEqual({ $numberLong: '9007199254740993' });
    // A BSONSymbol comes back as a plain string, so `$symbol` is unreachable too.
    expect(doc['sym']).toBe('sym-value');
    // Two keys is not Extended JSON: a code-with-scope and a DBRef are ordinary objects to
    // every one of these utilities — expandable in the tree, JSON in a generated statement.
    expect(doc['scoped']).toEqual({ $code: 'function () { return x; }', $scope: { x: 1 } });
    expect(doc['ref']).toMatchObject({ $ref: 'others', $id: { $oid: REF_ID.toHexString() } });
  });
});

describe('the raw text every leaf reduces to', () => {
  it('matches a search against each type’s own rendering', async () => {
    const table = await openView<TableViewApi>(ViewType.TABLE);
    table.toggleSearch();

    // Each term below exists only in ONE field's raw text, and the cell match map says which —
    // so every arm of `getRawValue`'s switch is named by the column it lit up.
    search(table, 'minkey');
    expect(cellMatches(table, 0)).toEqual(['lowest']);
    search(table, 'maxkey');
    expect(cellMatches(table, 0)).toEqual(['highest']);
    search(table, 'timestamp(1700000000, 3)');
    expect(cellMatches(table, 0)).toEqual(['stamp']);
    search(table, '[code]');
    expect(cellMatches(table, 0)).toEqual(['fn']);
    // Both binaries reduce to the same placeholder — the bytes are deliberately not searchable.
    search(table, '[binary]');
    expect(cellMatches(table, 0)).toEqual(['blob', 'ticket']);
    // A regex reduces to its literal. Before `$regularExpression` was a case here it reduced
    // to `[object Object]`, which is what a user saw in the cell as well.
    search(table, '/^ab/i');
    expect(cellMatches(table, 0)).toEqual(['pattern']);
    // The default arm — `String(val)` — is what a decimal and an ObjectId share.
    search(table, '12.5');
    expect(cellMatches(table, 0)).toEqual(['price']);
    search(table, (documents()[0]!['_id'] as { $oid: string }).$oid);
    expect(cellMatches(table, 0)).toEqual(['_id']);
    // A date reduces through the app's own absolute formatter, and the pre-epoch one takes the
    // `{$numberLong}` arm of `dateInput` to get there.
    search(table, '2026');
    expect(cellMatches(table, 0)).toEqual(['when']);
    search(table, '1930');
    expect(cellMatches(table, 0)).toEqual(['ancient']);
    // Not a tagged leaf: an ordinary object stringifies, which is how a DBRef is searchable.
    search(table, 'others');
    expect(cellMatches(table, 0)).toEqual(['ref']);
    // And a column NAME is a match of its own, ahead of any value.
    search(table, 'hollow');
    expect(cellMatches(table, 0)).toEqual(['hollow']);

    table.setSearchInput('');
    table.toggleSearch();
  });

  it('leaves a cell the document does not have out of the match', async () => {
    // Two documents that disagree about their fields is the normal Mongo case, and it is the
    // only way a cell value is `undefined` rather than null — the column exists because the
    // OTHER document has it.
    await run(
      `db.collection('${SPARSE}').find({}).sort({ tag: 1 })`,
      () => viewer().documentCount.peek() === SPARSE_DOCS.length,
      'the sparse documents'
    );
    const table = await openView<TableViewApi>(ViewType.TABLE);
    expect(table.columns.peek()).toContain('extra');
    table.toggleSearch();

    search(table, 'here');
    expect(cellMatches(table, 0)).toEqual(['extra']); // `has-all`
    expect(cellMatches(table, 1)).toEqual([]); // the document with no such field

    table.setSearchInput('');
    table.toggleSearch();
    await run(
      `db.collection('${VALUES}').find({}).sort({ label: 1 })`,
      () => viewer().documentCount.peek() === VALUE_DOCS.length,
      'back to the values'
    );
  });

  it('walks into arrays and nested objects for a tree match', async () => {
    const tree = await openView<TreeViewApi>(ViewType.TREE);
    tree.onToggleSearch();

    // A nested KEY: the recursion has to enter `nested.deep` to see it.
    tree.onSearchInput('level');
    tree.onFlushSearch();
    await waitFor(() => tree.matchCount.peek() > 0, { label: 'the nested key match' });
    expect(tree.matchCount.peek()).toBe(VALUE_DOCS.length);

    // A value inside an array OF objects — two levels of recursion, neither of which the
    // per-field matcher can do on its own.
    tree.onSearchInput('second');
    tree.onFlushSearch();
    await waitFor(() => tree.flatRows.peek().some((r) => r.highlighted === true), {
      label: 'the array-of-objects match'
    });
    const rows = tree.flatRows.peek();
    expect(rows.filter((r) => r.highlighted).length).toBeGreaterThan(0);

    // A leaf whose raw text is the only place the term appears — the field-level matcher.
    tree.onSearchInput('sym-value');
    tree.onFlushSearch();
    await waitFor(() => tree.matchCount.peek() > 0, { label: 'the leaf value match' });

    tree.onSearchInput('');
    tree.onToggleSearch();
  });

  it('finds the page a match is on, in both directions and around the end', async () => {
    const table = await openView<TableViewApi>(ViewType.TABLE);
    table.setPageSize(5);
    table.setTotalPages(3);
    table.toggleSearch();
    // `zebra` is on the twelfth document, so page three and nowhere else.
    search(table, 'zebra');

    expect(table.findPageWithMatchCb(1, 'next')).toBe(3);
    // Backwards from page one there is nothing before it, so the scan wraps to the end.
    expect(table.findPageWithMatchCb(1, 'prev')).toBe(3);
    expect(table.findPageWithMatchCb(3, 'prev')).toBeNull();
    // …and from the only page that matches, forwards wraps all the way round and gives up
    // rather than answering "you are already there".
    expect(table.findPageWithMatchCb(3, 'next')).toBeNull();

    // A term nothing matches has no page at all, and neither has an empty search.
    search(table, 'nothing-matches-this');
    expect(table.findPageWithMatchCb(1, 'next')).toBeNull();
    table.setSearchInput('');
    expect(table.findPageWithMatchCb(1, 'next')).toBeNull();

    table.toggleSearch();
    table.setPageSize(50);
    table.setTotalPages(1);
  });

  it('matches the same way with no index built yet', async () => {
    // The composable's undefined-while-building contract: until the worker answers, both views
    // fall back to the synchronous walk. A worker that never answers is that state, held.
    indexAnswers = false;
    try {
      const table = await openView<TableViewApi>(ViewType.TABLE);
      table.setPageSize(5);
      table.setTotalPages(3);
      table.toggleSearch();
      search(table, 'zebra');

      // The count covers every page: page one holds none, and the one match is on
      // page three.
      expect(table.searchMatchCount.peek()).toBe(1);
      expect(table.matchingDisplayIndices.peek()).toEqual([]);
      expect(table.findPageWithMatchCb(1, 'next')).toBe(3);
      // The page change has to say it is a SEARCH navigation, or the transition clears the
      // search on the way — the bridge pushes that flag immediately before `setCurrentPage`
      // (`tableView.bridge.ts:169`), and it is a one-shot the transition consumes.
      table.setSearchNavPending(true);
      table.setCurrentPage(3);
      await waitFor(() => table.searchMatchCount.peek() === 1, {
        label: 'the unindexed match on page three'
      });
      const onPage = table.matchingDisplayIndices.peek()[0]! - table.startIndex.peek();
      expect(cellMatches(table, onPage)).toEqual(['marker']);

      // …and a page change that is NOT a search navigation drops the search, which is what
      // stops a stale term dimming the page a user just turned to.
      table.setCurrentPage(2);
      expect(table.searchMode.peek()).toEqual({ mode: 'none' });

      table.setCurrentPage(1);
      table.setSearchInput('');
      table.toggleSearch();
      table.setPageSize(50);
      table.setTotalPages(1);

      // The TREE has the same contract twice over — once in the flattener (which document is
      // dimmed) and once in the auto-expand effect (which document opens for a match) — and
      // both read the index if there is one and walk the documents if there is not. This is
      // the walk: the twelfth document opens and highlights with nothing built.
      const tree = await openView<TreeViewApi>(ViewType.TREE);
      tree.onToggleSearch();
      tree.onSearchInput('zebra');
      tree.onFlushSearch();
      await waitFor(() => tree.matchCount.peek() > 0, { label: 'the unindexed tree match' });
      expect(tree.expandedPaths.peek().has(`doc[${VALUE_DOCS.length - 1}]`)).toBe(true);
      const matched = tree.matchingFieldIndices.peek()[0]!;
      expect(tree.flatRows.peek()[matched]?.path).toBe(`doc[${VALUE_DOCS.length - 1}].marker`);
      tree.onSearchInput('');
      tree.onToggleSearch();
    } finally {
      indexAnswers = true;
    }
  });
});

describe('the statements a menu action generates', () => {
  it('names a constructor for every type it recognises', async () => {
    const doc = documents()[0]!;
    const code = await generated(() => viewer().onCloneDocument(0, doc));

    // The tab that opens carries the FORMATTED statement — the generator writes double quotes
    // and the formatter (production's Prettier, isomorphic) rewrites them — so every
    // expectation below reads the way the user's editor does.
    expect(code).toContain('.insertOne(');
    // The `$date` string arm passes the server's own ISO through, seconds and all…
    expect(code).toContain(`new Date('2026-02-03T04:05:06Z')`);
    // …and the `{$date: {$numberLong}}` arm turns millis back into one.
    expect(code).toContain(`new Date('${ANCIENT.toISOString()}')`);
    expect(code).toContain(`Decimal128('12.5')`);
    expect(code).toContain('Double(NaN)');
    // `BinData(subType, base64)`, because the sandbox has no `Binary` constructor and the
    // subtype is what tells the UUID (04) from the blob (00).
    expect(code).toContain(`BinData(0, 'aGVsbG8=')`);
    expect(code).toContain('BinData(4, ');
    expect(code).toContain('pattern: /^ab/i');
    expect(code).toContain('Timestamp({ t: 1700000000, i: 3 })');
    expect(code).toContain('MinKey()');
    expect(code).toContain('MaxKey()');
    expect(code).toContain(`Code('function () { return 1; }')`);
    // A clone drops the `_id` — the whole point of it — while an edit keeps it as the filter.
    expect(code).not.toContain('_id:');

    // The shapes that are not tagged leaves: an ordinary object, an array, the empty pair, and
    // a key that is not an identifier.
    expect(code).toContain('nested: {');
    expect(code).toContain('level: 2');
    expect(code).toContain(`list: [1, 'two']`);
    expect(code).toContain('blanks: []');
    expect(code).toContain('hollow: {}');
    expect(code).toContain(`'odd key': 'quoted'`);
    // Two-key `$` objects are serialized as what they are, which is also why the server
    // refuses to store them (they are not valid field names) — see RUNNABLE_DOC's header.
    expect(code).toContain('$scope: {');
    expect(code).toContain(`$ref: 'others'`);
    // And that settles what the generator's own `$ref` / `$symbol` cases are for: nothing a
    // real result carries. Both want a ONE-key wrapper (`{$ref: …}`, `{$symbol: …}`), and
    // relaxed EJSON gives a DBRef two keys and a BSONSymbol none — so a DBRef is cloned as an
    // ordinary object whose `$id` happens to be a tagged leaf, and the symbol as a plain
    // string. Neither `DBRef(…)` nor `Symbol(…)` can be reached from a document (trap 21).
    expect(code).toContain('$id: ObjectId(');
    expect(code).not.toContain('DBRef(');
    expect(code).toContain(`sym: 'sym-value'`);
    expect(code).not.toContain('Symbol(');
  });

  it('runs its own generated insert, and MongoDB stores the types it named', async () => {
    await run(
      `db.collection('${RUNNABLE}').find({ name: 'the original' })`,
      () => viewer().documentCount.peek() === 1,
      'the runnable document'
    );
    const before = tabKeys();
    viewer().onCloneDocument(0, documents()[0]!);
    const clone = await openedTab(before);

    const cloned = queryTabMember(harness, clone.id).resultViewer;
    await executeQueryTab(harness, clone.id, {
      until: () => cloned.resultType.peek() === ResultType.INSERT_ONE_RESULT,
      label: 'the generated insertOne'
    });

    // The copy is a second document with the same fields — and every type survived the round
    // trip through the generated statement, which is the only end-to-end proof of the codegen.
    const types = await storedTypes(
      RUNNABLE,
      { _id: { $ne: RUNNABLE_DOC._id }, name: 'the original' },
      [
        'when',
        'ancient',
        'blob',
        'ticket',
        'pattern',
        'stamp',
        'lowest',
        'highest',
        'fn',
        'flag',
        'empty',
        'count',
        'nested',
        'list',
        'blanks',
        'price',
        'ratio'
      ]
    );
    expect(types).toMatchObject({
      when: 'date',
      ancient: 'date',
      blob: 'binData',
      ticket: 'binData',
      pattern: 'regex',
      stamp: 'timestamp',
      lowest: 'minKey',
      highest: 'maxKey',
      fn: 'javascript',
      flag: 'bool',
      empty: 'null',
      count: 'int',
      nested: 'object',
      list: 'array',
      blanks: 'array'
    });
    // `Decimal128(…)` and `Long(…)` build real BSON types, not plain JS numbers: the generated
    // statement is what "Edit Document" runs, and a double there would rewrite every such field in
    // the document.
    expect(types['price']).toBe('decimal');
    expect(types['ratio']).toBe('double');

    // The subtype rides along, which is what keeps a UUID a UUID.
    const stored = await withMongo((client) =>
      client
        .db(fixture.dbName)
        .collection(RUNNABLE)
        .findOne({ _id: { $ne: RUNNABLE_DOC._id }, name: 'the original' })
    );
    expect((stored!['ticket'] as Binary).sub_type).toBe(4);
    expect((stored!['blob'] as Binary).sub_type).toBe(0);
    // The quotes inside the stored function survived their own escaping.
    expect(String((stored!['fn'] as Code).code)).toContain('"quoted"');

    await harness.trpc.tab.remove.mutate({ id: clone.id });
    await withMongo((client) =>
      client
        .db(fixture.dbName)
        .collection(RUNNABLE)
        .deleteMany({ _id: { $ne: RUNNABLE_DOC._id } })
    );
  });

  it('builds the filter out of whatever the _id turns out to be', async () => {
    await run(
      `db.collection('${IDS}').find({}).sort({ kind: 1 })`,
      () => viewer().documentCount.peek() === ID_DOCS.length,
      'the mixed ids'
    );
    const docs = documents();
    const byKind = (kind: string) => docs.find((d) => d['kind'] === kind)!;

    // An ObjectId becomes the shell constructor…
    expect(await generated(() => viewer().onEditDocument(0, byKind('oid')))).toContain(
      '_id: ObjectId('
    );
    // …a string stays quoted…
    expect(await generated(() => viewer().onEditDocument(0, byKind('text')))).toContain(
      `{ _id: 'string-id' }`
    );
    // …and anything else falls through to JSON, which is how a numeric `_id` keeps its type.
    expect(await generated(() => viewer().onEditDocument(0, byKind('number')))).toContain(
      '{ _id: 7 }'
    );
    // A document with no `_id` at all opens no statement, and the refusal says why.
    harness.fakes.toasts.length = 0;
    const before = tabKeys();
    viewer().onEditDocument(0, { name: 'orphan' });
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      message: 'Cannot edit',
      detail: 'This document has no _id'
    });
    expect(tabKeys()).toEqual(before);
  });

  it('keeps a numeric _id a number in the filter an inline edit writes', async () => {
    const result = viewer();
    const at = documents().findIndex((d) => d['kind'] === 'number');
    expect(at).toBeGreaterThanOrEqual(0);

    result.onValueEdit(`doc[${at}].kind`, 'number');
    result.onEditValueChange('numeric-and-saved');
    await result.onSaveAndClose();

    // The filter is built from the `_id` as a STRING and typed back by its shape — a run of
    // digits is a number again, which is the only way this update finds its document.
    const stored = await withMongo((client) =>
      client
        .db(fixture.dbName)
        .collection(IDS)
        .findOne({ _id: 7 as never })
    );
    expect(stored?.['kind']).toBe('numeric-and-saved');
  });

  it('quotes a string _id, and runs an object one through the constructor it names', async () => {
    const result = viewer();
    const at = documents().findIndex((d) => d['kind'] === 'text');
    expect(at).toBeGreaterThanOrEqual(0);

    // The third arm of the same typing: not 24 hex, not a run of digits, so the `_id` stays a
    // quoted string — which is the arm every ordinary string key lands on.
    result.onValueEdit(`doc[${at}].kind`, 'text');
    result.onEditValueChange('string-and-saved');
    await result.onSaveAndClose();
    const stored = await withMongo((client) =>
      client
        .db(fixture.dbName)
        .collection(IDS)
        .findOne({ _id: 'string-id' as never })
    );
    expect(stored?.['kind']).toBe('string-and-saved');

    // The OTHER filter builder (the whole-document edit's, which reads the `_id` off the document
    // rather than off the path) has no string form to type back for an object that is not an
    // `$oid`, so it hands the value to the same serializer the clone writes with. Extended JSON
    // passed through verbatim would be wrong: `{ _id: { $numberDecimal: '12.5' } }` is an unknown
    // operator the moment the user runs the statement it opened.
    const decimal = documents().find((d) => d['kind'] === 'decimal')!;
    const before = tabKeys();
    // One field the seed does not have, so the statement's own effect names which document it
    // matched — the filter is only proven by the row it lands on.
    viewer().onEditDocument(0, { ...decimal, touched: 'decimal-filter' });
    const edit = await openedTab(before);
    expect(edit.code).toContain(`Decimal128('12.5')`);
    expect(edit.code).not.toContain('$numberDecimal');

    const edited = queryTabMember(harness, edit.id).resultViewer;
    await executeQueryTab(harness, edit.id, {
      until: () => edited.resultType.peek() === ResultType.UPDATE_RESULT,
      label: 'the generated updateOne on a decimal _id'
    });
    await harness.trpc.tab.remove.mutate({ id: edit.id });

    // …and it is the decimal document that moved, and only that one.
    const touched = await withMongo((client) =>
      client.db(fixture.dbName).collection(IDS).find({ touched: 'decimal-filter' }).toArray()
    );
    expect(touched).toHaveLength(1);
    expect(touched[0]?.['kind']).toBe('decimal');
  });

  it('opens an editor on any _id, and on no row that has none', async () => {
    const result = viewer();
    const indexOfKind = (kind: string) => documents().findIndex((d) => d['kind'] === kind);

    // An object `_id`, a Decimal128 here, opens too: the filter is built
    // from the value itself, where v1 had only a string form and refused.
    result.onValueEdit(`doc[${indexOfKind('decimal')}].kind`, 'decimal');
    expect(result.editingState.peek()).not.toBeNull();
    result.onCancelEdit();

    // An ObjectId opens as it always did.
    result.onValueEdit(`doc[${indexOfKind('oid')}].kind`, 'oid');
    expect(result.editingState.peek()).not.toBeNull();
    result.onCancelEdit();

    // A null `_id` is the same answer. No insert can store one — the driver replaces a null
    // `_id` with a fresh ObjectId (`doc._id == null` in `maybeAddIdToDocuments`) — but an
    // aggregation can project one, and then the row is a document with no address.
    await run(
      `db.collection('${IDS}').aggregate([{ $project: { _id: { $literal: null }, kind: 1 } }])`,
      () => documents()[0]?.['_id'] === null,
      'documents with a null _id'
    );
    result.onValueEdit('doc[0].kind', documents()[0]?.['kind']);
    expect(result.editingState.peek()).toBeNull();
  });

  it('writes a find for a value of each shape', async () => {
    await run(
      `db.collection('${VALUES}').find({}).sort({ label: 1 })`,
      () => viewer().documentCount.peek() === VALUE_DOCS.length,
      'back to the values'
    );
    const doc = documents()[0]!;
    const filterFor = (path: string, value: unknown) =>
      generated(() => viewer().onFilterByValue(path, value));

    expect(await filterFor('empty', null)).toContain('{ empty: null }');
    // A tagged leaf goes through the same serializer the statements use, so a date filter is a
    // `new Date(…)` rather than `{$date: …}`.
    expect(await filterFor('when', doc['when'])).toContain('when: new Date(');
    expect(await filterFor('label', 'row-00')).toContain(`{ label: 'row-00' }`);
    expect(await filterFor('count', 40)).toContain('{ count: 40 }');
    expect(await filterFor('flag', true)).toContain('{ flag: true }');
    // An ordinary object is JSON — an exact-match filter, which is what MongoDB does with one.
    expect(await filterFor('nested', doc['nested'])).toContain('channel:');
    // An array is the other object arm, and MongoDB reads it as "the field IS this array".
    expect(await filterFor('list', doc['list'])).toContain(`list: [1, 'two']`);
    // …and a bracket path becomes MongoDB's dot notation on the way.
    expect(await filterFor('objects[0].k', 'first')).toContain(`'objects.0.k': 'first'`);
    // The cell a document does not have is neither null nor an object: it is `undefined` (the
    // sparse collection below is where one comes from), and "filter by this value" then means
    // "the documents that are missing it". A statement of `{ extra: undefined }` would be sent by
    // the driver as a NULL match: a different set of documents, and one that leaves out the very
    // row that was clicked.
    expect(await filterFor('extra', undefined)).toContain('extra: { $exists: false }');

    // …and that filter is executed here, against the two documents that disagree about `extra`:
    // it comes back with the one that does not have the field, not with both and not with none.
    await run(
      `db.collection('${SPARSE}').find({}).sort({ tag: 1 })`,
      () => viewer().documentCount.peek() === SPARSE_DOCS.length,
      'the sparse documents'
    );
    const before = tabKeys();
    viewer().onFilterByValue('extra', undefined);
    const missing = await openedTab(before);
    const found = queryTabMember(harness, missing.id).resultViewer;
    await executeQueryTab(harness, missing.id, {
      until: () => found.resultType.peek() === ResultType.DOCUMENTS_LIST,
      label: 'the generated $exists filter'
    });
    const rows = (found.tab.peek().result?.value ?? []) as Record<string, unknown>[];
    expect(rows.map((r) => r['tag'])).toEqual(['missing-extra']);
    await harness.trpc.tab.remove.mutate({ id: missing.id });

    await run(
      `db.collection('${VALUES}').find({}).sort({ label: 1 })`,
      () => viewer().documentCount.peek() === VALUE_DOCS.length,
      'back to the values'
    );
  });

  it('opens an array and an object edit as their own statements', async () => {
    const doc = documents()[0]!;

    // An array is serialized item by item — the items here are objects, so each one goes
    // through the document serializer rather than `JSON.stringify`.
    const arrayEdit = await generated(() => viewer().onEditField(doc, 'objects', doc['objects']));
    expect(arrayEdit).toContain('objects: [');
    expect(arrayEdit).toContain(`k: 'first'`);
    // A scalar array takes the other arm of the same map.
    expect(await generated(() => viewer().onEditField(doc, 'list', doc['list']))).toContain(
      `list: [1, 'two']`
    );
    // An object is wrapped as a document…
    expect(await generated(() => viewer().onEditField(doc, 'nested', doc['nested']))).toContain(
      `channel: 'web'`
    );
    // …and a scalar is wrapped under `_value`, which is the shape the editor's own form reads.
    expect(await generated(() => viewer().onEditField(doc, 'label', 'row-00'))).toContain(
      `_value: 'row-00'`
    );
    // Unsetting names the same dot path, for one document and for all of them.
    expect(await generated(() => viewer().onUnsetField(doc, 'objects[0].k'))).toContain(
      `$unset: { 'objects.0.k': '' }`
    );
    expect(await generated(() => viewer().onUnsetFieldAll('nested.deep.level'))).toContain(
      `$unset: { 'nested.deep.level': '' }`
    );
  });
});

describe('the inline editor’s type table', () => {
  beforeAll(async () => {
    await run(
      `db.collection('${EDITS}').find({}).sort({ name: 1 })`,
      () => viewer().documentCount.peek() === EDIT_DOCS.length,
      'the editable documents'
    );
  });

  /** Edit `doc[at].value`, retype it, and save — the whole loop a cell click drives. */
  async function saveAs(at: number, type: string, value: unknown): Promise<void> {
    const result = viewer();
    result.onValueEdit(`doc[${at}].value`, documents()[at]?.['value']);
    result.onEditTypeChange(type as never);
    result.onEditValueChange(value);
    await result.onSaveAndClose();
  }

  it('saves each type as the BSON type it names', async () => {
    const names = documents().map((d) => d['name'] as string);

    await saveAs(0, 'int32', '42');
    await saveAs(1, 'double', '2.5');
    await saveAs(2, 'objectId', 'AABBCCDDEEFF001122334455');
    await saveAs(3, 'date', '2026-03-04T05:06:07.000Z');
    await saveAs(4, 'boolean', 'true');
    await saveAs(5, 'null', null);

    const typeOf = async (name: string) => (await storedTypes(EDITS, { name }, ['value']))['value'];
    expect(await typeOf(names[0]!)).toBe('int');
    expect(await typeOf(names[1]!)).toBe('double');
    expect(await typeOf(names[2]!)).toBe('objectId');
    expect(await typeOf(names[3]!)).toBe('date');
    expect(await typeOf(names[4]!)).toBe('bool');
    expect(await typeOf(names[5]!)).toBe('null');

    // A Long past 2^53 lands as a Long: the sandbox's `Long("…")` builds a real Long, so it keeps
    // every digit.
    await saveAs(0, 'long', '9007199254740993');
    expect(await typeOf(names[0]!)).toBe('long');

    // The ObjectId was normalized on the way, which is the conversion's own doing.
    const stored = await withMongo((client) =>
      client.db(fixture.dbName).collection(EDITS).findOne({ name: names[2] })
    );
    expect(String(stored?.['value'])).toBe('aabbccddeeff001122334455');
  });

  it('shows the retyped value as Extended JSON before the write lands', async () => {
    const result = viewer();
    const at = 0;
    result.onValueEdit(`doc[${at}].value`, documents()[at]?.['value']);
    result.onEditTypeChange('decimal128' as never);
    result.onEditValueChange('9.75');

    // The optimistic patch converts back to the DISPLAY shape, so the cell reads as a decimal
    // the instant it is saved — before the wire, and before anything refetches (trap 19).
    const saving = result.onSaveAndClose();
    expect(documents()[at]?.['value']).toEqual({ $numberDecimal: '9.75' });
    await saving;

    // And what MongoDB ends up with is a decimal too: the optimistic patch and the stored value
    // agree.
    const name = documents()[at]?.['name'] as string;
    expect((await storedTypes(EDITS, { name }, ['value']))['value']).toBe('decimal');
  });

  it('refuses a value its own validator rejects, without reaching the wire', () => {
    const result = viewer();
    const state = () => result.editingState.peek()!;
    const wireCalls = () =>
      harness.faults.observed.filter((o) => o.path === 'tab.executeGenerated').length;
    const before = wireCalls();

    result.onValueEdit('doc[0].value', documents()[0]?.['value']);
    result.onEditTypeChange('int32' as never);
    // Out of Int32 range, and out of it in the other direction too.
    result.onEditValueChange('3000000000');
    expect(state().error).toBe('Value out of Int32 range (±2.1 billion)');
    result.onEditValueChange('-3000000000');
    expect(state().error).toBeDefined();
    result.onEditValueChange('twelve');
    expect(state().error).toBe('Must be a valid integer');
    // An empty value is not an error — it is the "no change yet" state a fresh cell opens in.
    result.onEditValueChange('');
    expect(state().error).toBeUndefined();

    result.onEditTypeChange('long' as never);
    result.onEditValueChange('1.5');
    expect(state().error).toBe('Must be a valid integer');
    result.onEditTypeChange('decimal128' as never);
    result.onEditValueChange('12,5');
    expect(state().error).toBe('Must be a valid decimal number');
    result.onEditTypeChange('double' as never);
    result.onEditValueChange('not a number');
    expect(state().error).toBe('Must be a valid number');
    result.onEditTypeChange('date' as never);
    result.onEditValueChange('the fifth of never');
    expect(state().error).toBe('Invalid date format (use ISO 8601)');
    result.onEditTypeChange('objectId' as never);
    result.onEditValueChange('   ');
    expect(state().error).toBe('ObjectId is required');
    result.onEditValueChange('not-an-object-id');
    expect(state().error).toBe('Invalid ObjectId format (must be 24 hex characters)');
    // A type with nothing to validate says nothing.
    result.onEditTypeChange('string' as never);
    expect(state().error).toBeUndefined();

    result.onCancelEdit();
    expect(wireCalls()).toBe(before);
  });

  it('reads the type of the cell it opens on', async () => {
    await run(
      `db.collection('${VALUES}').find({}).sort({ label: 1 })`,
      () => viewer().documentCount.peek() === VALUE_DOCS.length,
      'back to the values'
    );
    const result = viewer();
    const doc = documents()[0]!;
    const typeOfCell = (field: string): string => {
      result.onValueEdit(`doc[0].${field}`, doc[field]);
      const type = result.editingState.peek()?.currentType ?? 'none';
      result.onCancelEdit();
      return type;
    };

    // The tagged leaves the editor knows by their key…
    expect(typeOfCell('_id')).toBe('objectId');
    expect(typeOfCell('when')).toBe('date');
    expect(typeOfCell('price')).toBe('decimal128');
    expect(typeOfCell('odd')).toBe('double');
    // …the plain values it knows by their JavaScript type…
    expect(typeOfCell('count')).toBe('int32');
    expect(typeOfCell('ratio')).toBe('double');
    expect(typeOfCell('flag')).toBe('boolean');
    expect(typeOfCell('empty')).toBe('null');
    expect(typeOfCell('label')).toBe('string');
    // …and everything else it opens as a string, which is what the fall-through means: a
    // timestamp, a min key or a binary is editable only as its own text.
    expect(typeOfCell('stamp')).toBe('string');
    expect(typeOfCell('lowest')).toBe('string');
    expect(typeOfCell('blob')).toBe('string');
    expect(typeOfCell('pattern')).toBe('string');
    // An ordinary object is not a tagged leaf, so the value survives the raw-value extraction
    // untouched and the editor opens on it as text as well.
    expect(typeOfCell('nested')).toBe('string');
    expect(viewer().editingState.peek()).toBeNull();
  });
});

describe('the path a cell click carries', () => {
  it('addresses an array element and a nested field through the same walk', async () => {
    await run(
      `db.collection('${EDITS}').find({}).sort({ name: 1 })`,
      () => viewer().documentCount.peek() === EDIT_DOCS.length,
      'the editable documents'
    );
    const result = viewer();
    const at = 0;
    const name = documents()[at]?.['name'] as string;

    // The tree spells an array element `list[1]`; the table spells the same cell `list.[1]`,
    // and both have to reach `list.1` on the wire.
    result.onValueEdit(`doc[${at}].list[1]`, 'b');
    result.onEditValueChange('bee');
    await result.onSaveAndClose();
    result.onValueEdit(`doc[${at}].list.[0]`, 'a');
    result.onEditValueChange('ay');
    await result.onSaveAndClose();
    result.onValueEdit(`doc[${at}].nested.inner`, 'x');
    result.onEditValueChange('why');
    await result.onSaveAndClose();

    const stored = await withMongo((client) =>
      client.db(fixture.dbName).collection(EDITS).findOne({ name })
    );
    expect(stored?.['list']).toEqual(['ay', 'bee']);
    expect(stored?.['nested']).toEqual({ inner: 'why' });
  });

  it('refuses a path it cannot turn into a document id', () => {
    const result = viewer();
    // No `doc[n]` prefix at all — nothing says WHICH document, so the editor does not open.
    result.onValueEdit('value', 'seed');
    expect(result.editingState.peek()).toBeNull();
    // A document index past the end of the page is the same answer.
    result.onValueEdit('doc[99].value', 'seed');
    expect(result.editingState.peek()).toBeNull();
  });

  it('rolls a nested value back through the walk that captured it', async () => {
    const result = viewer();
    const at = 1;
    const before = (documents()[at]!['nested'] as Record<string, unknown>)['inner'];
    harness.faults.failNext('tab.executeGenerated', new Error('the disk went away'));

    result.onValueEdit(`doc[${at}].nested.inner`, before);
    result.onEditValueChange('should-not-stick');
    const saving = result.onSaveAndClose();
    // The optimistic patch walked in…
    expect((documents()[at]!['nested'] as Record<string, unknown>)['inner']).toBe(
      'should-not-stick'
    );
    await saving;
    // …and the rollback walked the same path to put the original back.
    expect((documents()[at]!['nested'] as Record<string, unknown>)['inner']).toBe(before);
    harness.faults.clear();
  });
});

describe('what the whole result is called', () => {
  it('reads a tagged number as a count and a tagged leaf as an object', async () => {
    // A query can return a VALUE rather than documents, and then the detector is looking at one
    // Extended JSON leaf. A decimal is a number as far as it is concerned…
    await runFor(
      `return (await db.collection('${VALUES}').findOne({ label: 'row-00' })).price;`,
      ResultType.COUNT_RESULT
    );
    // …a date is not, so it falls through every operation-result check to a single object.
    await runFor(
      `return (await db.collection('${VALUES}').findOne({ label: 'row-00' })).when;`,
      ResultType.SINGLE_OBJECT
    );
    // A plain string is a primitive, and so is a boolean.
    await runFor(`return 'just a string';`, ResultType.PRIMITIVE);
    await runFor(`return true;`, ResultType.PRIMITIVE);
    await runFor(`return null;`, ResultType.PRIMITIVE);
  });

  it('separates a list of documents from a list of anything else', async () => {
    // Tagged leaves in an array are primitives — a distinct over `_id` is a list of ObjectIds,
    // which the detector deliberately does NOT call a documents list.
    await runFor(`db.collection('${VALUES}').distinct('_id')`, ResultType.PRIMITIVES_LIST);
    // One null is enough to make the whole array primitive…
    await runFor(`return [{ a: 1 }, null];`, ResultType.PRIMITIVES_LIST);
    // …and so is one number.
    await runFor(`return [{ a: 1 }, 2];`, ResultType.PRIMITIVES_LIST);
    // Objects without an `_id` are a list of objects, which the table can still show.
    await runFor(
      `db.collection('${VALUES}').aggregate([{ $project: { _id: 0, label: 1 } }])`,
      ResultType.OBJECTS_LIST
    );
    // An empty result is an empty list of objects rather than a primitive.
    await runFor(`db.collection('${VALUES}').find({ label: 'nope' })`, ResultType.OBJECTS_LIST);
  });

  it('recognises each write result by the fields the driver returns', async () => {
    await runFor(
      `db.collection('${EDITS}').insertMany([{ tmp: 1 }, { tmp: 2 }])`,
      ResultType.INSERT_MANY_RESULT
    );
    await runFor(
      `db.collection('${EDITS}').updateMany({ tmp: { $exists: true } }, { $set: { tmp: 3 } })`,
      ResultType.UPDATE_RESULT
    );
    await runFor(
      `db.collection('${EDITS}').deleteMany({ tmp: { $exists: true } })`,
      ResultType.DELETE_RESULT
    );
    // …and a document with an `_id` is a single document, which is what makes it editable.
    await runFor(`db.collection('${EDITS}').findOne({})`, ResultType.SINGLE_DOCUMENT);
    expect(viewer().isEditable.peek()).toBe(true);
  });
});
