/**
 * The explain view, over the plan model: a MongoDB explain is a `PlanModel` with its findings, as
 * a SQL plan is.
 *
 * Almost all of its branches hang off ONE input: the explain document. So this file is **S
 * first**: every payload below is a real `.explain()` off `mongodb-plain` through the app's own
 * `queryToolbar.onExplain()`, and each case picks the query that makes MongoDB produce the plan
 * the branch needs (a collection scan, an in-memory sort, an index scan, a `$lookup`, two
 * candidate plans, a pipeline with no cursor at all). **T** for the derivations over that
 * payload, **P** for the create-index modal a suggestion opens, **E** for the profile's error
 * result and **F** for its rejection: one call, with the reason in the case.
 *
 * **This file plays the bridge in one place, deliberately** (`pushBridgeInputs`): the view's
 * seven props are pushed inputs (`explainView.bridge.ts`), so a headless member has none of
 * them. Every value handed over is read off the tab's own record or the viewer's own
 * computeds, the rule the golden path set (`goldenPath.client.integration.test.ts` step 8).
 *
 * Seven mechanics:
 *
 *  1. **`onExplain` carries `result.collectionName`** (`queryToolbar.controller.ts`), so the
 *     name the bridge pushes and the `getIndexes` key needs follows the EXPLAINED code rather
 *     than the last real execute. `explain()` still runs before explaining: the user's own
 *     order (Run, then Explain), and the shape every case here was written against.
 *  2. **`connectionTree.getIndexes` answers from the sidecar's SYNCED rows**, not from Mongo,
 *     so a collection nobody has synced reports `[]` and the suggestion filter falls back to
 *     its built-in `_id_`. An index a case needs visible is created through the app's
 *     `createIndex` procedure (which syncs) **in `beforeAll`**, because nothing invalidates
 *     that query afterwards.
 *  3. **A RUN disposes this member, a re-explain does not.** `views` is keyed by view type, so
 *     the documents result of a Run moves `currentView` away and the next explain builds a fresh
 *     controller, which is why `explain()` re-reads the member every time, and why the profile's
 *     auto-invalidation has to be driven by `reExplain()`, in place.
 *  4. **MongoDB normalizes filters**, so the plan's `filter` is not what the user typed:
 *     `$ne` and a field-level `$not` both arrive as `{f: {$not: {$eq: v}}}`, `$or`/`$and` stay
 *     arrays, and `{meta: {tier: 'gold'}}` becomes `{meta: {$eq: {…}}}`. The suggestion builder
 *     reads the PLAN, so its branches are driven by what the server reports, not by MQL.
 *  5. **Per-stage aggregation metrics sit BESIDE the stage key**, not inside it. Read one level
 *     too deep, every non-`$cursor` stage would report nothing; the case below pins the real
 *     shape.
 *  6. **The Explain button is fixed at `executionStats` verbosity**, so the one payload it
 *     cannot produce (a plan carrying no execution numbers at all) is reached the way a user
 *     reaches it: `.explain('queryPlanner')` typed into the query itself. The sidecar runs that
 *     as an ordinary execution (`mongoKernel.ts` sees the user's own `.explain(` and leaves
 *     the cursor alone) and its result is shaped like an explain, so `isExplainResult` routes it
 *     to this view exactly as the button's would. That is `explainViaCode()`.
 *  7. **A `$natural` hint is how a case gets a scan the planner would never choose.** It goes
 *     in the find OPTIONS (argument 1 is the driver's options bag, not a projection,
 *     `BRANCHES.md` trap 42), and it is the only honest way to put an `_id` predicate in front of
 *     the suggestion builder, since the built-in `_id_` index otherwise serves every one of them.
 *
 * Needs `mongodb-plain` (docker/docker-compose.test.yml, 27025) and
 * `bun run test:client:integration`.
 */

import { ResultType, ViewType } from '@renderer/results/values/resultTypes';
import type { ExplainViewApi } from '@renderer/results/views/explainView/explainView.controller';
import type { PlanFinding, PlanIndexProposal } from '@shared/providers/plan/planFindings';
import { MONGODB_PIPELINE, type PlanModel, type PlanNode } from '@shared/providers/plan/planModel';
import {
  arrangeConnection,
  type ConnectedCollection,
  openCollectionTab,
  queryTabMember,
  typeQueryCode
} from '@tests/clientIntegration/arrange';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor
} from '@tests/clientIntegration/harness';
import { installModalCatalog, resetModalCatalog } from '@tests/clientIntegration/modalCatalog';
import { type SeededCollection, seedDatabase } from '@tests/clientIntegration/mongo';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const SALES = 'sales';
/** The `$lookup` target with no index — its suggestion survives stage two of the filter. */
const ORDERS = 'orders';
/** The `$lookup` target whose index covers the suggestion, so stage two drops it. */
const ORDERS_INDEXED = 'ordersIndexed';
/** A collection whose only user index is PARTIAL — the current-collection covered arm. */
const PARTS = 'parts';

/**
 * 300 documents, arranged so real queries land on specific branches: one `region: 'zz'` doc
 * (1 of 300 → a scan that keeps one document), an even/odd region split (149 `eu` docs → the
 * key-ratio finding), and five `eu` docs with `flag` (5 of 149 → an index scan that keeps few of
 * the documents it reads, the low-efficiency finding).
 */
const SALES_DOCS = Array.from({ length: 300 }, (_, i) => ({
  _id: `s${i}`,
  region: i === 0 ? 'zz' : i % 2 === 0 ? 'eu' : 'us',
  amount: i,
  flag: i % 50 === 0,
  createdAt: new Date(1_700_000_000_000 + i * 1000)
}));
const ORDER_DOCS = Array.from({ length: 40 }, (_, i) => ({
  _id: `o${i}`,
  saleId: `s${i}`,
  total: i * 10
}));
const PART_DOCS = Array.from({ length: 200 }, (_, i) => ({
  _id: `p${i}`,
  region: i === 0 ? 'zz' : 'eu',
  amount: i
}));

let fixture: SeededCollection;
let harness: IntegrationHarness;
let target: ConnectedCollection;
let tabId: string;

function viewer() {
  return queryTabMember(harness, tabId).resultViewer;
}

/** The seven props `explainView.bridge.ts` pushes, all read off the tab's own state. */
function pushBridgeInputs(api: ExplainViewApi): void {
  const view = viewer();
  const record = view.tab.peek();
  api.setData(record.result?.value as Record<string, unknown>);
  api.setConnectionId(record.connectionId);
  api.setConnectionName(view.connectionName.peek());
  api.setDbName(record.dbName);
  api.setCollectionName(view.collectionName.peek());
  api.setTabId(record.id);
  api.setCode(record.code);
}

/**
 * Type the code, Run it, Explain it, and hand back the explain member with the bridge's
 * inputs pushed. Run-then-Explain is the user's order and it is also load-bearing here:
 * `onExplain` leaves `result.collectionName` alone, so the execute is what points the
 * feature's `getIndexes` subscription at the collection the plan is about.
 */
async function explain(code: string): Promise<ExplainViewApi> {
  const member = queryTabMember(harness, tabId);
  const view = member.resultViewer;

  const beforeRun = view.tab.peek().result?.value;
  await typeQueryCode(harness, tabId, code);
  await member.queryToolbar.onExecute();
  await waitFor(
    () => {
      const result = view.tab.peek().result;
      return result?.executing === false && result?.value !== beforeRun;
    },
    { label: `tab:execute-complete for ${code.slice(0, 48)}` }
  );

  const beforeExplain = view.tab.peek().result?.value;
  await member.queryToolbar.onExplain();
  await waitFor(() => view.tab.peek().result?.value !== beforeExplain, {
    label: 'the explain document on the record'
  });

  return explainMember();
}

/**
 * Run code that explains ITSELF, and hand back the same member.
 *
 * The toolbar's button always asks for `executionStats`, so a plan-only payload has exactly
 * one honest source: the verbosity a user types into the query. There is no second explain
 * here — the RUN is the explain — and the result routes to this view on its shape alone.
 */
async function explainViaCode(code: string): Promise<ExplainViewApi> {
  const member = queryTabMember(harness, tabId);
  const view = member.resultViewer;

  const before = view.tab.peek().result?.value;
  await typeQueryCode(harness, tabId, code);
  await member.queryToolbar.onExecute();
  await waitFor(
    () => {
      const result = view.tab.peek().result;
      return result?.executing === false && result?.value !== before;
    },
    { label: `tab:execute-complete for ${code.slice(0, 48)}` }
  );

  return explainMember();
}

/** The view's explain member, with the bridge's seven inputs pushed. */
async function explainMember(): Promise<ExplainViewApi> {
  const view = viewer();
  expect(view.resultType.peek()).toBe(ResultType.EXPLAIN_RESULT);
  await waitFor(() => view.views.items.peek().some((m) => m.key === ViewType.ADVANCED_EXPLAIN), {
    label: 'the explain view member'
  });
  const api = view.views.items.peek().find((m) => m.key === ViewType.ADVANCED_EXPLAIN)
    ?.api as ExplainViewApi;
  expect(api).toBeDefined();
  pushBridgeInputs(api);
  return api;
}

/**
 * Explain again, WITHOUT running first — the only path that keeps the member alive.
 *
 * A Run puts a documents result on the record, which changes `resultType`, moves
 * `currentView` off `advanced_explain` and DISPOSES this controller; the explain that follows
 * builds a new one. So `explain()` always hands back a fresh member (correct app behavior — a
 * new result is a new subject), and anything about state SURVIVING a new explain has to
 * re-explain in place, which is what a user does after editing the query without running it.
 */
async function reExplain(): Promise<void> {
  const member = queryTabMember(harness, tabId);
  const before = member.resultViewer.tab.peek().result?.value;
  await member.queryToolbar.onExplain();
  await waitFor(() => member.resultViewer.tab.peek().result?.value !== before, {
    label: 'a second explain document'
  });
  const api = member.resultViewer.views.items
    .peek()
    .find((m) => m.key === ViewType.ADVANCED_EXPLAIN)?.api as ExplainViewApi;
  pushBridgeInputs(api);
}

/** How the sidecar's evaluator addresses a collection — `db.<name>` does not exist. */
const coll = (name: string) => `db.collection('${name}')`;

beforeAll(async () => {
  await installModalCatalog();
  fixture = await seedDatabase('explainview', {
    [SALES]: SALES_DOCS,
    [ORDERS]: ORDER_DOCS,
    [ORDERS_INDEXED]: ORDER_DOCS,
    [PARTS]: PART_DOCS
  });
  harness = await createIntegrationHarness();
  target = await arrangeConnection(harness, {
    label: 'explain-view',
    dbName: fixture.dbName,
    collectionName: SALES
  });
  tabId = await openCollectionTab(harness, target);

  // Both indexes have to exist before any case subscribes: `getIndexes` reads the synced rows
  // and nothing invalidates that query after a write, so an index created mid-file would stay
  // invisible to a subscription that has already answered.
  await harness.trpc.connectionTree.createIndex.mutate({
    connectionId: target.connectionId,
    dbName: fixture.dbName,
    collectionName: ORDERS_INDEXED,
    keys: { saleId: 1 }
  });
  // A PARTIAL index. The planner cannot use it for `{region: 'zz'}` (the predicate is outside
  // the partial filter), so the query still collection-scans and still deserves the offer, and
  // `isCoveredByAnyIndex` asks whether an index serves every document before it hides one.
  await harness.trpc.connectionTree.createIndex.mutate({
    connectionId: target.connectionId,
    dbName: fixture.dbName,
    collectionName: PARTS,
    keys: { region: 1 },
    options: { partialFilterExpression: { amount: { $gt: 100_000 } } }
  });
}, 120_000);

afterAll(async () => {
  await harness?.dispose();
  await stopSharedSidecar();
  await fixture?.drop();
  resetModalCatalog();
});

/** The explain's plan model. */
function modelOf(api: ExplainViewApi): PlanModel {
  const model = api.planModel.peek();
  expect(model?.summary.engine).toBe('mongodb');
  return model as PlanModel;
}

/** The pipeline's stages: the top rows of an aggregate's table. */
const pipelineOf = (api: ExplainViewApi): PlanNode[] => {
  const { root } = modelOf(api);
  return root.kind === MONGODB_PIPELINE ? root.children : [];
};

/** The winning plan's stages, the leaves first: a find's, or the plan under the `$cursor`. */
function planLeafFirst(api: ExplainViewApi): PlanNode[] {
  const { root } = modelOf(api);
  const plan =
    root.kind === MONGODB_PIPELINE
      ? root.children.find((stage) => stage.kind === '$cursor')?.children[0]
      : root;
  const out: PlanNode[] = [];
  const visit = (node: PlanNode) => {
    for (const child of node.children) visit(child);
    out.push(node);
  };
  if (plan) visit(plan);
  return out;
}

const kindsOf = (api: ExplainViewApi) => planLeafFirst(api).map((node) => node.kind);

/** The rules of the findings the strip lists, sorted, so a share's tie cannot reorder them. */
const rulesOf = (api: ExplainViewApi) =>
  api.planView.findings
    .peek()
    .map((finding) => finding.ruleId)
    .sort();

/** The indexes a list of findings offers, one for each command, in their order. */
function offersIn(findings: readonly PlanFinding[]): Array<PlanIndexProposal & { sql: string }> {
  const seen = new Set<string>();
  const out: Array<PlanIndexProposal & { sql: string }> = [];
  for (const action of findings.flatMap((finding) => finding.actions)) {
    if (!action.createIndex || !action.sql || seen.has(action.sql)) continue;
    seen.add(action.sql);
    out.push({ ...action.createIndex, sql: action.sql });
  }
  return out;
}

/** What the plan offers, before the collections' indexes are read. */
const allOffers = (api: ExplainViewApi) => offersIn(modelOf(api).findings ?? []);
/** What the strip offers: less what an index of the collection covers. */
const shownOffers = (api: ExplainViewApi) => offersIn(api.planView.findings.peek());
/** The offers' collections and keys, sorted: the findings come in the order of their share. */
const offerKeys = (offers: ReadonlyArray<PlanIndexProposal>) =>
  offers
    .map((offer) => [offer.collection, Object.keys(offer.keys)] as const)
    .sort((a, b) => `${a[0]}.${a[1].join()}`.localeCompare(`${b[0]}.${b[1].join()}`));

/** The rules whose findings carry an index offer. */
const offeredBy = (api: ExplainViewApi) =>
  api.planView.findings
    .peek()
    .filter((finding) => finding.actions.some((action) => action.createIndex))
    .map((finding) => finding.ruleId)
    .sort();

/** A node's filter, as the plan reports it, or undefined. */
const filterOf = (node: PlanNode | undefined): Record<string, unknown> | undefined => {
  const text = node?.conditions.find((c) => c.role === 'filter' && c.label === 'Filter')?.text;
  return text === undefined ? undefined : (JSON.parse(text) as Record<string, unknown>);
};

const extraOf = (api: ExplainViewApi, label: string) =>
  modelOf(api).summary.extras.find((extra) => extra.label === label)?.value;

describe('a collection scan, explained for real', () => {
  it('routes the explain result to this view and reads it as a plan model', async () => {
    const view = viewer();
    const api = await explain(`${coll(SALES)}.find({ region: 'zz' })`);

    // The result type decides the view, and an explain result supports exactly two.
    expect(view.supportedViews.peek()).toEqual([ViewType.ADVANCED_EXPLAIN, ViewType.RAW]);
    expect(view.currentView.peek()).toBe(ViewType.ADVANCED_EXPLAIN);

    const model = modelOf(api);
    // Numbers, not `{$numberInt: …}`: the payload came through the app's transformer.
    expect(model.summary).toMatchObject({
      mode: 'analyze',
      options: ['executionStats'],
      rowsReturned: 1,
      rowsRead: 300,
      keysRead: 0
    });
    expect(extraOf(api, 'Namespace')).toBe(`${fixture.dbName}.${SALES}`);
    // MongoDB 5+ reports `explainVersion` at the top level: 1 classic, 2 slot-based.
    expect(String(extraOf(api, 'Engine'))).toMatch(/explainVersion [12]/);
    expect(kindsOf(api)).toEqual(['COLLSCAN']);
    expect(model.root.relation).toBe(`${fixture.dbName}.${SALES}`);
    // One candidate plan, so nothing was rejected.
    expect(api.planView.rejected.peek()).toEqual([]);

    // The scan's own finding gives what it examined and kept: no second finding (look D).
    expect(rulesOf(api)).toEqual(['mg.collscan']);
    // One offer, over the filter the PLAN reports (`{region: {$eq: 'zz'}}`).
    expect(shownOffers(api)).toMatchObject([
      {
        collection: SALES,
        keys: { region: 1 },
        sql: `db.collection('${SALES}').createIndex({"region":1})`
      }
    ]);

    // The gauges the buttons read. `connectionName` resolves off the viewer's own
    // `connectionTree.get` subscription, which is why `canCreateIndex` is true here.
    expect(api.canCreateIndex.peek()).toBe(true);
    expect(api.canProfileCandidates.peek()).toBe(true);
    expect(api.hasProfiledCandidates.peek()).toBe(false);
    expect(api.isProfiling.peek()).toBe(false);
    expect(api.collectionName.peek()).toBe(SALES);
  });

  it('orders the offer Equality → Sort → Range, on the scan and on the sort', async () => {
    const api = await explain(
      `${coll(SALES)}.find({ region: 'eu', amount: { $gt: 10 } }).sort({ createdAt: 1 })`
    );
    expect(kindsOf(api)).toEqual(['COLLSCAN', 'SORT']);
    expect(rulesOf(api)).toEqual(['mg.collscan', 'mg.in-memory-sort']);
    expect(offerKeys(shownOffers(api))).toEqual([[SALES, ['region', 'createdAt', 'amount']]]);
    // The scan and the blocking sort each offer the index that removes them.
    expect(offeredBy(api)).toEqual(['mg.collscan', 'mg.in-memory-sort']);
  });

  it('walks the filter shapes MongoDB actually reports', async () => {
    // `$or` survives as an array under a SUBPLAN. Its branches do not hold together, so one
    // index of both fields serves neither: no offer, and a line says why.
    const ored = await explain(
      `${coll(SALES)}.find({ $or: [{ region: 'zz' }, { amount: { $gt: 295 } }] })`
    );
    expect(kindsOf(ored)).toEqual(['COLLSCAN', 'SUBPLAN']);
    expect(shownOffers(ored)).toEqual([]);
    expect(
      ored.planView.findings.peek().flatMap((finding) => finding.actions.map((a) => a.label))
    ).toContain('Monghoul builds no index for the branches of an $or.');

    // `$ne` is reported as a field-level `$not`: a RANGE, so the equality leads.
    const negated = await explain(`${coll(SALES)}.find({ region: { $ne: 'eu' }, flag: true })`);
    expect(Object.keys(shownOffers(negated)[0]?.keys ?? {})).toEqual(['flag', 'region']);

    // An `_id` the query sorts by is its tie-break, and the index has to give it.
    const tiebreak = await explain(
      `${coll(SALES)}.find({ region: 'zz' }).sort({ amount: -1, _id: 1 })`
    );
    expect(Object.keys(shownOffers(tiebreak)[0]?.keys ?? {})).toEqual(['region', 'amount', '_id']);
  });

  it('opens the offer in the create-index window, and holds it back with no connection name', async () => {
    const api = await explain(`${coll(SALES)}.find({ region: 'zz' })`);
    const offer = shownOffers(api)[0];
    expect(offer).toBeDefined();
    const proposal = { collection: offer!.collection, keys: offer!.keys };

    harness.fakes.modals.opened.length = 0;
    api.onCreateIndex(proposal);
    expect(harness.fakes.modals.opened).toEqual([
      {
        id: 'create-index',
        props: {
          connectionId: target.connectionId,
          connectionName: 'explain-view',
          dbName: fixture.dbName,
          collectionName: SALES,
          initialKeys: { region: 1 }
        }
      }
    ]);
    await waitFor(() => harness.root.api.modal.api.peek() !== null, {
      label: 'create-index member'
    });
    harness.fakes.deps.modals?.close('create-index');
    await waitFor(() => harness.root.api.modal.api.peek() === null, { label: 'modal disposed' });

    // The name arrives asynchronously, and until it does there is nothing to title the window.
    api.setConnectionName(undefined);
    expect(api.canCreateIndex.peek()).toBe(false);
    harness.fakes.modals.opened.length = 0;
    api.onCreateIndex(proposal);
    expect(harness.fakes.modals.opened).toEqual([]);
    pushBridgeInputs(api);
  });

  it('holds it back for a missing connection id and a missing database too', async () => {
    const api = await explain(`${coll(SALES)}.find({ region: 'zz' })`);
    const offer = allOffers(api)[0];
    expect(offer).toBeDefined();
    for (const clear of [() => api.setConnectionId(undefined), () => api.setDbName(undefined)]) {
      harness.fakes.modals.opened.length = 0;
      clear();
      expect(api.canCreateIndex.peek()).toBe(false);
      api.onCreateIndex({ collection: offer!.collection, keys: offer!.keys });
      expect(harness.fakes.modals.opened).toEqual([]);
      pushBridgeInputs(api);
    }
    expect(api.canCreateIndex.peek()).toBe(true);
  });

  it('offers no index for a $nor, nor for $or branches that repeat a field', async () => {
    const nored = await explain(
      `${coll(SALES)}.find({ $nor: [{ region: 'eu' }, { amount: { $gt: 295 } }] })`
    );
    expect(kindsOf(nored)).toContain('COLLSCAN');
    expect(allOffers(nored)).toEqual([]);

    // Two `$or` branches over the same two fields, on the collection whose only index is
    // partial, so the whole filter lands on ONE scan and names each field twice.
    const repeated = await explain(
      `${coll(PARTS)}.find({ $or: [{ region: 'zz', amount: { $lt: 5 } }, ` +
        `{ region: 'zz', amount: { $gt: 190 } }] })`
    );
    const scan = planLeafFirst(repeated).find((node) => node.kind === 'COLLSCAN');
    const reported = JSON.stringify(filterOf(scan) ?? {});
    expect(reported.match(/"region"/g)).toHaveLength(2);
    expect(reported.match(/"amount"/g)).toHaveLength(2);
    expect(allOffers(repeated)).toEqual([]);
  });

  it('offers nothing for a scan the query asked for with a $natural hint', async () => {
    const idOnly = await explain(
      `${coll(SALES)}.find({ _id: { $ne: 's1' } }, { hint: { $natural: 1 } })`
    );
    expect(kindsOf(idOnly)).toEqual(['COLLSCAN']);
    expect(Object.keys(filterOf(planLeafFirst(idOnly)[0]) ?? {})).toEqual(['_id']);
    expect(allOffers(idOnly)).toEqual([]);

    // The hint keeps the scan whatever index exists, so the scan says the query asked for it,
    // and no index is offered: the hint would keep the query off it. The sort finding still
    // states the blocking SORT.
    const sorted = await explain(
      `${coll(SALES)}.find({ flag: true }, { hint: { $natural: 1 } }).sort({ _id: 1 })`
    );
    expect(kindsOf(sorted)).toEqual(['COLLSCAN', 'SORT']);
    expect(rulesOf(sorted)).toContain('mg.in-memory-sort');
    const scan = sorted.planView.findings.peek().find((f) => f.ruleId === 'mg.collscan');
    expect(scan?.text).toBe('The query asked for a collection scan with a $natural hint.');
    expect(allOffers(sorted)).toEqual([]);
  });
});

describe('an aggregation explain', () => {
  it('offers the join index for a pipeline with nothing to index on the base collection', async () => {
    const api = await explain(
      `${coll(SALES)}.aggregate([` +
        `{ $lookup: { from: '${ORDERS}', localField: '_id', foreignField: 'saleId', as: 'ord' } }])`
    );
    expect(pipelineOf(api).map((stage) => stage.kind)).toEqual(['$cursor', '$lookup']);
    expect(offerKeys(allOffers(api))).toEqual([[ORDERS, ['saleId']]]);
    // The test server runs the classic engine: the join reports its collection scans.
    expect(rulesOf(api)).toContain('mg.lookup-scan');
    await waitFor(() => shownOffers(api).length === 1, {
      label: 'the join offer, with the target’s indexes fetched'
    });
    // An offer on another collection carries the operation's collation, simple too, so the index
    // does not take that collection's default.
    expect(shownOffers(api)[0]?.sql).toBe(
      `db.collection('${ORDERS}').createIndex({"saleId":1}, {"name":"saleId_1_simple","collation":{"locale":"simple"}})`
    );
  }, 60_000);

  it('offers an index on a $lookup target, then drops it once that target has one', async () => {
    const api = await explain(
      `${coll(SALES)}.aggregate([{ $match: { flag: true } }, ` +
        `{ $lookup: { from: '${ORDERS}', localField: '_id', foreignField: 'saleId', as: 'ord' } }])`
    );
    expect(pipelineOf(api).map((stage) => stage.kind)).toEqual(['$cursor', '$lookup']);
    expect(offerKeys(allOffers(api))).toEqual([
      [ORDERS, ['saleId']],
      [SALES, ['flag']]
    ]);
    await waitFor(() => shownOffers(api).length === 2, {
      label: 'both offers, with the target’s indexes fetched'
    });

    // A measured join that read its target through an index offers nothing for it.
    const used = await explain(
      `${coll(SALES)}.aggregate([{ $match: { flag: true } }, ` +
        `{ $lookup: { from: '${ORDERS_INDEXED}', localField: '_id', foreignField: 'saleId', as: 'ord' } }])`
    );
    expect(offerKeys(allOffers(used))).toEqual([[SALES, ['flag']]]);

    // With no numbers, the join offers its index, and the target's own list drops the offer.
    const covered = await explainViaCode(
      `${coll(SALES)}.aggregate([{ $match: { flag: true } }, ` +
        `{ $lookup: { from: '${ORDERS_INDEXED}', localField: '_id', foreignField: 'saleId', as: 'ord' } }])` +
        `.explain('queryPlanner')`
    );
    expect(allOffers(covered)).toHaveLength(2);
    await waitFor(
      () => shownOffers(covered).length === 1 && shownOffers(covered)[0]?.collection === SALES,
      { label: 'the covered offer of the other collection to go' }
    );

    // With no current collection, every offer is judged by the current list, which does not
    // hold the target's index, so both show.
    covered.setCollectionName(undefined);
    expect(shownOffers(covered)).toHaveLength(2);
    pushBridgeInputs(covered);
    await waitFor(() => shownOffers(covered).length === 1, { label: 'the filter to come back' });
  });

  it('subscribes one member per distinct target', async () => {
    const api = await explain(
      `${coll(SALES)}.aggregate([{ $match: { flag: true } }, ` +
        `{ $lookup: { from: '${ORDERS}', localField: '_id', foreignField: 'saleId', as: 'a' } }, ` +
        `{ $lookup: { from: '${ORDERS}', localField: 'amount', foreignField: 'total', as: 'b' } }])`
    );
    expect(offerKeys(allOffers(api))).toEqual([
      [ORDERS, ['saleId']],
      [ORDERS, ['total']],
      [SALES, ['flag']]
    ]);
    await waitFor(() => shownOffers(api).length === 3, { label: 'all three offers' });
  });

  it('takes no pipeline $sort after $unionWith: no index of one input orders both', async () => {
    const api = await explain(
      `${coll(SALES)}.aggregate([{ $unionWith: { coll: '${ORDERS}' } }, { $sort: { amount: -1 } }])`
    );
    expect(pipelineOf(api).map((stage) => stage.kind)).toEqual(['$cursor', '$unionWith', '$sort']);
    expect(shownOffers(api)).toEqual([]);

    const byId = await explain(
      `${coll(SALES)}.aggregate([{ $unionWith: { coll: '${ORDERS}' } }, { $sort: { _id: -1 } }])`
    );
    expect(allOffers(byId)).toEqual([]);
  });

  it('reads the per-stage numbers that arrive beside the stage key', async () => {
    const api = await explain(
      `${coll(SALES)}.aggregate([{ $match: { region: 'eu' } }, ` +
        `{ $group: { _id: '$region', n: { $sum: 1 } } }, { $sort: { n: -1 } }])`
    );
    const [cursor, group, sort] = pipelineOf(api);
    expect([cursor?.kind, group?.kind, sort?.kind]).toEqual(['$cursor', '$group', '$sort']);
    expect([cursor, group, sort].map((stage) => stage?.metrics.rowsActual)).toEqual([149, 1, 1]);
    // Each stage holds its part of the time: its estimate less the one before it, at least 0
    // The panel gives the estimate with the stages before it.
    const withBefore = (stage: PlanNode | undefined) =>
      stage?.extras.find((extra) => extra.label === 'Time with the stages before it')?.value as
        | number
        | undefined;
    const cursorMs = cursor?.metrics.totalMs as number;
    const groupMs = withBefore(group) as number;
    expect(group?.metrics.totalMs).toBe(Math.max(0, groupMs - cursorMs));
    expect(sort?.metrics.totalMs).toBe(Math.max(0, (withBefore(sort) as number) - groupMs));
    // Each time is an estimate, so each step's time is marked approximate.
    expect([cursor, group, sort].every((stage) => stage?.approximate)).toBe(true);
    // The spec and the diagnostics beside it: the group key the user wrote, the server's report.
    expect(group?.conditions.find((c) => c.role === 'group')?.text).toContain('$region');
    expect(group?.extras.find((extra) => extra.label === 'usedDisk')?.value).toBe('no');

    expect(modelOf(api).summary.rowsReturned).toBe(1);
    // The $cursor's executionTimeMillis holds the stages that pull from it: it is the pipeline's
    // Execution, at least the last stage's inclusive estimate.
    expect(modelOf(api).summary.executionMs).toBeGreaterThanOrEqual(
      (withBefore(sort) as number) - 1
    );
    expect(extraOf(api, 'Cursor time')).toBeUndefined();
    // 149 cursor documents into one group fire both aggregate rules.
    expect(rulesOf(api)).toEqual(['mg.collscan', 'mg.group-reduction', 'mg.pipeline-reduction']);
  });

  it('has no numbers when the explain carries no execution stats', async () => {
    // `queryPlanner` typed into the query, a plan-only payload.
    const api = await explainViaCode(
      `${coll(SALES)}.aggregate([{ $match: { flag: true } }, ` +
        `{ $group: { _id: '$region', n: { $sum: 1 } } }]).explain('queryPlanner')`
    );
    const model = modelOf(api);
    expect(model.summary).toMatchObject({ mode: 'estimate', options: ['queryPlanner'] });
    expect(model.summary.rowsReturned).toBeUndefined();
    expect(model.summary.executionMs).toBeUndefined();
    const stages = pipelineOf(api);
    expect(stages.map((stage) => stage.kind)).toEqual(['$cursor', '$group']);
    expect(stages.map((stage) => stage.metrics.rowsActual)).toEqual([undefined, undefined]);
    expect(stages[1]?.conditions.find((c) => c.role === 'group')?.text).toContain('$region');
    // The table then has no measure and no counts.
    expect(api.planView.columns.peek()).toMatchObject({ measure: 'none', rows: null });

    expect(extraOf(api, 'Namespace')).toBe(`${fixture.dbName}.${SALES}`);
    expect(kindsOf(api)).toContain('COLLSCAN');
    expect(rulesOf(api)).toEqual(['mg.collscan']);
  });

  it('reads a stage whose value is a number, and calls a modest reduction nothing', async () => {
    const api = await explain(
      `${coll(SALES)}.aggregate([{ $unionWith: { coll: '${ORDERS}' } }, { $skip: 100 }])`
    );
    const stages = pipelineOf(api);
    expect(stages.map((stage) => stage.kind)).toEqual(['$cursor', '$unionWith', '$skip']);
    expect(stages[2]?.conditions).toEqual([{ role: 'other', label: 'Stage', text: '100' }]);
    expect(stages[2]?.metrics.rowsActual).toBe(240);
    expect(modelOf(api).summary.rowsReturned).toBe(240);
    // 300 cursor documents narrowed to 240 is under the 80% of the pipeline note. The
    // $unionWith's own $cursor scans the other collection, so each scan has its finding.
    expect(stages[0]?.metrics.rowsActual).toBe(300);
    expect(rulesOf(api)).toEqual(['mg.collscan', 'mg.collscan']);

    // Grouping by `amount` makes one group per document: neither aggregate note fires.
    const grouped = await explain(
      `${coll(SALES)}.aggregate([{ $group: { _id: '$amount', n: { $sum: 1 } } }])`
    );
    expect(pipelineOf(grouped).map((stage) => [stage.kind, stage.metrics.rowsActual])).toEqual([
      ['$cursor', 300],
      ['$group', 300]
    ]);
    expect(rulesOf(grouped)).toEqual(['mg.collscan']);
  }, 60_000);

  it('notes a sort over a thousand groups with no $limit — but not with a $limit before it', async () => {
    const api = await explain(
      `${coll(SALES)}.aggregate([{ $addFields: { r: { $range: [0, 5] } } }, ` +
        `{ $unwind: '$r' }, { $group: { _id: { a: '$amount', r: '$r' } } }, ` +
        `{ $sort: { _id: 1 } }])`
    );
    expect(pipelineOf(api).map((stage) => stage.kind)).toEqual([
      '$cursor',
      '$addFields',
      '$unwind',
      '$group',
      '$sort'
    ]);
    expect(pipelineOf(api).at(-1)?.metrics.rowsActual).toBe(1500);
    expect(rulesOf(api)).toEqual(['mg.collscan', 'mg.sort-no-limit']);

    const limited = await explain(
      `${coll(SALES)}.aggregate([{ $addFields: { r: { $range: [0, 5] } } }, ` +
        `{ $unwind: '$r' }, { $group: { _id: { a: '$amount', r: '$r' } } }, ` +
        `{ $limit: 1200 }, { $sort: { _id: 1 } }])`
    );
    expect(pipelineOf(limited).map((stage) => stage.kind)).toEqual([
      '$cursor',
      '$addFields',
      '$unwind',
      '$group',
      '$limit',
      '$sort'
    ]);
    expect(pipelineOf(limited).at(-1)?.metrics.rowsActual).toBe(1200);
    expect(rulesOf(limited)).toEqual(['mg.collscan']);
  }, 60_000);

  it('reads a pipeline with no cursor and no plan', async () => {
    const api = await explain(`${coll(SALES)}.aggregate([{ $collStats: { count: {} } }])`);
    expect(pipelineOf(api).map((stage) => stage.kind)).toEqual(['$collStats']);
    expect(kindsOf(api)).toEqual([]);
    expect(extraOf(api, 'Namespace')).toBeUndefined();
    // The stage's estimate is no elapsed time of the pipeline, so the readout has none.
    expect(modelOf(api).summary.executionMs).toBeUndefined();
    expect(pipelineOf(api)[0]?.metrics.totalMs).toBeGreaterThanOrEqual(0);
    expect(modelOf(api).summary.rowsReturned).toBe(1);
    expect(api.planView.findings.peek()).toEqual([]);
    expect(shownOffers(api)).toEqual([]);
  });
});

describe('an index scan', () => {
  beforeAll(async () => {
    // Two indexes, so the planner has two candidates for the sorted query the profile runs.
    const candidates: Record<string, 1 | -1>[] = [{ region: 1 }, { region: 1, amount: -1 }];
    for (const keys of candidates) {
      await harness.trpc.connectionTree.createIndex.mutate({
        connectionId: target.connectionId,
        dbName: fixture.dbName,
        collectionName: SALES,
        keys
      });
    }
  }, 60_000);

  it('is the good sign when the index earns its keys, and two notes when it does not', async () => {
    const first = await explain(`${coll(SALES)}.find({ region: 'zz' })`);
    expect(kindsOf(first)).toEqual(['IXSCAN', 'FETCH']);
    expect(planLeafFirst(first)[0]?.index).toBe('region_1');
    expect(rulesOf(first)).toEqual(['mg.index-used']);
    expect(first.planView.findings.peek()[0]?.title).toBe('The plan reads the index region_1');
    expect(allOffers(first)).toEqual([]);

    // A second predicate the index cannot serve: 149 keys and documents read to return 5.
    const second = await explain(`${coll(SALES)}.find({ region: 'eu', flag: true })`);
    expect(modelOf(second).summary).toMatchObject({ keysRead: 149, rowsReturned: 5 });
    expect(rulesOf(second)).toEqual(['mg.key-ratio', 'mg.low-efficiency']);
  });

  it('offers an index for the sort alone when the scan is already an index scan', async () => {
    const sorted = await explain(`${coll(SALES)}.find({ region: 'eu' }).sort({ createdAt: 1 })`);
    expect(kindsOf(sorted)).toEqual(['IXSCAN', 'FETCH', 'SORT']);
    expect(rulesOf(sorted)).toContain('mg.in-memory-sort');
    expect(rulesOf(sorted)).not.toContain('mg.collscan');
    // The offer EXTENDS the index in use: the equality lives in the scan's bounds.
    expect(allOffers(sorted)[0]?.keys).toEqual({ region: 1, createdAt: 1 });
    expect(offeredBy(sorted)).toEqual(['mg.in-memory-sort']);
  });

  it('reads an index the plan gives no name', async () => {
    const idhack = await explain(`${coll(SALES)}.find({ _id: 's5' })`);
    expect(kindsOf(idhack)).toEqual(['IDHACK']);
    expect(planLeafFirst(idhack)[0]?.index).toBeUndefined();
    expect(idhack.planView.findings.peek().map((f) => [f.type, f.title])).toEqual([
      ['success', 'The plan finds the document by its _id']
    ]);
    expect(allOffers(idhack)).toEqual([]);
  });

  it('finds nothing wrong with a query that examined nothing', async () => {
    const none = await explain(`${coll(SALES)}.find({ _id: { $in: [] } })`);
    expect(modelOf(none).summary).toMatchObject({ rowsRead: 0, rowsReturned: 0 });
    expect(none.planView.findings.peek().filter((f) => f.type === 'warning')).toEqual([]);
  });
});

describe('the plan tree', () => {
  beforeAll(async () => {
    // A third index, here because the profile cases count the planner's CANDIDATES.
    await harness.trpc.connectionTree.createIndex.mutate({
      connectionId: target.connectionId,
      dbName: fixture.dbName,
      collectionName: SALES,
      keys: { amount: -1 }
    });
  }, 60_000);

  it('nests a branching plan: two index scans under the OR', async () => {
    const ored = await explain(
      `${coll(SALES)}.find({ $or: [{ region: 'zz' }, { amount: { $gt: 295 } }] })`
    );
    const nodes = planLeafFirst(ored);
    expect(nodes.map((node) => node.kind)).toEqual(['IXSCAN', 'IXSCAN', 'OR', 'FETCH', 'SUBPLAN']);
    const or = nodes.find((node) => node.kind === 'OR');
    expect(or?.children.map((child) => child.kind)).toEqual(['IXSCAN', 'IXSCAN']);
  });
});

describe('the profile — "Compare candidates" against the real planner', () => {
  const SORTED = `${coll(SALES)}.find({ region: 'eu' }).sort({ amount: -1 })`;

  it('swaps in the allPlansExecution result and does not ask twice', async () => {
    const api = await explain(SORTED);
    // Two candidate plans; `executionStats` carries no trial of the rejected one.
    expect(api.planView.rejected.peek()).toHaveLength(1);
    expect(api.planView.rejected.peek()[0]?.trial).toBeUndefined();
    expect(api.canProfileCandidates.peek()).toBe(true);

    const running = api.onProfileCandidates();
    expect(api.isProfiling.peek()).toBe(true);
    expect(api.canProfileCandidates.peek()).toBe(false);
    await running;

    expect(api.isProfiling.peek()).toBe(false);
    expect(api.hasProfiledCandidates.peek()).toBe(true);
    expect(modelOf(api).summary.options).toEqual(['allPlansExecution']);
    const [rejected] = api.planView.rejected.peek();
    expect(rejected?.trial?.rowsReturned).toBeTypeOf('number');
    expect(rejected?.trial?.keysRead).toBeTypeOf('number');

    // The cache-hit guard: a second click returns before the wire.
    const asked = harness.faults.observed.filter((op) => op.path === 'tab.executePreview').length;
    await api.onProfileCandidates();
    expect(harness.faults.observed.filter((op) => op.path === 'tab.executePreview').length).toBe(
      asked
    );
    expect(api.hasProfiledCandidates.peek()).toBe(true);
  });

  it('drops the profile when a fresh explain arrives, with no reset effect', async () => {
    const api = await explain(SORTED);
    await api.onProfileCandidates();
    expect(api.hasProfiledCandidates.peek()).toBe(true);
    // A re-explain IN PLACE: a Run in between would dispose the member.
    await reExplain();
    expect(api.hasProfiledCandidates.peek()).toBe(false);
    expect(api.planView.rejected.peek()[0]?.trial).toBeUndefined();
    expect(api.canProfileCandidates.peek()).toBe(true);
  });

  it('reports the three ways a profile does not produce a result', async () => {
    const api = await explain(SORTED);

    // 1. The guard, before the wire: no code, no request. `code` is a pushed input, so this is
    // the user clearing the editor while the explain is on screen.
    api.setCode('');
    expect(api.canProfileCandidates.peek()).toBe(false);
    const asked = harness.faults.observed.filter((op) => op.path === 'tab.executePreview').length;
    await api.onProfileCandidates();
    expect(harness.faults.observed.filter((op) => op.path === 'tab.executePreview').length).toBe(
      asked
    );

    // 2. E — a real error result, no injection: the sidecar's evaluator cannot parse this, so
    // the procedure RESOLVES with `{success: false, error}`.
    harness.fakes.toasts.length = 0;
    api.setCode(`${coll(SALES)}.find({`);
    await api.onProfileCandidates();
    // The short label is the message, and the sidecar's parse error goes under it as `detail`.
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'Profile failed',
      detail: expect.any(String)
    });
    expect(api.hasProfiledCandidates.peek()).toBe(false);
    expect(api.isProfiling.peek()).toBe(false);

    // 3. F — the procedure REJECTING, which is a different event from an error result and has
    // no cheap real trigger (the sidecar answers `{success: false}` for anything the query
    // itself got wrong). One injected fault; every other call in this file still went over
    // real HTTP.
    pushBridgeInputs(api);
    harness.fakes.toasts.length = 0;
    harness.faults.failNext('tab.executePreview', new Error('sidecar went away'));
    await api.onProfileCandidates();
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'Profile failed',
      detail: 'sidecar went away'
    });
    expect(api.isProfiling.peek()).toBe(false);
    harness.faults.clear();
  });

  it('says nothing at all when the profile fails without saying why', async () => {
    const api = await explain(SORTED);

    // The fourth way, and the reason it needs the OTHER seam: every failure the sidecar really
    // produces carries an `error` string (case 2 above is one), so the arm that handles a
    // `{success: false}` with no message has no real condition anywhere — that response shape
    // exists only as a possibility in the procedure's type. One substituted answer, on one
    // call; the explain it is arranged against is the sidecar's own.
    harness.fakes.toasts.length = 0;
    harness.faults.answerNext('tab.executePreview', { success: false });
    await api.onProfileCandidates();

    expect(harness.fakes.toasts).toEqual([]);
    expect(api.hasProfiledCandidates.peek()).toBe(false);
    expect(api.isProfiling.peek()).toBe(false);
    // Nothing was stored, so the cache-hit guard is not armed and the button is live again.
    expect(api.canProfileCandidates.peek()).toBe(true);
    harness.faults.clear();
  });
});

describe('the ESR key builder, over what the index BOUNDS report', () => {
  it('places a sort field the absorbed equality already claimed, and skips a multi-interval bound', async () => {
    const overlap = await explain(
      `${coll(SALES)}.find({ region: 'eu' }).sort({ region: 1, createdAt: 1 })`
    );
    expect(kindsOf(overlap)).toEqual(['IXSCAN', 'FETCH', 'SORT']);
    // No stage reports a filter: the predicate is entirely in the bounds.
    expect(planLeafFirst(overlap).every((node) => filterOf(node) === undefined)).toBe(true);
    expect(allOffers(overlap)[0]?.keys).toEqual({ region: 1, createdAt: 1 });

    // An `$in` bounds the field with TWO intervals, which is neither category.
    const ranged = await explain(
      `${coll(SALES)}.find({ region: { $in: ['eu', 'us'] } }).sort({ createdAt: 1 })`
    );
    expect(allOffers(ranged)[0]?.keys).toEqual({ createdAt: 1 });
  });

  it('reads nothing from a branching plan, and reads $expr only through its bounds', async () => {
    const branching = await explain(
      `${coll(SALES)}.find({ $or: [{ region: 'zz' }, { amount: { $gt: 295 } }] })` +
        `.sort({ createdAt: 1 })`
    );
    expect(kindsOf(branching).filter((kind) => kind === 'IXSCAN')).toHaveLength(2);
    expect(allOffers(branching)[0]?.keys).toEqual({ createdAt: 1 });

    // `$expr` names no field in the filter; the bounds of `amount_1` give a range, placed
    // after the sort key.
    const expr = await explain(
      `${coll(SALES)}.find({ $expr: { $gt: ['$amount', 295] } }).sort({ createdAt: 1 })`
    );
    const fetched = planLeafFirst(expr).find((node) => node.kind === 'FETCH');
    expect(Object.keys(filterOf(fetched) ?? {})).toEqual(['$expr']);
    expect(kindsOf(expr)).not.toContain('COLLSCAN');
    expect(Object.keys(allOffers(expr)[0]?.keys ?? {})).toEqual(['createdAt', 'amount']);
    expect(offeredBy(expr)).toEqual(['mg.in-memory-sort']);
  });

  it('leads with the equality the bounds absorbed, then the one the plan still filters', async () => {
    const api = await explain(
      `${coll(SALES)}.find({ region: 'eu', flag: true }).sort({ createdAt: 1 })`
    );
    const nodes = planLeafFirst(api);
    expect(nodes.find((node) => node.kind === 'IXSCAN')?.index).toBe('region_1');
    expect(filterOf(nodes.find((node) => node.kind === 'FETCH'))).toEqual({ flag: { $eq: true } });
    expect(Object.keys(allOffers(api)[0]?.keys ?? {})).toEqual(['region', 'flag', 'createdAt']);
  });
});

describe('the offer filter, against a real index list', () => {
  it('keeps an offer a partial index only appears to cover', async () => {
    const api = await explain(`${coll(PARTS)}.find({ region: 'zz' })`);

    // The partial index cannot serve this predicate, so the plan scans and offers the index…
    expect(kindsOf(api)).toEqual(['COLLSCAN']);
    expect(allOffers(api).map((offer) => offer.keys)).toEqual([{ region: 1 }]);

    // …and the offer SURVIVES the coverage filter: the index list is there, read back off the
    // sidecar's synced rows, and a partial index does not serve every document.
    const indexes = await harness.trpc.connectionTree.getIndexes.query({
      connectionId: target.connectionId,
      dbName: fixture.dbName,
      collectionName: PARTS
    });
    expect(indexes.map((i) => i.name)).toContain('region_1');
    expect(indexes.find((i) => i.name === 'region_1')?.partialFilterExpression).toBeDefined();

    const hidden = await waitFor(() => shownOffers(api).length === 0, {
      label: 'the partial index to hide the offer',
      timeoutMs: 1500
    }).then(
      () => true,
      () => false
    );
    expect(hidden).toBe(false);
    expect(shownOffers(api).map((offer) => offer.keys)).toEqual([{ region: 1 }]);
  });
});

/** Run code in the tab as a user runs a copied command, and hand back the result's value and error. */
async function runCode(code: string): Promise<{ value: unknown; error: string | undefined }> {
  const member = queryTabMember(harness, tabId);
  const view = member.resultViewer;
  const before = view.tab.peek().result;
  await typeQueryCode(harness, tabId, code);
  await member.queryToolbar.onExecute();
  await waitFor(
    () => {
      const result = view.tab.peek().result;
      return result !== before && result?.executing === false;
    },
    { label: `run of ${code.slice(0, 48)}` }
  );
  const result = view.tab.peek().result as { value?: unknown; error?: string } | undefined;
  return { value: result?.value, error: result?.error };
}

describe('the commands the plan view lets a user copy run in a query tab', () => {
  it('runs the collMod that unhides an index; the driver has no unhideIndex', async () => {
    const made = await runCode(
      `${coll(PARTS)}.createIndex({ amount: 1 }, { name: "amount'hidden", hidden: true })`
    );
    expect(made.error).toBeUndefined();
    // The command as `explainView.indexes.ts` writes it.
    const unhidden = await runCode(
      `db.runCommand({ collMod: '${PARTS}', index: { name: "amount'hidden", hidden: false } })`
    );
    expect(unhidden.error).toBeUndefined();
    const listed = await runCode(`${coll(PARTS)}.indexes()`);
    const index = (listed.value as Array<Record<string, unknown>>).find(
      (each) => each['name'] === "amount'hidden"
    );
    expect(index).toBeDefined();
    expect(index?.['hidden']).not.toBe(true);
    // The shell's helper is not in a Monghoul tab: the reason the command is collMod.
    const helper = await runCode(`${coll(PARTS)}.unhideIndex("amount'hidden")`);
    expect(helper.error).toMatch(/unhideIndex/);
    await runCode(`${coll(PARTS)}.dropIndex("amount'hidden")`);
  });

  it('runs the createIndex of an offer with a name and a collation, as copied', async () => {
    const made = await runCode(
      `db.collection('${PARTS}').createIndex({"region":1}, {"name":"region_1_en_2_k3f9","collation":{"locale":"en","strength":2}})`
    );
    expect(made.error).toBeUndefined();
    const listed = await runCode(`${coll(PARTS)}.indexes()`);
    const index = (listed.value as Array<Record<string, unknown>>).find(
      (each) => each['name'] === 'region_1_en_2_k3f9'
    );
    expect(index?.['collation']).toMatchObject({ locale: 'en', strength: 2 });
    await runCode(`${coll(PARTS)}.dropIndex('region_1_en_2_k3f9')`);
  });
});
