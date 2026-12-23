/** The find bar of the SQL result grid: its input, its term, and the rows and cells it matches. */
import { type Ctx, computed, debounced, type ReadSignal, signal } from '@kontsedal/olas-core';
import type { SqlColumn, TabularPayload } from '@shared/providers/sql/sqlResult';
import { cellMatches, type DrawnTextOf, matchingRowIndexes } from '../providerGrid';

/** How long the find bar waits after a key before it searches, MongoDB's 250 ms. */
export const SEARCH_DEBOUNCE_MS = 250;

/** The bar itself: what it holds, the term it searches for, and whether it is open. */
export function createGridFindBar(ctx: Ctx) {
  // The find bar, as MongoDB's (`tableView.search.ts`): the term is the debounced input once it
  // has caught up with the input, so an empty input clears at once and a new term never shows
  // the old one's marks.
  const searchInput = signal('');
  const debouncedInput = debounced(searchInput, SEARCH_DEBOUNCE_MS);
  ctx.onDispose(() => debouncedInput.dispose());
  const search = computed(() =>
    debouncedInput.value === searchInput.value ? searchInput.value : ''
  );
  const showSearch = signal(false);
  const clearSearch = (): void => {
    searchInput.set('');
    debouncedInput.cancel();
    showSearch.set(false);
  };

  return {
    search,
    /** The find bar is open. */
    showSearch,
    /** What the find bar holds; `search` follows it 250 ms later. */
    searchInput,
    /** Open or close the find bar; a close clears it. */
    toggleSearch(): void {
      if (showSearch.peek()) {
        searchInput.set('');
        debouncedInput.cancel();
      }
      showSearch.set(!showSearch.peek());
    },
    setShowSearch(show: boolean): void {
      showSearch.set(show);
    },
    /** A key in the find bar; an empty input clears the search at once. */
    setSearchInput(value: string): void {
      searchInput.set(value);
      if (!value) debouncedInput.cancel();
    },
    /** Search now (Enter in the find bar), or with an empty term clear it. */
    commitSearch(term: string): void {
      if (term) debouncedInput.flush();
      else debouncedInput.cancel();
    },
    /** Search for `term` now, with no wait (a test, a command). */
    setSearch(term: string): void {
      searchInput.set(term);
      debouncedInput.flush();
    },
    clearSearch
  };
}

/** What the term matches in the loaded rows, over every page and on the shown one. */
export function createGridMatches({
  search,
  rows,
  ordered,
  displayColumns,
  drawnOf,
  pages: { pageSize, pageCount, startIndex, pageIndexes }
}: {
  search: ReadSignal<string>;
  rows: ReadSignal<TabularPayload['rows']>;
  /** Every loaded row index in the sort's order. */
  ordered: ReadSignal<readonly number[]>;
  /** The columns as the grid shows them. */
  displayColumns: ReadSignal<readonly SqlColumn[]>;
  /** The text a cell of a column draws, when it is not the stored one. */
  drawnOf: ReadSignal<(ordinal: number) => DrawnTextOf | null>;
  pages: {
    pageSize: ReadSignal<number>;
    pageCount: ReadSignal<number>;
    /** The page's first place in the shown order. */
    startIndex: ReadSignal<number>;
    pageIndexes: ReadSignal<readonly number[]>;
  };
}) {
  /** The rows the search matches, or `null` with no search. */
  const matched = computed<ReadonlySet<number> | null>(() =>
    search.value.trim() === ''
      ? null
      : new Set(matchingRowIndexes(rows.value, ordered.value, search.value, drawnOf.value))
  );
  /** How many matching rows the pages before this one hold: the find bar counts every page. */
  const matchesBefore = computed(() => {
    const hits = matched.value;
    if (!hits) return 0;
    const all = ordered.value;
    let count = 0;
    for (let i = 0; i < startIndex.value; i++) if (hits.has(all[i]!)) count++;
    return count;
  });
  /** The matching columns of each row of the page, by its offset, in the shown column order. */
  const pageMatches = computed(() => {
    const out = new Map<number, Set<number>>();
    const needle = search.value.trim().toLowerCase();
    if (needle === '') return out;
    const shown = displayColumns.value;
    const drawn = drawnOf.value;
    pageIndexes.value.forEach((rowIndex, offset) => {
      const row = rows.value[rowIndex];
      if (!row) return;
      const hits = new Set<number>();
      shown.forEach((column, colIndex) => {
        if (cellMatches(row[column.ordinal] ?? null, needle, drawn(column.ordinal))) {
          hits.add(colIndex);
        }
      });
      if (hits.size > 0) out.set(offset, hits);
    });
    return out;
  });

  return {
    /** How many loaded rows the search matches; every loaded row with no search. */
    matchCount: computed(() => matched.value?.size ?? rows.value.length),
    /** The rows the search does not match, dimmed; `null` with no search. */
    dimmed: computed<ReadonlySet<number> | null>(() => {
      const hits = matched.value;
      if (!hits) return null;
      return new Set(ordered.value.filter((index) => !hits.has(index)));
    }),
    /** The matching columns of each row of the page, by its offset. */
    pageMatches,
    /** The matches on the pages before this one. */
    matchesBefore,
    /** The page with a match after (`next`) or before (`prev`) `fromPage`, or `null`. */
    findPageWithMatch(fromPage: number, direction: 'next' | 'prev'): number | null {
      const hits = matched.peek();
      if (!hits || hits.size === 0) return null;
      const size = pageSize.peek();
      const all = ordered.peek();
      const pages = pageCount.peek();
      for (let step = 1; step <= pages; step++) {
        const candidate =
          direction === 'next'
            ? ((fromPage - 1 + step) % pages) + 1
            : ((fromPage - 1 - step + pages * 2) % pages) + 1;
        const slice = all.slice((candidate - 1) * size, candidate * size);
        if (slice.some((index) => hits.has(index))) return candidate;
      }
      return null;
    }
  };
}
