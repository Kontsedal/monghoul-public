/**
 * The query tab's toolbar controller, a child of the query member for the tab's life, so per-tab
 * state survives a switch. Run and Stop go through `ctx.deps.commands.runs()`.
 */

import {
  type CtrlApi,
  computed,
  createMutation,
  createQuery,
  defineController,
  type ReadSignal,
  signal
} from '@kontsedal/olas-core';
import { catalogListQuery } from '@renderer/data/queries/catalog/providerCatalog';
import { replicaSetStatusQuery } from '@renderer/data/queries/connections/connectionTree';
import {
  type ProfileRecord,
  profilesQuery
} from '@renderer/data/queries/connections/providerProfiles';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { tabGetQuery } from '@renderer/data/queries/tab';
import {
  blockRunUnderReview,
  readReviewedTabs,
  UNDER_REVIEW_TARGET_HINT
} from '@renderer/features/aiActivity/reviewedTabs';
import { attachWhen } from '@renderer/platform/attachWhen';
import { isVisibleUnderFilter } from '@shared/connectionTypes';
import type { QueryTab } from '@shared/types';
import { dateHelperController } from './dateHelper.controller';
import { createExplainRun } from './queryToolbar.explain';
import { createMongodbExplain } from './queryToolbar.explainMenu';
import { createToolbarFavorites } from './queryToolbar.favorites';
import { explainOffWords, queryRunWords, runOffWords } from './queryToolbar.runTarget';
import { createToolbarSteps } from './queryToolbar.widths';

/** Stable empty list so an unresolved `profilesQuery` never churns the derivations. */
const NO_CONNECTIONS: ProfileRecord[] = [];
const NO_NAMES: readonly string[] = [];

/** One profile's cached databases listing. */
const databaseListMember = defineController((ctx, connectionId: string) => {
  const sub = createQuery(ctx, catalogListQuery, {
    key: (): [string, string | null] => [connectionId, null]
  });
  return {
    connectionId,
    names: computed<readonly string[]>(() => sub.data.value?.items.map((db) => db.name) ?? NO_NAMES)
  };
});

export interface QueryToolbarControllerProps {
  tabId: string;
  /** Handed down; a `ctx.child` reads props once, so it must be a signal. */
  record: ReadSignal<QueryTab | null>;
  /** The editor's text, newer than `record.code` until the next run; `null` when not newer. */
  liveCode: ReadSignal<string | null>;
  /** The tab's profile is gone: Run and Explain are off. */
  connectionUnavailable: ReadSignal<boolean>;
}

export const queryToolbarController = defineController(
  (ctx, props: QueryToolbarControllerProps) => {
    const { tabId } = props;
    const runs = ctx.deps.commands.runs();

    /** Handed down, so a tab never shown does not fetch `tab.get`. */
    const tab = computed<QueryTab | undefined>(() => props.record.value ?? undefined);
    const connectionsSub = createQuery(ctx, profilesQuery, { key: () => [] });
    const connections = computed<ProfileRecord[]>(
      () => connectionsSub.data.value ?? NO_CONNECTIONS
    );
    /**
     * Each profile's cached database names, so a connection change patches before the wire answers.
     */
    const connectionIds = computed<readonly string[]>(() => connections.value.map((c) => c.id));
    const databaseLists = ctx.collection({
      source: connectionIds,
      keyOf: (id: string) => id,
      controller: databaseListMember,
      propsOf: (id: string) => id
    });
    const databasesByConnection = computed<ReadonlyMap<string, readonly string[]>>(
      () => new Map(databaseLists.items.value.map((m) => [m.api.connectionId, m.api.names.value]))
    );
    /** DOM-measured (`useContainerWidth`) — pushed because controller logic branches on it. */
    const toolbarWidth = signal(0);

    // Narrow, deduping reads off the tab record.
    const tabConnectionId = computed(() => tab.value?.connectionId ?? '');
    const tabDbName = computed(() => tab.value?.dbName ?? '');
    const tabCode = computed(() => tab.value?.code ?? '');
    /** The editor buffer when the parent has one, else the record — see `liveCode`. */
    const currentCode = computed(() => props.liveCode.value ?? tabCode.value);
    const favoriteId = computed(() => tab.value?.favoriteId);
    const readPreference = computed(() => tab.value?.readPreference || '');
    const resultExecuting = computed(() => tab.value?.result?.executing === true);
    const favorites = createToolbarFavorites(ctx, { tabId, tab, currentCode });
    const hasCode = computed(() => currentCode.value.trim().length > 0);

    const currentConnection = computed(() =>
      connections.value.find((conn) => conn.id === tabConnectionId.value)
    );

    /** Seeded from the editor buffer. */
    const editorMode = signal<'code' | 'builder'>(ctx.deps.editorBuffer.getMode(tabId));
    /** The verbosity Explain asks for, from its menu. */
    const explainChoice = createMongodbExplain(ctx);
    /** The editor's selection in this window, and what Run takes with it. */
    const selection = signal(ctx.deps.editorBuffer.querySelection(tabId));
    ctx.onDispose(ctx.deps.editorBuffer.onQuerySelection(tabId, (next) => selection.set(next)));
    const runWords = computed(() =>
      queryRunWords(currentCode.value, selection.value, editorMode.value)
    );
    const runLabel = computed(() => runWords.value.label);
    /** An assistant's query waits for review: Run and Explain are off, and the target stays. */
    const underReview = computed(() => readReviewedTabs().value.has(tabId));
    const targetLockReason = computed(() =>
      underReview.value ? UNDER_REVIEW_TARGET_HINT : undefined
    );
    // Every Run of the tab asks first: the button, a key, the palette, the tab strip.
    const blockedByReview = (): boolean => blockRunUnderReview(ctx.deps, tabId);
    ctx.onDispose(runs.guard(tabId, blockedByReview));

    const replicaSub = createQuery(ctx, replicaSetStatusQuery, {
      // Identity-only gate. `createUse` evaluates the key thunk only while `enabled()` is true,
      // so a blank connection id never reaches the fetcher.
      key: (): [string] => [tabConnectionId.value],
      enabled: () => !!tabConnectionId.value && !props.connectionUnavailable.value
    });
    const hasReplicaSet = computed(() => !!replicaSub.data.value);
    const replicaOptions = computed(() => {
      if (!replicaSub.data.value) return [];
      return [
        { value: 'primary', label: 'Primary' },
        { value: 'primaryPreferred', label: 'Primary Preferred' },
        { value: 'secondary', label: 'Secondary' },
        { value: 'secondaryPreferred', label: 'Secondary Preferred' },
        { value: 'nearest', label: 'Nearest' }
      ];
    });

    const { isExplaining, onExplain } = createExplainRun(ctx, {
      tabId,
      tab,
      verbosity: explainChoice.verbosity,
      blockedByReview
    });
    /**
     * Raw and silent on failure. `onMutate` writes the intent with no rollback. `latest-wins`
     * aborts an older overlapping write but keeps the instant patch.
     */
    const updateTargetMutation = createMutation<
      { id: string; connectionId: string; dbName: string },
      unknown
    >(ctx, {
      id: 'tab.updateTarget',
      concurrency: 'latest-wins',
      mutate: (vars, { signal }) => ctx.deps.trpc.tab.updateTarget.mutate(vars, { signal }),
      onMutate: (input) => {
        bindFor(ctx.deps.trpc, tabGetQuery).write(tabId, (prev) =>
          prev?.type === 'query'
            ? { ...prev, connectionId: input.connectionId, dbName: input.dbName }
            : prev
        );
      }
    });
    const setReadPreferenceMutation = createMutation<
      { id: string; readPreference: string | undefined },
      unknown
    >(ctx, {
      id: 'tab.setReadPreference',
      concurrency: 'latest-wins',
      // `readPreference` is a narrow union at the procedure but a plain string on the way in (the
      // dropdown's value).
      mutate: (vars, { signal }) =>
        ctx.deps.trpc.tab.setReadPreference.mutate(
          vars as { id: string; readPreference: QueryTab['readPreference'] },
          { signal }
        ),
      onMutate: (input) => {
        bindFor(ctx.deps.trpc, tabGetQuery).write(tabId, (prev) =>
          // readPreference is a narrow union at the procedure
          prev?.type === 'query'
            ? { ...prev, readPreference: input.readPreference as QueryTab['readPreference'] }
            : prev
        );
      }
    });
    /**
     * Target writes are tracked work that every Run flushes first, so the selectors stay enabled.
     */
    const fireAndForget =
      <V>(mutation: { run: (vars: V) => Promise<unknown> }) =>
      (vars: V): void => {
        ctx.deps.commands.saveLanes().track(
          tabId,
          mutation.run(vars).catch(() => {})
        );
      };
    const updateTarget = fireAndForget(updateTargetMutation);
    const setReadPreference = fireAndForget(setReadPreferenceMutation);

    const connectionOptions = computed(() =>
      connections.value.map((conn) => ({ value: conn.id, label: conn.name, color: conn.color }))
    );
    /** The filter's databases, plus the tab's own even when the filter hides it. */
    const databaseOptions = computed(() => {
      const connection = currentConnection.value;
      if (!connection) return [];
      const current = tabDbName.value;
      return (databasesByConnection.value.get(connection.id) ?? NO_NAMES)
        .filter(
          (name) =>
            name === current ||
            isVisibleUnderFilter(name, connection.dbFilterMode, connection.filteredDatabases)
        )
        .map((name) => ({ value: name, label: name }));
    });

    /** Local state or server state: the button flips even if a bus event was missed. */
    const isRunning = computed(() => runs.running.value.has(tabId));
    // Two channels: the Run action's `running` map is set at once when a run starts, and the
    // authoritative `tab.result.executing` reconciles a missed bus event.
    const isExecuting = computed(() => isRunning.value || resultExecuting.value);
    const isStopPending = computed(() => runs.stopping.value.has(tabId));
    /** The two dropdown-write pending flags, per toolbar instance. */
    const isTargetChangePending = computed(() => updateTargetMutation.isPending.value);
    const isReadPreferencePending = computed(() => setReadPreferenceMutation.isPending.value);
    // Not gated on a pending target write: Run's flush waits for it.
    /** Why Run is off, or `undefined`; one computed feeds the gate and the title. */
    const runOff = computed(() =>
      runOffWords({
        underReview: underReview.value,
        selectionWords: runWords.value.blocked ? runWords.value.title : undefined,
        executing: isRunning.value,
        hasCode: hasCode.value,
        editorMode: editorMode.value,
        hasConnection: !!tabConnectionId.value,
        hasDatabase: !!tabDbName.value,
        connectionUnavailable: props.connectionUnavailable.value
      })
    );
    const isExecuteDisabled = computed(() => runOff.value !== undefined);
    /** Run's title: the reason while it is off, else what it runs. */
    const runTitle = computed(() => runOff.value ?? runWords.value.title);
    /** Why Explain is off, or `undefined`; one computed feeds the gate and the title. */
    const explainOff = computed(() =>
      explainOffWords({
        underReview: underReview.value,
        explaining: isExplaining.value,
        executing: isExecuting.value,
        hasCode: hasCode.value,
        editorMode: editorMode.value,
        hasConnection: !!tabConnectionId.value,
        hasDatabase: !!tabDbName.value,
        connectionUnavailable: props.connectionUnavailable.value
      })
    );
    const isExplainDisabled = computed(() => explainOff.value !== undefined);
    const explainTitle = explainOff;

    /** The parts in the row, which `queryToolbar.widths.ts` sums to pick what drops. */
    const toolbarParts = computed(() => {
      const v = toolbarVisible.value;
      return {
        explain: v.explain,
        selectors: v.selectors,
        dateHelper: v.dateHelper,
        builder: v.builder,
        favorites: v.favorites,
        replicaSelector: hasReplicaSet.value && replicaOptions.value.length > 0,
        savedFavorite: !!favoriteId.value,
        runWords: runLabel.value !== 'Run'
      };
    });
    const { hideLabels, hideDropdownIcons, hideDateHelper, hideDividers, hideSelectors } =
      createToolbarSteps(toolbarWidth, toolbarParts);

    // `deps.features.isVisible` is read inside the computed, so a debloater toggle re-renders.
    const toolbarVisible = computed(() => ({
      explain: ctx.deps.features.isVisible('editor.explain'),
      selectors: ctx.deps.features.isVisible('editor.selectors'),
      dateHelper: ctx.deps.features.isVisible('editor.dateHelper'),
      builder: ctx.deps.features.isVisible('editor.aggregationBuilder'),
      favorites: ctx.deps.features.isVisible('editor.favorites')
    }));
    /** A 0-or-1 child, disposed when the toolbar narrows past 550px. */
    const dateHelper = attachWhen(ctx, dateHelperController, {
      when: () => toolbarVisible.value.dateHelper && !hideDateHelper.value,
      props: () => ({ dialect: 'mongodb' as const })
    });

    // Factor in the responsive gates so the divider doesn't dangle when its only right-side item
    // is width-hidden.
    const showExecuteDivider = computed(() => {
      if (hideDividers.value) return false;
      const v = toolbarVisible.value;
      return (
        (v.selectors && !hideSelectors.value) ||
        (v.dateHelper && !hideDateHelper.value) ||
        v.builder ||
        v.favorites
      );
    });
    const showBuilderFavoritesDivider = computed(
      () => !hideDividers.value && toolbarVisible.value.builder && toolbarVisible.value.favorites
    );

    /** The Run button: the window's Run action, which waits for the code and the target. */
    async function onExecute(): Promise<void> {
      await runs.execute(tabId);
    }

    function onStop(): void {
      runs.stop(tabId);
    }

    function onConnectionChange(connectionId: string): void {
      // The review's target stays: the selector is off, and a stale render stops here.
      if (underReview.peek()) return;
      const connection = connections.peek().find((conn) => conn.id === connectionId);
      if (!connection) return;
      // Keep the current database if the new connection's cached list also has one with the
      // same name; otherwise leave it empty so the user must pick one (and can't run until they
      // do). The patch is made at once, before any wire answers.
      const current = tab.peek()?.dbName;
      const sameDb =
        current !== undefined &&
        (databasesByConnection.peek().get(connectionId) ?? NO_NAMES).includes(current);
      updateTarget({
        id: tabId,
        connectionId,
        dbName: sameDb && current ? current : ''
      });
    }

    function onDatabaseChange(dbName: string): void {
      if (underReview.peek()) return;
      updateTarget({ id: tabId, connectionId: tab.peek()?.connectionId ?? '', dbName });
    }

    function onReadPreferenceChange(readPref: string): void {
      setReadPreference({ id: tabId, readPreference: readPref || undefined });
    }

    function onToggleEditorMode(): void {
      const newMode = editorMode.peek() === 'code' ? 'builder' : 'code';
      editorMode.set(newMode);
      ctx.deps.editorBuffer.setMode(tabId, newMode);
      // Tells `QueryTab.controller`'s listener to switch the editor; this emit is the toolbar's
      // half of the hand-off.
      ctx.deps.events.editorModeSwitch.emit({ tabId, mode: newMode });
    }

    /** The switch's own handler: a segment that is already chosen is not a toggle. */
    function onEditorModeSelect(mode: 'code' | 'builder'): void {
      if (mode !== editorMode.peek()) onToggleEditorMode();
    }

    ctx.on(ctx.deps.events.editorModeSwitch, ({ tabId: evTabId, mode }) => {
      if (evTabId === tabId) editorMode.set(mode as 'code' | 'builder');
    });
    // `query.explain` from the palette or a chord the user bound.
    ctx.on(ctx.deps.events.explainHotkey, ({ tabId: evTabId }) => {
      // The button's own gate: no Explain while the tab runs, explains, or lost its profile
      // A tab under review says why.
      if (evTabId !== tabId || tab.peek()?.payloadUnavailable) return;
      if (blockedByReview() || isExplainDisabled.peek()) return;
      void onExplain();
    });
    ctx.on(ctx.deps.events.saveFavoriteHotkey, ({ tabId: evTabId }) => {
      if (evTabId !== tabId) return;
      // A tab a newer version saved has no toolbar and saves no favorite.
      if (tab.peek()?.payloadUnavailable) return;
      if (tab.peek()?.favoriteId) void favorites.onUpdateFavorite();
      else void favorites.onSaveFavorite();
    });

    return {
      // The toolbar's connection/database, read straight off the shared `tab.get` record — the
      // view's two dropdown values. The bridge `use()`s these and passes them through.
      connectionId: tabConnectionId,
      dbName: tabDbName,

      // Pushed-input setter (the bridge writes it). Only the DOM measurement is left.
      setToolbarWidth: (v: number) => toolbarWidth.set(v),

      // State / computeds the view reads (via the bridge's `use()`).
      hideLabels,
      hideDropdownIcons,
      hideDateHelper,
      /** `null` whenever the toolbar does not render it. */
      dateHelper,
      hideSelectors,
      isExecuting,
      isExplaining,
      isStopPending,
      isExecuteDisabled,
      isExplainDisabled,
      runLabel,
      runTitle,
      /** Explain's title under review; absent when the view's own title applies. */
      explainTitle,
      connectionOptions,
      databaseOptions,
      replicaOptions,
      isTargetChangePending,
      /** Why the connection and database selectors are off; absent when they are not. */
      targetLockReason,
      isReadPreferencePending,
      hasReplicaSet,
      readPreference,
      editorMode,
      favoriteId,
      hasCode,
      toolbarVisible,
      showExecuteDivider,
      showBuilderFavoritesDivider,

      // Handlers.
      onExecute,
      onStop,
      onExplain,
      /** Explain's verbosity and the menu's pick. */
      explainVerbosity: explainChoice.verbosity,
      onChooseExplain: explainChoice.choose,
      onConnectionChange,
      onDatabaseChange,
      onReadPreferenceChange,
      onToggleEditorMode,
      onEditorModeSelect,
      ...favorites
    };
  }
);

export type QueryToolbarApi = CtrlApi<typeof queryToolbarController>;
