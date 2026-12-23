/**
 * The connection form's tree select (`@shared/tree/treeChildFilters`), one editor for MongoDB,
 * PostgreSQL and ClickHouse. The form owns the filter; the editor changes it with the shared
 * functions and hands it back, and owns only what is not saved (listings read, open rows, pages,
 * search). The root reads the cache at start and a row when it opens; an unlisted container lists
 * on the server only while the connection is open (`connectionStatusesQuery`), so the form never
 * connects. MongoDB's every-database rule is the form's own field; checkboxes write only the other
 * rules. A change over `TREE_FILTER_NAMES_MAX` or `TREE_FILTER_RULES_MAX` writes nothing and sets
 * `limitError`.
 */
import { type Ctx, computed, createQuery, type ReadSignal, signal } from '@kontsedal/olas-core';
import { connectionStatusesQuery } from '@renderer/data/queries/connections/connectionTree';
import type { AutocompleteOption } from '@renderer/platform/viewTypes';
import {
  addRuleName,
  changeRuleMode,
  changeTreeVisibility,
  type FilterMode,
  hideAllIn,
  isChildVisible,
  removeRuleName,
  ruleAt,
  showAllIn,
  TREE_FILTER_NAME_MAX,
  type TreeFilter,
  TreeFilterLimitError
} from '@shared/tree/treeChildFilters';
import {
  type ContainerListing,
  PAGE_ROWS,
  type TreeFilterEngine,
  treeFilterPathKey,
  treeFilterRows
} from './treeFilter.rows';
import type { TreeFilterSource } from './treeFilter.sources';

export interface TreeFilterEditorOptions {
  engine: TreeFilterEngine;
  /** The edited profile; undefined for a new connection, which has no listing. */
  connectionId: string | undefined;
  filter: ReadSignal<TreeFilter>;
  setFilter: (next: TreeFilter) => void;
  source: TreeFilterSource | undefined;
  /**
   * The Add field's list of database names; the listed databases the rule does not name when
   * absent. MongoDB's form passes its cached databases with their collection counts.
   */
  suggestions?: ReadSignal<AutocompleteOption[]>;
  /** A SQL form's own database, which the tree always shows: its row is on and locked. */
  ownDatabase?: ReadSignal<string | undefined>;
}

export type TreeFilterEditor = ReturnType<typeof createTreeFilterEditor>;

export function createTreeFilterEditor(ctx: Ctx, options: TreeFilterEditorOptions) {
  const { engine, connectionId, filter, setFilter, source } = options;
  const statuses = createQuery(ctx, connectionStatusesQuery, {
    key: () => [] as [],
    enabled: () => connectionId !== undefined
  });
  /** The connection is open, so a container may list on the server. */
  const canLoad = computed(
    () => connectionId !== undefined && statuses.data.value?.[connectionId] === 'online'
  );

  const listings = signal<ReadonlyMap<string, ContainerListing>>(new Map());
  const expanded = signal<ReadonlySet<string>>(new Set());
  const limits = signal<ReadonlyMap<string, number>>(new Map());
  const search = signal('');
  const limitError = signal<string | null>(null);
  /** The container whose Add a Name field is open. */
  const addingAt = signal<readonly string[] | null>(null);

  const setListing = (path: readonly string[], listing: ContainerListing) => {
    const next = new Map(listings.peek());
    next.set(treeFilterPathKey(path), listing);
    listings.set(next);
  };
  const listingOf = (path: readonly string[]): ContainerListing =>
    listings.value.get(treeFilterPathKey(path)) ?? {};
  const listedOf = (path: readonly string[]): string[] => [
    ...(listings.peek().get(treeFilterPathKey(path))?.names ?? [])
  ];

  const controller = new AbortController();
  ctx.onDispose(() => controller.abort());

  /** Lists a container on the server, its rows kept while it runs and when it fails. */
  async function list(path: readonly string[]): Promise<void> {
    if (!source || !canLoad.peek()) return;
    const before = listings.peek().get(treeFilterPathKey(path)) ?? {};
    setListing(path, { ...before, loading: true, error: undefined });
    try {
      const names = await source.list(path, controller.signal);
      setListing(path, { names });
    } catch (error) {
      if (controller.signal.aborted) return;
      setListing(path, {
        ...(before.names ? { names: before.names } : {}),
        error: error instanceof Error ? error.message : String(error)
      });
    }
  }

  /** Reads a container from the cache, then lists one never listed while the connection is open. */
  async function open(path: readonly string[]): Promise<void> {
    if (!source || listings.peek().has(treeFilterPathKey(path))) return;
    setListing(path, { loading: true });
    try {
      const names = await source.read(path, controller.signal);
      setListing(path, names === undefined ? {} : { names });
      if (names === undefined) await list(path);
    } catch (error) {
      if (controller.signal.aborted) return;
      setListing(path, { error: error instanceof Error ? error.message : String(error) });
    }
  }
  void open([]);
  // A connection that opens while the form shows lists what it could not list before.
  ctx.effect(() => {
    if (!canLoad.value) return;
    for (const [key, listing] of listings.peek()) {
      if (listing.names === undefined && !listing.loading && !listing.error) {
        void list(JSON.parse(key) as string[]);
      }
    }
  });

  /** Applies a change; one over the bounds writes nothing and says why. */
  function change(apply: (current: TreeFilter) => TreeFilter): void {
    try {
      const next = apply(filter.peek());
      limitError.set(null);
      if (next !== filter.peek()) setFilter(next);
    } catch (error) {
      if (!(error instanceof TreeFilterLimitError)) throw error;
      limitError.set(error.message);
    }
  }

  const rows = computed(() =>
    treeFilterRows({
      engine,
      filter: filter.value,
      listingOf,
      canLoad: canLoad.value,
      expanded: expanded.value,
      ownDatabase: options.ownDatabase?.value,
      limits: limits.value,
      term: search.value.trim().toLowerCase()
    })
  );

  /** How many listed databases the connection's rule hides, for the section's summary. */
  const hiddenDatabases = computed(() => {
    const names = listingOf([]).names ?? [];
    return names.filter((name) => !isChildVisible(filter.value, [], name)).length;
  });

  /** The listed databases the connection's rule does not name, for the Add field's list. */
  const rootSuggestions = computed<AutocompleteOption[]>(() => {
    if (options.suggestions) return options.suggestions.value;
    const named = new Set(ruleAt(filter.value, []).names);
    return (listingOf([]).names ?? [])
      .filter((name) => !named.has(name))
      .map((name) => ({ value: name, label: name }));
  });

  return {
    rows,
    rootSuggestions,
    search,
    limitError,
    addingAt,
    canLoad,
    hiddenDatabases,
    /** The connection's own mode, for the root control. */
    rootMode: computed(() => ruleAt(filter.value, []).mode),
    /** The nouns of each level, for the view's words. */
    engine,
    /** The filter now, for a menu built at its open. */
    filterNow: () => filter.peek(),
    toggleOpen(path: readonly string[]): void {
      const key = treeFilterPathKey(path);
      const next = new Set(expanded.peek());
      if (next.has(key)) next.delete(key);
      else {
        next.add(key);
        void open(path);
      }
      expanded.set(next);
    },
    isOpen: (path: readonly string[]) => expanded.peek().has(treeFilterPathKey(path)),
    /** A row's checkbox: Hide or Show Again of its own rule, as the tree's menu writes it. */
    toggle(path: readonly string[], name: string): void {
      if (path.length === 0 && name === options.ownDatabase?.peek()) return;
      change((current) => {
        const { collectionFilterMode, filteredCollections, ...own } = current;
        const action = isChildVisible(own, path, name) ? 'hide' : 'show';
        const listed = listedOf(path);
        const next = changeTreeVisibility(own, { action, path: [...path], name, listed });
        if (next === own) return current;
        return { ...next, collectionFilterMode, filteredCollections };
      });
    },
    setMode(path: readonly string[], mode: FilterMode): void {
      change((current) => changeRuleMode(current, path, mode, listedOf(path)));
    },
    showAll(path: readonly string[]): void {
      change((current) => showAllIn(current, path));
    },
    hideAll(path: readonly string[]): void {
      change((current) => hideAllIn(current, path, listedOf(path)));
    },
    /** A typed name joins the container's rule; answers whether it did. */
    add(path: readonly string[], typed: string): boolean {
      const name = typed.trim();
      if (!name) return false;
      if (name.length > TREE_FILTER_NAME_MAX) {
        limitError.set(`A name can hold at most ${TREE_FILTER_NAME_MAX} characters.`);
        return false;
      }
      change((current) => addRuleName(current, path, name));
      return limitError.peek() === null;
    },
    remove(path: readonly string[], name: string): void {
      change((current) => removeRuleName(current, path, name));
    },
    more(path: readonly string[]): void {
      const key = treeFilterPathKey(path);
      const next = new Map(limits.peek());
      next.set(key, (next.get(key) ?? PAGE_ROWS) + PAGE_ROWS);
      limits.set(next);
    },
    retry(path: readonly string[]): void {
      void list(path);
    }
  };
}
