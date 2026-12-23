/**
 * A SQL draft's surface. Edits save through the window's request lane 250 ms after the last change;
 * another window's record replaces the text only when nothing is unsaved, and a conflict keeps the
 * local text. Runs go through the window's Run action, so they outlive this controller.
 */

import {
  type CtrlApi,
  computed,
  createQuery,
  defineController,
  signal
} from '@kontsedal/olas-core';
import { providerProfilesListQuery } from '@renderer/data/queries/connections/providerProfiles';
import { tabGetQuery } from '@renderer/data/queries/tab';
import { getShellQuery } from '@renderer/data/queries/workspace';
import { exportResultDropdownController } from '@renderer/results/components/exportResultDropdown/exportResultDropdown.controller';
import { currentTabId } from '@renderer/workspace/currentTab';
import type { LaneStatus } from '@renderer/workspace/providers/saveLanes';
import { sqlClientAdapterOf } from '@renderer/workspace/providers/sql/sqlClientAdapters';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import type { FormatSqlFailure } from '@shared/providers/sql/formatSql';
import { createProviderGrid } from './grid/providerQuery.grid';
import { windowOutcome } from './grid/providerQuery.window';
import { createProviderFilter } from './menus/providerQuery.filter';
import { createResultMenus } from './menus/providerResult.menus';
import { createProviderPlan } from './plan/providerQuery.plan';
import { createProviderAnalysis } from './providerQuery.analysis';
import { wireCompletion } from './providerQuery.completion';
import { createDraftConnection } from './providerQuery.connection';
import { createProviderCopy } from './providerQuery.copy';
import { createProviderEditing } from './providerQuery.editing';
import { FORMAT_FAILED_TITLE, formatFailureDetail } from './providerQuery.format';
import { createRunPhase } from './providerQuery.phase';
import { createProviderReferences } from './providerQuery.references';
import { createDraftRequest } from './providerQuery.request';
import { createDraftRetarget } from './providerQuery.retarget';
import { createRunCommands } from './providerQuery.runCommands';
import { createRunInputs } from './providerQuery.runInputs';
import { runLabelOf } from './providerQuery.runTarget';
import { createProviderSession } from './providerQuery.session';
import { createDraftTarget } from './providerQuery.target';
import { createProviderChart, draftChartInputs } from './resultArea/providerQuery.chart';
import { isPreviousResult, sourceOffsetOf } from './resultArea/providerQuery.result';
import { createProviderResultViews } from './resultArea/providerQuery.resultViews';
import { createProviderScript } from './resultArea/providerQuery.script';
import { createProviderToolbar } from './toolbar/providerQuery.toolbar';

export interface ProviderQueryProps {
  tabId: string;
  /** `isActive` as of the first render; see `tabRecordController`. */
  initialActive: boolean;
}

/** What the toolbar says about the draft. */
export type DraftState = 'saved' | 'saving' | 'failed' | 'conflict';

const STATE_OF: Record<LaneStatus, DraftState> = {
  idle: 'saved',
  saving: 'saving',
  failed: 'failed',
  conflict: 'conflict'
};

export { ANALYSIS_DEBOUNCE_MS } from './providerQuery.analysis';
export type { RunPhase } from './providerQuery.phase';
export { RELOAD_NOT_OWN_TEXT } from './providerQuery.runCommands';

/** The error link of the current result: the source place, or the executed text to read. */
export type ErrorLink =
  { kind: 'source'; offset: number } | { kind: 'executed'; text: string; position: number };

export const providerQueryController = defineController((ctx, props: ProviderQueryProps) => {
  const { tabId } = props;
  const lanes = ctx.deps.commands.saveLanes();

  // The once-shown latch, as in `tabRecordController`: never un-set.
  const hasBeenActive = signal(props.initialActive);
  const tabSub = createQuery(ctx, tabGetQuery, {
    key: (): [string] => [tabId],
    enabled: () => hasBeenActive.value
  });
  const record = computed<ProviderQueryTab | undefined>(() => {
    const tab = tabSub.data.value;
    return tab?.type === 'provider-query' ? tab : undefined;
  });

  const summaries = createQuery(ctx, providerProfilesListQuery, { key: () => [] });
  // The palette's result commands act on the grid of the window's current tab.
  const shell = createQuery(ctx, getShellQuery, { key: () => [] as [] });
  const isCurrentTab = computed(
    () => currentTabId(shell.data.value, ctx.deps.detachedTabId ?? null) === tabId
  );
  const { movedTo, connectionId, profile, connections, connectionGone, revisionOf } =
    createDraftConnection(ctx, { tabId, record, summaries: summaries.data });

  const { local, change } = createDraftRequest(ctx, { tabId, record });

  // The target's choices: the cached databases, and the schemas of the database.
  const target = createDraftTarget(ctx, {
    connectionId,
    revision: computed(() => profile.value?.configRevision),
    providerId: computed(() => record.value?.providerId),
    request: local
  });
  const { databases, schemas } = target;

  // The editor's completion source, from this context only.
  wireCompletion(ctx, {
    tabId,
    record,
    request: local,
    revision: computed(() => profile.value?.configRevision),
    schemaListing: target.schemaListing,
    schemas,
    databases
  });

  const runs = ctx.deps.commands.runs();
  const { runningOperation, phase, quietRead, refreshing } = createRunPhase(ctx, {
    tabId,
    record,
    runs
  });
  // A later window's failure keeps the last good window.
  const outcome = windowOutcome(
    ctx,
    computed(() => record.value?.result)
  );
  /** The shown read, for every reader of a successful result. */
  const readResult = computed(() => {
    const o = outcome.value;
    return o.kind === 'success' ? o.result : null;
  });
  /** None for a script's summary, which is not a table. */
  const editResult = computed(() => (readResult.value?.script ? null : readResult.value));
  const requestStatus = lanes.requestStatus(tabId);
  const previous = computed(() => {
    const o = outcome.value;
    const tab = record.value;
    if (!('result' in o) || !tab) return false;
    // A run of another operation is on: the shown result is the one before it.
    const running = runningOperation.value;
    if (running !== undefined && running !== o.result.operationId) return true;
    return isPreviousResult(o.result, tab.requestRevision, requestStatus.value !== 'idle');
  });
  // A script's summary, its steps and its kept grids.
  const script = createProviderScript(ctx, {
    tabId,
    outcome,
    previous,
    runs,
    runningOperation,
    transactions: computed(() => sqlClientAdapterOf(record.value?.providerId)?.sessions === true)
  });
  /** The tab's Manual-commit transaction. */
  const session = createProviderSession(ctx, {
    tabId,
    runs,
    // An assistant's draft has no transaction: no Commit group.
    available: computed(
      () =>
        sqlClientAdapterOf(record.value?.providerId)?.sessions === true &&
        record.value?.origin !== 'mcp'
    )
  });
  /** What the grid, the chart, the plan and the menus show: a script's kept grid, else the read. */
  const shownResult = computed(() => script.shown.value ?? readResult.value);
  /** The SQL the shown result ran when this window sent it, else the saved text. */
  const shownSql = (): { text: string; ran: boolean } => {
    const o = outcome.peek();
    const place = runs.placed.peek().get(tabId);
    if ('result' in o && place && place.operationId === o.result.operationId) {
      return { text: place.executedText, ran: true };
    }
    return { text: record.peek()?.request.text ?? '', ran: false };
  };
  const copy = createProviderCopy(ctx, { local, record, outcome, shownSql });
  /** The error link, when this window sent the run. */
  const errorLink = computed<ErrorLink | null>(() => {
    const o = outcome.value;
    if (o.kind !== 'error' || o.error.position === undefined) return null;
    const placement = runs.placed.value.get(tabId);
    if (!placement || placement.operationId !== o.result.operationId) return null;
    if (previous.value) {
      return { kind: 'executed', text: placement.executedText, position: o.error.position };
    }
    return { kind: 'source', offset: sourceOffsetOf(o.error.position, placement) };
  });

  // The grid over a successful read.
  const grid = createProviderGrid(ctx, {
    tabId,
    record,
    result: shownResult,
    previous,
    runs,
    phase,
    isCurrentTab
  });

  // The views the settings leave on, and the one a read shows.
  const resultViews = createProviderResultViews(ctx, record);
  // The chart over the loaded rows.
  const chart = createProviderChart(ctx, {
    ...draftChartInputs(ctx, tabId, record, resultViews.shownView),
    result: shownResult
  });

  // The plan view of a result that is a plan.
  const plan = createProviderPlan(ctx, {
    result: shownResult,
    tabId,
    placed: runs.placed,
    draft: record
  });

  // The draft, its review and apply, the direct writes and the cell editor.
  const { mutation, edit, review, direct } = createProviderEditing(ctx, {
    tabId,
    connectionId,
    providerId: computed(() => record.value?.providerId),
    database: computed(() => record.value?.request.database),
    schema: computed(() => record.value?.request.schema),
    revision: computed(() => profile.value?.configRevision),
    result: editResult,
    readResult,
    previous,
    runs,
    quietRead,
    grid,
    outcomeShown: () => isCurrentTab.peek() && resultViews.shownView.peek() === 'table'
  });
  // The JSON tree of a cell shows its staged text.
  grid.expansion.useStaged((rowIndex, columnId) => edit.stagedOf(rowIndex, columnId));

  // A failed or stopped reload must not rebase the draft later.
  ctx.effect(() => {
    const kind = outcome.value.kind;
    if (kind === 'error' || kind === 'timeout' || kind === 'interrupted' || kind === 'cancelled') {
      mutation.cancelReload();
    }
  });

  /** MongoDB's export dropdown, which exports a SQL result through the sidecar. */
  const exportDropdown = ctx.child(exportResultDropdownController, undefined);
  const menus = createResultMenus(ctx, {
    result: shownResult,
    grid,
    tabId,
    connectionId,
    // Export Loaded Results and Ctrl+K's Export results open it.
    exportMenu: exportDropdown,
    edit,
    mutation,
    review,
    // Click-to-filter: it changes the result's statement and runs it again.
    filter: createProviderFilter(ctx, {
      tabId,
      result: editResult,
      place: grid.place,
      idle: () => phase.peek() === 'idle',
      runs,
      // A filter writes a query parameter and fills the strip.
      parameters: () => local.peek()?.parameters ?? [],
      // Quiet: a value the strip refuses gets the literal, with no warning.
      setParameter: (name, text, code) => parameters.setValue(name, text, code, { quiet: true })
    })
  });
  // Ctrl+K's Export results of this draft.
  ctx.on(ctx.deps.events.exportResultHotkey, ({ tabId: target }) => {
    if (target === tabId) menus.exportFromCommand();
  });

  // The result's reference links, from the PostgreSQL map's declared keys.
  const references = createProviderReferences(ctx, {
    tabId,
    connectionId,
    providerId: computed(() => record.value?.providerId),
    database: computed(() => record.value?.request.database),
    previous,
    result: shownResult
  });

  const { offsets, runTarget, hasSelection, parameters, underReview } = createRunInputs(ctx, {
    tabId,
    record,
    request: local,
    change,
    place: () => ({
      connectionId: connectionId.value,
      revision: profile.value?.configRevision
    })
  });

  // The MongoDB query toolbar's inputs.
  const toolbar = createProviderToolbar(ctx, {
    runLabel: computed(() => runLabelOf(runTarget.value)),
    phase,
    hasSelection,
    several: computed(() => offsets.value?.several === true),
    request: local,
    connections,
    databases,
    schemas,
    hasSchemas: target.hasSchemas,
    providerId: computed(() => record.value?.providerId),
    connectionId,
    scripts: computed(() => sqlClientAdapterOf(record.value?.providerId)?.scripts === true),
    // No run until a move to a connection that is there saves.
    unavailable: computed(() => connectionGone.value && movedTo.value === undefined),
    underReview,
    tabId,
    favoriteId: computed(() => record.value?.favoriteId),
    title: computed(() => record.value?.title ?? '')
  });

  const retarget = createDraftRetarget(ctx, {
    tabId,
    record,
    request: local,
    change,
    connectionId,
    movedTo,
    revisionOf,
    underReview
  });

  // The editor's markers and statements from the engine's analysis.
  createProviderAnalysis(ctx, {
    tabId,
    local,
    record,
    requestBase: () => lanes.requestBase(tabId)
  });

  return {
    tabId,
    record,
    connectionName: computed(() => profile.value?.name ?? null),
    connectionId,
    connections,
    /** The profile was deleted: readable, but nothing saves. */
    connectionGone,
    /** The text the editor starts from: this window's buffer first, then the record's. */
    initialText(): string {
      return ctx.deps.editorBuffer.getCode(tabId) ?? record.peek()?.request.text ?? '';
    },
    request: local,
    databases,
    schemas,
    state: computed<DraftState>(() => STATE_OF[lanes.requestStatus(tabId).value]),
    conflict: lanes.requestConflict(tabId),
    isLoading: tabSub.isLoading,
    isError: computed(() => tabSub.error.value !== undefined),

    /** A change in the editor. The same text again (a reload pushing it) saves nothing. */
    onTextChange(text: string): void {
      const current = local.peek();
      if (!current || current.text === text) return;
      ctx.deps.editorBuffer.setCode(tabId, text);
      change({ ...current, text });
    },
    /** Format could not change the text: a warning says why. */
    onFormatError(failure: FormatSqlFailure, detail: string): void {
      ctx.deps.toast.warning(FORMAT_FAILED_TITLE, { detail: formatFailureDetail(failure, detail) });
    },
    ...retarget,

    /** Reload saved version: the stored request replaces the local one. */
    reloadSaved(): void {
      const ended = lanes.resolveRequestConflict(tabId);
      if (!ended) return;
      movedTo.set(undefined);
      local.set(ended.stored);
      ctx.deps.editorBuffer.setCode(tabId, ended.stored.text);
      ctx.deps.events.editorCodeSync.emit({ tabId, code: ended.stored.text });
      void tabSub.refetch().catch(() => {});
    },
    /** `Use mine`: the local request, with its move, saves over the stored one. */
    useMine(): void {
      lanes.resolveRequestConflict(tabId, 'mine');
    },
    /** Latch the once-shown gate. */
    setActive(active: boolean): void {
      if (active) hasBeenActive.set(true);
    },

    phase,
    toolbar,
    /** An assistant's query waits for the user's review: nothing runs. */
    underReview,
    outcome,
    grid,
    mutation,
    edit,
    review,
    /** The direct writes of a connection whose Stage edits setting is off. */
    direct,
    menus,
    references,
    chart,
    plan,
    exportDropdown,
    /** The tab is the window's current tab: its grid takes the palette's result commands. */
    isCurrentTab,
    /** The result is of an older request than the one in the editor. */
    previous,
    /** The read after a commit runs under the shown grid. */
    refreshing,
    errorLink,
    hasSelection,
    /** The query parameters' strip. */
    parameters,
    /** Run script, its On error choice and its result's tabs. */
    script,
    session,
    ...resultViews,
    ...createRunCommands(ctx, {
      tabId,
      phase,
      outcome,
      readResult,
      previous,
      script,
      mutation
    }),
    /** Select the error's place in the editor; false when this window shows no editor. */
    goToError(): boolean {
      const link = errorLink.peek();
      if (link?.kind !== 'source') return false;
      return ctx.deps.editorBuffer.revealSqlRange(tabId, link.offset, link.offset);
    },
    ...copy
  };
});

export type ProviderQueryApi = CtrlApi<typeof providerQueryController>;
