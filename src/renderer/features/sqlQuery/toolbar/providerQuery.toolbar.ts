/**
 * The draft's toolbar model: what `queryToolbarController` gives a query tab, from the draft's
 * state, so `QueryToolbarView` narrows, disables and labels both engines by one set of rules. Read
 * preference and the aggregation builder are off; the date helper speaks the draft's engine; the
 * schema selector counts in the narrowing budget as read preference does. Favorites (save, update,
 * remove, the hotkey) are MongoDB's, each after the save lane wrote the draft. A Redis console uses
 * the same model with its text as request, and turns off favorites, Explain and the date helper.
 */
import { type Ctx, computed, type ReadSignal, signal } from '@kontsedal/olas-core';
import {
  addFavoriteFromTab,
  removeFavorite,
  syncFavoriteFromTab
} from '@renderer/data/writes/favorites';
import { UNDER_REVIEW_TARGET_HINT } from '@renderer/features/aiActivity/reviewedTabs';
import { dateHelperController } from '@renderer/features/mongodbQuery/queryToolbar/dateHelper.controller';
import { dialectOf } from '@renderer/features/mongodbQuery/queryToolbar/dateHelper.dialects';
import {
  explainOffWords,
  runOffWords
} from '@renderer/features/mongodbQuery/queryToolbar/queryToolbar.runTarget';
import {
  fitToolbar,
  type ToolbarTier
} from '@renderer/features/mongodbQuery/queryToolbar/queryToolbar.widths';
import { attachWhen } from '@renderer/platform/attachWhen';
import {
  EXPLAIN_RUNS_TITLE,
  EXPLAIN_TITLE
} from '@renderer/workspace/providers/sql/sqlClientAdapters';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import { SEVERAL_SELECTIONS_TEXT } from '@shared/query/querySelection';
import { createProviderExplain } from '../plan/providerQuery.explain';

/** An option of a toolbar dropdown; the shape of the `Dropdown` component's (logic imports no view). */
export interface DropdownOption {
  value: string;
  label: string;
  color?: string;
}

/** The schema dropdown's value for `Default search path`: no schema name can hold a NUL. */
export const SEARCH_PATH = '\u0000';

/** The tiers in order, so "at or past this step" is one comparison. */
const ORDER: ToolbarTier[] = [
  'full',
  'noLabels',
  'noDropdownIcons',
  'noDateHelper',
  'noDividers',
  'noSelectors'
];

export interface ProviderToolbarInputs {
  /**
   * A run is on (waiting for a slot or with its connection), or its Stop is on the wire. A Redis
   * console is `reviewing` while a write's review is open: Stop shows and ends it.
   */
  phase: ReadSignal<'idle' | 'reviewing' | 'waiting' | 'running' | 'committing' | 'stopping'>;
  hasSelection: ReadSignal<boolean>;
  /** Several ranges hold text: Run is off and says why. */
  several?: ReadSignal<boolean>;
  /** Run's words: `Run`, `Run statement` or `Run selection`; `Run` when absent. */
  runLabel?: ReadSignal<string>;
  /** What Run's title calls the unit at the cursor; `statement` when absent. Redis: `command`. */
  cursorUnit?: string;
  /** The text the toolbar reads, and a SQL draft's schema. */
  request: ReadSignal<(Pick<SqlRequest, 'text'> & { schema?: SqlRequest['schema'] }) | null>;
  connections: ReadSignal<DropdownOption[]>;
  databases: ReadSignal<readonly string[]>;
  /** A database's words in the select; its name when absent. A Redis console says `db0`. */
  databaseLabel?: (name: string) => string;
  schemas: ReadSignal<readonly string[]>;
  /** The engine has a schema level, so the toolbar shows the schema picker; true if absent. */
  hasSchemas?: ReadSignal<boolean>;
  /** The draft cannot run: its connection is gone and no move is on. */
  unavailable?: ReadSignal<boolean>;
  /**
   * An assistant's query waits for the user's review: Run is off and says to use
   * Approve & Run, and the target stays where the review put it, as on a query tab.
   */
  underReview?: ReadSignal<boolean>;
  /** The draft's engine: the date helper writes its words. */
  providerId?: ReadSignal<string | undefined>;
  /** The draft's connection: its Explain choice. Absent: Explain has no menu (Redis). */
  connectionId?: ReadSignal<string | undefined>;
  /** The draft's engine runs scripts, so Run has its menu with Run all. */
  scripts?: ReadSignal<boolean>;
  /** The favorite controls show; true when absent. A Redis console has none. */
  favorites?: ReadSignal<boolean>;
  /** Explain shows; true when absent. Redis has no Explain. */
  explain?: ReadSignal<boolean>;
  /** The date helper shows; true when absent. Redis has no date dialect. */
  dateHelper?: ReadSignal<boolean>;
  /**
   * Writes the tab's text before a favorite takes it; the window's save lane when absent. A Redis
   * console has its own lane.
   */
  flush?: (tabId: string) => Promise<void>;
  /** The draft, for its favorite. */
  tabId: string;
  favoriteId: ReadSignal<string | undefined>;
  title: ReadSignal<string>;
}

export function createProviderToolbar(ctx: Ctx, inputs: ProviderToolbarInputs) {
  const toolbarWidth = signal(0);
  const none = computed<string | undefined>(() => undefined);
  // The Explain menu and the connection's choice; a Redis console has neither.
  const explain = createProviderExplain(ctx, {
    tabId: inputs.tabId,
    connectionId: inputs.connectionId ?? none,
    providerId: inputs.providerId ?? none
  });
  // Read inside the computed, so a debloater toggle reaches the row (as on a query tab).
  const toolbarVisible = computed(() => ({
    explain: ctx.deps.features.isVisible('editor.explain') && inputs.explain?.value !== false,
    selectors: ctx.deps.features.isVisible('editor.selectors'),
    dateHelper:
      ctx.deps.features.isVisible('editor.dateHelper') && inputs.dateHelper?.value !== false,
    builder: false,
    favorites: ctx.deps.features.isVisible('editor.favorites') && inputs.favorites?.value !== false
  }));
  const parts = computed(() => ({
    ...toolbarVisible.value,
    replicaSelector: false,
    savedFavorite: inputs.favoriteId.value !== undefined,
    schemaSelector: true,
    runWords: (inputs.runLabel?.value ?? 'Run') !== 'Run',
    runMenu: inputs.scripts?.value === true,
    explainMenu: explain.explainMenu.value !== null
  }));
  /** Kept for the dead band only; nothing renders it. */
  let lastTier: ToolbarTier = 'full';
  const tier = computed(() => {
    lastTier = fitToolbar(toolbarWidth.value, parts.value, lastTier);
    return lastTier;
  });
  const past = (step: ToolbarTier) =>
    computed(() => ORDER.indexOf(tier.value) >= ORDER.indexOf(step));
  const hideDividers = past('noDividers');
  const hideSelectors = past('noSelectors');
  const hideDateHelper = past('noDateHelper');
  /** MongoDB's helper, a 0-or-1 member as on a query tab: a narrow toolbar disposes it. */
  // The props are read once, so the helper waits for the tab record's engine: before the record
  // loads, a ClickHouse draft wrote PostgreSQL's words. A draft's engine never changes.
  const engineKnown = () => !inputs.providerId || inputs.providerId.value !== undefined;
  const dateHelper = attachWhen(ctx, dateHelperController, {
    when: () => toolbarVisible.value.dateHelper && !hideDateHelper.value && engineKnown(),
    props: () => ({ dialect: dialectOf(inputs.providerId?.peek() ?? 'postgresql') })
  });

  const isExecuting = computed(() => inputs.phase.value !== 'idle');
  // An empty text does not run, as on a query tab; the server refuses one too. The flag and
  // the title of each button come from one answer, so a greyed button cannot go without its
  // reason. A draft always names its connection and database, so those two never turn Run off.
  const offState = () => ({
    underReview: inputs.underReview?.value === true,
    hasCode: Boolean(inputs.request.value?.text.trim()),
    editorMode: 'code' as const,
    hasConnection: true,
    hasDatabase: true,
    connectionUnavailable: inputs.unavailable?.value === true
  });
  const runOff = computed(() =>
    runOffWords({
      ...offState(),
      executing: false,
      selectionWords: inputs.several?.value === true ? SEVERAL_SELECTIONS_TEXT : undefined
    })
  );
  const explainOff = computed(() =>
    explainOffWords({
      ...offState(),
      explaining: false,
      executing: isExecuting.value,
      several: inputs.several?.value === true
    })
  );
  const isExecuteDisabled = computed(() => runOff.value !== undefined);

  const favorites = createDraftFavorites(ctx, inputs);

  return {
    ...favorites,
    setToolbarWidth: (width: number) => toolbarWidth.set(width),
    hideLabels: past('noLabels'),
    hideDropdownIcons: past('noDropdownIcons'),
    hideSelectors,
    hideDateHelper,
    dateHelper,
    toolbarVisible,
    showExecuteDivider: computed(
      () => !hideDividers.value && toolbarVisible.value.selectors && !hideSelectors.value
    ),
    isExecuting,
    // A write whose COMMIT went out cannot be stopped: Stop is off and says Committing.
    isStopPending: computed(
      () => inputs.phase.value === 'stopping' || inputs.phase.value === 'committing'
    ),
    stopLabel: computed(() => (inputs.phase.value === 'committing' ? 'Committing' : 'Stop')),
    isExecuteDisabled,
    isExplainDisabled: computed(() => explainOff.value !== undefined),
    /** Run has its menu: Run all and the commit mode. */
    hasRunMenu: computed(() => inputs.scripts?.value === true),
    /** Explain's menu: the mode and the options; null where Explain has none. */
    explainMenu: explain.explainMenu,
    openExplainMenu: explain.openExplainMenu,
    chooseExplain: explain.chooseExplain,
    /** Explain runs through Run's guard, so under review it says so too. */
    explainTitle: computed(
      () => explainOff.value ?? (explain.explainAnalyzes.value ? EXPLAIN_RUNS_TITLE : EXPLAIN_TITLE)
    ),
    /** Run's title names what runs; its words name it when there is a choice. */
    runTitle: computed(
      () =>
        runOff.value ??
        (inputs.hasSelection.value
          ? 'Run the selection'
          : `Run the ${inputs.cursorUnit ?? 'statement'} at the cursor`)
    ),
    /** Why the connection, database and schema selectors are off. */
    targetLockReason: computed(() =>
      inputs.underReview?.value === true ? UNDER_REVIEW_TARGET_HINT : undefined
    ),
    runLabel: computed(() => inputs.runLabel?.value ?? 'Run'),
    connectionOptions: inputs.connections,
    databaseOptions: computed<DropdownOption[]>(() =>
      inputs.databases.value.map((name) => ({
        value: name,
        label: inputs.databaseLabel?.(name) ?? name
      }))
    ),
    schemaOptions: computed<DropdownOption[]>(() => [
      { value: SEARCH_PATH, label: 'Default search path' },
      ...inputs.schemas.value.map((name) => ({ value: name, label: name }))
    ]),
    schemaValue: computed(() => inputs.request.value?.schema ?? SEARCH_PATH),
    hasSchemas: computed(() => inputs.hasSchemas?.value ?? true)
  };
}

export type ProviderToolbar = ReturnType<typeof createProviderToolbar>;

/**
 * The draft's favorite controls, as a query tab's toolbar has them: the save lane
 * writes the draft first, so the favorite takes the text on screen; a failed write saves nothing.
 */
function createDraftFavorites(ctx: Ctx, inputs: ProviderToolbarInputs) {
  const { tabId } = inputs;
  const isSavingFavorite = signal(false);
  const isSyncingFavorite = signal(false);
  const isRemovingFavorite = signal(false);

  async function draftSaved(failure: string): Promise<boolean> {
    try {
      await (inputs.flush ?? ((id: string) => ctx.deps.commands.saveLanes().flush(id)))(tabId);
      return true;
    } catch (error) {
      ctx.deps.toast.error(failure, {
        detail: error instanceof Error ? error.message : String(error)
      });
      return false;
    }
  }

  async function onSaveFavorite(): Promise<void> {
    if (!inputs.request.peek()?.text.trim()) {
      ctx.deps.toast.error('Cannot save empty query as favorite');
      return;
    }
    if (isSavingFavorite.peek()) return;
    isSavingFavorite.set(true);
    try {
      if (!(await draftSaved('The favorite was not saved'))) return;
      await addFavoriteFromTab(ctx.deps.trpc, { tabId, name: inputs.title.peek() || 'Untitled' });
    } finally {
      isSavingFavorite.set(false);
    }
    ctx.deps.toast.success('Saved to favorites');
  }

  async function onUpdateFavorite(): Promise<void> {
    const favoriteId = inputs.favoriteId.peek();
    if (!favoriteId || isSyncingFavorite.peek()) return;
    isSyncingFavorite.set(true);
    try {
      if (!(await draftSaved('The favorite was not updated'))) return;
      await syncFavoriteFromTab(ctx.deps.trpc, { favoriteId, tabId });
    } finally {
      isSyncingFavorite.set(false);
    }
    ctx.deps.toast.success('Favorite updated');
  }

  async function onRemoveFavorite(): Promise<void> {
    const favoriteId = inputs.favoriteId.peek();
    if (!favoriteId || isRemovingFavorite.peek()) return;
    isRemovingFavorite.set(true);
    try {
      await removeFavorite(ctx.deps.trpc, { id: favoriteId });
    } finally {
      isRemovingFavorite.set(false);
    }
    ctx.deps.toast.success('Favorite removed');
  }

  // `favorite.save` from its key or Ctrl+K, as on a query tab.
  ctx.on(ctx.deps.events.saveFavoriteHotkey, ({ tabId: evTabId }) => {
    if (evTabId !== tabId || inputs.unavailable?.peek() === true) return;
    if (inputs.favorites?.peek() === false) return;
    if (inputs.favoriteId.peek()) void onUpdateFavorite();
    else void onSaveFavorite();
  });

  return {
    favoriteId: inputs.favoriteId,
    hasCode: computed(() => Boolean(inputs.request.value?.text.trim())),
    isSavingFavorite,
    isSyncingFavorite,
    isRemovingFavorite,
    onSaveFavorite,
    onUpdateFavorite,
    onRemoveFavorite
  };
}
