/**
 * The palette's pure title / subtitle / scoring functions.
 *
 * They live here rather than with the controller because `commandPalette.view.tsx` imports
 * `getResultSubtitle` to render a row: a pure function both the controller and the view need
 * belongs in `*.helpers.ts`, not in an olas controller module. `scoreItem` comes with it because
 * it is the other half of the same rule: the title it scores is the row's `label`, which the view
 * prints.
 */
import { formatRelativeTime } from '@renderer/utils/formatters';
import type {
  MatchedIn,
  PaletteCandidate,
  PaletteCategory,
  PalettePrefix,
  ScoredResult
} from './commandPalette.types';
import { findCodeSnippet, fuzzyMatch } from './utils/fuzzy';

const EMPTY: never[] = [];

/**
 * Below this, a contiguous substring search over a code blob matches almost every tab in the
 * workspace and the "in code" tag stops meaning anything. It also skips the most expensive part
 * of scoring for exactly the keystrokes that have the largest candidate set.
 */
const MIN_CODE_QUERY = 3;

// Tiebreaker weight per type — only nudges ordering between equally-scored matches.
const TYPE_WEIGHT: Record<PaletteCategory, number> = {
  openTab: 3,
  favoriteQuery: 2,
  collection: 1.5,
  closedTab: 1,
  command: 1,
  database: 0.5,
  connection: 0
};

/**
 * The row's place: its database, its schema and its own name, where the kind has them. A tab, a
 * favorite and a database name their database; a collection, an object and a key their name too.
 */
function placeOf(result: PaletteCandidate): (string | undefined)[] {
  switch (result.kind) {
    case 'openTab':
    case 'closedTab':
    case 'favorite':
    case 'mongoDatabase':
    case 'redisDatabase':
      return [result.dbName];
    case 'mongoCollection':
      return [result.dbName, result.collectionName];
    case 'sqlObject':
      return [result.dbName, result.schemaName, result.label];
    case 'redisKey':
      // A pin with no name of its own is labelled with its database: the path names it once.
      return [result.dbName, result.label === result.dbName ? undefined : result.label];
    case 'connection':
    case 'command':
      return [];
  }
}

/** The connection › database › collection path, without the trailing differentiator. */
export function getResultPath(result: PaletteCandidate): string {
  if (result.kind === 'command') return result.commandCategory;
  return [result.connectionName, ...placeOf(result)].filter(Boolean).join(' › ');
}

/**
 * The second line of a row: the path, plus whatever tells two identically-titled rows apart.
 *
 * Query tabs are titled `db:collection`, so three tabs on the same collection are three identical
 * rows with an identical path. The panel name, the close time and the last-used time are the only
 * things that differ.
 */
export function getResultSubtitle(result: PaletteCandidate): string {
  const path = getResultPath(result);
  const suffix = differentiator(result);
  if (!suffix) return path;
  return path ? `${path} · ${suffix}` : suffix;
}

function differentiator(result: PaletteCandidate): string {
  switch (result.kind) {
    case 'openTab':
      return result.panelName ?? '';
    case 'closedTab':
      return result.closedAt ? `closed ${formatRelativeTime(result.closedAt)}` : '';
    case 'favorite':
      return result.lastUsedAt ? `used ${formatRelativeTime(result.lastUsedAt)}` : '';
    case 'command':
      return [result.targetTitle, result.keys[0]].filter(Boolean).join(' · ');
    default:
      return '';
  }
}

/** The secondary haystack: the connection, the database and a collection's, object's or key's name. */
function breadcrumbOf(result: PaletteCandidate): string {
  const place = placeOf(result);
  // The schema is not in the haystack: only the database and the name.
  const named = result.kind === 'sqlObject' ? [result.dbName, result.label] : place;
  return [result.connectionName, ...named].filter(Boolean).join(' ');
}

/** Score a single item against the query; null when it doesn't match at all. */
export function scoreItem(result: PaletteCandidate, query: string): ScoredResult | null {
  const titleMatch = fuzzyMatch(result.label, query);

  // Secondary haystack: the connection/db/collection breadcrumb.
  const secondary = breadcrumbOf(result);
  const secondaryMatch = secondary ? fuzzyMatch(secondary, query) : null;

  const snippet = query.length >= MIN_CODE_QUERY ? findCodeSnippet(result.code, query) : null;

  let score = Number.NEGATIVE_INFINITY;
  let matchedIn: MatchedIn | null = null;
  if (titleMatch && titleMatch.score * 3 > score) {
    score = titleMatch.score * 3;
    matchedIn = 'title';
  }
  if (secondaryMatch && secondaryMatch.score * 1.5 > score) {
    score = secondaryMatch.score * 1.5;
    matchedIn = 'path';
  }
  // Code match baseline. Kept below a title hit so a row never claims "in code" when its own
  // name matched — the tag is there to explain rows that would otherwise look unmatched.
  if (snippet && 12 > score) {
    score = 12;
    matchedIn = 'code';
  }

  if (matchedIn === null) return null;

  if (result.isPinned) score += 5;
  // The tab you are already looking at is the one result that cannot be useful to open. It stays
  // in the list — you may want it for its preview — but it never wins the default selection.
  if (result.kind === 'openTab' && result.isCurrentTab) score -= 30;
  score += TYPE_WEIGHT[result.category];

  return {
    result,
    score,
    titlePositions: titleMatch?.positions ?? EMPTY,
    snippet,
    matchedIn
  };
}

/**
 * Run a command the palette picked, after the overlay has closed.
 *
 * Lives here rather than inline in the controller because it is the one thing the palette does
 * that is neither search nor navigation, and the controller had reached its 800-line cap.
 *
 * The `setTimeout` is load-bearing. The palette is a full-screen overlay, and a command that
 * opens a modal or moves focus must not do it underneath one. A macrotask is what clears React's
 * flush; a microtask can still land inside it.
 */
export function runPaletteCommand(
  commandId: string,
  deps: {
    runCommand: (id: string) => boolean;
    onUnavailable: () => void;
    onRan: (id: string) => void;
    /**
     * Whether the tab the row named is still the current tab. A tab command runs on the current
     * tab, so after a change it would act on a tab the row did not name.
     */
    targetHolds: () => boolean;
    onTargetChanged: () => void;
  }
): void {
  setTimeout(() => {
    if (!deps.targetHolds()) {
      deps.onTargetChanged();
      return;
    }
    if (!deps.runCommand(commandId)) {
      // Only reachable if the owning surface unmounted between opening the palette and pressing
      // Enter, since the list is built from the ids registered at open. Nothing ran, so nothing
      // is counted.
      deps.onUnavailable();
      return;
    }
    deps.onRan(commandId);
  }, 0);
}

/** Prefix → the world it searches. Kept beside `parseQuery` so the two never drift. */
const PREFIXES: Record<string, PalettePrefix> = {
  '>': 'command',
  '@': 'collection',
  '#': 'database'
};

/**
 * Split a raw query into its prefix mode and its term.
 *
 * A prefix narrows the haystack before scoring, which is the cheap half of the perf story, and it
 * tells the user which world they are in — the chip beside the input. `>` for commands, `@` for
 * collections, `#` for databases, matching what VS Code and Linear have trained everyone on.
 */
export function parseQuery(raw: string): { prefix: PalettePrefix | null; term: string } {
  const prefix = PREFIXES[raw.charAt(0)];
  if (prefix) return { prefix, term: raw.slice(1).trim() };
  return { prefix: null, term: raw.trim() };
}
