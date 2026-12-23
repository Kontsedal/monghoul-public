/**
 * The Explain view's controller. `explainView.bridge.ts` pushes the inputs in as signals, with a
 * plan's raw answer and the tab's plan history. Every engine's plan is a plan model
 * (`planDocument.ts`); what only MongoDB has is here.
 *
 * A MongoDB finding can offer an index. `getIndexes` is read for the current collection by this
 * controller, and for each other collection an offer names (a `$lookup`'s) by a `ctx.collection` of
 * one-subscription members keyed on the whole `connectionId|dbName|collection`.
 * `withoutCoveredIndexes` drops an offer an existing index covers; a member that has not answered
 * covers nothing.
 *
 * `allPlansData = computed(() => stored?.source === data ? stored.result : undefined)`: a fresh
 * explain makes the stored profile stale with no reset needed. `executePreview` is a direct
 * `.mutate`, because a mutation's `run()` rejects with `Superseded` on dispose and the catch would
 * toast "Profile failed" for a view switch.
 */
import {
  type CtrlApi,
  computed,
  createQuery,
  defineController,
  signal
} from '@kontsedal/olas-core';
import { catalogDescriptionsQuery } from '@renderer/data/queries/catalog/providerCatalog';
import { indexesQuery } from '@renderer/data/queries/connections/connectionTree';
import { profileMissing, profilesQuery } from '@renderer/data/queries/connections/providerProfiles';
import { blockRunUnderReview } from '@renderer/features/aiActivity/reviewedTabs';
import type { PlanIndexProposal } from '@shared/providers/plan/planFindings';
import type { PlanModel } from '@shared/providers/plan/planModel';
import {
  currentIndexes,
  type ExistingIndex,
  labelViewOffers,
  otherCollectionsOf,
  withoutCoveredIndexes
} from './explainView.indexes';
import type { PlanState } from './explainView.planView';
import { createPlanView } from './explainView.planView';
import type { PlanHistoryView, PlanSource } from './explainView.types';
import { planModelOfDocument } from './planModel/planDocument';
import { planFindingsOf } from './planModel/planStrip';
import type { PlanViewMemory } from './planViewMemory';

/** MongoDB's plan history: it loads in this chunk with the controller. */
export { mongodbPlanHistoryController } from './explainView.history';

/** One other collection whose indexes decide whether its offer shows. */
type IndexTarget = { connectionId: string; dbName: string; collectionName: string };

/** Stable empty list — a fresh `[]` per evaluation would reconcile the collection each time. */
const NO_TARGETS: IndexTarget[] = [];

/**
 * A collection member that owns exactly one `getIndexes` subscription. Props carry the whole
 * triple because it IS the key: the parent re-keys rather than re-applying props.
 */
const targetIndexesController = defineController((ctx, props: IndexTarget) => {
  const sub = createQuery(ctx, indexesQuery, {
    key: (): [string, string, string] => [props.connectionId, props.dbName, props.collectionName]
  });
  return {
    collectionName: props.collectionName,
    indexes: computed<ExistingIndex[] | undefined>(
      () => sub.data.value as ExistingIndex[] | undefined
    )
  };
});

/**
 * The Explain controller's props: the tab's memory of its plan view, which the result's owner
 * keeps while the Explain view is not shown. With none, the view starts fresh.
 */
export type ExplainControllerProps = { memory?: PlanViewMemory<PlanState> } | undefined;

export const explainViewController = defineController((ctx, props: ExplainControllerProps) => {
  const data = signal<Record<string, unknown>>({});
  const connectionId = signal<string | undefined>(undefined);
  const connectionName = signal<string | undefined>(undefined);
  const dbName = signal<string | undefined>(undefined);
  const collectionName = signal<string | undefined>(undefined);
  const tabId = signal<string | undefined>(undefined);
  const code = signal<string | undefined>(undefined);
  /** A plan's raw answer and statement, and the tab's plans. */
  const planSource = signal<PlanSource | undefined>(undefined);
  const planHistory = signal<PlanHistoryView | null>(null);

  /**
   * The pushed connection while its profile exists: empty when it is gone, so
   * the index reads, Compare candidates and Create index send nothing to it.
   */
  const profilesSub = createQuery(ctx, profilesQuery, { key: () => [] });
  const liveConnectionId = computed(() =>
    profileMissing(profilesSub.data.value, connectionId.value) ? undefined : connectionId.value
  );

  const storedProfile = signal<
    { source: Record<string, unknown>; result: Record<string, unknown> } | undefined
  >(undefined);
  const isProfiling = signal(false);
  const allPlansData = computed(() => {
    const stored = storedProfile.value;
    return stored && stored.source === data.value ? stored.result : undefined;
  });
  const effectiveData = computed(() => allPlansData.value ?? data.value);

  /** The plan model of the document: a SQL engine's plan or MongoDB's explain. */
  const planModel = computed<PlanModel | undefined>(() => {
    const source = planSource.value;
    return planModelOfDocument(effectiveData.value, source?.statement ?? source?.names);
  });
  const isMongodb = computed(() => planModel.value?.summary.engine === 'mongodb');
  /** The document's engine and its plan model, together. */
  const analysis = computed(() => ({
    engine: planModel.value?.summary.engine,
    planModel: planModel.value
  }));

  const currentIndexesSub = createQuery(ctx, indexesQuery, {
    key: (): [string, string, string] => [
      liveConnectionId.value!,
      dbName.value!,
      collectionName.value!
    ],
    enabled: () =>
      isMongodb.value && Boolean(liveConnectionId.value && dbName.value && collectionName.value)
  });
  /** The database's collections, for the type of the query's collection: a view or not. */
  const catalogSub = createQuery(ctx, catalogDescriptionsQuery, {
    key: (): [string, string | null] => [liveConnectionId.value ?? '', dbName.value ?? null],
    enabled: () => isMongodb.value && Boolean(liveConnectionId.value && dbName.value)
  });
  const existingIndexes = computed<ExistingIndex[] | undefined>(
    () => currentIndexesSub.data.value as ExistingIndex[] | undefined
  );

  /** The other collections an offer names, which need their own index lists. */
  const otherTargets = computed<IndexTarget[]>(() => {
    const conn = liveConnectionId.value;
    const db = dbName.value;
    const current = collectionName.value;
    const model = planModel.value;
    if (!conn || !db || current === undefined || !model || !isMongodb.value) return NO_TARGETS;
    const targets = otherCollectionsOf(model.findings ?? [], current).map((name) => ({
      connectionId: conn,
      dbName: db,
      collectionName: name
    }));
    return targets.length > 0 ? targets : NO_TARGETS;
  });
  const targetIndexes = ctx.collection({
    source: otherTargets,
    keyOf: (target: IndexTarget) =>
      `${target.connectionId}/${target.dbName}/${target.collectionName}`,
    controller: targetIndexesController,
    propsOf: (target: IndexTarget) => target
  });

  /**
   * The plan's findings in the strip's order, less the index offers a collection already covers.
   * The plan view calls it in its own computed, so a list that arrives updates the strip.
   */
  function findingsOf(model: PlanModel) {
    const ordered = planFindingsOf(model);
    if (model.summary.engine !== 'mongodb') return ordered;
    const current = collectionName.value;
    const own = currentIndexes(existingIndexes.value);
    const others = new Map(
      targetIndexes.items.value.map((member) => [
        member.api.collectionName,
        member.api.indexes.value
      ])
    );
    // The plan's own collection, from its namespace: a view's explain names the collection behind
    // it, and the catalog says whether the query's collection is a view.
    const namespace = model.summary.extras.find((extra) => extra.label === 'Namespace')?.value;
    const planCollection =
      typeof namespace === 'string' ? namespace.split('.').slice(1).join('.') : undefined;
    const isView =
      catalogSub.data.value?.items.some(
        (item) =>
          item.kind === 'collection' &&
          item.locator.collection === current &&
          item.collectionType === 'view'
      ) ?? false;
    return withoutCoveredIndexes(
      labelViewOffers(ordered, planCollection, current, isView),
      (collection) =>
        current === undefined || collection === current ? own : others.get(collection)
    );
  }

  // The plan table's state: selection, closed rows, filter, the findings strip.
  const planView = createPlanView(ctx, {
    model: planModel,
    source: planSource,
    history: planHistory,
    findings: findingsOf,
    ...(props?.memory ? { memory: props.memory, identity: data } : {})
  });

  const canProfileCandidates = computed(() =>
    Boolean(
      isMongodb.value &&
        tabId.value &&
        code.value?.trim() &&
        liveConnectionId.value &&
        dbName.value &&
        !isProfiling.value
    )
  );
  const hasProfiledCandidates = computed(() => allPlansData.value !== undefined);
  const canCreateIndex = computed(() =>
    Boolean(isMongodb.value && liveConnectionId.value && dbName.value && connectionName.value)
  );

  async function onProfileCandidates(): Promise<void> {
    const id = tabId.peek();
    const c = code.peek();
    const conn = liveConnectionId.peek();
    const db = dbName.peek();
    if (!id || !c || !conn || !db) return;
    // Profiling runs the code, so a tab under an assistant's review profiles nothing.
    if (blockRunUnderReview(ctx.deps, id)) return;
    if (allPlansData.peek() !== undefined) return;
    // The source the profile is of; stored so the result goes stale with a fresh explain.
    const source = data.peek();
    isProfiling.set(true);
    try {
      const result = await ctx.deps.trpc.tab.executePreview.mutate({
        connectionId: conn,
        dbName: db,
        code: c,
        explain: true,
        explainVerbosity: 'allPlansExecution',
        // So closing the tab cancels a profile that is still running.
        tabId: id
      });
      if (result.success) {
        storedProfile.set({ source, result: result.result as Record<string, unknown> });
      } else if (result.error) {
        ctx.deps.toast.error('Profile failed', { detail: result.error });
      }
    } catch (error) {
      ctx.deps.toast.error('Profile failed', { detail: (error as Error).message });
    } finally {
      isProfiling.set(false);
    }
  }

  /** Open the Create index window with the keys a finding offers. */
  function onCreateIndex(proposal: PlanIndexProposal): void {
    const conn = liveConnectionId.peek();
    const db = dbName.peek();
    const connName = connectionName.peek();
    if (!conn || !db || !connName) return;
    ctx.deps.modals.openRegistry('create-index', {
      connectionId: conn,
      connectionName: connName,
      dbName: db,
      collectionName: proposal.collection,
      initialKeys: proposal.keys,
      ...(proposal.collation ? { initialCollation: proposal.collation } : {}),
      ...(proposal.name ? { initialName: proposal.name } : {})
    });
  }

  return {
    // Pushed-input setters (bridge writes these).
    setData: (v: Record<string, unknown>) => data.set(v),
    setConnectionId: (v: string | undefined) => connectionId.set(v),
    setConnectionName: (v: string | undefined) => connectionName.set(v),
    setDbName: (v: string | undefined) => dbName.set(v),
    setCollectionName: (v: string | undefined) => collectionName.set(v),
    setTabId: (v: string | undefined) => tabId.set(v),
    setCode: (v: string | undefined) => code.set(v),
    setPlanSource: (v: PlanSource | undefined) => planSource.set(v),
    setPlanHistory: (v: PlanHistoryView | null) => planHistory.set(v),

    // State / computeds the view reads (via the bridge's `use()`).
    collectionName,
    planModel,
    analysis,
    canProfileCandidates,
    hasProfiledCandidates,
    isProfiling,
    canCreateIndex,
    planView,

    // Commands.
    onProfileCandidates,
    onCreateIndex
  };
});

export type ExplainViewApi = CtrlApi<typeof explainViewController>;
