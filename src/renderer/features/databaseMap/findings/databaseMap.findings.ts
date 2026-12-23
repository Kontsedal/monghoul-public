/**
 * The Findings view of the Database Map tab: the list, its Kind filter and "Show hidden", the
 * earlier scan "Newly seen" compares with, and the one action each finding ends in
 * (`findingActions.ts`).
 */
import { type Ctx, computed, createQuery, type ReadSignal, signal } from '@kontsedal/olas-core';
import { errorMessage } from '@renderer/data/mutations';
import { databaseMapCompareQuery } from '@renderer/data/queries/databaseMap';
import { addQueryTab } from '@renderer/data/writes/tabs';
import type { DatabaseMap, DatabaseMapFinding, FindingKind } from '@shared/databaseMap/databaseMap';
import { FINDING_GROUP, FINDING_KINDS } from '@shared/databaseMap/databaseMapFindings';
import { mapEngine, openSqlDraft } from '../databaseMap.sql';
import { findingAction } from './findingActions';

export function createMapFindings(
  ctx: Ctx,
  args: {
    map: ReadSignal<DatabaseMap | undefined>;
    connectionId: ReadSignal<string>;
    dbName: ReadSignal<string>;
    connectionName: ReadSignal<string>;
    target: () => { connectionId: string; dbName: string };
  }
) {
  const { map, connectionId, dbName, connectionName, target } = args;
  const findingKind = signal<FindingKind | 'all'>('all');
  const showHidden = signal(false);

  /** The earlier scan the "Newly seen" group compares with, when the user picked one. */
  const baselineId = signal<string | null>(null);
  const compareSub = createQuery(ctx, databaseMapCompareQuery, {
    key: (): [string, string, string] => [connectionId.value, dbName.value, baselineId.value ?? ''],
    enabled: () => !!baselineId.value
  });
  const history = computed(
    () => (baselineId.value ? compareSub.data.value?.history : undefined) ?? map.value?.history
  );
  const allFindings = computed(() => {
    const base = map.value?.findings ?? [];
    const chosen = baselineId.value ? compareSub.data.value?.findings : undefined;
    if (!chosen) return base;
    return [...base.filter((f) => FINDING_GROUP[f.kind] !== 'newly-seen'), ...chosen];
  });
  const findingCount = computed(() => allFindings.value.filter((f) => !f.hidden).length);
  const hiddenFindingCount = computed(() => allFindings.value.length - findingCount.value);
  /** The kinds the Kind filter offers: the ones present, in the view's order. */
  const findingKinds = computed(() =>
    FINDING_KINDS.filter((kind) => allFindings.value.some((f) => f.kind === kind && !f.hidden))
  );
  const findings = computed(() =>
    allFindings.value.filter(
      (f) =>
        f.hidden === showHidden.value &&
        (findingKind.value === 'all' || f.kind === findingKind.value)
    )
  );

  function setFindingHidden(findingId: string, hidden: boolean) {
    void ctx.deps.trpc.databaseMap.setFindingHidden
      .mutate({ ...target(), findingId, hidden })
      .catch((error) =>
        ctx.deps.toast.error('The finding was not updated', {
          detail: errorMessage(error, 'Unknown error')
        })
      );
  }

  function runFindingAction(finding: DatabaseMapFinding) {
    const action = findingAction(finding);
    if (!action) return;
    const where = { ...target(), collectionName: finding.collection };
    switch (action.kind) {
      case 'query':
        void addQueryTab(ctx.deps.trpc, {
          ...target(),
          title: action.title,
          code: action.code
        }).catch(() => {});
        return;
      case 'create-index':
        ctx.deps.modals.openRegistry('create-index', {
          ...where,
          connectionName: connectionName.peek(),
          initialKeys: action.keys
        });
        return;
      case 'tree':
        ctx.deps.events.navigateToCollection.emit(where);
        ctx.deps.events.sidebarExpand.emit(where);
        return;
      case 'sql': {
        // A SQL finding's SQL, in a draft of the map's engine that runs nothing.
        const node = map.peek()?.collections.find((c) => c.name === finding.collection);
        void openSqlDraft(
          ctx.deps,
          { ...target(), providerId: mapEngine(map.peek()) },
          node?.group ?? null,
          action.title,
          action.text
        );
        return;
      }
    }
  }

  return {
    findings,
    findingCount,
    hiddenFindingCount,
    findingKinds,
    findingKind,
    setFindingKind: (next: FindingKind | 'all') => findingKind.set(next),
    showHidden,
    setShowHidden: (next: boolean) => showHidden.set(next),
    history,
    setBaseline: (scanId: string | null) => baselineId.set(scanId),
    hideFinding: (id: string) => setFindingHidden(id, true),
    unhideFinding: (id: string) => setFindingHidden(id, false),
    runFindingAction
  };
}
