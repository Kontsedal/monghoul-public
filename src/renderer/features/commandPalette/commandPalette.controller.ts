/**
 * The command palette (Cmd/Ctrl+K): a persistent root child; the view calls `open()` on each mount
 * to reset it. Queries live in `commandPalette.sources.ts`, navigation in
 * `commandPalette.navigate.ts`. cmdk runs controlled, with `selectedId` a signal.
 */

import { computed, defineController, signal } from '@kontsedal/olas-core';
import { cachedSqlObjectsQuery } from '@renderer/data/queries/catalog/sqlCachedObjects';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { closedTabsQuery, tabSearchQuery } from '@renderer/data/queries/tab';
import { formatChord } from '@renderer/keybindings/chord';
import { resolveKeys } from '@renderer/keybindings/commands';
import type { CommandId, KeybindingOverrides } from '@renderer/keybindings/types';
import { isLogCommand } from '@renderer/platform/logCommands';
import type { MongoCachedResource } from '@shared/providers/mongodb/mongoCatalog';
import { copyTextFor, noteCopied, rowActions } from './commandPalette.actions';
import { buildCommandResults, type CommandTab, commandTabOf } from './commandPalette.commands';
import { createPaletteDispatch } from './commandPalette.dispatch';
import {
  commandsOfConnection,
  connectionChoices,
  rowsOfConnection
} from './commandPalette.filters';
import { parseQuery } from './commandPalette.helpers';
import { SQL_ENGINES } from './commandPalette.messages';
import { offersRow } from './commandPalette.navigate';
import { createPaletteNotes } from './commandPalette.notes';
import { profileOf } from './commandPalette.operationLogCommands';
import { createPaletteSources } from './commandPalette.sources';
import {
  enginesOf,
  nextType,
  reconcileConnection,
  rowsOfType,
  type TypeFilter,
  typeChoices
} from './commandPalette.typeFilter';
import type {
  CommandCandidate,
  ConnectionChoice,
  ConnectionTreeNode,
  FavoriteQueryRow,
  PaletteAction,
  PaletteActionId,
  PaletteCandidate,
  PaletteCategory,
  PinnedCollectionRow
} from './commandPalette.types';
import {
  buildSearchableItems,
  buildTabPlacements,
  type ClosedTabRow,
  type OpenTabRow,
  type TabPlacement
} from './items/commandPalette.items';
import { createPaletteRanking } from './items/commandPalette.ranking';
import { createPreviewState } from './preview/commandPalette.previewState';

/** The chords do not matter when the palette only asks which verbs a row has. */
const NO_CHORDS = { enter: '', modEnter: '', modC: '' };
const EMPTY: never[] = [];

/** Objects and Locations are the categories: MongoDB's are its
 * collections and its databases. */
const GROUP_LABELS: Record<PaletteCategory, string> = {
  openTab: 'Open Tabs',
  favoriteQuery: 'Favorite Queries',
  collection: 'Objects',
  database: 'Locations',
  connection: 'Connections',
  closedTab: 'Recently Closed',
  command: 'Commands'
};

/** The first chord bound to a command on this platform, or `''` when unbound. */
function boundChord(overrides: KeybindingOverrides, id: CommandId): string {
  const key = resolveKeys(overrides, id)[0];
  return key ? formatChord(key) : '';
}

export const commandPaletteController = defineController((ctx) => {
  // The open tip fires in `open()`, not at construction: the controller persists, so
  // construction runs once (first open) while the palette must show the tip on EVERY open.

  /** `null` only before the bridge's first effect. */
  const onCloseCommand = signal<(() => void) | null>(null);
  /** The tab a detached window owns, or `null` in the main window. */
  const detachedTabId = ctx.deps.detachedTabId ?? null;

  const {
    closedTabsSubscription,
    openTabsSubscription,
    pinnedCollectionsSubscription,
    favoriteQueriesSubscription,
    connectionsSubscription,
    summariesSubscription,
    resourcesSubscription,
    sqlObjectsSubscription,
    databasesSubscription,
    pinsSubscription,
    shellSubscription,
    snippetsSubscription
  } = createPaletteSources(ctx);

  /** Written only through `setSearch` and `close` — see `setSearch`'s note. */
  const searchValue = signal('');
  const activeCategory = signal<PaletteCategory | null>(null);
  /** The connection filter, `null` for All connections (`commandPalette.filters.ts`). */
  const connectionFilter = signal<string | null>(null);
  /** The Database type filter, `null` for All types (`commandPalette.typeFilter.ts`). */
  const typeFilter = signal<TypeFilter>(null);
  /** The user's highlighted row, or `null` for the best row; any edit resets it. */
  const selectedIdRaw = signal<string | null>(null);
  const previewOpen = signal(true);
  /** A snapshot at open; registration is not reactive. */
  const registeredCommandIds = signal<readonly CommandId[]>(EMPTY);

  const parsed = computed(() => parseQuery(searchValue.value));
  const prefix = computed(() => parsed.value.prefix);
  const term = computed(() => parsed.value.term);
  const mode = computed<'recents' | 'search'>(() =>
    prefix.value === null && term.value === '' ? 'recents' : 'search'
  );

  /** tabId → panel name + whether it is the current tab. See `buildTabPlacements`. */
  const tabPlacements = computed<Map<string, TabPlacement>>(() =>
    buildTabPlacements(shellSubscription.data.value)
  );

  // Build the full flat list of searchable items (independent of the query).
  const searchableItems = computed<PaletteCandidate[]>(() =>
    buildSearchableItems({
      connections: (connectionsSubscription.data.value ?? EMPTY) as ConnectionTreeNode[],
      resources: (resourcesSubscription.data.value ?? EMPTY) as MongoCachedResource[],
      pinnedCollections: (pinnedCollectionsSubscription.data.value ??
        EMPTY) as PinnedCollectionRow[],
      favoriteQueries: (favoriteQueriesSubscription.data.value ?? EMPTY) as FavoriteQueryRow[],
      closedTabs: (closedTabsSubscription.data.value ?? EMPTY) as ClosedTabRow[],
      openTabs: (openTabsSubscription.data.value ?? EMPTY) as OpenTabRow[],
      placements: tabPlacements.value,
      profiles: summariesSubscription.data.value ?? EMPTY,
      sqlIndex: sqlObjectsSubscription.data.value,
      cachedDatabases: databasesSubscription.data.value ?? EMPTY,
      providerPins: pinsSubscription.data.value ?? EMPTY
    }).filter((item) => offersRow(item, detachedTabId))
  );

  /** Only behind the `>` prefix, so "Close tab" does not outrank your tabs. */
  const commandItems = computed<CommandCandidate[]>(() =>
    commandsOfConnection(
      buildCommandResults(
        registeredCommandIds.value,
        ctx.deps.keybindings.overrides(),
        commandTab.value,
        (id) => profileOf(summariesSubscription.data.value ?? EMPTY, id)
        // A detached window has no Logs window, so it has no log command.
      ).filter((row) => detachedTabId === null || !isLogCommand(row.commandId)),
      commandTab.value,
      connectionFilter.value
    )
  );

  /** The engines the type filter offers; empty hides it. */
  const choicesOfType = computed(() =>
    typeChoices(summariesSubscription.data.value ?? EMPTY, typeFilter.value)
  );
  /** Each profile's engine, for the type filter. */
  const engines = computed(() => enginesOf(summariesSubscription.data.value ?? EMPTY));

  const filteredItems = computed<PaletteCandidate[]>(() =>
    rowsOfType(
      rowsOfConnection(searchableItems.value, connectionFilter.value),
      typeFilter.value,
      engines.value
    )
  );

  /** The tab commands act on; a detached window's comes from the open tabs list. */
  const commandTab = computed<CommandTab | null>(() =>
    commandTabOf(
      shellSubscription.data.value,
      // Read only for a tab the shell does not hold.
      () => (openTabsSubscription.data.value ?? EMPTY) as OpenTabRow[],
      detachedTabId
    )
  );

  /** The haystack for the current prefix. */
  const pool = computed<PaletteCandidate[]>(() => {
    switch (prefix.value) {
      case 'command':
        return commandItems.value;
      case 'collection':
        return filteredItems.value.filter((item) => item.category === 'collection');
      case 'database':
        return filteredItems.value.filter((item) => item.category === 'database');
      default:
        return filteredItems.value;
    }
  });

  /** The matches in the order the view draws them (`items/commandPalette.ranking.ts`). */
  const { visibleResults, ...ranking } = createPaletteRanking({
    mode,
    term,
    pool,
    recentPool: filteredItems,
    activeCategory
  });
  const { availableCategories, hasResults } = ranking;

  /** A background change must not move Enter onto another row; the selection is then lost. */
  const selectionLost = computed(() => {
    const raw = selectedIdRaw.value;
    return raw !== null && !visibleResults.value.some((r) => r.result.id === raw);
  });
  const selectedId = computed<string | null>(() => {
    if (selectionLost.value) return null;
    return selectedIdRaw.value ?? visibleResults.value[0]?.result.id ?? null;
  });
  /** Once shown, the best row is the selection. */
  ctx.effect(() => {
    if (selectedIdRaw.value !== null) return;
    const best = visibleResults.value[0]?.result.id;
    if (best) selectedIdRaw.set(best);
  });

  const selectedResult = computed<PaletteCandidate | null>(() => {
    const id = selectedId.value;
    if (!id) return null;
    return visibleResults.value.find((r) => r.result.id === id)?.result ?? null;
  });

  // The pane's contents (`commandPalette.previewState.ts`).
  const { preview } = createPreviewState(ctx, {
    selectedResult,
    previewOpen,
    connections: connectionsSubscription,
    resources: resourcesSubscription,
    snippets: snippetsSubscription,
    databases: databasesSubscription,
    secondaryChord: () => boundChord(ctx.deps.keybindings.overrides(), 'palette.row.secondary')
  });

  // What the palette says about its cached objects (`commandPalette.notes.ts`).
  const { coverageNote, emptyNote, runNoteAction } = createPaletteNotes({
    mode,
    hasResults,
    // Over the rows the list shows, after the category and the cap, and only a SQL object or a
    // SQL connection: a SQL draft tab or favorite says nothing of the cache.
    sqlMatched: computed(() =>
      visibleResults.value.some(
        ({ result }) =>
          result.kind === 'sqlObject' ||
          (result.kind === 'connection' && SQL_ENGINES.includes(result.providerId ?? ''))
      )
    ),
    index: sqlObjectsSubscription,
    profiles: summariesSubscription,
    connectionFilter,
    typeFilter,
    detached: detachedTabId !== null,
    openCatalog: (connectionId) => openCatalog(connectionId),
    retry: () => void bindFor(ctx.deps.trpc, cachedSqlObjectsQuery).invalidate()
  });

  /** The verbs on the selected row (`commandPalette.actions.ts`). */
  const actions = computed<PaletteAction[]>(() => {
    const overrides = ctx.deps.keybindings.overrides();
    return rowActions(selectedResult.value, {
      enter: formatChord('Enter'),
      modEnter: boundChord(overrides, 'palette.row.secondary'),
      modC: boundChord(overrides, 'palette.row.copy')
    });
  });

  /** Resets the category on a trimmed-term change and drops the manual selection. */
  function setSearch(value: string): void {
    const previous = parsed.value;
    searchValue.set(value);
    const next = parseQuery(value);
    // A prefix changes the list as a term does: `>` over the recents keeps an empty term, and the
    // recents row the selection held is in no command list.
    if (next.term !== previous.term || next.prefix !== previous.prefix) {
      activeCategory.set(null);
      selectedIdRaw.set(null);
    }
  }

  /** Choose a connection, or `null` for All connections. A filter change selects the best row. */
  function setConnectionFilter(connectionId: string | null): void {
    connectionFilter.set(connectionId);
    selectedIdRaw.set(null);
  }

  /** Choose an engine, or `null` for All types: a connection of another engine is cleared. */
  function setTypeFilter(type: TypeFilter): void {
    typeFilter.set(type);
    connectionFilter.set(reconcileConnection(type, connectionFilter.peek(), engines.peek()));
    selectedIdRaw.set(null);
  }

  /** The sidebar shows the profile; nothing is listed. */
  function openCatalog(connectionId: string): void {
    close();
    ctx.deps.events.navigateToConnection.emit({ connectionId });
  }

  function setSelected(resultId: string): void {
    // cmdk answers `''` when it has no row; that is no choice.
    if (!resultId) return;
    selectedIdRaw.set(resultId);
  }

  function togglePreview(): void {
    previewOpen.update((open) => !open);
  }

  function toggleCategory(type: PaletteCategory | null): void {
    activeCategory.update((prev) => (prev === type ? null : type));
    selectedIdRaw.set(null);
  }

  // Cycle the active category (All → first → … → last → All). Bound to Tab.
  function cycleCategory(direction: 1 | -1): void {
    activeCategory.update((prev) => {
      if (availableCategories.value.length === 0) return null;
      const sequence: (PaletteCategory | null)[] = [null, ...availableCategories.value];
      const idx = sequence.indexOf(prev);
      const next = (idx + direction + sequence.length) % sequence.length;
      return sequence[next] ?? null;
    });
    selectedIdRaw.set(null);
  }

  /** Restore a fresh open on each view mount. */
  function open(): void {
    searchValue.set('');
    activeCategory.set(null);
    connectionFilter.set(null);
    typeFilter.set(null);
    selectedIdRaw.set(null);
    previewOpen.set(true);
    // Which command surfaces are mounted changes constantly (a query tab opens, a table gains
    // focus), and registration is a ref the provider writes in an effect — so this is a snapshot
    // taken at the one moment it matters rather than a subscription.
    registeredCommandIds.set(ctx.deps.keybindings.registeredCommands());
    ctx.deps.tips.show('command-palette');
    // The subscriptions outlive a close, so refresh them each open.
    bindFor(ctx.deps.trpc, tabSearchQuery).invalidateAll();
    bindFor(ctx.deps.trpc, closedTabsQuery).invalidateAll();
  }

  /** Clear on close too, so nothing lingers between opens. Order matters: `onClose` first. */
  function close(): void {
    onCloseCommand.value?.();
    searchValue.set('');
    activeCategory.set(null);
    connectionFilter.set(null);
    typeFilter.set(null);
    selectedIdRaw.set(null);
  }

  /** What a row does (`commandPalette.dispatch.ts`). */
  const dispatch = createPaletteDispatch(ctx.deps, {
    detachedTabId,
    shell: () => shellSubscription.data.peek(),
    snippets: () => snippetsSubscription.data.peek(),
    profiles: () => summariesSubscription.data.peek() ?? EMPTY,
    close
  });

  /** Not awaited, so the palette closes at once. */
  function select(resultId: string): void {
    const scored = visibleResults.value.find((s) => s.result.id === resultId);
    // A row with no Enter verb, such as a pinned object that is gone, keeps the palette open.
    if (!scored || !rowActions(scored.result, NO_CHORDS).some((a) => a.id === 'primary')) return;
    dispatch(scored.result, 'primary');
  }

  /** `copy` keeps the palette open; the toast confirms it. */
  function runAction(id: PaletteActionId): void {
    const result = selectedResult.value;
    if (!result) return;
    if (!actions.value.some((action) => action.id === id)) return;
    if (id === 'copy') {
      const text = copyTextFor(result);
      if (!text) return;
      void ctx.deps.clipboard
        .writeText(text)
        .then(() => {
          noteCopied(result);
          ctx.deps.toast.success('Copied to clipboard');
        })
        .catch(() => ctx.deps.toast.error('Failed to copy to clipboard'));
      return;
    }
    dispatch(result, id);
  }

  return {
    /** Read-only, so nothing bypasses `setSearch`. */
    search: computed(() => searchValue.value),
    setSearch,
    prefix,
    mode,
    ...ranking,
    activeCategory,
    toggleCategory,
    cycleCategory,
    connectionFilter: computed(() => connectionFilter.value),
    setConnectionFilter,
    // Every engine's profiles; MongoDB's records until the summaries have come.
    connectionChoices: computed<ConnectionChoice[]>(() => {
      const summaries = summariesSubscription.data.value ?? EMPTY;
      const records = (connectionsSubscription.data.value ?? EMPTY) as ConnectionTreeNode[];
      return connectionChoices(
        summaries.length > 0 ? summaries : records,
        connectionFilter.value,
        typeFilter.value
      );
    }),
    typeFilter: computed(() => typeFilter.value),
    setTypeFilter,
    typeChoices: choicesOfType,
    /** The next type from the keyboard (`palette.type.next`); false when the filter is hidden. */
    cycleTypeFilter(): boolean {
      const next = nextType(choicesOfType.peek(), typeFilter.peek());
      if (next === undefined) return false;
      setTypeFilter(next);
      return true;
    },
    typeChord: computed(() => boundChord(ctx.deps.keybindings.overrides(), 'palette.type.next')),
    coverageNote,
    emptyNote,
    openCatalog,
    /** Retry reads the local cache again, never a server. */
    retryIndex: () => void bindFor(ctx.deps.trpc, cachedSqlObjectsQuery).invalidate(),
    runNoteAction,
    /** The note's key as this platform writes it; empty when the user unbound it. */
    noteChord: computed(() => boundChord(ctx.deps.keybindings.overrides(), 'palette.note.action')),
    /** The current tab's connection, for the Current connection choice. */
    currentConnectionId: computed(() => commandTab.value?.connectionId ?? null),
    open,
    close,
    select,
    selectedId,
    selectionLost,
    setSelected,
    preview,
    actions,
    runAction,
    isPreviewOpen: computed(() => previewOpen.value),
    togglePreview,
    /** The footer's own hint for ⌘Y / Ctrl+Y, formatted for THIS platform. */
    previewChord: computed(() =>
      boundChord(ctx.deps.keybindings.overrides(), 'palette.preview.toggle')
    ),
    groupLabels: GROUP_LABELS,

    // Pushed in by the bridge.
    onCloseCommand
  };
});
