import type { Ctx, ReadSignal } from '@kontsedal/olas-core';
import { computed, createQuery, signal } from '@kontsedal/olas-core';
import { getShellQuery } from '@renderer/data/queries/workspace';
import { attachWhen } from '@renderer/platform/attachWhen';
import { lazyModule, loadWhen } from '@renderer/platform/lazyModule';
import type { DocumentSelectionState } from '@renderer/results/documentSelection';
import { ViewType } from '@renderer/results/values/resultTypes';
import { currentTabId } from '@renderer/workspace/currentTab';
import type { QueryTab, TreeConfig } from '@shared/types';
import { exportResultDropdownController } from './components/exportResultDropdown/exportResultDropdown.controller';
import { chartViewParts } from './views/chartView/chartView.load';
import type { PlanState } from './views/explainView/explainView.planView';
import { createPlanViewMemory } from './views/explainView/planViewMemory';
import { tableViewController } from './views/tableView/tableView.controller';
import { treeViewController } from './views/treeView/treeView.controller';

/**
 * The children the result panel owns: one view member for whatever `currentView` is, and the
 * header's export dropdown.
 *
 * Both are lifetime decisions rather than rendering ones, which is why they are here and not in
 * the view — `keyOf` being the view type is what makes switching away and back mint a fresh
 * controller, and `when` on the dropdown has to match the JSX gate exactly or an `isExporting`
 * run outlives the button that started it.
 */
/** The four views that have a controller of their own. `RAW` and `VISUAL` do not. */
export type ControlledView =
  | typeof ViewType.TREE
  | typeof ViewType.TABLE
  | typeof ViewType.ADVANCED_EXPLAIN
  | typeof ViewType.CHART;

const NO_VIEW_MEMBERS: readonly ControlledView[] = [];
const TREE_MEMBER: readonly ControlledView[] = [ViewType.TREE];
const TABLE_MEMBER: readonly ControlledView[] = [ViewType.TABLE];
const EXPLAIN_MEMBER: readonly ControlledView[] = [ViewType.ADVANCED_EXPLAIN];
const CHART_MEMBER: readonly ControlledView[] = [ViewType.CHART];

/**
 * The Explain view's controller, with the plan models it reads and MongoDB's plan history. It
 * loads with the first Explain view shown, not at boot (`boot-critical-path.md`, "The plan and the
 * chart load on first use"). The view's own chunk imports it too, so it is there by the time the
 * view draws.
 */
const explainViewModule = lazyModule(() => import('./views/explainView/explainView.controller'));

/** The words of a failed load of a view's chunk: the Explain view's or the chart's. */
export const VIEW_LOAD_FAILED = 'The view did not load';

export interface ResultViewerViewsCollaborators {
  currentView: ReadSignal<ViewType | null>;
  supportedViews: ReadSignal<ViewType[]>;
  resultValue: ReadSignal<unknown>;
  /** The result with the staged edits over it: the table's and the tree's first data. */
  shownValue?: ReadSignal<unknown>;
  resultError: ReadSignal<string | undefined>;
  currentPage: ReadSignal<number>;
  pageSize: ReadSignal<number>;
  initialTreeConfig: ReadSignal<TreeConfig | undefined>;
  tab: ReadSignal<QueryTab>;
  showResultHeader: ReadSignal<boolean>;
  /** The viewer's one selection, handed to the table and the tree. */
  selection: DocumentSelectionState;
}

export function createResultViewerViews(ctx: Ctx, deps: ResultViewerViewsCollaborators) {
  const {
    currentView,
    supportedViews,
    resultValue,
    shownValue = resultValue,
    resultError,
    currentPage,
    pageSize,
    initialTreeConfig,
    tab,
    showResultHeader,
    selection
  } = deps;

  /**
   * The responsive gauge, pushed by the bridge (it is DOM-sourced). The controller holds it
   * only because the `TableView` member reads `isSmall` as a construction-time seed; the
   * live value reaches the member through the bridge's own push.
   */
  const isSmall = signal(false);

  /** The view's member waits for its controller's chunk; the view draws nothing until then. */
  const loadFailed = (error: unknown) =>
    ctx.deps.toast.error(VIEW_LOAD_FAILED, {
      detail: error instanceof Error ? error.message : String(error)
    });
  const explainModule = loadWhen(ctx, explainViewModule, {
    when: () => currentView.value === ViewType.ADVANCED_EXPLAIN,
    onError: loadFailed
  });
  const chartParts = loadWhen(ctx, chartViewParts, {
    when: () => currentView.value === ViewType.CHART,
    onError: loadFailed
  });

  /**
   * The view controllers (`TreeView`, `TableView`, `AdvancedExplainView`, `ChartView`) as a
   * collection keyed by view type, mirroring `ResultViewer.view`'s switch: one member for
   * `currentView`, disposed on a switch, so switching away and back resets sort, widths, expanded
   * paths and the chart draft. The exception is a failed run (the CHART arm below), which must not
   * unmount the chosen view. `RAW`, `VISUAL` and the default have no controller. `props` carries
   * seed values only; live values come through the bridge.
   */
  const viewMembers = computed<readonly ControlledView[]>(() => {
    const v = currentView.value;
    switch (v) {
      case ViewType.TREE:
        return TREE_MEMBER;
      case ViewType.TABLE:
        return TABLE_MEMBER;
      case ViewType.ADVANCED_EXPLAIN:
        return explainModule.value ? EXPLAIN_MEMBER : NO_VIEW_MEMBERS;
      case ViewType.CHART:
        // The view's own `currentView === CHART && chartSupported` guard — with one exception.
        // A FAILED run carries no value, so `resultType` reads as the no-value default and
        // `supportedViews` collapses to `[VISUAL]`, which said the chart was unsupported and
        // disposed the member — taking the draft in the wizard with it, for a result the panel
        // renders no view for at all (the panel shows the error instead of `viewContent`).
        // So an error HOLDS the member, and the two view-selection effects in
        // `resultViewer.controller.ts` hold `currentView` to match.
        // The member also waits for the chart's chunk (`chartView.load.ts`).
        if (!chartParts.value) return NO_VIEW_MEMBERS;
        return resultError.value || supportedViews.value.includes(ViewType.CHART)
          ? CHART_MEMBER
          : NO_VIEW_MEMBERS;
      default:
        return NO_VIEW_MEMBERS;
    }
  });

  /**
   * The header's export dropdown. A 0-or-1 child rather than a member of `views`: it is not
   * a view, it lives in the header, and its predicate is the header's.
   *
   * `when` must match the JSX gate exactly — `showResultHeader` AND the `resultHeader.export`
   * debloater AND a truthy result; a small panel keeps it as an icon. Miss a conjunct and the
   * controller outlives or predates the button that owns it, which would leave an `isExporting`
   * run in flight surviving a panel resize.
   */
  const exportDropdown = attachWhen(ctx, exportResultDropdownController, {
    when: () =>
      showResultHeader.value &&
      ctx.deps.features.isVisible('resultHeader.export') &&
      !!tab.value?.result?.value,
    props: () => undefined
  });

  /**
   * The tab's plan history: built with the first Explain view, once its chunk loaded, and
   * kept for the viewer's life, so a Run between two explains keeps the older plans.
   */
  let hadExplain = false;
  const historyMembers = ctx.collection({
    source: computed(() => {
      if (currentView.value === ViewType.ADVANCED_EXPLAIN) hadExplain = true;
      const module = explainModule.value;
      return module && hadExplain ? [module] : [];
    }),
    keyOf: () => 'history',
    factory: (module) => ({ controller: module.mongodbPlanHistoryController, props: { tab } })
  });
  const planHistory = computed(() => historyMembers.items.value[0]?.api ?? null);

  /**
   * The plan view's memory: the Table or Time drawing and the inspection of the
   * shown result, kept while the user looks at JSON, as the viewer keeps the view choice.
   */
  const planMemory = createPlanViewMemory<PlanState>();

  const views = ctx.collection({
    source: viewMembers,
    keyOf: (v: ControlledView) => v,
    factory: (v: ControlledView) => {
      switch (v) {
        case ViewType.TREE:
          return {
            controller: treeViewController,
            props: {
              data: shownValue.peek(),
              currentPage: currentPage.peek(),
              pageSize: pageSize.peek(),
              initialTreeConfig: initialTreeConfig.peek(),
              selection
            }
          };
        case ViewType.TABLE:
          return {
            controller: tableViewController,
            props: {
              data: shownValue.peek(),
              currentPage: currentPage.peek(),
              pageSize: pageSize.peek(),
              isSmall: isSmall.peek(),
              initialPinnedColumns: tab.peek()?.pinnedColumns,
              initialTableConfig: tab.peek()?.tableConfig,
              selection
            }
          };
        case ViewType.ADVANCED_EXPLAIN:
          return {
            controller: explainModule.peek()!.explainViewController,
            props: { memory: planMemory }
          };
        case ViewType.CHART:
          return {
            controller: chartParts.peek()!.chartViewController,
            props: { data: resultValue.peek(), chartConfig: tab.peek()?.result?.chartConfig }
          };
      }
    }
  });
  /**
   * Whether this viewer's tab is the window's current tab. Its table or tree then takes the
   * `result.*` commands the palette runs. `workspace.getShell` is the
   * root's shared read, so this costs no request.
   */
  const shell = createQuery(ctx, getShellQuery, { key: () => [] as [] });
  const isCurrentTab = computed(
    () => currentTabId(shell.data.value, ctx.deps.detachedTabId ?? null) === tab.value?.id
  );
  return { isSmall, views, exportDropdown, isCurrentTab, planHistory };
}
