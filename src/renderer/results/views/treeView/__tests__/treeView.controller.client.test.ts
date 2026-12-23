/**
 * The TreeView controller: `createTestController` with a fake `kv` and a fake `searchWorker`.
 * State is signals and commands, driven directly. The search worker never replies, so the
 * synchronous match fallback runs; a case that wants the index path calls `reply()` itself.
 * `flattenDocuments` is a pure function and is tested below. A page or size change re-seeds
 * `expandedPaths` and clears search unconditionally. All fixtures are module constants: a fresh
 * literal per call changes identity and can loop an effect until the heap runs out.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { createPendingWrites } from '@renderer/platform/services/pendingWrites';
import { buildSearchIndex, type SearchIndex } from '@renderer/results/values/searchUtils';
import {
  flattenDocuments,
  treeViewController
} from '@renderer/results/views/treeView/treeView.controller';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const SEARCH_SETTLE = 250;
const TREE_CONFIG_SETTLE = 500;

function makeKv(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    get: (k: string) => store.get(k) ?? null,
    set: (k: string, v: string | null) => {
      if (v === null) store.delete(k);
      else store.set(k, v);
    }
  };
}

// Never replies, so the synchronous match fallback runs. A case that wants the index path calls
// `reply()` itself (a no-op after release, like the real capability's guard).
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
  { _id: { $oid: 'aaa' }, name: 'Alice', address: { city: 'NYC', zip: '10001' }, tags: ['a', 'b'] },
  { _id: { $oid: 'bbb' }, name: 'Bob', address: { city: 'LA' } },
  { _id: { $oid: 'ccc' }, name: 'Charlie', notes: 'test search match' }
];

// 6 docs for the cross-page-nav pins: page 1 (size 3) is all 'apple' (no match for 'target'),
// page 2 holds the lone 'target', so findPageWithMatch(1, 'next') resolves to page 2.
const PAGED = [
  { name: 'apple' },
  { name: 'apple' },
  { name: 'apple' },
  { name: 'banana' },
  { name: 'target' },
  { name: 'banana' }
];

// A `findOne` result: one object, no array around it. Its rows hang off the empty root, so
// every path carries a leading dot ('.address', '.address.city') — which is the convention the
// expand-all and auto-expand arms have to speak too.
const SOLO = {
  name: 'Alice',
  address: { city: 'NYC', zip: '10001' },
  tags: ['a', 'b']
};

interface SetupOverrides {
  data?: unknown;
  currentPage?: number;
  pageSize?: number;
  initialTreeConfig?: { keyColWidth?: number };
  kv?: Record<string, string>;
}

function setup(overrides: SetupOverrides = {}) {
  const kv = makeKv(overrides.kv);
  const { searchWorker, builds } = makeSearchWorker();
  const pendingWrites = createPendingWrites();
  const c = createTestController(treeViewController, {
    deps: { kv, searchWorker, pendingWrites } as never,
    props: {
      data: 'data' in overrides ? overrides.data : sampleDocs,
      currentPage: overrides.currentPage ?? 1,
      pageSize: overrides.pageSize ?? 50,
      initialTreeConfig: overrides.initialTreeConfig
    }
  });
  return { c, kv, builds, pendingWrites };
}

describe('flattenDocuments (pure function)', () => {
  it('returns empty for null data', () => {
    expect(flattenDocuments(null, new Set(), 0, 50, { mode: 'none' })).toEqual([]);
  });

  it('creates document headers for array data', () => {
    const rows = flattenDocuments(sampleDocs, new Set(), 0, 50, { mode: 'none' });
    const headers = rows.filter((r) => r.kind === 'document-header');
    expect(headers).toHaveLength(3);
    expect(headers[0]!.documentIndex).toBe(0);
    expect(headers[1]!.documentIndex).toBe(1);
    expect(headers[2]!.documentIndex).toBe(2);
  });

  it('shows fields when document is expanded', () => {
    const expanded = new Set(['doc[0]']);
    const rows = flattenDocuments(sampleDocs, expanded, 0, 50, { mode: 'none' });
    const doc0Fields = rows.filter((r) => r.documentIndex === 0 && r.kind === 'field');
    const fieldNames = doc0Fields.map((r) => r.keyName);
    expect(fieldNames).toContain('_id');
    expect(fieldNames).toContain('name');
    expect(fieldNames).toContain('address');
    expect(fieldNames).toContain('tags');
  });

  it('shows nested fields when path is expanded', () => {
    const expanded = new Set(['doc[0]', 'doc[0].address']);
    const rows = flattenDocuments(sampleDocs, expanded, 0, 50, { mode: 'none' });
    const nested = rows.filter((r) => r.path.startsWith('doc[0].address.'));
    expect(nested.some((r) => r.keyName === 'city')).toBe(true);
    expect(nested.some((r) => r.keyName === 'zip')).toBe(true);
  });

  it('respects pagination', () => {
    // page 2 with pageSize 2: startIndex=1*2=2, so only doc[2]
    const rows = flattenDocuments(sampleDocs, new Set(), 2, 2, { mode: 'none' });
    const headers = rows.filter((r) => r.kind === 'document-header');
    expect(headers).toHaveLength(1);
    expect(headers[0]!.documentIndex).toBe(2);
  });

  it('marks matching rows in search mode', () => {
    const expanded = new Set(['doc[2]']);
    const rows = flattenDocuments(sampleDocs, expanded, 0, 50, {
      mode: 'text',
      term: 'search match'
    });
    const highlighted = rows.filter((r) => r.highlighted);
    expect(highlighted.length).toBeGreaterThan(0);
  });

  it('dims non-matching documents in search mode', () => {
    const rows = flattenDocuments(sampleDocs, new Set(), 0, 50, { mode: 'text', term: 'charlie' });
    const dimmed = rows.filter((r) => r.dimmed);
    // docs 0 and 1 should be dimmed (don't match "charlie")
    expect(dimmed.length).toBeGreaterThan(0);
  });

  it('highlights a matching field of a single document, the way it does inside an array', () => {
    const rows = flattenDocuments(SOLO, new Set(['.address']), 0, 50, {
      mode: 'text',
      term: 'nyc'
    });
    // No header row to match on — the single document itself carries the decision down.
    expect(rows.every((r) => r.kind === 'field')).toBe(true);
    expect(rows.find((r) => r.path === '.address.city')?.highlighted).toBe(true);
    expect(rows.every((r) => !r.dimmed)).toBe(true);
  });

  it('dims a single document that holds nothing of the term', () => {
    const rows = flattenDocuments(SOLO, new Set(), 0, 50, { mode: 'text', term: 'zzz' });
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.dimmed && !r.highlighted)).toBe(true);
  });
});

describe('treeViewController', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('seeds the first 3 docs of the page expanded', () => {
    const { c } = setup();
    expect(c.api.expandedPaths.value.has('doc[0]')).toBe(true);
    expect(c.api.expandedPaths.value.has('doc[1]')).toBe(true);
    expect(c.api.expandedPaths.value.has('doc[2]')).toBe(true);
    c.dispose();
  });

  it('lists the page document indices as absolute indices', () => {
    const { c } = setup();
    expect(c.api.pageDocumentIndices.value).toEqual([0, 1, 2]);
    c.dispose();

    const { c: page2 } = setup({ currentPage: 2, pageSize: 2 });
    // Page 2 of size 2 holds only the third document.
    expect(page2.api.pageDocumentIndices.value).toEqual([2]);
    page2.dispose();
  });

  it('has no selectable documents for a single-object result', () => {
    const { c } = setup({ data: { name: 'Alice' } });
    expect(c.api.pageDocumentIndices.value).toEqual([]);
    expect(c.api.getSelectedDocs(new Set([0]))).toEqual([]);
    c.dispose();
  });

  it('resolves selected document indices to documents in page order', () => {
    const { c } = setup();
    expect(c.api.getSelectedDocs(new Set([2, 0]))).toEqual([sampleDocs[0], sampleDocs[2]]);
    // Indices off this page are ignored.
    expect(c.api.getSelectedDocs(new Set([99]))).toEqual([]);
    c.dispose();
  });

  it('produces flat rows from data', () => {
    const { c } = setup();
    expect(c.api.flatRows.value.length).toBeGreaterThan(3); // 3 headers + fields
    c.dispose();
  });

  it('toggles expand/collapse', () => {
    const { c } = setup();
    // doc[0] should be expanded initially
    expect(c.api.expandedPaths.value.has('doc[0]')).toBe(true);

    c.api.onToggle('doc[0]');
    expect(c.api.expandedPaths.value.has('doc[0]')).toBe(false);

    c.api.onToggle('doc[0]');
    expect(c.api.expandedPaths.value.has('doc[0]')).toBe(true);
    c.dispose();
  });

  it('collapses all', () => {
    const { c } = setup();
    expect(c.api.expandedPaths.value.size).toBeGreaterThan(0);

    c.api.onCollapseAll();
    expect(c.api.expandedPaths.value.size).toBe(0);
    c.dispose();
  });

  it('expands all', () => {
    const { c } = setup();
    c.api.onCollapseAll();
    expect(c.api.expandedPaths.value.size).toBe(0);

    c.api.onExpandAll();
    expect(c.api.expandedPaths.value.size).toBeGreaterThan(3);
    c.dispose();
  });

  it('expands all of a single document on the paths its rows actually have', () => {
    const { c } = setup({ data: SOLO });
    // Nothing is seeded expanded without an array to seed from, so every field starts closed.
    expect(c.api.expandedPaths.value.size).toBe(0);
    const collapsed = c.api.flatRows.value.length;

    c.api.onExpandAll();
    expect([...c.api.expandedPaths.value].sort()).toEqual(['.address', '.tags']);
    expect(c.api.flatRows.value.length).toBeGreaterThan(collapsed);
    c.dispose();
  });

  it('auto-expands and highlights a nested match inside a single document', () => {
    const { c } = setup({ data: SOLO });
    c.api.onSearchInput('nyc');
    vi.advanceTimersByTime(SEARCH_SETTLE);

    // The matching subtree opens itself, which is what makes the field carrying the term a row
    // — and the field is highlighted, not merely present.
    expect(c.api.expandedPaths.value.has('.address')).toBe(true);
    expect(c.api.matchCount.value).toBe(1);
    expect(c.api.flatRows.value[c.api.matchingFieldIndices.value[0]!]?.path).toBe('.address.city');
    c.dispose();
  });

  it('counts the matching documents on the other pages, not on this one', () => {
    // Page 1 of 3 docs holds no "target"; doc 4 holds it, on page 2.
    const { c, builds } = setup({ data: PAGED, pageSize: 3 });
    c.api.onSearchInput('target');
    vi.advanceTimersByTime(SEARCH_SETTLE);
    expect(c.api.matchCount.value).toBe(0);
    // While the index builds, nothing is counted: no direct match of every document,
    // and null says the other pages are not known yet.
    expect(c.api.otherPageMatches.value).toBeNull();
    builds[builds.length - 1]!.reply(buildSearchIndex(PAGED));
    expect(c.api.otherPageMatches.value).toBe(1);
    // "banana" is on page 2 twice and never on page 1.
    c.api.onSearchInput('banana');
    vi.advanceTimersByTime(SEARCH_SETTLE);
    expect(c.api.otherPageMatches.value).toBe(2);
    // "apple" is on this page only.
    c.api.onSearchInput('apple');
    vi.advanceTimersByTime(SEARCH_SETTLE);
    expect(c.api.otherPageMatches.value).toBe(0);
    c.dispose();
  });

  it('debounces search input (250ms)', () => {
    const { c } = setup();
    c.api.onSearchInput('alice');
    // Not yet applied — the debounced term still lags.
    expect(c.api.searchMode.value).toEqual({ mode: 'none' });

    vi.advanceTimersByTime(SEARCH_SETTLE);
    // Now applied.
    expect(c.api.searchMode.value).toEqual({ mode: 'text', term: 'alice' });
    c.dispose();
  });

  it('flushes the debounce immediately on Enter (onFlushSearch)', () => {
    const { c } = setup();
    c.api.onSearchInput('bob');
    expect(c.api.searchMode.value).toEqual({ mode: 'none' });

    c.api.onFlushSearch(); // Enter-nav path — no wait for the 250ms timer
    expect(c.api.searchMode.value).toEqual({ mode: 'text', term: 'bob' });
    c.dispose();
  });

  it('clears search immediately on an empty input, without waiting for the debounce', () => {
    const { c } = setup();
    c.api.onSearchInput('alice');
    vi.advanceTimersByTime(SEARCH_SETTLE);
    expect(c.api.searchMode.value).toEqual({ mode: 'text', term: 'alice' });

    // Emptying the input clears the term at once (a synchronous empty-clear).
    c.api.onSearchInput('');
    expect(c.api.searchMode.value).toEqual({ mode: 'none' });
    c.dispose();
  });

  it('clears search on toggle', () => {
    const { c } = setup();
    c.api.onToggleSearch();
    expect(c.api.showSearch.value).toBe(true);

    c.api.onSearchInput('test');
    vi.advanceTimersByTime(SEARCH_SETTLE);

    c.api.onToggleSearch();
    expect(c.api.showSearch.value).toBe(false);
    expect(c.api.searchInput.value).toBe('');
    expect(c.api.searchMode.value).toEqual({ mode: 'none' });
    c.dispose();
  });

  it('computes matching field indices', () => {
    const { c } = setup();
    c.api.onSearchInput('alice');
    vi.advanceTimersByTime(SEARCH_SETTLE);

    expect(c.api.matchCount.value).toBeGreaterThan(0);
    expect(c.api.matchingFieldIndices.value.length).toBe(c.api.matchCount.value);
    c.dispose();
  });

  describe('sticky headers (via deps.kv)', () => {
    it('defaults ON when the key is absent (a miss is null, null !== "false")', () => {
      const { c } = setup();
      expect(c.api.stickyHeaders.value).toBe(true);
      c.dispose();
    });

    it('reads OFF only for the literal stored "false"', () => {
      const { c } = setup({ kv: { 'monghoul-tree-sticky-headers': 'false' } });
      expect(c.api.stickyHeaders.value).toBe(false);
      c.dispose();
    });

    it('toggles and persists String(next) through deps.kv', () => {
      const { c, kv } = setup();
      expect(c.api.stickyHeaders.value).toBe(true);

      c.api.onToggleStickyHeaders();
      expect(c.api.stickyHeaders.value).toBe(false);
      expect(kv.get('monghoul-tree-sticky-headers')).toBe('false');

      c.api.onToggleStickyHeaders();
      expect(c.api.stickyHeaders.value).toBe(true);
      expect(kv.get('monghoul-tree-sticky-headers')).toBe('true');
      c.dispose();
    });
  });

  describe('key column width persist (500ms debounce → onTreeConfigChange)', () => {
    it('seeds from initialTreeConfig', () => {
      const { c } = setup({ initialTreeConfig: { keyColWidth: 333 } });
      expect(c.api.keyColWidth.value).toBe(333);
      c.dispose();
    });

    it('does not persist on construction, and persists the latest width after 500ms', () => {
      const onTreeConfigChange = vi.fn();
      const { c } = setup();
      c.api.setOnTreeConfigChange(onTreeConfigChange);

      // Construction did not persist (only a user resize persists).
      vi.advanceTimersByTime(TREE_CONFIG_SETTLE);
      expect(onTreeConfigChange).not.toHaveBeenCalled();

      c.api.onKeyColWidthChange(320);
      c.api.onKeyColWidthChange(400); // rapid resize — only the last survives the debounce
      expect(c.api.keyColWidth.value).toBe(400); // width itself updates immediately
      expect(onTreeConfigChange).not.toHaveBeenCalled();

      vi.advanceTimersByTime(TREE_CONFIG_SETTLE);
      expect(onTreeConfigChange).toHaveBeenCalledTimes(1);
      expect(onTreeConfigChange).toHaveBeenCalledWith({ keyColWidth: 400 });
      c.dispose();
    });

    it('flushes a pending persist on dispose, rather than dropping the resize', () => {
      const onTreeConfigChange = vi.fn();
      const { c } = setup();
      c.api.setOnTreeConfigChange(onTreeConfigChange);

      c.api.onKeyColWidthChange(360);
      // Within the 500ms window. `dispose()` FLUSHES: a resize is a change the user made and
      // expects to keep, so closing a tab within 500ms of dragging the splitter must not lose the
      // width.
      c.dispose();

      // Synchronous — the flush ran the persist effect during teardown, before any timer.
      expect(onTreeConfigChange).toHaveBeenCalledTimes(1);
      expect(onTreeConfigChange).toHaveBeenCalledWith({ keyColWidth: 360 });

      // And the cancelled timer does not fire a second one afterwards.
      vi.advanceTimersByTime(TREE_CONFIG_SETTLE);
      expect(onTreeConfigChange).toHaveBeenCalledTimes(1);
    });

    it('flushes nothing on dispose with no resize pending', () => {
      const onTreeConfigChange = vi.fn();
      const { c } = setup();
      c.api.setOnTreeConfigChange(onTreeConfigChange);

      c.dispose();

      expect(onTreeConfigChange).not.toHaveBeenCalled();
    });

    it('does not flush the SEARCH term on dispose', () => {
      // The two debounces are deliberately asymmetric: a half-typed term is not a change the
      // user asked to keep, and searching a view that is going away buys nothing.
      const { c } = setup({ data: SOLO });

      c.api.onSearchInput('nyc');
      c.dispose();
      vi.advanceTimersByTime(SEARCH_SETTLE);

      // The term never settled, so nothing ever matched.
      expect(c.api.matchCount.value).toBe(0);
    });

    /**
     * CLOSING the window is a different event from unmounting: the webview dies with the controller
     * still mounted, so there is no dispose to flush at. The close path drains the registry
     * (`platform/services/pendingWrites.ts`), and a resize made inside the 500ms lands.
     */
    it('writes a pending width when the close path drains', async () => {
      const onTreeConfigChange = vi.fn();
      const { c, pendingWrites } = setup();
      c.api.setOnTreeConfigChange(onTreeConfigChange);

      c.api.onKeyColWidthChange(372);
      expect(onTreeConfigChange).not.toHaveBeenCalled(); // still debouncing

      await pendingWrites.drain();

      expect(onTreeConfigChange).toHaveBeenCalledTimes(1);
      expect(onTreeConfigChange).toHaveBeenCalledWith({ keyColWidth: 372 });
      c.dispose();
    });

    it('writes nothing on a drain with no resize pending', async () => {
      const onTreeConfigChange = vi.fn();
      const { c, pendingWrites } = setup();
      c.api.setOnTreeConfigChange(onTreeConfigChange);

      await pendingWrites.drain();

      expect(onTreeConfigChange).not.toHaveBeenCalled();
      c.dispose();
    });

    it('is not drained a SECOND time once disposed', async () => {
      const onTreeConfigChange = vi.fn();
      const { c, pendingWrites } = setup();
      c.api.setOnTreeConfigChange(onTreeConfigChange);

      c.api.onKeyColWidthChange(380);
      c.dispose();
      // The dispose flush already wrote the width once.
      expect(onTreeConfigChange).toHaveBeenCalledTimes(1);

      await pendingWrites.drain();

      // The dispose also cleared the timer AND removed the registration, so a drain racing the
      // teardown writes nothing on top of it — the two paths cannot double up.
      expect(onTreeConfigChange).toHaveBeenCalledTimes(1);
    });
  });

  describe('page/size reset transition', () => {
    // A USER page change (no search-nav flag) clears search AND re-seeds. It is one of the two
    // pinned directions for the cross-page-nav guard; the other is 'preserves search on a
    // search-nav page change' below.
    it('re-seeds the new page and CLEARS search on a user page change (flag unset)', () => {
      const { c } = setup({ pageSize: 3 });
      // Expand + search on page 1.
      c.api.onToggleSearch();
      c.api.onSearchInput('alice');
      vi.advanceTimersByTime(SEARCH_SETTLE);
      expect(c.api.searchMode.value).toEqual({ mode: 'text', term: 'alice' });

      // A plain page change (as the bridge's layout push would drive it) — NOT via
      // findPageWithMatchCb, so the nav flag is unset.
      c.api.setCurrentPage(2);

      // Re-seeded to page 2's first 3 docs (indices 3,4,5 — none exist in sampleDocs of
      // length 3, so the seed is empty), and search CLEARED (user page change).
      expect(c.api.expandedPaths.value.has('doc[0]')).toBe(false);
      expect(c.api.searchInput.value).toBe('');
      expect(c.api.showSearch.value).toBe(false);
      expect(c.api.searchMode.value).toEqual({ mode: 'none' });
      c.dispose();
    });

    it('re-seeds but PRESERVES search on a search-nav page change (flag armed)', () => {
      // 6 docs, page size 3: page 1 = apples (no match), page 2 holds the lone 'target'.
      const { c } = setup({ data: PAGED, pageSize: 3, currentPage: 1 });
      c.api.setOnPageChange(() => {}); // findPageWithMatchCb's guard requires an onPageChange
      c.api.onToggleSearch();
      c.api.onSearchInput('target');
      vi.advanceTimersByTime(SEARCH_SETTLE);
      expect(c.api.searchMode.value).toEqual({ mode: 'text', term: 'target' });

      // The view exhausts page 1's matches and asks for the next page with a match — this
      // arms the controller's nav flag. Then the (frozen) view drives onPageChange, which the
      // bridge turns into this currentPage push.
      const target = c.api.findPageWithMatchCb(1, 'next');
      expect(target).toBe(2);
      c.api.setCurrentPage(2);

      // Re-seeded to page 2 (ALWAYS), but the search is PRESERVED so matches highlight there.
      expect(c.api.expandedPaths.value.has('doc[3]')).toBe(true);
      expect(c.api.searchInput.value).toBe('target');
      expect(c.api.showSearch.value).toBe(true);
      expect(c.api.searchMode.value).toEqual({ mode: 'text', term: 'target' });
      // The match on page 2 (doc[4].name = 'target') is now a highlighted field row.
      expect(c.api.matchCount.value).toBeGreaterThan(0);
      c.dispose();
    });

    it('does not preserve on the NEXT user page change after a search-nav (flag consumed)', () => {
      // The flag is one-shot: a search-nav preserves, but a subsequent plain page change
      // clears — the transition consumes the flag either way.
      const { c } = setup({ data: PAGED, pageSize: 3, currentPage: 1 });
      c.api.setOnPageChange(() => {});
      c.api.onToggleSearch();
      c.api.onSearchInput('target');
      vi.advanceTimersByTime(SEARCH_SETTLE);

      c.api.findPageWithMatchCb(1, 'next'); // arm
      c.api.setCurrentPage(2); // search-nav → preserved
      expect(c.api.searchMode.value).toEqual({ mode: 'text', term: 'target' });

      c.api.setCurrentPage(1); // a plain page change now → flag already consumed → clears
      expect(c.api.searchInput.value).toBe('');
      expect(c.api.searchMode.value).toEqual({ mode: 'none' });
      c.dispose();
    });

    it('re-seeds to the correct absolute indices for the new page', () => {
      // 6 docs, page size 3. Page 2 seeds doc[3], doc[4], doc[5].
      const sixDocs = [0, 1, 2, 3, 4, 5].map((i) => ({ n: i }));
      const { c } = setup({ data: sixDocs, pageSize: 3 });
      expect(c.api.expandedPaths.value.has('doc[0]')).toBe(true);

      c.api.setCurrentPage(2);
      expect(c.api.expandedPaths.value.has('doc[3]')).toBe(true);
      expect(c.api.expandedPaths.value.has('doc[4]')).toBe(true);
      expect(c.api.expandedPaths.value.has('doc[5]')).toBe(true);
      expect(c.api.expandedPaths.value.has('doc[0]')).toBe(false);
      c.dispose();
    });

    it('does not reset on a data-only change (reset fires on page/size only)', () => {
      const { c } = setup();
      c.api.onCollapseAll();
      expect(c.api.expandedPaths.value.size).toBe(0);

      // A live result refresh (same page) — data alone must NOT re-seed.
      c.api.setData([{ x: 1 }, { x: 2 }]);
      expect(c.api.expandedPaths.value.size).toBe(0);
      c.dispose();
    });
  });

  it('uses the search index when the worker replies (matches() drives dimming)', () => {
    const { c, builds } = setup();
    c.api.onSearchInput('charlie');
    vi.advanceTimersByTime(SEARCH_SETTLE);
    // A build was requested for the active search.
    expect(builds.length).toBeGreaterThan(0);

    // The worker replies with a real index; flatRows dims non-matching docs via matches().
    builds[builds.length - 1]!.reply(buildSearchIndex(sampleDocs));
    const headers = c.api.flatRows.value.filter((r) => r.kind === 'document-header');
    expect(headers[0]!.dimmed).toBe(true); // Alice
    expect(headers[2]!.dimmed).toBe(false); // Charlie
    c.dispose();
  });
});

describe('flattenDocuments with SearchIndex', () => {
  const docs = [
    { _id: { $oid: 'aaa' }, name: 'Alice', address: { city: 'NYC' } },
    { _id: { $oid: 'bbb' }, name: 'Bob', address: { city: 'LA' } },
    { _id: { $oid: 'ccc' }, name: 'Charlie', notes: 'test' }
  ];

  it('produces same results with and without index', () => {
    const index = buildSearchIndex(docs);
    const search = { mode: 'text' as const, term: 'alice' };
    const expanded = new Set(['doc[0]', 'doc[1]', 'doc[2]']);

    const withIndex = flattenDocuments(docs, expanded, 0, 50, search, index);
    const without = flattenDocuments(docs, expanded, 0, 50, search);

    expect(withIndex.length).toBe(without.length);
    for (let i = 0; i < withIndex.length; i++) {
      expect(withIndex[i]!.id).toBe(without[i]!.id);
      expect(withIndex[i]!.highlighted).toBe(without[i]!.highlighted);
      expect(withIndex[i]!.dimmed).toBe(without[i]!.dimmed);
    }
  });

  it('correctly dims non-matching docs via index', () => {
    const index = buildSearchIndex(docs);
    const search = { mode: 'text' as const, term: 'charlie' };
    const rows = flattenDocuments(docs, new Set(), 0, 50, search, index);
    const headers = rows.filter((r) => r.kind === 'document-header');
    // Only Charlie matches
    expect(headers[0]!.dimmed).toBe(true); // Alice
    expect(headers[1]!.dimmed).toBe(true); // Bob
    expect(headers[2]!.dimmed).toBe(false); // Charlie
    expect(headers[2]!.highlighted).toBe(true);
  });

  it('works without index (backward compat)', () => {
    const search = { mode: 'text' as const, term: 'bob' };
    const rows = flattenDocuments(docs, new Set(), 0, 50, search);
    const headers = rows.filter((r) => r.kind === 'document-header');
    expect(headers[1]!.dimmed).toBe(false); // Bob matches
    expect(headers[1]!.highlighted).toBe(true);
  });
});
