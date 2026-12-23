/**
 * The TableView's search: the debounced term, the worker index, the dimming and cell-match
 * projections, the cross-page match navigation and the setters the view drives. Search hangs off
 * the controller's pipeline rather than flowing through it, and has its own runtime
 * (`deps.searchWorker`) and debounce.
 *
 * - `searchTerm` is a caught-up computed, not a debounced signal, so the setters are adapted:
 *   `setSearchTerm` with a non-empty value flushes the debounce (Enter) and with an empty one
 *   cancels it (Escape).
 * - `clearSearch()` is here, but the controller's page and sort transition decides when to call it,
 *   because only it sees the pushed `searchNavPending` flag.
 *
 * `debouncedInput.dispose()` is registered during construction, before the controller's persist
 * dispose, so on the LIFO teardown the persist flushes first.
 */

import {
  type Ctx,
  computed,
  debounced,
  type ReadSignal,
  type Signal,
  signal
} from '@kontsedal/olas-core';
import type { Updater } from '@renderer/platform/viewTypes';
import {
  buildCellMatchKey,
  deepMatchesSearch,
  findPageWithMatch
} from '@renderer/results/values/searchUtils';
import { searchIndex } from '@renderer/workspace/searchIndex';
import type { TableSearchConfig } from './tableView.types';

const SEARCH_DEBOUNCE_MS = 250;

export const applyUpdater = <T>(updater: Updater<T>, current: T): T =>
  typeof updater === 'function' ? (updater as (prev: T) => T)(current) : updater;

/** One page's rows, post-sort, as the pipeline hands them over. */
type IndexedDoc = { doc: Record<string, unknown>; pageOffset: number };

export interface TableViewSearchCollaborators {
  /** Every document in the result — the worker index is built over all of them, not one page. */
  documents: ReadSignal<Record<string, unknown>[]>;
  /** The current page's rows in visual order, and where the page starts. */
  sortedIndexedDocs: ReadSignal<IndexedDoc[]>;
  startIndex: ReadSignal<number>;
  /** The visible columns — cell-match keys are built per column. */
  columns: ReadSignal<string[]>;
  /** The raw pushed result + paging inputs `findPageWithMatchCb` needs. */
  data: ReadSignal<unknown>;
  pageSize: ReadSignal<number>;
  totalPages: ReadSignal<number | undefined>;
  onPageChangeCmd: ReadSignal<((page: number) => void) | undefined>;
}

export interface TableViewSearch {
  searchInput: Signal<string>;
  searchTerm: ReadSignal<string>;
  searchMode: ReadSignal<TableSearchConfig>;
  showSearch: Signal<boolean>;
  dimmedOriginalIndices: ReadSignal<Set<number> | null>;
  matchingDisplayIndices: ReadSignal<number[]>;
  cellMatchKeys: ReadSignal<Map<number, string>>;
  cellMatchMap: ReadSignal<Map<number, Set<number>>>;
  /** The matching documents of the whole result, every page: the find bar's total. */
  searchMatchCount: ReadSignal<number>;
  /** How many of them the pages before this one hold, so the bar can say which match is focused. */
  matchesBefore: ReadSignal<number>;
  handleSearchInput: (value: string) => void;
  toggleSearch: () => void;
  setSearchInput: (updater: Updater<string>) => void;
  setSearchTerm: (updater: Updater<string>) => void;
  setShowSearch: (updater: Updater<boolean>) => void;
  findMatchCol: (displayIdx: number) => number;
  findPageWithMatchCb: (fromPage: number, direction: 'next' | 'prev') => number | null;
  /** The page/sort transition's clear — see (2) in the header. */
  clearSearch: () => void;
}

export function createTableViewSearch(
  ctx: Ctx,
  collaborators: TableViewSearchCollaborators
): TableViewSearch {
  const {
    documents,
    sortedIndexedDocs,
    startIndex,
    columns,
    data,
    pageSize,
    totalPages,
    onPageChangeCmd
  } = collaborators;

  const searchInput = signal('');
  const debouncedInput = debounced(searchInput, SEARCH_DEBOUNCE_MS);
  /**
   * The committed term: the debounced value, but only once it has caught up with what is in the
   * box.
   *
   * `searchInput ? debouncedInput : ''` would clear immediately on an empty input — which is the
   * behaviour — but keeps showing the LAST committed term while a new one is being typed, so after
   * one search, typing over it leaves the table dimming rows for the old term for up to 250ms
   * while the box already reads the new one. Comparing against the input covers both cases: a
   * stale debounced value is not the search, and an empty input can never equal a non-empty
   * debounced one.
   */
  const searchTerm = computed(() =>
    debouncedInput.value === searchInput.value ? searchInput.value : ''
  );
  const searchMode = computed<TableSearchConfig>(() => {
    const trimmed = searchTerm.value.trim().toLowerCase();
    if (!trimmed) return { mode: 'none' };
    return { mode: 'text', term: trimmed };
  });
  const showSearch = signal(false);

  // The search index is built in the Web Worker, lazily on first search (the shared composable).
  const searchIdx = searchIndex(ctx, {
    docs: () => (documents.value.length > 0 ? documents.value : undefined),
    enabled: () => searchMode.value.mode !== 'none'
  });

  // Matching uses the pre-built index and falls back to deepMatchesSearch.
  /**
   * Whether each document of the result matches, by its place in the result. Every page, because
   * the find bar counts every page, as the SQL grid counts every loaded row. A count of this page
   * only
   * would say `No matches` and hide the arrows on a page with no match while other pages match.
   */
  const resultMatches = computed<boolean[] | null>(() => {
    const mode = searchMode.value;
    if (mode.mode === 'none') return null;
    const docs = documents.value;
    const fromIndex = searchIdx.value?.matches(mode.term);
    if (fromIndex && fromIndex.length === docs.length) return fromIndex;
    return docs.map((doc) => deepMatchesSearch(doc, mode.term));
  });

  const dimmedOriginalIndices = computed<Set<number> | null>(() => {
    const matchResults = resultMatches.value;
    if (!matchResults) return null;
    const dimmed = new Set<number>();
    const si = startIndex.value;
    for (const { pageOffset } of sortedIndexedDocs.value) {
      const originalIndex = si + pageOffset;
      if (!matchResults[originalIndex]) dimmed.add(originalIndex);
    }
    return dimmed;
  });

  const matchingDisplayIndices = computed<number[]>(() => {
    const dimmed = dimmedOriginalIndices.value;
    if (!dimmed) return [];
    const indices: number[] = [];
    const si = startIndex.value;
    const rows = sortedIndexedDocs.value;
    for (let i = 0; i < rows.length; i++) {
      const { pageOffset } = rows[i]!;
      const originalIndex = si + pageOffset;
      const displayIndex = si + i;
      if (!dimmed.has(originalIndex)) indices.push(displayIndex);
    }
    return indices;
  });

  const searchMatchCount = computed(() => {
    const matchResults = resultMatches.value;
    if (!matchResults) return 0;
    let count = 0;
    for (const hit of matchResults) if (hit) count++;
    return count;
  });

  const matchesBefore = computed(() => {
    const matchResults = resultMatches.value;
    if (!matchResults) return 0;
    const end = Math.min(startIndex.value, matchResults.length);
    let count = 0;
    for (let i = 0; i < end; i++) if (matchResults[i]) count++;
    return count;
  });

  // Stable string keys for cell matches — avoids Set reference instability breaking VirtualRow memo
  const cellMatchKeys = computed<Map<number, string>>(() => {
    if (searchMode.value.mode === 'none') return new Map<number, string>();
    const map = new Map<number, string>();
    const term = searchMode.value.term;
    const cols = columns.value;
    const rows = sortedIndexedDocs.value;
    for (let i = 0; i < rows.length; i++) {
      const { doc } = rows[i]!;
      const key = buildCellMatchKey(doc, cols, term);
      if (key) map.set(i, key);
    }
    return map;
  });

  // Keep the Set-based API for the view (findMatchCol, VirtualRow lookups)
  const cellMatchMap = computed<Map<number, Set<number>>>(() => {
    if (searchMode.value.mode === 'none') return new Map<number, Set<number>>();
    const map = new Map<number, Set<number>>();
    for (const [idx, key] of cellMatchKeys.value) {
      map.set(idx, new Set(key.split(',').map(Number)));
    }
    return map;
  });

  const handleSearchInput = (value: string): void => {
    // The debounced source and the `searchTerm` comparison do the rest.
    searchInput.set(value);
  };

  const toggleSearch = (): void => {
    if (showSearch.peek()) {
      searchInput.set('');
      debouncedInput.cancel();
    }
    showSearch.set(!showSearch.peek());
  };

  // React-`setState`-shaped members the view drives (see the header).
  const setSearchInput = (updater: Updater<string>): void => {
    const val = applyUpdater(updater, searchInput.peek());
    searchInput.set(val);
    if (!val) debouncedInput.cancel();
  };
  const setSearchTerm = (updater: Updater<string>): void => {
    // The view calls `setSearchTerm('')` (Escape clear) or `setSearchTerm(searchInput)` (Enter
    // commit). A non-empty value commits the debounce now; an empty value cancels it.
    const val = applyUpdater(updater, searchTerm.peek());
    if (val) debouncedInput.flush();
    else debouncedInput.cancel();
  };
  const setShowSearch = (updater: Updater<boolean>): void => {
    showSearch.set(applyUpdater(updater, showSearch.peek()));
  };

  const findMatchCol = (displayIdx: number): number => {
    const sortedIdx = displayIdx - startIndex.peek();
    const matches = cellMatchMap.peek().get(sortedIdx);
    if (matches && matches.size > 0) {
      for (const col of matches) return col;
    }
    return 0;
  };

  const findPageWithMatchCb = (fromPage: number, direction: 'next' | 'prev'): number | null => {
    const onPage = onPageChangeCmd.peek();
    const d = data.peek();
    if (!onPage || !Array.isArray(d)) return null;
    const mode = searchMode.peek();
    const term = mode.mode === 'text' ? mode.term : '';
    if (!term) return null;
    const allDocs = d as unknown[];
    const ps = pageSize.peek();
    const totalPg = totalPages.peek() ?? Math.ceil(allDocs.length / ps);
    return findPageWithMatch(allDocs, fromPage, direction, ps, totalPg, term, searchIdx.peek());
  };

  /** The clear called by the controller's page/sort transition. */
  const clearSearch = (): void => {
    searchInput.set(''); // searchTerm → '' via the short-circuit
    debouncedInput.cancel();
    showSearch.set(false);
  };

  ctx.onDispose(() => {
    debouncedInput.dispose();
  });

  return {
    searchInput,
    searchTerm,
    searchMode,
    showSearch,
    dimmedOriginalIndices,
    matchingDisplayIndices,
    cellMatchKeys,
    cellMatchMap,
    searchMatchCount,
    matchesBefore,
    handleSearchInput,
    toggleSearch,
    setSearchInput,
    setSearchTerm,
    setShowSearch,
    findMatchCol,
    findPageWithMatchCb,
    clearSearch
  };
}
