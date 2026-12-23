/**
 * The aggregation builder.
 *
 * Mostly **T**: the stage list, the undo stack, the codegen and the search are pure over the
 * controller's own state. **S** for `runToStage`, which executes a real pipeline against
 * `mongodb-plain` through `tab.executePreview`, and **C** for the clipboard.
 *
 * **This file plays the bridge, deliberately and in one place.** The builder's inputs are
 * PUSHED (`setCode`, `setConnectionId`, `setDbName`, `setDbSchemas`, `setDefaultCollection`,
 * `setInitialBuilderStages`, `setOnChange`, `setOnSwitchToEditor`: the same nine
 * `aggregationBuilder.bridge.ts` pushes in a layout effect), so headless they are empty until
 * a test supplies them. Every value handed over below is read off the TAB'S OWN record rather
 * than invented, which is the rule the golden path set for this class (`goldenPath.client.integration.test.ts`
 * step 8).
 *
 * Three areas need more than the stage list:
 *
 *  - **the schema derivations**: `fieldPaths` / `enumValues` / `indexedFields` /
 *    `collectionOptions` are driven off a REAL analysis: an index created through the app's own
 *    `createIndex`, a real `analyzeSchema` with the enum pass on, and the rows read back through
 *    `connectionTree.getDbSchemas`, the same procedure the bridge's own prop comes from.
 *  - **the parser** (`pipelineCodegen.ts`): `parsePipelineCode` is a hand-written bracket walker
 *    with string and escape handling, and the only thing that drives it is the CODE a tab holds.
 *    Each case below hands it a shape a user really produces (a `$in` array, a Windows path, an
 *    unbalanced bracket someone is mid-typing) and reads back what the seed made of it.
 *  - **write protection**, which is the one client gate here: `$out` on a protected connection
 *    asks before the preview runs, and the answer decides whether the pipeline executes.
 *
 * Needs `mongodb-plain` (docker/docker-compose.test.yml, 27025) and
 * `bun run test:client:integration`.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import type { DbSchemas } from '@renderer/data/queries/connections/connectionTree';
import { formatCode } from '@renderer/editor/formatCode';
import type { aggregationBuilderController } from '@renderer/features/mongodbQuery/aggregationBuilder/aggregationBuilder.controller';
import {
  arrangeConnection,
  type ConnectedCollection,
  openCollectionTab,
  queryTabMember
} from '@tests/clientIntegration/arrange';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor
} from '@tests/clientIntegration/harness';
import { MONGO_URI, type SeededCollection, seedCollection } from '@tests/clientIntegration/mongo';
import { editConnection } from '@tests/clientIntegration/profileRoutes';
import { MongoClient } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

type BuilderApi = CtrlApi<typeof aggregationBuilderController>;

const COLLECTION = 'sales';
/**
 * Comfortably past the controller's own 1500ms auto-preview debounce
 * (`aggregationBuilder.stageActions.ts:39`), which is a real timer rather than a faked one:
 * this file drives a live sidecar, and faking the clock here would stop the wire as well.
 */
const AUTO_PREVIEW_WINDOW_MS = 2500;
/**
 * Twenty-five documents with a NESTED object. Two things depend on the shape: the schema
 * derivations need a field at depth (`fieldPaths` walks into `meta.tier.name`, and the enum pass
 * only reports a field whose distinct count is a small enough FRACTION of the sample — three in
 * twenty-five is, three in three is not), and the preview's sample cap is 20, so a collection
 * has to be bigger than that for "the cap was applied" and "it was not" to look different.
 */
const SEED = Array.from({ length: 25 }, (_, i) => ({
  _id: `s${i + 1}`,
  region: ['eu', 'us', 'apac'][i % 3] as string,
  amount: (i + 1) * 10,
  meta: {
    channel: i % 2 === 0 ? 'web' : 'retail',
    tier: { name: i % 4 === 0 ? 'gold' : 'silver' }
  }
}));

let fixture: SeededCollection;
let harness: IntegrationHarness;
let target: ConnectedCollection;
let tabId: string;
let builder: BuilderApi;
/** The sidecar's own schema rows for this database, analysed once in `beforeAll`. */
let realSchemas: DbSchemas;
/** What the bridge's `onChange` receives — the generated code, in the app the editor buffer. */
let pushedCode: string[] = [];

/**
 * Switch the tab into builder mode, take the member, and hand it the nine pushed inputs the
 * bridge hands it. Called per case, since each wants a fresh stage list.
 */
async function openBuilder(
  overrides: {
    code?: string;
    initialStages?: { operator: string; body: string }[];
    /** Present-but-undefined means "the bridge has no default collection", a real seed arm. */
    defaultCollection?: string | undefined;
    schemas?: DbSchemas;
  } = {}
): Promise<BuilderApi> {
  const api = await takeFreshBuilder();
  const tab = queryTabMember(harness, tabId);

  const record = tab.resultViewer.tab.peek();
  pushedCode = [];
  api.setCode(overrides.code ?? record.code);
  api.setConnectionId(record.connectionId);
  api.setDbName(record.dbName);
  api.setDbSchemas(overrides.schemas ?? []);
  api.setDefaultCollection(
    'defaultCollection' in overrides ? overrides.defaultCollection : COLLECTION
  );
  api.setInitialBuilderStages(
    overrides.initialStages?.map((st, i) => ({
      id: `seeded-${i}`,
      operator: st.operator,
      body: st.body,
      enabled: true,
      collapsed: false
    }))
  );
  api.setInitialBuilderCollectionName(overrides.initialStages ? COLLECTION : undefined);
  api.setOnChange((code) => pushedCode.push(code));
  await api.seed();
  // A fresh member is NOT a clean slate: the builder persists its pipeline on the tab record
  // (`tab.setBuilderState`), so `seed()` restores whatever the previous case left — which is
  // correct app behavior (the pipeline survives a switch to the text editor and back). Clearing
  // is itself one of the commands under test, so the cases stay independent through it.
  if (!overrides.initialStages && overrides.code === undefined) api.onClearAll();
  return api;
}

/**
 * A builder member with NOTHING pushed to it yet — the state between construction and the
 * bridge's layout effect, which is the only place several defensive arms are reachable.
 *
 * Cycling OUT first is not optional: `seed()` is a one-shot latch per member, so switching into
 * a mode that is already 'builder' hands the same instance back and every pushed input is
 * ignored — which reads as "seeding does nothing" when it is really "seeding already happened".
 */
async function takeFreshBuilder(): Promise<BuilderApi> {
  const tab = queryTabMember(harness, tabId);
  if (tab.aggregationBuilder.peek() !== null) await closeBuilder();
  tab.onEditorModeChange('builder');
  await waitFor(() => tab.aggregationBuilder.peek() !== null, { label: 'builder member' });
  return tab.aggregationBuilder.peek() as BuilderApi;
}

/** Back to code mode, which disposes the member — the lifetime its own view had. */
async function closeBuilder(): Promise<void> {
  const tab = queryTabMember(harness, tabId);
  tab.onEditorModeChange('code');
  await waitFor(() => tab.aggregationBuilder.peek() === null, { label: 'builder disposed' });
}

beforeAll(async () => {
  fixture = await seedCollection('aggbuilder', COLLECTION, SEED);
  harness = await createIntegrationHarness();
  target = await arrangeConnection(harness, {
    label: 'agg-builder',
    dbName: fixture.dbName,
    collectionName: COLLECTION
  });
  tabId = await openCollectionTab(harness, target);

  // The schema half of the bridge's props, arranged for real rather than invented. `createIndex`
  // syncs the index rows and `analyzeSchema` writes the sampled fields, both onto the same
  // connection row that `getDbSchemas` reads back — which is where the app's own `dbSchemas`
  // prop comes from (`connectionTree.getDbSchemas`, `queries/connections/connectionTree.ts:165`).
  await harness.trpc.connectionTree.createIndex.mutate({
    connectionId: target.connectionId,
    dbName: target.dbName,
    collectionName: COLLECTION,
    keys: { region: 1, amount: -1 },
    options: { name: 'region_amount' }
  });
  // The rules are saved with the collection, so they are set before the analysis that applies
  // them rather than passed to it.
  await harness.trpc.connectionTree.editSchemaCuration.mutate({
    connectionId: target.connectionId,
    dbName: target.dbName,
    collectionName: COLLECTION,
    edit: {
      kind: 'setRules',
      rules: {
        enabled: true,
        maxValues: 20,
        maxRatio: 0.5,
        includeNumbers: false,
        includeArrayItems: true
      }
    }
  });
  await harness.trpc.connectionTree.analyzeSchema.mutate({
    connectionId: target.connectionId,
    dbName: target.dbName,
    collectionName: COLLECTION,
    sampleSize: 100
  });
  realSchemas = await harness.trpc.connectionTree.getDbSchemas.query({
    connectionId: target.connectionId,
    dbName: target.dbName
  });
}, 120_000);

afterAll(async () => {
  await harness?.dispose();
  await stopSharedSidecar();
  await fixture?.drop();
});

describe('the stage list', () => {
  it('attaches on the editor-mode switch and dies going back', async () => {
    const tab = queryTabMember(harness, tabId);
    expect(tab.aggregationBuilder.peek()).toBeNull();

    builder = await openBuilder();
    expect(builder.collectionName.peek()).toBe(COLLECTION);
    expect(builder.stages.peek()).toEqual([]);
    expect(builder.enabledCount.peek()).toBe(0);

    await closeBuilder();
    builder = await openBuilder();
  });

  it('adds, edits, duplicates, moves and removes stages', async () => {
    builder = await openBuilder();

    builder.onAddStage('$match');
    builder.onAddStage('$group');
    expect(builder.stages.peek().map((s) => s.operator)).toEqual(['$match', '$group']);
    expect(builder.stageIds.peek()).toHaveLength(2);
    expect(builder.enabledCount.peek()).toBe(2);

    // Insert at a position rather than the end.
    builder.onAddStageAt('$sort', 1);
    expect(builder.stages.peek().map((s) => s.operator)).toEqual(['$match', '$sort', '$group']);

    // A body edit, then an `enabled` edit — different history behavior, same command.
    const sortId = builder.stages.peek()[1]!.id;
    builder.onUpdateStage(sortId, { body: '{ amount: -1 }' });
    expect(builder.stages.peek()[1]!.body).toBe('{ amount: -1 }');
    builder.onUpdateStage(sortId, { enabled: false });
    expect(builder.enabledCount.peek()).toBe(2);

    builder.onDuplicateStage(sortId);
    expect(builder.stages.peek()).toHaveLength(4);

    // Moving by direction, both arms.
    const firstId = builder.stages.peek()[0]!.id;
    builder.onMoveStage(firstId, 'down');
    expect(builder.stages.peek()[1]!.id).toBe(firstId);
    builder.onMoveStage(firstId, 'up');
    expect(builder.stages.peek()[0]!.id).toBe(firstId);
    // A move that cannot happen is a no-op rather than an error.
    builder.onMoveStage(firstId, 'up');
    expect(builder.stages.peek()[0]!.id).toBe(firstId);

    builder.onRemoveStage(sortId);
    expect(builder.stages.peek().some((s) => s.id === sortId)).toBe(false);
  });

  it('drives the five bulk operations', async () => {
    builder = await openBuilder();
    builder.onAddStage('$match');
    builder.onAddStage('$project');

    builder.onDisableAll();
    expect(builder.enabledCount.peek()).toBe(0);
    builder.onEnableAll();
    expect(builder.enabledCount.peek()).toBe(2);

    builder.onCollapseAll();
    expect(builder.stages.peek().every((s) => s.collapsed)).toBe(true);
    builder.onExpandAll();
    expect(builder.stages.peek().every((s) => s.collapsed)).toBe(false);

    builder.onClearAll();
    expect(builder.stages.peek()).toEqual([]);
  });

  it('undoes and redoes an edit', async () => {
    builder = await openBuilder();
    // `canUndo` is already true here — the helper's `onClearAll()` pushed history, like any
    // other edit. What matters is the TRANSITIONS, not the initial value.
    expect(builder.canRedo.peek()).toBe(false);

    builder.onAddStage('$match');
    expect(builder.canUndo.peek()).toBe(true);
    expect(builder.stages.peek()).toHaveLength(1);

    builder.undo();
    expect(builder.stages.peek()).toEqual([]);
    expect(builder.canRedo.peek()).toBe(true);

    builder.redo();
    expect(builder.stages.peek()).toHaveLength(1);
    expect(builder.canRedo.peek()).toBe(false);
  });
});

describe('the edits that change nothing, and the one that runs on its own', () => {
  it('refuses to undo or redo a history that is not there', async () => {
    // A member seeded from code has an empty stack — nothing has been edited yet. Both commands
    // are wired to always-enabled keyboard shortcuts, so they are called in this state routinely.
    builder = await openBuilder({ code: `db.collection('${COLLECTION}').aggregate([]);` });
    expect(builder.canUndo.peek()).toBe(false);
    expect(builder.canRedo.peek()).toBe(false);

    builder.undo();
    builder.redo();
    expect(builder.stages.peek()).toEqual([]);
    expect(builder.canUndo.peek()).toBe(false);
    expect(builder.canRedo.peek()).toBe(false);
  });

  it('leaves the pipeline alone for a stage id it does not have', async () => {
    builder = await openBuilder();
    builder.onAddStage('$match');
    const before = builder.stages.peek();

    // A stale id is what a row that was removed under a menu still holds.
    builder.onDuplicateStage('no-such-stage');
    builder.onMoveStage('no-such-stage', 'up');
    expect(builder.stages.peek()).toEqual(before);
  });

  it('reorders on a drop, and only on a real one', async () => {
    builder = await openBuilder();
    builder.onAddStage('$match');
    builder.onAddStage('$sort');
    builder.onAddStage('$limit');
    const [match, sort, limit] = builder.stages.peek();
    const drop = (activeId: string, overId: string | null) =>
      builder.onDragEnd({
        active: { id: activeId },
        over: overId === null ? null : { id: overId }
      } as unknown as Parameters<typeof builder.onDragEnd>[0]);

    drop(limit!.id, match!.id);
    expect(builder.stages.peek().map((s) => s.id)).toEqual([limit!.id, match!.id, sort!.id]);

    // A drag released outside the list, and one dropped back where it started: neither is an
    // edit, and neither may push an undo step — an undo that restores the same order reads as
    // a broken undo.
    const order = builder.stages.peek().map((s) => s.id);
    drop(limit!.id, null);
    drop(limit!.id, limit!.id);
    expect(builder.stages.peek().map((s) => s.id)).toEqual(order);
    // One undo goes back past the ONLY real drop — which is what proves the two above pushed
    // nothing onto the stack.
    builder.undo();
    expect(builder.stages.peek().map((s) => s.id)).toEqual([match!.id, sort!.id, limit!.id]);
  });

  it('runs a preview by itself after a body settles, and drops the timer with the member', async () => {
    builder = await openBuilder();
    builder.onAddStage('$match');
    const stageId = builder.stages.peek()[0]!.id;
    builder.onAutoPreviewToggle();
    expect(builder.autoPreview.peek()).toBe(true);

    // Typing is a stream of body edits, and each one replaces the pending timer — the point of
    // the debounce is that the server sees the last keystroke, not every one of them.
    const previewCalls = () =>
      harness.faults.observed.filter((o) => o.path === 'tab.executePreview').length;
    const before = previewCalls();
    builder.onUpdateStage(stageId, { body: `{ region: 'e' }` });
    builder.onUpdateStage(stageId, { body: `{ region: 'eu' }` });

    await waitFor(() => builder.previewResults.peek()[stageId] !== undefined, {
      label: 'the auto preview',
      timeoutMs: 15_000
    });
    expect(previewCalls()).toBe(before + 1);
    expect(builder.previewResults.peek()[stageId]!.data).toHaveLength(
      SEED.filter((d) => d.region === 'eu').length
    );

    // A stage that is disabled by the time the timer fires is not previewed: the pipeline it
    // would run is not the one on screen.
    const disabledCalls = previewCalls();
    builder.onUpdateStage(stageId, { body: `{ region: 'us' }` });
    builder.onUpdateStage(stageId, { enabled: false });
    await new Promise((resolve) => setTimeout(resolve, AUTO_PREVIEW_WINDOW_MS));
    expect(previewCalls()).toBe(disabledCalls);

    // And a member that dies with a timer armed takes it with it — otherwise the editor would
    // fire a query for a tab the user has already left.
    builder.onUpdateStage(stageId, { enabled: true });
    const disposedCalls = previewCalls();
    builder.onUpdateStage(stageId, { body: `{ region: 'apac' }` });
    await closeBuilder();
    await new Promise((resolve) => setTimeout(resolve, AUTO_PREVIEW_WINDOW_MS));
    expect(previewCalls()).toBe(disposedCalls);
  }, 60_000);
});

/**
 * The sync back into the tab, which is the builder's only write to anything the user can see
 * outside it: `onChange` is the QueryTab's own `onCodeChange` (`queryTab.view.tsx:143`), so
 * every emit here replaces the editor buffer AND persists over `tab.setCode`.
 */
describe('what the builder writes back to the tab', () => {
  it('syncs the generated code to the editor after a stage edit', async () => {
    builder = await openBuilder({
      code: `db.collection('${COLLECTION}').aggregate([{ $limit: 3 }]);`
    });
    pushedCode = [];

    builder.onAddStage('$match');
    await waitFor(() => pushedCode.length > 0, { label: 'the debounced code sync' });
    expect(pushedCode.at(-1)).toContain('$limit');
    expect(pushedCode.at(-1)).toContain('$match');

    // A change that regenerates the same code is not an edit to write back — collapsing a row
    // is a display state, and it reaches the record through the builder-state persist instead.
    const emits = pushedCode.length;
    builder.onCollapseAll();
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(pushedCode).toHaveLength(emits);
  }, 30_000);

  it('does not overwrite a query that is not a pipeline', async () => {
    // The bug this case exists for: seeding moves `collectionName`, the debounced sync fires on
    // that revision like any other, and for a tab whose code is a `find()` — which is what
    // EVERY collection tab opens with — the builder's reading of it is an empty pipeline. That
    // emit replaced the editor buffer and persisted, so merely LOOKING at the builder destroyed
    // the user's query.
    builder = await openBuilder({
      code: `db.collection('${COLLECTION}').find({ region: 'eu' }).limit(5);`
    });
    // The builder reads the find() as its stages, with no notice.
    expect(builder.stages.peek().map((st) => st.operator)).toEqual(['$match', '$limit']);
    expect(builder.unreadableCode.peek()).toBeNull();
    pushedCode = [];
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(pushedCode).toEqual([]);

    // The first real edit still syncs — the guard is about the seed, not about the first write.
    builder.onAddStage('$match');
    await waitFor(() => pushedCode.length > 0, { label: 'the first real edit' });
    expect(pushedCode.at(-1)).toContain('$match');
  }, 30_000);

  it('leaves a pipeline it merely re-read exactly as the user wrote it', async () => {
    // The same guard, on the arm that DID parse: a round trip through the builder must not rewrite
    // `getCollection` as `collection` or re-indent the stages for a user who only opened the
    // builder to look at them.
    builder = await openBuilder({
      code: `db.getCollection('${COLLECTION}').aggregate([{ $match: { region: 'eu' } }]);`
    });
    expect(builder.stages.peek().map((s) => s.operator)).toEqual(['$match']);
    pushedCode = [];
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(pushedCode).toEqual([]);
  }, 30_000);
});

describe('the code panel and the palette search', () => {
  it('generates code from the stages, copies it, and toggles the panel', async () => {
    builder = await openBuilder();
    builder.onAddStage('$match');
    builder.onUpdateStage(builder.stages.peek()[0]!.id, { body: '{ region: "eu" }' });

    const code = builder.generatedCode.peek();
    expect(code).toContain('aggregate');
    expect(code).toContain('$match');
    // The code reaches the editor through the pushed `onChange`, on the 300ms code sync. The
    // flush at the end of this case pins that path.

    harness.fakes.clipboard.written.length = 0;
    harness.fakes.toasts.length = 0;
    builder.onCopyCode();
    await waitFor(() => harness.fakes.clipboard.written.length > 0, { label: 'clipboard write' });
    // Copy copies what the code panel shows: the code formatted, as the switch to code formats it.
    expect(harness.fakes.clipboard.written.at(-1)).toBe(await formatCode(code));
    expect(harness.fakes.toasts.at(-1)?.level).toBe('success');

    expect(builder.showCodePanel.peek()).toBe(false);
    builder.onCodePanelToggle();
    expect(builder.showCodePanel.peek()).toBe(true);

    // And the write the query tab asks for before a switch to code. The two stage edits above
    // armed the 300ms code sync, and whether it has fired yet depends on how long the copy's
    // formatter took. So the claim is about the state after the flush: the editor has the last
    // edit, and a second flush has nothing left to write.
    builder.flush();
    expect(pushedCode.at(-1)).toBe(code);
    const writes = pushedCode.length;
    builder.flush();
    expect(pushedCode.length).toBe(writes);
  });

  it('filters the stage palette', async () => {
    builder = await openBuilder();

    // `null` while the search is empty — one stable identity for "no filter", so the palette
    // does not re-render on every keystroke that clears it.
    // It filters the PIPELINE, not the palette: the set holds the ids of stages whose operator
    // or definition matches, which is what highlights rows in a long pipeline.
    builder.onAddStage('$group');
    builder.onAddStage('$match');
    const [groupStage, matchStage] = builder.stages.peek();

    expect(builder.stageSearch.peek()).toBe('');
    expect(builder.matchingStageIds.peek()).toBeNull();

    builder.onStageSearchChange('grou');
    expect(builder.matchingStageIds.peek()?.has(groupStage!.id)).toBe(true);
    expect(builder.matchingStageIds.peek()?.has(matchStage!.id)).toBe(false);

    builder.onStageSearchChange('');
    expect(builder.matchingStageIds.peek()).toBeNull();
  });

  it('flags a destructive pipeline', async () => {
    builder = await openBuilder();
    expect(builder.hasDestructiveStages.peek()).toBe(false);

    // `$out` replaces a whole collection — the stage the write-protection warning exists for.
    builder.onAddStage('$out');
    expect(builder.hasDestructiveStages.peek()).toBe(true);
  });

  it('applies a template', async () => {
    builder = await openBuilder();

    builder.onApplyTemplate([
      { operator: '$group', body: '{ _id: "$region", n: { $sum: 1 } }' },
      { operator: '$sort', body: '{ n: -1 }' }
    ]);

    expect(builder.stages.peek().map((s) => s.operator)).toEqual(['$group', '$sort']);
    expect(builder.canUndo.peek()).toBe(true);
  });
});

describe('what the schema gives the builder', () => {
  it('answers for everything before the bridge has pushed anything', async () => {
    // The member exists for a frame before its bridge's layout effect runs, and every
    // derivation has to answer during it. This is also the only honest way to reach the
    // "no connection" arm of the write-protection gate: an id that names nothing is not a
    // state the app can be in, but "not pushed yet" is.
    const fresh = await takeFreshBuilder();

    expect(fresh.fieldPaths.peek()).toEqual([]);
    expect(fresh.enumValues.peek().size).toBe(0);
    expect(fresh.indexedFields.peek()).toBeUndefined();
    expect(fresh.collectionIndexes.peek()).toBeUndefined();
    expect(fresh.isWriteProtected.peek()).toBe(false);
    expect(fresh.collectionOptions.peek()).toEqual([]);
    // With no collection and no stages the generated code still parses — it is what the code
    // panel shows an empty builder, and `'collection'` is the placeholder standing in for the
    // name the user has not chosen.
    expect(fresh.generatedCode.peek()).toBe("db.collection('collection').aggregate([])");
  });

  it('walks a real analysis into paths, enum values and indexed fields', async () => {
    builder = await openBuilder({ schemas: realSchemas });

    // Every path the sampler found, with the nested object walked into — the list the stage
    // editors autocomplete from. `meta` is offered as well as its children, because a stage
    // can address the object itself.
    const paths = builder.fieldPaths.peek();
    expect(paths).toEqual(
      expect.arrayContaining(['_id', 'region', 'amount', 'meta', 'meta.channel', 'meta.tier.name'])
    );
    expect(paths).toContain('meta.tier');

    // The enum pass ran, so a low-cardinality field carries its values — at the top level and
    // underneath two objects, which is the recursion the flat list above cannot prove.
    const enums = builder.enumValues.peek();
    expect(enums.get('region')?.sort()).toEqual(['apac', 'eu', 'us']);
    expect(enums.get('meta.tier.name')?.sort()).toEqual(['gold', 'silver']);

    // The indexes come off the same row: `_id` is Mongo's own, the other two are the compound
    // index this file created through the app's `createIndex`.
    const indexed = builder.indexedFields.peek();
    expect(indexed).toBeDefined();
    expect([...indexed!].sort()).toEqual(['_id', 'amount', 'region']);
    expect(builder.collectionIndexes.peek()?.some((i) => i.name === 'region_amount')).toBe(true);

    // And the collection selector lists what the database actually holds.
    expect(builder.collectionOptions.peek().map((o) => o.value)).toContain(COLLECTION);
  });

  it('keeps a collection the schema list has never heard of', async () => {
    // Pasted code can name a collection nobody has synced. Dropping it from the selector would
    // silently retarget the pipeline, so it is prepended instead — the one option that is not
    // in the schema list.
    builder = await openBuilder({
      code: `db.collection('archived_sales').find({});`,
      schemas: realSchemas
    });

    expect(builder.collectionName.peek()).toBe('archived_sales');
    const options = builder.collectionOptions.peek();
    expect(options[0]).toEqual({ value: 'archived_sales', label: 'archived_sales' });
    expect(options.filter((o) => o.value === 'archived_sales')).toHaveLength(1);
    // …and it has no schema, so the derivations fall back to their empty answers rather than
    // to the previous collection's.
    expect(builder.fieldPaths.peek()).toEqual([]);
    expect(builder.enumValues.peek().size).toBe(0);
    expect(builder.indexedFields.peek()).toBeUndefined();
  });
});

describe('seeding, which decides where the pipeline comes from', () => {
  it('takes the pushed initial stages when there are any', async () => {
    // The first arm: a persisted pipeline handed over by the bridge wins while the code says
    // nothing against it. The tab's own code is a find(), which reads as stages and would be the
    // newer pipeline, so the code here is blank.
    builder = await openBuilder({
      code: '',
      initialStages: [{ operator: '$limit', body: '5' }]
    });

    expect(builder.stages.peek().map((st) => st.operator)).toEqual(['$limit']);
    expect(builder.collectionName.peek()).toBe(COLLECTION);
  });

  it('falls back to the collection named in the code when there are none', async () => {
    // The third arm: no initial stages, and code the pipeline parser cannot turn into stages, so
    // only the collection name is recovered, by the regex over `db.collection('…')`. A find() chain
    // is read as stages, so this is a count.
    builder = await openBuilder({
      code: `db.collection('${COLLECTION}').countDocuments({ region: 'eu' });`
    });

    expect(builder.collectionName.peek()).toBe(COLLECTION);
    expect(builder.stages.peek()).toEqual([]);
  });

  it('parses a real aggregate call into stages', async () => {
    // The second arm, and the one that matters most: pasted aggregation code becomes editable
    // stages.
    builder = await openBuilder({
      code: `db.collection('${COLLECTION}').aggregate([{ $match: { region: 'eu' } }, { $limit: 2 }]);`
    });

    expect(builder.collectionName.peek()).toBe(COLLECTION);
    expect(builder.stages.peek().map((st) => st.operator)).toEqual(['$match', '$limit']);
  });

  it('falls back to the tab’s own collection, then to the first one it knows', async () => {
    // The fourth arm, which only opens when the code says nothing at all — a blank tab. The
    // bridge's `defaultCollection` is the tab's own, so that wins…
    builder = await openBuilder({ code: '   ' });
    expect(builder.collectionName.peek()).toBe(COLLECTION);
    expect(builder.stages.peek()).toEqual([]);

    // …and with no default either, the first collection of the database is a better guess than
    // an empty selector.
    builder = await openBuilder({
      code: '',
      defaultCollection: undefined,
      schemas: realSchemas
    });
    expect(builder.collectionName.peek()).toBe(realSchemas[0]!.collectionName);

    // Code that is not blank but names no collection lands in the same place: the regex finds
    // nothing to recover, so the fallback decides.
    builder = await openBuilder({ code: 'const total = 1 + 1;', defaultCollection: undefined });
    expect(builder.collectionName.peek()).toBe('');
  });

  it('seeds once per member, whatever arrives afterwards', async () => {
    // The latch is what makes the pipeline survive a re-render: the bridge pushes on every
    // change, and a second seed would throw away edits the user has made since the first.
    builder = await openBuilder({
      code: `db.collection('${COLLECTION}').aggregate([{ $match: { region: 'eu' } }]);`
    });
    expect(builder.stages.peek()).toHaveLength(1);
    builder.onAddStage('$limit');

    builder.setCode(`db.collection('other').aggregate([{ $count: 'n' }]);`);
    await builder.seed();

    expect(builder.collectionName.peek()).toBe(COLLECTION);
    expect(builder.stages.peek().map((st) => st.operator)).toEqual(['$match', '$limit']);
  });
});

/**
 * `parsePipelineCode` is a hand-written walker: it finds the collection, matches the array's
 * brackets while tracking strings and escapes, splits the stage objects and dedents each body.
 * Nothing but the tab's CODE drives it, so each case here is a shape a user really produces.
 */
describe('the parser behind the second seed arm', () => {
  it('matches brackets through nested arrays, strings and escapes', async () => {
    builder = await openBuilder({
      code: `db.collection('${COLLECTION}').aggregate([
  { $match: { region: { $in: ['eu', 'us'] }, note: 'a ] b' } },
  { $addFields: { path: 'C:\\\\logs\\\\out.txt' } },
  { $limit: 5 }
]);`
    });

    // The inner `]` of the `$in` array and the one inside the string must not end the pipeline,
    // and a backslash must not let the following quote close a string that is not open.
    expect(builder.stages.peek().map((st) => st.operator)).toEqual([
      '$match',
      '$addFields',
      '$limit'
    ]);
    expect(builder.stages.peek()[0]!.body).toContain('$in');
    expect(builder.stages.peek()[1]!.body).toContain('\\\\logs');
  });

  it('dedents a body Prettier broke across lines', async () => {
    // The code is formatted before it is split, so a long stage arrives indented to sit inside
    // an array literal. Left alone, every line after the first would carry that indentation
    // into an editor that is no longer inside an array.
    builder = await openBuilder({
      code: `db.collection('${COLLECTION}').aggregate([{ $group: { _id: '$region', total: { $sum: '$amount' }, count: { $sum: 1 }, average: { $avg: '$amount' }, biggest: { $max: '$amount' } } }]);`
    });

    const body = builder.stages.peek()[0]!.body;
    expect(body).toContain('\n');
    const continuation = body.split('\n').slice(1).filter(Boolean);
    expect(continuation.length).toBeGreaterThan(0);
    // The shallowest continuation line sits at the body's own left edge.
    expect(Math.min(...continuation.map((l) => l.match(/^ */)![0].length))).toBe(0);
  });

  it('gives up on an aggregate it cannot read, and recovers the collection instead', async () => {
    // No array at all — `aggregate()` with nothing in it, mid-typing.
    builder = await openBuilder({ code: `db.collection('${COLLECTION}').aggregate();` });
    expect(builder.stages.peek()).toEqual([]);
    expect(builder.collectionName.peek()).toBe(COLLECTION);

    // An empty pipeline IS readable, and means a builder with no stages on the right collection
    // — which is a different answer arrived at by a different path.
    builder = await openBuilder({ code: `db.collection('${COLLECTION}').aggregate([]);` });
    expect(builder.stages.peek()).toEqual([]);
    expect(builder.collectionName.peek()).toBe(COLLECTION);
  });

  it('reads code Prettier refuses to format', async () => {
    // A tab is a live editor: half-typed code is the normal state, and the formatter throwing
    // is what puts the RAW string in front of the walker. An unbalanced bracket has no matching
    // `]`, so there is no pipeline to recover — only the collection.
    builder = await openBuilder({
      code: `db.collection('${COLLECTION}').aggregate([{ $match: { region: 'eu' } }`
    });
    expect(builder.collectionName.peek()).toBe(COLLECTION);
    expect(builder.stages.peek()).toEqual([]);

    // Balanced, but with a trailing comma and a syntax error after it that keeps Prettier out.
    // The walker stops when nothing but separators is left, rather than reading past the end.
    builder = await openBuilder({
      code: `db.collection('${COLLECTION}').aggregate([{ $match: { region: 'eu' } }, ]); ???`
    });
    expect(builder.stages.peek().map((st) => st.operator)).toEqual(['$match']);

    // A space before the parenthesis is legal JavaScript and the formatter would have removed
    // it — unformatted, the walker reads on from the regex's own match (which accepts the
    // whitespace), so the pipeline is recovered exactly as it would be without the space.
    builder = await openBuilder({
      code: `db.collection('${COLLECTION}').aggregate ([{ $limit: 2 }]); ???`
    });
    expect(builder.collectionName.peek()).toBe(COLLECTION);
    expect(builder.stages.peek().map((st) => st.operator)).toEqual(['$limit']);

    // And a body the user typed across lines with no indentation is left exactly as it is:
    // dedenting by zero would be a rewrite of code nobody asked to reformat.
    builder = await openBuilder({
      code: `db.collection('${COLLECTION}').aggregate([{ $match: {\nregion: 'eu'\n} }]); ???`
    });
    expect(builder.stages.peek()[0]!.body).toBe("{\nregion: 'eu'\n}");
  });

  it('does not read a pipeline whose array holds members that are not stage objects', async () => {
    // An object with no `$operator` key is not a stage, and the builder has nowhere to put it.
    // It was dropped and the `$limit` read, so the first edit deleted `{ foo: 1 }` from the code.
    // Now nothing is read, and the builder names the code its first edit replaces.
    const code = `db.collection('${COLLECTION}').aggregate([{ foo: 1 }, { $limit: 2 }]);`;
    builder = await openBuilder({ code });
    expect(builder.stages.peek()).toEqual([]);
    expect(builder.collectionName.peek()).toBe(COLLECTION);
    expect(builder.unreadableCode.peek()).toBe(code);

    // The same for an element that is not an object at all.
    builder = await openBuilder({
      code: `db.collection('${COLLECTION}').aggregate([1, { $limit: 2 }]);`
    });
    expect(builder.stages.peek()).toEqual([]);
    expect(builder.collectionName.peek()).toBe(COLLECTION);
  });
});

describe('the preview, against the real server', () => {
  it('runs the pipeline up to a stage and holds its documents', async () => {
    builder = await openBuilder();
    builder.onAddStage('$match');
    builder.onUpdateStage(builder.stages.peek()[0]!.id, { body: '{ region: "eu" }' });

    const stageId = builder.stages.peek()[0]!.id;
    expect(builder.isPreviewRunning.peek()).toBe(false);
    await builder.runToStage(0);

    // A real `tab.executePreview` against `mongodb-plain`. `previewResults` is keyed by STAGE
    // ID, not by index — each row keeps its own result while the pipeline is edited.
    await waitFor(() => builder.previewResults.peek()[stageId] !== undefined, {
      label: 'preview result'
    });
    expect(builder.isPreviewRunning.peek()).toBe(false);
    expect(builder.previewLoadingId.peek()).toBeNull();

    // The two display toggles the preview panel owns. Auto-preview starts OFF (a pipeline that
    // re-ran on every keystroke would hammer the server); the sample limit starts ON.
    expect(builder.autoPreview.peek()).toBe(false);
    builder.onAutoPreviewToggle();
    expect(builder.autoPreview.peek()).toBe(true);
    expect(builder.sampleLimit.peek()).toBe(true);
    builder.onSampleLimitToggle();
    expect(builder.sampleLimit.peek()).toBe(false);
  });

  it('previews only the stages that are enabled up to the one asked for', async () => {
    builder = await openBuilder();
    builder.onAddStage('$match');
    builder.onUpdateStage(builder.stages.peek()[0]!.id, { body: `{ region: 'eu' }` });
    builder.onAddStage('$limit');
    builder.onUpdateStage(builder.stages.peek()[1]!.id, { body: '4' });

    // A stage the user switched off is not in the pipeline that runs — so the limit alone
    // decides, and the four documents are the first four of the collection rather than the
    // first four European ones.
    builder.onUpdateStage(builder.stages.peek()[0]!.id, { enabled: false });
    const limitId = builder.stages.peek()[1]!.id;
    await builder.runToStage(1);
    await waitFor(() => builder.previewResults.peek()[limitId] !== undefined, {
      label: 'a preview with the match disabled'
    });
    const withoutMatch = builder.previewResults.peek()[limitId]!;
    expect(withoutMatch.data).toHaveLength(4);
    expect((withoutMatch.data as { region: string }[]).some((d) => d.region !== 'eu')).toBe(true);

    // An index nothing sits at is not a stage to preview: the call returns before the wire.
    const previewCalls = () =>
      harness.faults.observed.filter((o) => o.path === 'tab.executePreview').length;
    const before = previewCalls();
    await builder.runToStage(9);
    expect(previewCalls()).toBe(before);
  });

  it('caps the preview at twenty documents unless the pipeline already ends in a limit', async () => {
    builder = await openBuilder();
    builder.onAddStage('$sort');
    builder.onUpdateStage(builder.stages.peek()[0]!.id, { body: '{ amount: 1 }' });
    const sortId = builder.stages.peek()[0]!.id;

    // The sample cap is what keeps a preview from pulling a whole collection into the panel.
    await builder.runToStage(0);
    await waitFor(() => builder.previewResults.peek()[sortId] !== undefined, {
      label: 'a capped preview'
    });
    expect(builder.previewResults.peek()[sortId]!.data).toHaveLength(20);

    // Turned off, the preview is the pipeline's own output — all twenty-five.
    builder.onSampleLimitToggle();
    expect(builder.sampleLimit.peek()).toBe(false);
    await builder.runToStage(0);
    await waitFor(() => builder.previewResults.peek()[sortId]!.data?.length === SEED.length, {
      label: 'an uncapped preview'
    });

    // Back on — but a pipeline whose last stage is already a `$limit` is left alone, or the cap
    // would silently contradict what the user asked for.
    builder.onSampleLimitToggle();
    builder.onAddStage('$limit');
    builder.onUpdateStage(builder.stages.peek()[1]!.id, { body: String(SEED.length) });
    const limitId = builder.stages.peek()[1]!.id;
    await builder.runToStage(1);
    await waitFor(() => builder.previewResults.peek()[limitId] !== undefined, {
      label: 'a preview whose last stage is a limit'
    });
    expect(builder.previewResults.peek()[limitId]!.data).toHaveLength(SEED.length);
  });

  it('keeps the server’s refusal on the stage that caused it', async () => {
    builder = await openBuilder();
    builder.onAddStage('$match');
    builder.onUpdateStage(builder.stages.peek()[0]!.id, { body: '{ $notAnOperator: 1 }' });
    const stageId = builder.stages.peek()[0]!.id;

    // A pipeline MongoDB rejects comes back as a failed result rather than a rejection, so the
    // row shows an error and no documents — the branch a stuck spinner would have hidden.
    await builder.runToStage(0);
    await waitFor(() => builder.previewResults.peek()[stageId] !== undefined, {
      label: 'a failed preview'
    });
    const failed = builder.previewResults.peek()[stageId]!;
    expect(failed.success).toBe(false);
    expect(failed.error).toBeTruthy();
    expect(failed.data ?? []).toEqual([]);
    expect(builder.previewLoadingId.peek()).toBeNull();
  });
});

describe('write protection, the one gate between the pipeline and the server', () => {
  const OUT_COLLECTION = 'sales_rollup';

  async function setWriteProtection(enabled: boolean): Promise<void> {
    await editConnection(harness.trpc, {
      id: target.connectionId,
      name: 'agg-builder',
      uri: MONGO_URI,
      writeProtection: { enabled }
    });
    await harness.root.api.refetchConnections();
  }

  it('asks before a destructive preview, and the answer decides whether it runs', async () => {
    builder = await openBuilder();
    builder.onAddStage('$match');
    builder.onUpdateStage(builder.stages.peek()[0]!.id, { body: `{ region: 'eu' }` });
    builder.onAddStage('$out');
    builder.onUpdateStage(builder.stages.peek()[1]!.id, { body: `'${OUT_COLLECTION}'` });
    const [matchStage, outStage] = builder.stages.peek();

    // The gate is the CONNECTION's, not the pipeline's: the same `$out` is unguarded until the
    // connection says otherwise.
    expect(builder.hasDestructiveStages.peek()).toBe(true);
    expect(builder.isWriteProtected.peek()).toBe(false);

    await setWriteProtection(true);
    await waitFor(() => builder.isWriteProtected.peek() === true, {
      label: 'the connection turns protected'
    });

    // Previewing an EARLIER stage asks nothing: what the confirm is about is what would
    // actually run, and the `$out` is not in this pipeline.
    const asked = () => harness.fakes.confirm.asked.length;
    harness.fakes.confirm.answer = false;
    let before = asked();
    await builder.runToStage(0);
    await waitFor(() => builder.previewResults.peek()[matchStage!.id] !== undefined, {
      label: 'the unguarded preview'
    });
    expect(asked()).toBe(before);

    // Running the destructive stage asks, and a refusal stops before the wire — no result row,
    // and no collection.
    const previewCalls = () =>
      harness.faults.observed.filter((o) => o.path === 'tab.executePreview').length;
    before = previewCalls();
    await builder.runToStage(1);
    expect(harness.fakes.confirm.asked.at(-1)?.title).toBe('Write-Protected Connection');
    // The stage and the scope go in `protection`, not in the sentence, because
    // `ConfirmProvider` draws them as a labelled strip.
    expect(harness.fakes.confirm.asked.at(-1)?.protection).toEqual({
      connectionName: 'agg-builder',
      dbName: fixture.dbName,
      collectionName: COLLECTION,
      operations: ['$out']
    });
    expect(previewCalls()).toBe(before);
    expect(builder.previewResults.peek()[outStage!.id]).toBeUndefined();

    // Accepting runs it for real — `$out` writes the collection, which is exactly why it asked.
    harness.fakes.confirm.answer = true;
    await builder.runToStage(1);
    await waitFor(() => builder.previewResults.peek()[outStage!.id] !== undefined, {
      label: 'the confirmed preview'
    });
    expect(builder.previewResults.peek()[outStage!.id]!.success).toBe(true);
    const client = new MongoClient(MONGO_URI);
    try {
      await client.connect();
      const written = await client.db(fixture.dbName).collection(OUT_COLLECTION).countDocuments();
      expect(written).toBe(SEED.filter((d) => d.region === 'eu').length);
    } finally {
      await client.close();
    }

    await setWriteProtection(false);
    await waitFor(() => builder.isWriteProtected.peek() === false, {
      label: 'the connection turns unprotected'
    });
  }, 60_000);
});
