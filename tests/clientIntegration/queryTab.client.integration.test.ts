/**
 * The query tab itself: the shell around the editor and the result.
 *
 * The tab is where the app's own settings, the editor buffer and the schema analyser meet, so
 * this file is **S** for everything that persists (editor mode, split size, fullscreen, the
 * analysis itself), **C** for the two capabilities it reaches for (`editorBuffer`, `formatter`)
 * and **E** for the analyser's real failure: an empty collection has no documents to sample,
 * which is a rejection with a specific message the controller reads.
 *
 * **The bridge is played in one place**: `setIsActive` is a pushed input, and the auto-analysis
 * effect is gated on it, so a headless tab is never "the visible one" until a test says so.
 *
 * Three mechanics worth knowing before adding cases here:
 *
 *  1. **The schema banner counts EMPTY schema rows, not missing ones.** `collectionsWithoutSchema`
 *     keeps a name only when `getDbSchemas` HAS an entry for it whose field list is empty, so a
 *     collection the sidecar has never heard of does not raise the banner, and syncing the
 *     collections is what creates the row the banner then complains about.
 *  2. **The split-size save is debounced by 500ms and FLUSHED on dispose**: closing the tab
 *     mid-debounce still persists, through a direct procedure call rather than the mutation
 *     (an olas mutation rejects after dispose). The case for it disposes a second root and reads
 *     the row back through the first one's client, since both share the sidecar.
 *  3. **The per-connection sample size is observable without a substituted response.**
 *     `analyzeSchema` stores the number of documents it actually sampled (`schemaService.ts`),
 *     so a 60-row collection analysed at 50 stores 50 and the same collection analysed at 500
 *     stores 60, which is what turns `effectiveSampleSize` from an un-exported computed into an
 *     assertion (S, not F).
 *
 * Needs `mongodb-plain` (docker/docker-compose.test.yml, 27025) and
 * `bun run test:client:integration`.
 */
import { getAutoSchemaAnalysisQuery } from '@renderer/data/queries/uiState';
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
import { editConnection } from '@tests/clientIntegration/profileRoutes';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const CONNECTION_LABEL = 'query-tab';
const COLLECTION = 'orders';
const EMPTY_COLLECTION = 'archive';
const SECOND_COLLECTION = 'invoices';
/** Seeded WITHOUT `_id`s, so the driver mints ObjectIds — see the `distinct('_id')` case. */
const OID_COLLECTION = 'receipts';
/** Referenced by nothing until the override ladder, so it is still un-analysed when it gets there. */
const OVERRIDE_COLLECTION = 'audit';
/** Two collections of `BULK_ROWS` rows — one per arm of the sample-size ladder. */
const LEDGER_COLLECTION = 'ledger';
const JOURNAL_COLLECTION = 'journal';
const coll = (name: string) => `db.collection('${name}')`;

/** The global sample-size default the sidecar answers with (`uiStateRepository.ts:313`). */
const GLOBAL_SAMPLE_SIZE = 50;
/** More than the global default, less than the 500 override — so the two arms differ. */
const BULK_ROWS = 60;

const SEED = [
  { _id: 'o1', region: 'eu', amount: 10, note: 'first' },
  { _id: 'o2', region: 'us', amount: 20, note: 'second' },
  { _id: 'o3', region: 'eu', amount: 30, note: 'third' }
];

const bulkRows = () => Array.from({ length: BULK_ROWS }, (_, i) => ({ n: i, tag: `row-${i}` }));

let fixture: SeededCollection;
let harness: IntegrationHarness;
let target: ConnectedCollection;
let tabId: string;

/**
 * The Run the keyboard and the tab strip send: the window's Run action. At the baseline it was
 * `executeTab(harness.trpc, { id, operationId })`, and the case failed.
 */
async function runOutsideTheToolbar(id: string): Promise<void> {
  await harness.root.api.runs().execute(id);
}

function tab() {
  return queryTabMember(harness, tabId);
}

/** The tab's view of one collection's stored schema — fields AND the size it was sampled at. */
function schemaFor(name: string) {
  return tab()
    .dbSchemas.peek()
    .find((s) => s.collectionName === name);
}

/**
 * How many analyses have gone over the wire so far. `faults.observed` is the FILE's log and
 * `clear()` does not empty it (trap 31), so every use of this takes a baseline first.
 */
const analyzeCalls = () =>
  harness.faults.observed.filter((op) => op.path === 'connectionTree.analyzeSchema').length;

/** The connection row as the tree holds it — where the two per-connection overrides land. */
function connectionRow() {
  return harness.root.api.connections.peek()?.find((c) => c.id === target.connectionId);
}

/**
 * Rewrite the connection's two schema overrides, then wait for the tree to hold them.
 *
 * `editConnection` replaces the whole row, so an override left OUT of `overrides` is cleared,
 * which is how the "no override" arm of both ladders is arranged. The write broadcasts nothing
 * (trap 1), hence the refetch through the app's own accessor. And the repository maps a cleared
 * column back to `undefined`, never to the string `'default'` (`connectionsRepository.ts`), so
 * the `override !== 'default'` half of `effectiveSampleSize`'s guard cannot be reached from a
 * real row at all.
 */
async function setSchemaOverrides(overrides: {
  autoSchemaAnalysis?: 'on' | 'off';
  schemaSampleSize?: 50 | 100 | 500;
}): Promise<void> {
  await editConnection(harness.trpc, {
    id: target.connectionId,
    name: CONNECTION_LABEL,
    uri: MONGO_URI,
    ...overrides
  });
  await harness.root.api.refetchConnections();
  await waitFor(
    () =>
      connectionRow()?.autoSchemaAnalysis === overrides.autoSchemaAnalysis &&
      connectionRow()?.schemaSampleSize === overrides.schemaSampleSize,
    { label: 'the connection’s schema overrides' }
  );
}

/**
 * Let the asynchronous half of the tree settle before asserting that something did NOT happen.
 *
 * Every other wait in this file is a `waitFor` on the thing that should happen; a negative has
 * no such edge, and "no call one tick after the banner moved" is not the same claim as "no
 * call". Used only where the assertion is of that shape, or where a resume has to land.
 */
const settle = () => new Promise((resolve) => setTimeout(resolve, 500));

/**
 * Click back onto this file's tab, and give the resume a moment to land.
 *
 * Two cases above bring up a second root and open a tab of their own, in the SAME sidecar
 * workspace, so the newcomer takes the panel's active slot and the collection's parking driver
 * answers by SUSPENDING every other member, effects included (`tabCollection.ts`). A suspended
 * query tab keeps its record (the `hasBeenActive` latch is a signal) and answers every direct
 * command, so nothing looks wrong, but it runs no auto-analysis at all, because the effect
 * behind it is torn down. Trap 38 from the other side: there it is a member that never woke,
 * here one that was put to sleep by a neighbour.
 *
 * `tab.activate` broadcasts, so this is the user's own click rather than a poke at the driver.
 */
async function focusTab(): Promise<void> {
  await harness.trpc.tab.activate.mutate({ id: tabId });
  await settle();
}

/**
 * `waitFor` takes a synchronous predicate, because everything it usually watches is a signal.
 * A row read back over the wire is not, so this is its asynchronous twin — used only where the
 * assertion is about what the SIDECAR stored rather than what the tree shows.
 */

/** The tab row as the sidecar holds it, narrowed to the query kind this file only opens. */
async function queryRecord(id: string) {
  const record = await harness.trpc.tab.get.query({ id });
  return record?.type === 'query' ? record : undefined;
}

/**
 * Run `code` and wait for its result to be the one on the record.
 *
 * The identity check is not decoration: two consecutive queries often have the SAME result
 * type, so waiting on the type alone returns while the PREVIOUS result is still showing — which
 * reads as a query that returned the wrong documents.
 */
async function runAndExpectType(code: string, expected: string): Promise<void> {
  const member = tab();
  const before = member.resultViewer.tab.peek().result?.value;
  await executeQueryTab(harness, tabId, {
    code,
    until: () => {
      const record = member.resultViewer.tab.peek();
      // `tab:execute-complete` carries the whole tab, so the record's own code is what says
      // WHICH execution this result belongs to — two executions in a row otherwise race.
      return (
        record.code === code &&
        record.result?.executing === false &&
        record.result?.value !== before &&
        member.resultViewer.resultType.peek() === expected
      );
    },
    label: `a ${expected} result`
  });
}

beforeAll(async () => {
  fixture = await seedDatabase('querytab', {
    [COLLECTION]: SEED,
    [SECOND_COLLECTION]: [{ _id: 'i1', total: 5 }],
    [EMPTY_COLLECTION]: [],
    [OID_COLLECTION]: [{ n: 1 }, { n: 2 }],
    [OVERRIDE_COLLECTION]: [
      { actor: 'a', action: 'login' },
      { actor: 'b', action: 'logout' }
    ],
    [LEDGER_COLLECTION]: bulkRows(),
    [JOURNAL_COLLECTION]: bulkRows()
  });
  harness = await createIntegrationHarness();
  target = await arrangeConnection(harness, {
    label: CONNECTION_LABEL,
    dbName: fixture.dbName,
    collectionName: COLLECTION
  });
  tabId = await openCollectionTab(harness, target);
}, 120_000);

afterAll(async () => {
  await harness?.dispose();
  await stopSharedSidecar();
  await fixture?.drop();
});

describe('the schema analyser behind the editor', () => {
  it('analyses a referenced collection that has a row but no fields', async () => {
    const member = tab();
    // The gate the bridge pushes: the analyser only runs for the tab the user is looking at.
    member.setIsActive(true);
    await waitFor(() => member.dbSchemas.peek().length > 0, { label: 'the db schemas' });

    // Precondition, and mechanic 1: syncing the collections created rows with empty field
    // lists, which is what the banner reads.
    expect(
      member.dbSchemas.peek().find((s) => s.collectionName === COLLECTION)?.schema.fields
    ).toEqual([]);

    // Typing the query is what declares which collections the tab references.
    const before = analyzeCalls();
    await typeQueryCode(harness, tabId, `${coll(COLLECTION)}.find()`);
    await waitFor(() => analyzeCalls() > before, { label: 'the analysis to start' });
    // …and the strip stays HIDDEN while it runs: a background run never shows one, however
    // long it takes. Only a run the user asked for is listed. The tab marks the collection as
    // analysing a moment after the call starts, so this waits for it.
    await waitFor(() => !member.schemaBanner.peek().show, { label: 'the strip to hide' });
    expect(member.schemaBanner.peek().running).toEqual([]);

    // A real `connectionTree.analyzeSchema` against `mongodb-plain`, whose result invalidates
    // the schema query — so the banner clears itself without anything refetching by hand.
    // The analysis settles by INVALIDATING the schema query, fire-and-forget — so the flag
    // going down is not the same event as the fields arriving, and only the second one is
    // worth waiting on.
    await waitFor(
      () =>
        (member.dbSchemas.peek().find((s) => s.collectionName === COLLECTION)?.schema.fields
          .length ?? 0) > 0,
      { label: 'the analysed schema', timeoutMs: 20_000 }
    );
    const analysed = member.dbSchemas.peek().find((s) => s.collectionName === COLLECTION);
    expect(analysed?.schema.fields.map((f) => f.name).sort()).toEqual([
      '_id',
      'amount',
      'note',
      'region'
    ]);
    expect(member.schemaBanner.peek().show).toBe(false);
    expect(member.schemaBanner.peek().elapsedSeconds).toBe(0);
  }, 60_000);

  it('remembers an empty collection instead of retrying it', async () => {
    const member = tab();
    // E — the real rejection: `analyzeSchema` samples documents, and this collection has none,
    // so the sidecar answers "No documents found". The controller reads that message
    // specifically, because an empty collection is not a failure to report to the user.
    await typeQueryCode(harness, tabId, `${coll(EMPTY_COLLECTION)}.find()`);

    await waitFor(() => member.schemaBanner.peek().empty.includes(EMPTY_COLLECTION), {
      label: 'the empty collection to be remembered',
      timeoutMs: 20_000
    });
    // It still shows the banner — with the "this collection is empty" half rather than the
    // "generate a schema" one — and nothing is analysing any more.
    expect(member.schemaBanner.peek().show).toBe(true);
    expect(member.schemaBanner.peek().running).toEqual([]);
    expect(member.schemaBanner.peek().missing).toEqual([]);
    expect(harness.fakes.toasts.some((t) => t.message.includes('Schema analysis failed'))).toBe(
      false
    );

    // And the strip's Analyze skips it: an empty collection is not worth a second, bigger
    // sample.
    const before = harness.faults.observed.filter(
      (op) => op.path === 'connectionTree.analyzeSchema'
    ).length;
    member.schemaBanner.peek().onAnalyze([EMPTY_COLLECTION]);
    expect(
      harness.faults.observed.filter((op) => op.path === 'connectionTree.analyzeSchema').length
    ).toBe(before);
  }, 60_000);

  it('analyses a second collection the code starts referencing', async () => {
    const member = tab();
    // Two collections in one query — the analyser walks every name the code mentions, and the
    // one already analysed is skipped by the per-collection guard.
    await typeQueryCode(
      harness,
      tabId,
      `${coll(COLLECTION)}.find(); ${coll(SECOND_COLLECTION)}.find();`
    );

    await waitFor(
      () =>
        member.dbSchemas.peek().find((s) => s.collectionName === SECOND_COLLECTION)?.schema.fields
          .length === 2,
      { label: 'the second collection’s schema', timeoutMs: 20_000 }
    );
    expect(member.schemaBanner.peek().missing).toEqual([]);
  }, 60_000);
});

describe('the editor’s mode, buffer and layout', () => {
  it('persists a mode switch, seeds the buffer and builds the builder', async () => {
    const member = tab();
    expect(member.editorMode.peek()).toBe('code');
    expect(member.aggregationBuilder.peek()).toBeNull();

    member.onEditorModeChange('builder');

    expect(member.editorMode.peek()).toBe('builder');
    // C — the uncontrolled editor buffer, which is the seam the Monaco subsystem lives behind.
    expect(harness.fakes.editorBuffer.mode.get(tabId)).toBe('builder');
    // The mode's real consequence: the builder member exists now.
    await waitFor(() => member.aggregationBuilder.peek() !== null, { label: 'the builder' });
    // And it persisted, so re-opening the tab in another window would show the builder.
    await waitForServer(async () => (await queryRecord(tabId))?.editorMode === 'builder', {
      label: 'tab.setEditorMode'
    });

    member.onEditorModeChange('code');
    expect(member.aggregationBuilder.peek()).toBeNull();
    expect(harness.fakes.editorBuffer.mode.get(tabId)).toBe('code');
  });

  it('re-seeds the editor buffer from the code the server confirms', async () => {
    const member = tab();
    const code = `${coll(COLLECTION)}.find({ region: 'eu' })`;

    // Typing writes the buffer directly — but the RECORD is what the seeding effect reads, and
    // `tab.setCode` broadcasts nothing (`arrange.ts` trap 1), so the record only catches up
    // when something refetches it. Executing is that something: `tab:execute-complete` carries
    // the whole tab.
    await executeQueryTab(harness, tabId, {
      code,
      until: () => member.code.peek() === code,
      label: 'the record to carry the typed code'
    });

    expect(harness.fakes.editorBuffer.code.get(tabId)).toBe(code);
    // The divergence half of the same effect: a code arriving that differs from the buffer's
    // snapshot also tells the editor to re-read, which is what keeps two windows on one tab in
    // step.
    expect(member.queryTab.peek()?.code).toBe(code);
  });

  it('formats the buffer on the way back to the editor, and writes the mode once', async () => {
    const member = tab();
    // The toolbar's Builder toggle drives this through the bus, so the tab goes to the
    // builder first — the same command the mode case above drives.
    member.onEditorModeChange('builder');
    await waitFor(() => member.aggregationBuilder.peek() !== null, { label: 'the builder' });

    // What the handler formats is the live editor BUFFER (`|| code` is only for a tab whose
    // editor never wrote one), and a keystroke is what fills it: `onCodeChange` is the call
    // the code editor makes on every character. Its persist is fire-and-forget and the handler
    // under test issues a SECOND `tab.setCode` moments later, so this one is waited out at the
    // source rather than raced with — for the reason the comment below spells out.
    const ugly = `db.collection("${COLLECTION}").find(   {region:"eu"}   )`;
    member.onCodeChange(ugly);
    expect(harness.fakes.editorBuffer.code.get(tabId)).toBe(ugly);
    await waitForServer(async () => (await queryRecord(tabId))?.code === ugly, {
      label: 'the typed code on the row'
    });

    const modeWrites = () =>
      harness.faults.observed.filter((op) => op.path === 'tab.setEditorMode').length;
    const before = modeWrites();

    harness.root.api.events.editorModeSwitch.emit({ tabId, mode: 'code' });
    await waitFor(() => member.editorMode.peek() === 'code', { label: 'the switch to code' });

    // C — `deps.formatter` is PRODUCTION's here (Prettier is isomorphic), so this is really
    // Prettier's output: single quotes, bracket spacing, a semicolon. One chain link is a
    // link short of `breakMethodChains`'s two, so the statement stays on one line.
    const formatted = `db.collection('${COLLECTION}').find({ region: 'eu' });`;
    expect(harness.fakes.editorBuffer.code.get(tabId)).toBe(formatted);
    expect(member.editorMode.peek()).toBe('code');
    expect(member.aggregationBuilder.peek()).toBeNull();
    expect(harness.fakes.editorBuffer.mode.get(tabId)).toBe('code');

    // ONE write: the mode flips once, in the listener's `switchToCode` after it formats; the switch
    // does not also call `onEditorModeChange('code')` itself. Waited out rather than asserted at
    // once, since the write is fire-and-forget.
    await waitFor(() => modeWrites() === before + 1, {
      label: 'the one tab.setEditorMode write'
    });
    await settle();
    expect(modeWrites()).toBe(before + 1);

    // The formatted code reaches the ROW too. `switchToCode` fires `tab.setCode` and, in the same
    // tick, the two `tab.setEditorMode` writes above: one HTTP batch the sidecar resolves
    // concurrently. All three go through `workspaceRepository.updateTab`, a read-modify-write of
    // the whole `data` JSON blob, so that method CHAINS each tab's updates: unserialized, the mode
    // writes would read the row before the code write landed, merge their field into the stale
    // copy, and the last writer would silently revert the code to the unformatted text.
    await settle();
    expect((await queryRecord(tabId))?.code).toBe(formatted);

    // The catch arm: half-typed code is the normal state of a live editor, and a formatter
    // rejection must not eat the user's text. The mode flip still happens (it is after the
    // try/catch), which here is a no-op because the previous half already landed on 'code'.
    const broken = `db.collection('${COLLECTION}').find({`;
    member.onCodeChange(broken);
    harness.root.api.events.editorModeSwitch.emit({ tabId, mode: 'code' });
    await waitFor(() => member.editorMode.peek() === 'code', { label: 'the switch to code' });
    expect(harness.fakes.editorBuffer.code.get(tabId)).toBe(broken);
    expect(member.editorMode.peek()).toBe('code');
  }, 60_000);

  it('persists the result-fullscreen mode and reads it back', async () => {
    const member = tab();
    expect(member.resultFullscreen.peek()).toBeNull();

    member.onResultFullscreenChange('window');
    expect(member.resultFullscreen.peek()).toBe('window');
    await waitFor(() => member.queryTab.peek()?.resultFullscreen === 'window', {
      label: 'tab.setResultFullscreen'
    });

    member.onResultFullscreenChange(null);
    await waitFor(() => member.queryTab.peek()?.resultFullscreen == null, {
      label: 'fullscreen cleared'
    });
  });

  it('debounces the split-size save, and flushes it when the tab goes away', async () => {
    const member = tab();
    // A drag is many calls; only the last one is worth a write, so the handler re-arms a
    // 500ms timer each time.
    member.onLayoutChange({ 'editor-panel': 30 });
    member.onLayoutChange({ 'editor-panel': 45 });
    // A layout without the editor panel is not a resize at all.
    member.onLayoutChange({ 'result-panel': 55 });

    // Asserted against the SERVER, not the record the tree holds: `tab.setEditorSplitSize`
    // broadcasts nothing, so the cached record keeps its old value until something refetches.
    await waitForServer(async () => (await queryRecord(tabId))?.editorSplitSize === 45, {
      label: 'the debounced split-size save',
      timeoutMs: 5000
    });

    // The flush: a second root, its own tab, a resize and an immediate dispose. Both roots
    // share the sidecar, so the row can be read back through the first one.
    const second = await createIntegrationHarness();
    const secondTarget = await arrangeConnection(second, {
      label: 'query-tab-flush',
      dbName: fixture.dbName,
      collectionName: COLLECTION
    });
    const secondTab = await openCollectionTab(second, secondTarget);
    queryTabMember(second, secondTab).onLayoutChange({ 'editor-panel': 72 });
    // No wait — the debounce is still pending, and the dispose is what has to save it.
    await second.dispose();

    await waitForServer(async () => (await queryRecord(secondTab))?.editorSplitSize === 72, {
      label: 'the flushed split size',
      timeoutMs: 5000
    });
  }, 90_000);

  it('ignores a layout with no editor panel, and disposes with nothing to flush', async () => {
    // The two arms the case above leaves open, and they close together in one root: a layout
    // whose `editor-panel` entry is missing returns BEFORE arming the debounce, so the same
    // root then reaches `onDispose` with `splitSaveTimer === null` — the other side of the
    // flush. A second root because a dispose is the subject, and this file's tab has to
    // survive the rest of the suite.
    const second = await createIntegrationHarness();
    const secondTarget = await arrangeConnection(second, {
      label: 'query-tab-layout',
      dbName: fixture.dbName,
      collectionName: COLLECTION
    });
    const secondTab = await openCollectionTab(second, secondTarget);
    const secondMember = queryTabMember(second, secondTab);

    // A panel drag that never touched the editor divider, and the degenerate empty layout.
    secondMember.onLayoutChange({ 'result-panel': 55 });
    secondMember.onLayoutChange({});

    await second.dispose();

    // Nothing armed, so nothing flushed — and nothing reached the wire at all. (Were the
    // guard missing, `Math.round(undefined)` would have persisted `NaN`.)
    expect(second.faults.observed.filter((op) => op.path === 'tab.setEditorSplitSize')).toEqual([]);
    expect((await queryRecord(secondTab))?.editorSplitSize ?? null).toBeNull();
  }, 90_000);
});

describe('the commands only the React bridge calls', () => {
  it('executes the tab through autoRun()', async () => {
    const member = tab();
    // The auto-run kick is ref-guarded and React-side (trap 1), so this handler has no
    // caller in a headless tree — it is driven here the way the bridge drives it, with the
    // tab's code already persisted. It goes straight to `tab.execute`, skipping the
    // toolbar's write-protection pre-flight, which is the whole difference between the two.
    const code = `${coll(COLLECTION)}.find({ region: 'us' })`;
    const before = member.resultViewer.tab.peek().result?.value;
    await typeQueryCode(harness, tabId, code);

    member.autoRun();

    await waitFor(
      () => {
        const record = member.resultViewer.tab.peek();
        return (
          record.code === code &&
          record.result?.executing === false &&
          record.result?.value !== before
        );
      },
      { label: 'the auto-run result', timeoutMs: 20_000 }
    );
    expect(member.resultViewer.resultType.peek()).toBe(ResultType.DOCUMENTS_LIST);
    expect(member.resultViewer.documentCount.peek()).toBe(1);
  }, 60_000);

  it('swallows a rejected auto-run and leaves the result on screen', async () => {
    const member = tab();
    harness.fakes.toasts.length = 0;
    // F — `tab.execute` REJECTING is a different event from a query that comes back with
    // `result.error` (an unparseable query gives that one), and no real condition produces
    // it, so this is the standing case for the seam (`BRANCHES.md` → F).
    harness.faults.failNext('tab.execute', new Error('the sidecar refused'));

    // `autoRun` returns void and `.catch`es the mutation, so a rejection must not surface
    // here or as an unhandled rejection.
    expect(() => member.autoRun()).not.toThrow();

    await waitFor(() => harness.fakes.toasts.length > 0, { label: 'the failure toast' });
    expect(harness.fakes.toasts.at(-1)?.level).toBe('error');
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      message: 'Failed to execute query',
      detail: 'the sidecar refused'
    });

    // Today's behavior, pinned: the toast is the WHOLE of it. The tab shows no error state
    // of its own and the previous query's documents are still on screen — a failed auto-run
    // is indistinguishable from one the user never triggered.
    expect(member.isError.peek()).toBe(false);
    expect(member.resultViewer.resultType.peek()).toBe(ResultType.DOCUMENTS_LIST);
    expect(member.resultViewer.documentCount.peek()).toBe(1);
  });

  it('drops a repeated collection list instead of re-deriving the banner', () => {
    const member = tab();
    const before = analyzeCalls();

    member.onCollectionsDetected([COLLECTION]);
    const first = member.schemaBanner.peek();

    // Same length, same names → the `every` guard holds, the signal is never written, and
    // every computed downstream of it keeps its identity. That identity IS the observable:
    // `collectionsWithoutSchema` filters into a fresh array on each run, so a write rebuilds
    // the whole banner object even when the resulting list is equal.
    member.onCollectionsDetected([COLLECTION]);
    expect(member.schemaBanner.peek()).toBe(first);

    // Same length, different names → `every` fails …
    member.onCollectionsDetected([SECOND_COLLECTION]);
    const second = member.schemaBanner.peek();
    expect(second).not.toBe(first);

    // … and a different length fails the cheaper length test before `every` is reached.
    member.onCollectionsDetected([COLLECTION, SECOND_COLLECTION]);
    expect(member.schemaBanner.peek()).not.toBe(second);

    // No analysis on any of the four calls: both collections were analysed by the first
    // describe, so they are not in `collectionsWithoutSchema` whichever way the list moves.
    expect(member.schemaBanner.peek().missing).toEqual([]);
    expect(analyzeCalls()).toBe(before);
  });
});

describe('what the result type decides', () => {
  it('reads every result shape the sidecar can answer with', async () => {
    const member = tab();
    const viewer = member.resultViewer;

    // Documents — the only shape the viewer lets you edit, and the only one that offers a
    // chart.
    await runAndExpectType(`${coll(COLLECTION)}.find()`, ResultType.DOCUMENTS_LIST);
    expect(viewer.supportedViews.peek()).toEqual([
      ViewType.TABLE,
      ViewType.TREE,
      ViewType.RAW,
      ViewType.CHART
    ]);
    expect(viewer.isEditable.peek()).toBe(true);
    expect(viewer.documentCount.peek()).toBe(SEED.length);

    // A projection without `_id` is a list of plain objects: still tabular, no longer editable
    // (there is no document identity to write back to).
    await runAndExpectType(
      `${coll(COLLECTION)}.aggregate([{ $project: { _id: 0, region: 1 } }])`,
      ResultType.OBJECTS_LIST
    );
    expect(viewer.isEditable.peek()).toBe(false);

    // A single document: tree or raw, and editable again.
    await runAndExpectType(
      `${coll(COLLECTION)}.findOne({ _id: 'o1' })`,
      ResultType.SINGLE_DOCUMENT
    );
    expect(viewer.supportedViews.peek()).toEqual([ViewType.TREE, ViewType.RAW]);
    expect(viewer.isEditable.peek()).toBe(true);

    // A count is a number, and a distinct is a list of primitives — neither is a table.
    await runAndExpectType(`${coll(COLLECTION)}.countDocuments({})`, ResultType.COUNT_RESULT);
    expect(viewer.supportedViews.peek()).toEqual([ViewType.VISUAL, ViewType.RAW]);
    await runAndExpectType(`${coll(COLLECTION)}.distinct('region')`, ResultType.PRIMITIVES_LIST);
    expect(viewer.supportedViews.peek()).toEqual([ViewType.RAW]);

    // …and an array of Extended-JSON LEAVES is a primitives list too, by the other route
    // through the same classifier. `{$oid}` is the one tagged shape `detectResultType` does
    // NOT call a primitive, so `hasNonObjectItems` stays false and it is the "the first item
    // is not a plain object" test that decides — then `allObjects` fails on the same tag.
    // `receipts` was seeded without `_id`s, so the driver minted ObjectIds and the sidecar
    // serializes each one as a bare `{$oid}` (trap 21).
    await runAndExpectType(`${coll(OID_COLLECTION)}.distinct('_id')`, ResultType.PRIMITIVES_LIST);
    expect(viewer.supportedViews.peek()).toEqual([ViewType.RAW]);
    expect(viewer.documentCount.peek()).toBe(2);
  }, 90_000);

  it('reads the four write-acknowledgement shapes', async () => {
    const member = tab();
    const viewer = member.resultViewer;

    await runAndExpectType(
      `${coll(COLLECTION)}.insertOne({ _id: 'o4', region: 'apac', amount: 40 })`,
      ResultType.INSERT_ONE_RESULT
    );
    expect(viewer.supportedViews.peek()).toEqual([ViewType.VISUAL, ViewType.RAW]);

    // The insertMany acknowledgement is a shape of its own, and the ONLY thing that tells it
    // apart from the insertOne one is the plural `insertedIds` + `insertedCount` pair — the
    // `insertedId` test above runs first and would otherwise claim it.
    const pair = `[{ region: 'apac', amount: 41 }, { region: 'apac', amount: 42 }]`;
    await runAndExpectType(
      `${coll(COLLECTION)}.insertMany(${pair})`,
      ResultType.INSERT_MANY_RESULT
    );
    expect(viewer.supportedViews.peek()).toEqual([ViewType.VISUAL, ViewType.RAW]);

    await runAndExpectType(
      `${coll(COLLECTION)}.updateMany({ region: 'apac' }, { $set: { amount: 41 } })`,
      ResultType.UPDATE_RESULT
    );

    await runAndExpectType(
      `${coll(COLLECTION)}.deleteMany({ region: 'apac' })`,
      ResultType.DELETE_RESULT
    );
    // A write acknowledgement is not a document list, so it cannot be edited — but it does
    // count as ONE thing for the header's pagination, since the gauge counts array entries and
    // falls back to 1 for any other object.
    expect(viewer.isEditable.peek()).toBe(false);
    expect(viewer.documentCount.peek()).toBe(1);
    expect(viewer.totalPages.peek()).toBe(1);
  }, 90_000);
});

/**
 * The two settings the CONNECTION can override, which nothing else in the suite seeds.
 *
 * Both ladders are the same shape and it is the shape that makes them worth writing: the
 * effective value is the connection's answer where it has one and the global's otherwise, and
 * neither `effectiveAutoSchema` nor `effectiveSampleSize` is on the api — so each arm is driven
 * to its CONSEQUENCE (an analysis that runs or does not; a schema stored at one sample size or
 * the other) rather than read off a signal.
 *
 * Ordering is load-bearing: `audit` reaches this block un-analysed because no earlier case
 * names it, and each arm is arranged before the code that would trigger it.
 */
describe('the connection’s own schema overrides', () => {
  it('lets an "off" override beat a global default of on', async () => {
    const member = tab();
    await focusTab();
    // The global is untouched here — `uiState.getAutoSchemaAnalysis` defaults to TRUE
    // (`uiStateRepository.ts:296`) — so anything that fails to happen below is the
    // override's doing and nothing else's.
    await setSchemaOverrides({ autoSchemaAnalysis: 'off' });
    const before = analyzeCalls();

    await typeQueryCode(harness, tabId, `${coll(OVERRIDE_COLLECTION)}.find()`);
    // The strip's missing state is most of the assertion already: a collection being analysed
    // is filtered OUT of `missing`, so its presence there says the tab knows the collection has
    // no fields and is not doing anything about it.
    await waitFor(() => member.schemaBanner.peek().missing.includes(OVERRIDE_COLLECTION), {
      label: 'the un-analysed collection on the banner'
    });
    await settle();

    expect(analyzeCalls()).toBe(before);
    expect(member.schemaBanner.peek().running).toEqual([]);
    expect(schemaFor(OVERRIDE_COLLECTION)?.schema.fields).toEqual([]);
  }, 60_000);

  it('lets an "on" override beat a global default of off', async () => {
    const member = tab();
    await focusTab();
    // The app's own command for the global half: `onToggleAutoSchema` writes the preference
    // AND invalidates the read QueryTab subscribes to — a controller command in one subtree
    // moving what a computed in another one sees, which is the chain this layer prefers over
    // poking the signal next to the assertion.
    const drawer = harness.root.api.ensureAppMenuDrawer();
    drawer.onToggleAutoSchema();
    await waitForServer(
      async () => (await harness.trpc.uiState.getAutoSchemaAnalysis.query()) === false,
      { label: 'the global auto-schema preference, off' }
    );
    // The drawer fires its invalidate and forgets it; awaiting the same one is what makes the
    // step below a fact rather than a race with it.
    await getAutoSchemaAnalysisQuery.invalidate();

    // Step 1 — clear the override. Global off + no override = off, and `audit` (still the
    // collection the code names) stays un-analysed. This step is what proves the new GLOBAL
    // reached this tab; without it the next one would pass on the old global alone.
    await setSchemaOverrides({});
    const before = analyzeCalls();
    await settle();
    expect(analyzeCalls()).toBe(before);
    expect(schemaFor(OVERRIDE_COLLECTION)?.schema.fields).toEqual([]);

    // Step 2 — the override alone turns it back on. Nothing else moved: the code is the same
    // string, the tab is the same member, the global is still false.
    await setSchemaOverrides({ autoSchemaAnalysis: 'on' });
    await waitFor(() => (schemaFor(OVERRIDE_COLLECTION)?.schema.fields.length ?? 0) > 0, {
      label: 'the overridden auto-analysis',
      timeoutMs: 20_000
    });
    expect(
      schemaFor(OVERRIDE_COLLECTION)
        ?.schema.fields.map((f) => f.name)
        .sort()
    ).toEqual(['_id', 'action', 'actor']);
    expect(member.schemaBanner.peek().missing).toEqual([]);
  }, 90_000);

  it('lets the connection’s sample size beat the global one', async () => {
    await focusTab();
    // Both collections hold `BULK_ROWS` rows, and `analyzeSchema` stores the number of
    // documents it actually sampled (`schemaService.ts:322`) — so a `$sample` of 50 stores 50
    // and a `$sample` of 500 stores all 60. That is the whole witness, and it is the
    // sidecar's own arithmetic rather than a substituted response.
    //
    // Auto-analysis is held on by the connection's own override for both arms (the previous
    // case left the GLOBAL off), so the only thing that differs between them is the size.

    // No size override → the falsy arm of `override && override !== 'default'` → the global,
    // which is 50.
    await setSchemaOverrides({ autoSchemaAnalysis: 'on' });
    await typeQueryCode(harness, tabId, `${coll(LEDGER_COLLECTION)}.find()`);
    await waitFor(() => (schemaFor(LEDGER_COLLECTION)?.schema.fields.length ?? 0) > 0, {
      label: 'the schema sampled at the global size',
      timeoutMs: 20_000
    });
    expect(schemaFor(LEDGER_COLLECTION)?.schema.sampleSize).toBe(GLOBAL_SAMPLE_SIZE);

    // With the override → the truthy arm, and 500 is more than the collection holds, so the
    // stored count is the collection's size instead of the request's.
    await setSchemaOverrides({ autoSchemaAnalysis: 'on', schemaSampleSize: 500 });
    await typeQueryCode(harness, tabId, `${coll(JOURNAL_COLLECTION)}.find()`);
    await waitFor(() => (schemaFor(JOURNAL_COLLECTION)?.schema.fields.length ?? 0) > 0, {
      label: 'the schema sampled at the overridden size',
      timeoutMs: 20_000
    });
    expect(schemaFor(JOURNAL_COLLECTION)?.schema.sampleSize).toBe(BULK_ROWS);
  }, 90_000);
});

/**
 * The connection setting that keeps result documents off disk, seen from the renderer.
 *
 * `storeResultDocs: 'off'` takes the documents out of the row before it is written, and the
 * result viewer reads a result out of that row and nowhere else, so without more the grid would
 * be empty. The sidecar holds the documents for the session and puts them back on every read
 * (`sidecar/workspace/tabs/sessionResults.ts`). This case says the GRID fills; that nothing reached disk
 * is `tests/integration/routers/query/queryExecution.integration.test.ts`.
 *
 * It is LAST in the file on purpose: `editConnection` replaces the whole row, so it clears the
 * schema overrides the ladder above leaves behind.
 */
describe('a connection that keeps its result documents off disk', () => {
  it('still fills the result viewer with the rows it has just read', async () => {
    const member = tab();
    // The sidecar resolves the connection per run, so the mutation is enough — nothing in the
    // tree reads this field, and there is no tree state to wait for.
    await editConnection(harness.trpc, {
      id: target.connectionId,
      name: CONNECTION_LABEL,
      uri: MONGO_URI,
      storeResultDocs: 'off'
    });

    const code = `${coll(COLLECTION)}.find({ region: 'eu' })`;
    const before = member.resultViewer.tab.peek().result?.value;
    await executeQueryTab(harness, tabId, {
      code,
      until: () => {
        const record = member.resultViewer.tab.peek();
        return (
          record.code === code &&
          record.result?.executing === false &&
          record.result?.value !== before
        );
      },
      label: 'the result of a run that stores no documents',
      timeoutMs: 20_000
    });

    expect(member.resultViewer.resultType.peek()).toBe(ResultType.DOCUMENTS_LIST);
    expect(member.resultViewer.documentCount.peek()).toBe(2);

    // A detached window reads the same tab over its own client, and gets the documents the
    // sidecar holds for the session too. The sidecar puts them back on every read, so this pins
    // the detached controller's own read of the record.
    const detached = harness.openDetachedRoot(tabId);
    try {
      await waitFor(
        () => {
          const record = detached.root.api.record.peek() as
            | { result?: { value?: unknown } }
            | undefined;
          const value = record?.result?.value as { documents?: unknown[] } | unknown[] | undefined;
          const documents = Array.isArray(value) ? value : value?.documents;
          return Array.isArray(documents) && documents.length === 2;
        },
        { label: 'the detached window reads the session documents' }
      );
    } finally {
      detached.dispose();
    }
  }, 90_000);

  /**
   * Two windows on one tab. Another window saves the code after the text this window based its edit
   * on: the save lane writes nothing over it and holds the local text, the Run stops, and "Use
   * theirs" loads the stored text into the editor.
   */
  /**
   * The keyboard Run and the tab strip's Run wait for the code save on the wire, so the sidecar
   * runs the text on screen, not the stored text.
   */
  it('a Run from the keyboard or the tab strip runs the text on screen while its save is on the wire', async () => {
    const member = tab();
    await typeQueryCode(harness, tabId, `${coll(COLLECTION)}.find({}).limit(1)`);
    const hold = harness.faults.holdNext('tab.setCode');
    member.onCodeChange(`${coll(COLLECTION)}.find({}).limit(2)`);
    const resultBefore = member.resultViewer.tab.peek().result;
    setTimeout(() => hold.release(), 150);
    await runOutsideTheToolbar(tabId);
    await waitFor(
      () => {
        const result = member.resultViewer.tab.peek().result;
        return result !== resultBefore && result?.executing === false;
      },
      { label: 'the run' }
    );
    expect(member.resultViewer.documentCount.peek()).toBe(2);
  }, 60_000);

  it('a failed save keeps the text and fails the flush; the next flush saves it', async () => {
    const member = tab();
    const before = (await queryRecord(tabId))?.code;
    const mine = `${coll(COLLECTION)}.find({ region: 'kept' })`;
    harness.faults.failNext('tab.setCode', new Error('workspace database is locked'));
    member.onCodeChange(mine);
    const flushed = await member.flushCode().then(
      () => 'saved',
      (error: Error) => error.message
    );
    expect(flushed).toBe('The query could not be saved');
    expect(harness.fakes.editorBuffer.code.get(tabId)).toBe(mine);
    expect((await queryRecord(tabId))?.code).toBe(before);

    await member.flushCode();
    expect((await queryRecord(tabId))?.code).toBe(mine);
  }, 60_000);

  it("a save over another window's text waits for a choice, and the Run stops meanwhile", async () => {
    const member = tab();
    await typeQueryCode(harness, tabId, `${coll(COLLECTION)}.find({ region: 'us' })`);
    const stored = await queryRecord(tabId);
    const theirs = `${coll(COLLECTION)}.find({ region: 'eu' }) // the other window`;
    await harness.trpc.tab.setCode.mutate({
      id: tabId,
      code: theirs,
      expectedRevision: stored?.codeRevision ?? 0
    });

    member.onCodeChange(`${coll(COLLECTION)}.find({ amount: 10 })`);
    const flushed = await member.flushCode().then(
      () => 'saved',
      (error: Error) => error.message
    );
    expect(flushed).toBe('The query was saved from elsewhere while you edited it');
    expect(member.codeConflict.peek()?.code).toBe(theirs);
    expect((await queryRecord(tabId))?.code).toBe(theirs);

    harness.fakes.toasts.length = 0;
    const ran = harness.faults.observed.filter((op) => op.path === 'tab.execute').length;
    await member.queryToolbar.onExecute();
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'The query was not run'
    });
    expect(harness.faults.observed.filter((op) => op.path === 'tab.execute')).toHaveLength(ran);

    member.keepTheirCode();
    expect(harness.fakes.editorBuffer.code.get(tabId)).toBe(theirs);
    expect(member.codeConflict.peek()).toBeNull();
    // The next edit saves over the stored revision with no conflict.
    await typeQueryCode(harness, tabId, `${coll(COLLECTION)}.find({})`);
    expect((await queryRecord(tabId))?.code).toBe(`${coll(COLLECTION)}.find({})`);
  }, 60_000);
});
