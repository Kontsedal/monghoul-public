/**
 * The TableView controller: `createTestController` with a fake `searchWorker`. State is signals
 * and commands, driven directly. The search worker never replies, so the synchronous match
 * fallback runs; a case that wants the index path calls the captured `reply()` itself.
 * `estimateExpandedHeight`, `getSortValue` and `getCellDisplayText` are pure functions and are
 * tested below. All fixtures are module constants: a fresh literal per call changes identity and
 * can loop an effect until the heap runs out.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { createPendingWrites } from '@renderer/platform/services/pendingWrites';
import { buildSearchIndex, type SearchIndex } from '@renderer/results/values/searchUtils';
import {
  estimateExpandedHeight,
  getCellDisplayText,
  getSortValue,
  tableViewController
} from '@renderer/results/views/tableView/tableView.controller';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const SEARCH_SETTLE = 250;
const TABLE_CONFIG_SETTLE = 500;

// A fake `deps.searchWorker` that never replies, so matching falls back to the synchronous path.
function makeSearchWorker() {
  const builds: { docs: unknown[]; released: boolean; reply: (i: SearchIndex) => void }[] = [];
  return {
    builds,
    searchWorker: {
      build: (docs: unknown[], onReady: (i: SearchIndex) => void) => {
        const rec = {
          docs,
          released: false,
          reply: (i: SearchIndex) => {
            if (!rec.released) onReady(i);
          }
        };
        builds.push(rec);
        return () => {
          rec.released = true;
        };
      }
    }
  };
}

const sampleDocs = [
  { _id: { $oid: 'aaa' }, name: 'Alice', age: 30 },
  { _id: { $oid: 'bbb' }, name: 'Bob', age: 25 },
  { _id: { $oid: 'ccc' }, name: 'Charlie', age: 35 }
];

const SIX_DOCS = [0, 1, 2, 3, 4, 5].map((i) => ({ _id: { $oid: String(i) }, name: `alpha${i}` }));

// Page 1 (size 3) holds apples, with no 'target' match. Page 2 holds the lone 'target'.
const PAGED = [
  { name: 'apple' },
  { name: 'apple' },
  { name: 'apple' },
  { name: 'banana' },
  { name: 'target' },
  { name: 'banana' }
];

const NAME_CITY = [
  { _id: '1', name: 'Alice', city: 'NYC' },
  { _id: '2', name: 'Bob', city: 'LA' }
];

const THREE_NAMED = [
  { _id: '1', name: 'Alice' },
  { _id: '2', name: 'Bob' },
  { _id: '3', name: 'Charlie' }
];

interface SetupOverrides {
  data?: unknown;
  currentPage?: number;
  pageSize?: number;
  isSmall?: boolean;
  initialPinnedColumns?: string[];
  initialTableConfig?: {
    sortColumn?: string;
    sortDirection?: 'asc' | 'desc';
    columnWidths?: Record<string, number>;
    pinnedColumns?: string[];
    columnOrder?: string[];
  };
}

function setup(overrides: SetupOverrides = {}) {
  const { searchWorker, builds } = makeSearchWorker();
  const pendingWrites = createPendingWrites();
  const c = createTestController(tableViewController, {
    deps: { searchWorker, pendingWrites } as never,
    props: {
      data: 'data' in overrides ? overrides.data : sampleDocs,
      currentPage: overrides.currentPage ?? 1,
      pageSize: overrides.pageSize ?? 50,
      isSmall: overrides.isSmall ?? false,
      initialPinnedColumns: overrides.initialPinnedColumns,
      initialTableConfig: overrides.initialTableConfig
    }
  });
  return { c, builds, pendingWrites };
}

describe('getSortValue', () => {
  it('returns numbers as-is', () => {
    expect(getSortValue(42)).toBe(42);
  });

  it('returns strings as-is', () => {
    expect(getSortValue('hello')).toBe('hello');
  });

  it('returns booleans as-is', () => {
    expect(getSortValue(true)).toBe(true);
  });

  it('extracts $oid value', () => {
    expect(getSortValue({ $oid: 'abc123' })).toBe('abc123');
  });

  it('extracts $numberLong as number', () => {
    expect(getSortValue({ $numberLong: '999' })).toBe(999);
  });

  it('extracts $date value', () => {
    const date = '2024-01-01T00:00:00Z';
    const result = getSortValue({ $date: date });
    expect(result).toBe(date);
  });

  it('returns null for null/undefined', () => {
    expect(getSortValue(null)).toBeNull();
    expect(getSortValue(undefined)).toBeNull();
  });
});

/**
 * The estimate depends on the density it is drawn at, the depth the tree expands to, the grid's
 * height as a ceiling, and a child limit that keeps a 100k-element array cheap to answer.
 */
describe('estimateExpandedHeight', () => {
  it('returns minimum for null', () => {
    expect(estimateExpandedHeight(null)).toBeGreaterThan(0);
  });

  it('returns larger height for objects with many keys', () => {
    const small = estimateExpandedHeight({ a: 1 });
    const large = estimateExpandedHeight({ a: 1, b: 2, c: 3, d: 4, e: 5 });
    expect(large).toBeGreaterThan(small);
  });

  it('returns larger height for arrays', () => {
    const small = estimateExpandedHeight([1]);
    const large = estimateExpandedHeight([1, 2, 3, 4, 5]);
    expect(large).toBeGreaterThan(small);
  });

  it('charges the compact row height when the panel is drawn compact', () => {
    const value = { a: 1, b: 2, c: 3, d: 4 };
    // 5 rows: 51px chrome + 5 x 28 = 191 normal, + 5 x 24 = 171 compact.
    expect(estimateExpandedHeight(value, { viewportHeight: 900 })).toBe(191);
    expect(estimateExpandedHeight(value, { isSmall: true, viewportHeight: 900 })).toBe(171);
  });

  it('counts the grandchildren the tree opens by default, and stops there', () => {
    const opts = { viewportHeight: 900 };
    const one = estimateExpandedHeight({ a: { b: 1 } }, opts);
    const three = estimateExpandedHeight({ a: { b: 1, c: 2, d: 3 } }, opts);
    expect(three).toBeGreaterThan(one);
    // A great-grandchild is rendered COLLAPSED, so it costs its own row and nothing more.
    const deep = estimateExpandedHeight({ a: { b: { c: 1, d: 2, e: 3, f: 4 } } }, opts);
    expect(deep).toBe(estimateExpandedHeight({ a: { b: { c: 1 } } }, opts));
  });

  it('caps against the grid viewport rather than a constant', () => {
    const value = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`k${i}`, i]));
    // 21 rows = 639px of content: it fits a tall grid whole, and is cut to 60% of a short one.
    expect(estimateExpandedHeight(value, { viewportHeight: 1200 })).toBe(639);
    expect(estimateExpandedHeight(value, { viewportHeight: 300 })).toBe(180);
  });

  it('answers a huge array without walking it', () => {
    const huge = Array.from({ length: 100_000 }, (_, i) => ({ i }));
    // 50 children plus the "Show N more" row is all the tree renders, so the grid-height limit
    // decides.
    expect(estimateExpandedHeight(huge, { viewportHeight: 900 })).toBe(540);
  });
});

describe('getCellDisplayText', () => {
  it('returns quoted string values', () => {
    expect(getCellDisplayText('hello')).toBe('"hello"');
  });

  it('returns number as string', () => {
    expect(getCellDisplayText(42)).toBe('42');
  });

  it('returns "null" for null', () => {
    expect(getCellDisplayText(null)).toBe('null');
  });

  it('returns summary for objects', () => {
    const result = getCellDisplayText({ name: 'test' });
    expect(result.length).toBeGreaterThan(0);
  });
});

describe('tableViewController', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('computes columns from data (_id first)', () => {
    const { c } = setup();
    expect(c.api.columns.value).toContain('_id');
    expect(c.api.columns.value).toContain('name');
    expect(c.api.columns.value).toContain('age');
    expect(c.api.columns.value[0]).toBe('_id');
    c.dispose();
  });

  it('computes the document count', () => {
    const { c } = setup();
    expect(c.api.documents.value).toHaveLength(3);
    c.dispose();
  });

  it('initializes with empty search', () => {
    const { c } = setup();
    expect(c.api.searchInput.value).toBe('');
    expect(c.api.searchTerm.value).toBe('');
    expect(c.api.searchMode.value).toEqual({ mode: 'none' });
    c.dispose();
  });

  describe('sorting', () => {
    it('sorts by column ascending', () => {
      const { c } = setup();
      c.api.handleSort('name');
      expect(c.api.sortState.value).toEqual({ column: 'name', direction: 'asc' });
      expect(c.api.sortedDocs.value.map((d) => d['name'])).toEqual(['Alice', 'Bob', 'Charlie']);
      c.dispose();
    });

    it('toggles to descending on a second sort', () => {
      const { c } = setup();
      c.api.handleSort('name');
      c.api.handleSort('name');
      expect(c.api.sortState.value!.direction).toBe('desc');
      expect(c.api.sortedDocs.value.map((d) => d['name'])).toEqual(['Charlie', 'Bob', 'Alice']);
      c.dispose();
    });

    it('clears sort on a third sort', () => {
      const { c } = setup();
      c.api.handleSort('name');
      c.api.handleSort('name');
      c.api.handleSort('name');
      expect(c.api.sortState.value).toBeNull();
      c.dispose();
    });

    it('seeds sort from initialTableConfig', () => {
      const { c } = setup({ initialTableConfig: { sortColumn: 'name', sortDirection: 'desc' } });
      expect(c.api.sortState.value).toEqual({ column: 'name', direction: 'desc' });
      c.dispose();
    });
  });

  describe('column pinning', () => {
    it('toggles a column pin', () => {
      const { c } = setup();
      expect(c.api.pinnedColumns.value.size).toBe(0);
      c.api.togglePinColumn('name');
      expect(c.api.pinnedColumns.value.has('name')).toBe(true);
      c.api.togglePinColumn('name');
      expect(c.api.pinnedColumns.value.has('name')).toBe(false);
      c.dispose();
    });

    it('seeds from initialPinnedColumns, with initialTableConfig taking precedence', () => {
      const { c } = setup({ initialPinnedColumns: ['name'] });
      expect(c.api.pinnedColumns.value.has('name')).toBe(true);
      c.dispose();

      const { c: c2 } = setup({
        initialPinnedColumns: ['name'],
        initialTableConfig: { pinnedColumns: ['age'] }
      });
      expect(c2.api.pinnedColumns.value.has('age')).toBe(true);
      expect(c2.api.pinnedColumns.value.has('name')).toBe(false);
      c2.dispose();
    });

    it('notifies onPinnedColumnsChange on toggle', () => {
      const onPinnedColumnsChange = vi.fn();
      const { c } = setup();
      c.api.setOnPinnedColumnsChange(onPinnedColumnsChange);
      c.api.togglePinColumn('name');
      expect(onPinnedColumnsChange).toHaveBeenCalledWith(['name']);
      c.dispose();
    });
  });

  describe('column order (merge computed — the :337-348 effect dies)', () => {
    it('captures a drag reorder and appends later-discovered columns after it', () => {
      const data = [
        { _id: '1', name: 'a', age: 1 },
        { _id: '2', email: 'b' }
      ];
      const { c } = setup({ data, pageSize: 1, currentPage: 1 });
      expect(c.api.columnOrder.value).toEqual(['_id', 'age', 'name']); // sorted, _id first

      // The view's drag updater returns a full reordered array.
      c.api.setColumnOrder(['name', '_id', 'age']);
      expect(c.api.columnOrder.value).toEqual(['name', '_id', 'age']);

      // Page 2 reveals 'email' → appended AFTER the user's order.
      c.api.setCurrentPage(2);
      expect(c.api.columnOrder.value).toEqual(['name', '_id', 'age', 'email']);
      c.dispose();
    });
  });

  describe('column widths (override-over-default — the :377-389 seeding effect dies)', () => {
    it('fills the ID-aware default for _id and the plain default for others', () => {
      const { c } = setup();
      const w = c.api.columnWidths.value;
      expect(w.get('_id')).toBe(220); // ID_COL_WIDTH
      expect(w.get('name')).toBe(160); // DEFAULT_COL_WIDTH
      c.dispose();
    });

    it('applies a resize override via setColumnWidths', () => {
      const { c } = setup();
      c.api.setColumnWidths((prev) => {
        const next = new Map(prev);
        next.set('name', 300);
        return next;
      });
      expect(c.api.columnWidths.value.get('name')).toBe(300);
      expect(c.api.columnWidths.value.get('_id')).toBe(220); // unchanged
      c.dispose();
    });

    it('seeds widths from initialTableConfig', () => {
      const { c } = setup({ initialTableConfig: { columnWidths: { name: 250 } } });
      expect(c.api.columnWidths.value.get('name')).toBe(250);
      expect(c.api.columnWidths.value.get('_id')).toBe(220);
      c.dispose();
    });
  });

  describe('column caching across pages', () => {
    it('accumulates columns from different pages', () => {
      const allDocs = [
        { _id: '1', name: 'Alice' },
        { _id: '2', email: 'bob@example.com' }
      ];
      const { c } = setup({ data: allDocs, pageSize: 1, currentPage: 1 });
      expect(c.api.columns.value).toContain('name');

      c.api.setCurrentPage(2);
      expect(c.api.columns.value).toContain('name');
      expect(c.api.columns.value).toContain('email');
      c.dispose();
    });

    it('resets the column cache when data changes', () => {
      const data1 = [{ _id: '1', name: 'Alice' }];
      const data2 = [{ _id: '2', email: 'bob@example.com' }];
      const { c } = setup({ data: data1 });
      expect(c.api.columns.value).toContain('name');
      expect(c.api.columns.value).not.toContain('email');

      c.api.setData(data2);
      expect(c.api.columns.value).toContain('email');
      expect(c.api.columns.value).not.toContain('name');
      c.dispose();
    });
  });

  describe('search debounce', () => {
    it('debounces search input by 250ms', () => {
      const { c } = setup();
      c.api.handleSearchInput('alice');
      expect(c.api.searchMode.value).toEqual({ mode: 'none' });
      vi.advanceTimersByTime(SEARCH_SETTLE);
      expect(c.api.searchMode.value).toEqual({ mode: 'text', term: 'alice' });
      c.dispose();
    });

    it('commits the term immediately on setSearchTerm (Enter-nav flush)', () => {
      const { c } = setup();
      c.api.handleSearchInput('bob');
      expect(c.api.searchMode.value).toEqual({ mode: 'none' });
      c.api.setSearchTerm('bob'); // the frozen view's Enter path
      expect(c.api.searchMode.value).toEqual({ mode: 'text', term: 'bob' });
      c.dispose();
    });

    it('clears the term immediately on an empty input', () => {
      const { c } = setup();
      c.api.handleSearchInput('alice');
      vi.advanceTimersByTime(SEARCH_SETTLE);
      expect(c.api.searchMode.value).toEqual({ mode: 'text', term: 'alice' });

      c.api.handleSearchInput('');
      expect(c.api.searchMode.value).toEqual({ mode: 'none' });
      c.dispose();
    });

    /**
     * The old term must not linger: `debouncedInput` holds the LAST committed term, so typing over
     * a finished search would dim rows for the old term for up to 250ms while the box already shows
     * the new text.
     */
    it('drops the old term the moment a new one is typed over it', () => {
      const { c } = setup();
      c.api.handleSearchInput('alice');
      vi.advanceTimersByTime(SEARCH_SETTLE);
      expect(c.api.searchMode.value).toEqual({ mode: 'text', term: 'alice' });

      c.api.handleSearchInput('b');

      expect(c.api.searchMode.value).toEqual({ mode: 'none' });
      vi.advanceTimersByTime(SEARCH_SETTLE);
      expect(c.api.searchMode.value).toEqual({ mode: 'text', term: 'b' });
      c.dispose();
    });

    it('keeps the committed term while the input is untouched', () => {
      const { c } = setup();
      c.api.handleSearchInput('alice');
      vi.advanceTimersByTime(SEARCH_SETTLE);

      vi.advanceTimersByTime(SEARCH_SETTLE * 4);

      expect(c.api.searchMode.value).toEqual({ mode: 'text', term: 'alice' });
      c.dispose();
    });

    it('clears search on toggle-close', () => {
      const { c } = setup();
      c.api.toggleSearch();
      expect(c.api.showSearch.value).toBe(true);

      c.api.handleSearchInput('test');
      vi.advanceTimersByTime(SEARCH_SETTLE);

      c.api.toggleSearch();
      expect(c.api.showSearch.value).toBe(false);
      expect(c.api.searchInput.value).toBe('');
      expect(c.api.searchMode.value).toEqual({ mode: 'none' });
      c.dispose();
    });
  });

  describe('search matching', () => {
    it('dims non-matching rows via the synchronous fallback (worker never replies)', () => {
      const { c } = setup({ data: THREE_NAMED });
      c.api.handleSearchInput('alice');
      vi.advanceTimersByTime(SEARCH_SETTLE);

      expect(c.api.dimmedOriginalIndices.value).not.toBeNull();
      expect(c.api.dimmedOriginalIndices.value!.has(0)).toBe(false); // Alice matches
      expect(c.api.dimmedOriginalIndices.value!.has(1)).toBe(true); // Bob dimmed
      expect(c.api.dimmedOriginalIndices.value!.has(2)).toBe(true); // Charlie dimmed
      c.dispose();
    });

    it('search match count reflects matches', () => {
      const docs = [
        { _id: '1', name: 'Alice' },
        { _id: '2', name: 'Alice Jr' },
        { _id: '3', name: 'Bob' }
      ];
      const { c } = setup({ data: docs });
      c.api.handleSearchInput('alice');
      vi.advanceTimersByTime(SEARCH_SETTLE);
      expect(c.api.searchMatchCount.value).toBe(2);
      c.dispose();
    });

    // The count covers every page. A count of this page alone would say `No matches` on page 1 and
    // hide the arrows.
    it('counts the matches of every page, and the ones before this page', () => {
      const { c } = setup({ data: PAGED, pageSize: 3, currentPage: 1 });
      c.api.handleSearchInput('target');
      vi.advanceTimersByTime(SEARCH_SETTLE);
      expect(c.api.matchingDisplayIndices.value).toEqual([]);
      expect(c.api.searchMatchCount.value).toBe(1);
      expect(c.api.matchesBefore.value).toBe(0);
      c.dispose();

      const two = setup({ data: [...PAGED, { name: 'target' }], pageSize: 3, currentPage: 3 });
      two.c.api.handleSearchInput('target');
      vi.advanceTimersByTime(SEARCH_SETTLE);
      expect(two.c.api.searchMatchCount.value).toBe(2);
      expect(two.c.api.matchesBefore.value).toBe(1);
      two.c.dispose();
    });

    it('counts every page from the search index once the worker replies', () => {
      const { c, builds } = setup({ data: PAGED, pageSize: 3, currentPage: 1 });
      c.api.handleSearchInput('banana');
      vi.advanceTimersByTime(SEARCH_SETTLE);
      builds[builds.length - 1]!.reply(buildSearchIndex(PAGED));
      expect(c.api.searchMatchCount.value).toBe(2);
      expect(c.api.matchingDisplayIndices.value).toEqual([]);
      c.dispose();
    });

    it('returns stable string keys for search matches', () => {
      const { c } = setup({ data: NAME_CITY });
      c.api.handleSearchInput('alice');
      vi.advanceTimersByTime(SEARCH_SETTLE);
      expect(c.api.cellMatchKeys.value.size).toBeGreaterThan(0);
      const firstKey = c.api.cellMatchKeys.value.values().next().value;
      expect(typeof firstKey).toBe('string');
      c.dispose();
    });

    it('returns an empty cellMatchKeys map when not searching', () => {
      const { c } = setup({ data: [{ _id: '1', name: 'Alice' }] });
      expect(c.api.cellMatchKeys.value.size).toBe(0);
      c.dispose();
    });

    it('uses the search index when the worker replies (matches() drives dimming)', () => {
      const { c, builds } = setup();
      c.api.handleSearchInput('charlie');
      vi.advanceTimersByTime(SEARCH_SETTLE);
      expect(builds.length).toBeGreaterThan(0);

      builds[builds.length - 1]!.reply(buildSearchIndex(sampleDocs));
      expect(c.api.dimmedOriginalIndices.value?.has(0)).toBe(true); // Alice dimmed
      expect(c.api.dimmedOriginalIndices.value?.has(1)).toBe(true); // Bob dimmed
      expect(c.api.dimmedOriginalIndices.value?.has(2)).toBe(false); // Charlie matches
      c.dispose();
    });

    it('findPageWithMatchCb finds the next page holding a match', () => {
      const { c } = setup({ data: PAGED, pageSize: 3, currentPage: 1 });
      c.api.setOnPageChange(() => {});
      c.api.toggleSearch();
      c.api.handleSearchInput('target');
      vi.advanceTimersByTime(SEARCH_SETTLE);
      expect(c.api.findPageWithMatchCb(1, 'next')).toBe(2);
      c.dispose();
    });
  });

  describe('expanded rows', () => {
    it('toggles a row expansion', () => {
      const { c } = setup();
      c.api.toggleRowExpansion(0, 'name', 'x');
      expect(c.api.expandedRows.value.has(0)).toBe(true);
      c.api.toggleRowExpansion(0, 'name', 'x');
      expect(c.api.expandedRows.value.has(0)).toBe(false);
      c.dispose();
    });

    it('setExpandedHeights moves expandedHeights ALONE (the panel-resize solo)', () => {
      const { c } = setup();
      c.api.toggleRowExpansion(0, 'name', 'x');
      const rowsBefore = c.api.rowEntries.value;

      c.api.setExpandedHeights((prev) => {
        const next = new Map(prev);
        next.set(0, 300);
        return next;
      });

      expect(c.api.expandedHeights.value.get(0)).toBe(300);
      // expandedHeights is NOT a rowEntries input → rowEntries is unchanged (same ref).
      expect(c.api.rowEntries.value).toBe(rowsBefore);
      c.dispose();
    });
  });

  describe('selection helpers', () => {
    it('lists page document indices and resolves selected docs in page order', () => {
      const { c } = setup();
      expect(c.api.pageDocumentIndices.value).toEqual([0, 1, 2]);
      expect(c.api.getSelectedDocs(new Set([2, 0]))).toEqual([sampleDocs[0], sampleDocs[2]]);
      // Indices off this page are ignored.
      expect(c.api.getSelectedDocs(new Set([99]))).toEqual([]);
      c.dispose();
    });
  });

  describe('page/sort reset transition', () => {
    it('re-seeds (clears) expanded and CLEARS search on a user page change (flag unset)', () => {
      const { c } = setup({ data: SIX_DOCS, pageSize: 3 });
      c.api.toggleSearch();
      c.api.handleSearchInput('alpha');
      vi.advanceTimersByTime(SEARCH_SETTLE);
      expect(c.api.searchMode.value).toEqual({ mode: 'text', term: 'alpha' });
      c.api.toggleRowExpansion(0, 'name', 'x');
      expect(c.api.expandedRows.value.size).toBe(1);

      // A plain page change (the bridge's layout push, flag unset).
      c.api.setCurrentPage(2);

      expect(c.api.expandedRows.value.size).toBe(0); // expanded cleared (unconditional)
      expect(c.api.searchInput.value).toBe(''); // search cleared (user page change)
      expect(c.api.showSearch.value).toBe(false);
      expect(c.api.searchMode.value).toEqual({ mode: 'none' });
      c.dispose();
    });

    it('clears expanded but PRESERVES search on a search-nav page change (flag armed)', () => {
      const { c } = setup({ data: SIX_DOCS, pageSize: 3 });
      c.api.toggleSearch();
      c.api.handleSearchInput('alpha');
      vi.advanceTimersByTime(SEARCH_SETTLE);
      c.api.toggleRowExpansion(0, 'name', 'x');

      // The bridge reads pendingSearchNavRef.current !== null and pushes it BEFORE currentPage.
      c.api.setSearchNavPending(true);
      c.api.setCurrentPage(2);

      expect(c.api.expandedRows.value.size).toBe(0); // expanded still cleared (unconditional)
      expect(c.api.searchInput.value).toBe('alpha'); // search PRESERVED (search-nav)
      expect(c.api.showSearch.value).toBe(true);
      expect(c.api.searchMode.value).toEqual({ mode: 'text', term: 'alpha' });
      c.dispose();
    });

    it('consumes the one-shot flag: a plain page change after a search-nav clears search', () => {
      const { c } = setup({ data: SIX_DOCS, pageSize: 3 });
      c.api.toggleSearch();
      c.api.handleSearchInput('alpha');
      vi.advanceTimersByTime(SEARCH_SETTLE);

      c.api.setSearchNavPending(true);
      c.api.setCurrentPage(2); // search-nav → preserved
      expect(c.api.searchMode.value).toEqual({ mode: 'text', term: 'alpha' });

      c.api.setCurrentPage(3); // flag already consumed → clears
      expect(c.api.searchInput.value).toBe('');
      expect(c.api.searchMode.value).toEqual({ mode: 'none' });
      c.dispose();
    });

    it('clears expanded rows and search on a sort change', () => {
      const { c } = setup({ data: SIX_DOCS, pageSize: 3 });
      c.api.toggleSearch();
      c.api.handleSearchInput('alpha');
      vi.advanceTimersByTime(SEARCH_SETTLE);
      c.api.toggleRowExpansion(0, 'name', 'x');

      c.api.handleSort('name'); // a sort is never a search-nav → clears both
      expect(c.api.expandedRows.value.size).toBe(0);
      expect(c.api.searchInput.value).toBe('');
      expect(c.api.searchMode.value).toEqual({ mode: 'none' });
      c.dispose();
    });
  });

  describe('table-config persist (500ms debounce; FLUSHES on dispose)', () => {
    it('does not persist on construction, and persists the latest config after 500ms', () => {
      const onTableConfigChange = vi.fn();
      const { c } = setup();
      c.api.setOnTableConfigChange(onTableConfigChange);

      // Construction did not persist.
      vi.advanceTimersByTime(TABLE_CONFIG_SETTLE);
      expect(onTableConfigChange).not.toHaveBeenCalled();

      c.api.togglePinColumn('name');
      c.api.togglePinColumn('age'); // rapid — coalesced to one settle
      expect(onTableConfigChange).not.toHaveBeenCalled();

      vi.advanceTimersByTime(TABLE_CONFIG_SETTLE);
      expect(onTableConfigChange).toHaveBeenCalledTimes(1);
      expect(onTableConfigChange).toHaveBeenCalledWith(
        expect.objectContaining({ pinnedColumns: ['name', 'age'] })
      );
      c.dispose();
    });

    it('flushes a pending persist on dispose, so the write lands', () => {
      const onTableConfigChange = vi.fn();
      const { c } = setup();
      c.api.setOnTableConfigChange(onTableConfigChange);

      c.api.togglePinColumn('name'); // pending persist
      expect(onTableConfigChange).not.toHaveBeenCalled(); // still debouncing

      c.dispose(); // within the 500ms window — flush lands the write (the OPPOSITE of TreeView)
      expect(onTableConfigChange).toHaveBeenCalledTimes(1);
      expect(onTableConfigChange).toHaveBeenCalledWith(
        expect.objectContaining({ pinnedColumns: ['name'] })
      );
    });

    /**
     * The dispose flush above never runs for a QUIT — closing a window destroys the webview with
     * React still mounted. The close path drains the registry instead
     * (`platform/services/pendingWrites.ts`).
     */
    it('writes a pending config when the close path drains, with no dispose involved', async () => {
      const onTableConfigChange = vi.fn();
      const { c, pendingWrites } = setup();
      c.api.setOnTableConfigChange(onTableConfigChange);

      c.api.togglePinColumn('name'); // pending persist
      expect(onTableConfigChange).not.toHaveBeenCalled(); // still debouncing

      await pendingWrites.drain();

      expect(onTableConfigChange).toHaveBeenCalledTimes(1);
      expect(onTableConfigChange).toHaveBeenCalledWith(
        expect.objectContaining({ pinnedColumns: ['name'] })
      );
      c.dispose();
    });

    it('waits for the write the hub returns rather than merely starting it', async () => {
      // The whole point on the quit path: the window is destroyed the moment the handler
      // resolves, so a drain that returned before the mutation settled would land nothing.
      let settle: (() => void) | undefined;
      const onTableConfigChange = vi.fn(
        () =>
          new Promise<void>((resolve) => {
            settle = resolve;
          })
      );
      const { c, pendingWrites } = setup();
      c.api.setOnTableConfigChange(onTableConfigChange);

      c.api.togglePinColumn('name');

      let drained = false;
      const draining = pendingWrites.drain().then(() => {
        drained = true;
      });
      await Promise.resolve();
      expect(drained).toBe(false); // still waiting on the write

      settle?.();
      await draining;
      expect(drained).toBe(true);
      c.dispose();
    });

    it('writes nothing on a drain with no change pending', async () => {
      const onTableConfigChange = vi.fn();
      const { c, pendingWrites } = setup();
      c.api.setOnTableConfigChange(onTableConfigChange);

      await pendingWrites.drain();

      expect(onTableConfigChange).not.toHaveBeenCalled();
      c.dispose();
    });

    it('stops being drained once disposed', async () => {
      const onTableConfigChange = vi.fn();
      const { c, pendingWrites } = setup();
      c.api.setOnTableConfigChange(onTableConfigChange);

      c.api.togglePinColumn('name');
      c.dispose();
      expect(onTableConfigChange).toHaveBeenCalledTimes(1); // the dispose flush

      await pendingWrites.drain();

      expect(onTableConfigChange).toHaveBeenCalledTimes(1);
    });

    it('flushes nothing on dispose when no change is pending', () => {
      const onTableConfigChange = vi.fn();
      const { c } = setup();
      c.api.setOnTableConfigChange(onTableConfigChange);
      c.dispose(); // nothing pending → flush() is a no-op
      expect(onTableConfigChange).not.toHaveBeenCalled();
    });

    it('does NOT persist on a page turn that reveals no new columns (columnOrder memo)', () => {
      // rawColumns re-mints a fresh array on every page turn; with no pins `columns` returns the
      // stable columnOrder ref, so only the columnOrder stability memo stops the snapshot (and thus
      // the persist) from churning.
      const onTableConfigChange = vi.fn();
      const { c } = setup({ data: SIX_DOCS, pageSize: 3 }); // same columns on every page
      c.api.setOnTableConfigChange(onTableConfigChange);
      c.api.setCurrentPage(2);
      vi.advanceTimersByTime(TABLE_CONFIG_SETTLE);
      expect(onTableConfigChange).not.toHaveBeenCalled();
      c.dispose();
    });

    it('does NOT persist on a page turn WITH pinned columns (columnWidths mapsEqual memo)', () => {
      // With a pin, `columns` re-mints a fresh `[...pinned, ...unpinned]` array each page turn, so
      // `columnWidths` (keyed off `columns`) recomputes. That is the only path that exercises its
      // `mapsEqual` memo. Without it `columnWidths` churns identity, the snapshot churns, and the
      // persist over-fires on a mere page turn.
      const onTableConfigChange = vi.fn();
      const { c } = setup({
        data: SIX_DOCS,
        pageSize: 3,
        initialTableConfig: { pinnedColumns: ['name'] }
      });
      c.api.setOnTableConfigChange(onTableConfigChange);
      c.api.setCurrentPage(2);
      vi.advanceTimersByTime(TABLE_CONFIG_SETTLE);
      expect(onTableConfigChange).not.toHaveBeenCalled();
      c.dispose();
    });

    it('persists on a page turn that reveals new columns — order and widths grow', () => {
      const data = [
        { _id: '1', name: 'a' },
        { _id: '2', email: 'b' }
      ];
      const onTableConfigChange = vi.fn();
      const { c } = setup({ data, pageSize: 1, currentPage: 1 });
      c.api.setOnTableConfigChange(onTableConfigChange);
      c.api.setCurrentPage(2); // page 2 reveals 'email'
      vi.advanceTimersByTime(TABLE_CONFIG_SETTLE);
      expect(onTableConfigChange).toHaveBeenCalledTimes(1);
      expect(onTableConfigChange).toHaveBeenCalledWith(
        expect.objectContaining({ columnOrder: ['_id', 'email', 'name'] })
      );
      c.dispose();
    });
  });
});

describe('tableViewController: sort order, pins, shapes and the saved layout', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  // Each column holds a missing value, so a sort's NULL rule shows; given in reverse order.
  const MIXED = [
    { _id: '4', n: { $numberLong: '30' }, ok: false, tag: 'delta' },
    { _id: '3', n: null, ok: null, tag: 'b' },
    { _id: '2', n: 5, ok: true, tag: 'Alpha' },
    { _id: '1', n: 100, ok: false, tag: 7 }
  ];
  const ids = (docs: readonly Record<string, unknown>[]) => docs.map((d) => d['_id']);

  it('sorts numbers by value with NULL last, both ways', () => {
    const { c } = setup({ data: MIXED });
    c.api.setSort('n', 'asc');
    expect(ids(c.api.sortedDocs.value)).toEqual(['2', '4', '1', '3']);
    c.api.setSort('n', 'desc');
    expect(ids(c.api.sortedDocs.value)).toEqual(['1', '4', '2', '3']);
    c.api.setSort('n', null);
    expect(c.api.sortState.value).toBeNull();
    expect(ids(c.api.sortedDocs.value)).toEqual(['4', '3', '2', '1']);
    c.dispose();
  });

  it('sorts true before false, and NULL last', () => {
    const { c } = setup({ data: MIXED });
    c.api.setSort('ok', 'asc');
    expect(c.api.sortedDocs.value.map((d) => d['ok'])).toEqual([true, false, false, null]);
    c.api.setSort('ok', 'desc');
    expect(c.api.sortedDocs.value.map((d) => d['ok'])).toEqual([false, false, true, null]);
    c.dispose();
  });

  it('a column of mixed types sorts as text', () => {
    const { c } = setup({ data: MIXED });
    c.api.setSort('tag', 'asc');
    expect(c.api.sortedDocs.value.map((d) => d['tag'])).toEqual([7, 'Alpha', 'b', 'delta']);
    c.dispose();
  });

  it('a saved sort with no direction sorts ascending', () => {
    const { c } = setup({ data: MIXED, initialTableConfig: { sortColumn: 'n' } });
    expect(c.api.sortState.value).toEqual({ column: 'n', direction: 'asc' });
    expect(ids(c.api.sortedDocs.value)[0]).toBe('2');
    c.dispose();
  });

  it('pinned columns come first and stand at the widths before them', () => {
    const { c } = setup({ data: NAME_CITY });
    expect(c.api.lastPinnedColumn.value).toBeNull();
    c.api.togglePinColumn('name');
    c.api.togglePinColumn('city');
    expect(c.api.columns.value).toEqual(['city', 'name', '_id']);
    const index = c.api.idxWidth.value;
    const cityWidth = c.api.columnWidths.value.get('city')!;
    expect(c.api.pinnedLeftOffsets.value).toEqual(
      new Map([
        ['city', index],
        ['name', index + cityWidth]
      ])
    );
    expect(c.api.lastPinnedColumn.value).toBe('name');
    // A compact panel has a narrower index column, and the offsets follow.
    c.api.setIsSmall(true);
    expect(c.api.pinnedLeftOffsets.value.get('city')).toBe(c.api.idxWidth.value);
    expect(c.api.idxWidth.value).toBeLessThan(index);
    c.dispose();
  });

  it('one document is one row; a value that is no document is no row', () => {
    const one = setup({ data: { _id: 'x', name: 'Solo' } });
    expect(one.c.api.documents.value).toEqual([{ _id: 'x', name: 'Solo' }]);
    one.c.dispose();
    const scalar = setup({ data: 42 });
    expect(scalar.c.api.documents.value).toEqual([]);
    expect(scalar.c.api.columns.value).toEqual([]);
    scalar.c.dispose();
  });

  it('a row collapsed again forgets its measured height; another row keeps its own', () => {
    const { c } = setup({ data: THREE_NAMED });
    c.api.toggleRowExpansion(0, 'name', 'Alice');
    c.api.toggleRowExpansion(1, 'name', 'Bob');
    c.api.setExpandedHeights(
      () =>
        new Map([
          [0, 120],
          [1, 80]
        ])
    );
    c.api.toggleRowExpansion(0, 'name', 'Alice');
    expect([...c.api.expandedRows.value.keys()]).toEqual([1]);
    expect(c.api.expandedHeights.value).toEqual(new Map([[1, 80]]));
    // The expanded row shows the document's value, not the one the click passed.
    const expanded = c.api.rowEntries.value.find((entry) => entry.type === 'expanded');
    expect(expanded).toMatchObject({ originalIndex: 1, value: 'Bob' });
    c.api.setExpandedRows(() => new Map());
    expect(c.api.rowEntries.value.every((entry) => entry.type === 'data')).toBe(true);
    c.dispose();
  });

  it('a layout save that fails leaves no error behind, and the next change saves again', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    const { c, pendingWrites } = setup({ data: NAME_CITY });
    // A plain function: a spy would hold each promise it returned, and so handle the rejection.
    const saved: unknown[] = [];
    const save = async (config: unknown) => {
      saved.push(config);
      throw new Error('sidecar gone');
    };
    c.api.setOnTableConfigChange(save);
    c.api.handleSort('name');
    await vi.advanceTimersByTimeAsync(TABLE_CONFIG_SETTLE);
    expect(saved).toHaveLength(1);
    c.api.handleSort('name');
    await vi.advanceTimersByTimeAsync(TABLE_CONFIG_SETTLE);
    expect(saved.at(-1)).toMatchObject({ sortColumn: 'name', sortDirection: 'desc' });
    // The close path waits for the last write, which failed, and still ends.
    await expect(pendingWrites.drain()).resolves.toBeUndefined();
    c.dispose();
    // Node reports an unhandled rejection after the microtasks of the turn it happened in.
    vi.useRealTimers();
    await new Promise((resolve) => setTimeout(resolve, 0));
    process.off('unhandledRejection', unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });
});
