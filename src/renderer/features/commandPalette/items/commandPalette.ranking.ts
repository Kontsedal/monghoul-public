/**
 * The order of the palette's rows: the ranked matches of a search in their groups, or the recents
 * timeline of an empty query. The first row drawn is the one Enter takes.
 */
import { computed, type ReadSignal } from '@kontsedal/olas-core';
import { scoreItem } from '../commandPalette.helpers';
import type {
  CategoryCounts,
  GroupedResults,
  PaletteCandidate,
  PaletteCategory,
  ScoredResult
} from '../commandPalette.types';

const MAX_RESULTS = 50;
const RECENTS_LIMIT = 10;
const EMPTY: never[] = [];

/** The tiebreak for groups with equal best scores, and the whole order when nothing is scored. */
const GROUP_ORDER: PaletteCategory[] = [
  'command',
  'openTab',
  'favoriteQuery',
  'collection',
  'database',
  'connection',
  'closedTab'
];

const wrap = (result: PaletteCandidate): ScoredResult => ({
  result,
  score: 0,
  titlePositions: EMPTY,
  snippet: null,
  matchedIn: null
});

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** ISO or empty — the sort key for the recents timeline. */
function timeOf(value: string | undefined): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

export interface PaletteRankingCollaborators {
  mode: ReadSignal<'recents' | 'search'>;
  term: ReadSignal<string>;
  /** The haystack of a search, for the current prefix. */
  pool: ReadSignal<PaletteCandidate[]>;
  /** The rows the recents timeline picks from. */
  recentPool: ReadSignal<PaletteCandidate[]>;
  activeCategory: ReadSignal<PaletteCategory | null>;
}

export function createPaletteRanking(collaborators: PaletteRankingCollaborators) {
  const { mode, term, pool, recentPool, activeCategory } = collaborators;

  // Full ranked match list (pre-cap), used for both display and pill counts.
  const allScored = computed<ScoredResult[]>(() => {
    if (mode.value !== 'search') return EMPTY as ScoredResult[];
    const query = term.value;
    // A bare prefix is a BROWSE, not a search: `@` alone lists every collection. Scoring an empty
    // term would reject all of them (`fuzzyMatch` returns null for an empty query).
    if (!query) return pool.value.map(wrap);
    const scored: ScoredResult[] = [];
    for (const item of pool.value) {
      const result = scoreItem(item, query);
      if (result) scored.push(result);
    }
    // Equal scores order by the row ID, so the same cache always lists in the same order.
    scored.sort((a, b) => b.score - a.score || compareIds(a.result.id, b.result.id));
    return scored;
  });

  // Per-category counts over the full match list (before the display cap).
  const counts = computed<CategoryCounts>(() => {
    const c: CategoryCounts = {};
    for (const s of allScored.value) c[s.result.category] = (c[s.result.category] ?? 0) + 1;
    return c;
  });

  // Apply the active category filter and the display cap, then group.
  const grouped = computed<GroupedResults>(() => {
    const groups: GroupedResults = {};
    let count = 0;
    for (const scored of allScored.value) {
      if (activeCategory.value && scored.result.category !== activeCategory.value) continue;
      if (count >= MAX_RESULTS) break;
      let bucket = groups[scored.result.category];
      if (!bucket) {
        bucket = [];
        groups[scored.result.category] = bucket;
      }
      bucket.push(scored);
      count++;
    }
    return groups;
  });

  /** Groups ordered by their best member, since cmdk selects the first row in the DOM. */
  const groupOrder = computed<PaletteCategory[]>(() => {
    const groups = grouped.value;
    const present = GROUP_ORDER.filter((type) => (groups[type]?.length ?? 0) > 0);
    return present.sort((a, b) => {
      const bestA = groups[a]?.[0]?.score ?? Number.NEGATIVE_INFINITY;
      const bestB = groups[b]?.[0]?.score ?? Number.NEGATIVE_INFINITY;
      if (bestA !== bestB) return bestB - bestA;
      return GROUP_ORDER.indexOf(a) - GROUP_ORDER.indexOf(b);
    });
  });

  /**
   * Empty-query timeline of open, closed and favourite rows, newest first, without the current tab.
   */
  const recents = computed<ScoredResult[]>(() => {
    if (mode.value !== 'recents') return EMPTY as ScoredResult[];
    const candidates: { item: PaletteCandidate; at: number }[] = [];
    for (const item of recentPool.value) {
      switch (item.kind) {
        case 'openTab':
          if (!item.isCurrentTab) candidates.push({ item, at: timeOf(item.lastActiveAt) });
          break;
        case 'closedTab':
          candidates.push({ item, at: timeOf(item.closedAt) });
          break;
        case 'favorite':
          candidates.push({ item, at: timeOf(item.lastUsedAt) });
          break;
        default:
          break;
      }
    }
    candidates.sort((a, b) => b.at - a.at);
    return candidates.slice(0, RECENTS_LIMIT).map((c) => wrap(c.item));
  });

  const matchedCount = computed(() =>
    mode.value === 'search' ? allScored.value.length : recents.value.length
  );
  const visibleCount = computed(() => {
    if (mode.value !== 'search') return recents.value.length;
    const category = activeCategory.value;
    return category ? (counts.value[category] ?? 0) : matchedCount.value;
  });
  const hasResults = computed(() =>
    mode.value === 'search' ? visibleCount.value > 0 : recents.value.length > 0
  );
  const isCapped = computed(() => mode.value === 'search' && visibleCount.value > MAX_RESULTS);

  // Categories with at least one match — the filter pills.
  const availableCategories = computed(() =>
    GROUP_ORDER.filter((type) => (counts.value[type] ?? 0) > 0)
  );

  /** Every rendered row, flattened in the order the view draws them. */
  const visibleResults = computed<ScoredResult[]>(() => {
    if (mode.value === 'recents') return recents.value;
    const groups = grouped.value;
    const out: ScoredResult[] = [];
    for (const type of groupOrder.value) {
      const bucket = groups[type];
      if (bucket) out.push(...bucket);
    }
    return out;
  });

  return {
    grouped,
    recents,
    counts,
    availableCategories,
    matchedCount,
    visibleCount,
    hasResults,
    isCapped,
    groupOrder,
    visibleResults
  };
}
