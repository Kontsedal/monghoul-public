/**
 * The preview of a SQL object row: its kind, its place, when the cache saw it, what the cache
 * knows of its parent, and what Enter does.
 *
 * **It reads the row only.** The row holds what the shared local index holds, so the pane never
 * fetches, never loads Monaco, and shows no definition text: the object cache keeps none.
 * The details window is where the server is read, and only when the user opens it.
 */
import { formatCount, formatRelativeTime } from '@renderer/utils/formatters';
import type { CachedCoverageState } from '@shared/providers/catalogCoverage';
import { getResultPath } from '../commandPalette.helpers';
import { kindsInWords } from '../commandPalette.messages';
import type { PaletteCandidate, PalettePreview, SqlObjectCandidate } from '../commandPalette.types';
import { browseLocatorOf, cutSignature } from '../items/commandPalette.cached';

/** A native kind as the pane names it. */
export function kindLabel(kind: string): string {
  return kind.replace('-', ' ');
}

/** An object row's kind in words: a SQL object's native kind, a Redis key's `key`. */
export function objectKindOf(result: PaletteCandidate): string | undefined {
  if (result.kind === 'sqlObject') return kindLabel(result.object.kind);
  return result.kind === 'redisKey' ? 'key' : undefined;
}

/**
 * Kinds whose icons a reader does not tell apart when both are in one list: a function and a
 * procedure, a view and a materialized view, and a SQL table and a MongoDB collection, which
 * share one icon. The palette has no group folder to name them, as the sidebar has.
 */
const LOOKALIKES: readonly (readonly string[])[] = [
  ['function', 'procedure'],
  ['view', 'materialized view'],
  ['table', 'collection']
];

/**
 * The object kinds that get a visible tag in this list: each kind of a lookalike group that has
 * two kinds in the list. A MongoDB collection gets none; its path names its engine.
 */
export function taggedKindsOf(rows: readonly PaletteCandidate[]): ReadonlySet<string> {
  const present = new Set(
    rows.map((row) => (row.kind === 'mongoCollection' ? 'collection' : objectKindOf(row)))
  );
  const tagged = new Set<string>();
  for (const group of LOOKALIKES) {
    if (group.filter((kind) => present.has(kind)).length < 2) continue;
    for (const kind of group) if (kind !== 'collection') tagged.add(kind);
  }
  return tagged;
}

/** What the parent of an object is called, by engine. */
const PARENT_WORD = { postgresql: 'schema', clickhouse: 'database', sqlite: 'file' } as const;

/** What the cache knows of the object's parent, in words. */
export function coverageWords(
  state: CachedCoverageState,
  parent: 'schema' | 'database' | 'file'
): string {
  switch (state) {
    case 'complete':
    case 'empty':
      return `The cached list of this ${parent} is complete.`;
    case 'partial':
      return `A listing of this ${parent} has not finished. The cache may hold only part of it.`;
    case 'stale':
      return `The cached list of this ${parent} may be out of date. Refresh it in the sidebar.`;
    case 'never':
      return `This ${parent} was not listed.`;
  }
}

/**
 * What the cache knows of the object's parent. A pin with no cached row says so, because the
 * parent may be listed. A parent whose own kind was listed and whose other kinds never were
 * names them: such a parent is `never` while it holds rows. A cached row with a plain `never`
 * has no coverage entry, because the 2,000-parent list was cut before its parent.
 */
function cacheWords(object: SqlObjectCandidate['object']): string[] {
  const parent = PARENT_WORD[object.providerId];
  if (object.cachedAt === null) {
    return [`The cache holds no row of this ${kindLabel(object.kind)}. The row comes from a pin.`];
  }
  const missing = object.missing ?? [];
  if (missing.length > 0) {
    const words = [`The ${kindsInWords(missing)} of this ${parent} were not listed.`];
    return object.coverage === 'never' ? words : [coverageWords(object.coverage, parent), ...words];
  }
  return [
    object.coverage === 'never'
      ? `The cache does not say how much of this ${parent} was listed.`
      : coverageWords(object.coverage, parent)
  ];
}

export function objectPreview(
  result: SqlObjectCandidate,
  accentColor: string | undefined,
  /** The row's second verb as the user's keys show it, such as Ctrl+Enter. */
  secondaryChord: string
): PalettePreview {
  const { object } = result;
  const kind = kindLabel(object.kind);
  const preview: PalettePreview = {
    title: result.label,
    badge: kind,
    subtitle: getResultPath(result),
    accentColor
  };

  if (object.availability === 'unavailable') {
    preview.description = 'Resource unavailable. A listing did not find this pinned object.';
    preview.footnote = 'Enter does nothing. Copy gives its name.';
    return preview;
  }

  const cache: string[] = [];
  if (object.cachedAt !== null) {
    cache.push(`Cached ${formatRelativeTime(new Date(object.cachedAt).toISOString())}`);
  }
  cache.push(...cacheWords(object));
  // Sentences, not names: the pane draws them in the body font.
  preview.sections = [{ label: 'Cache', lines: cache, prose: true }];

  if (object.estimatedRows !== undefined && object.estimatedRows !== null) {
    preview.stats = [{ label: 'Rows (estimate)', value: formatCount(object.estimatedRows) }];
  }
  if (object.signature !== undefined) {
    preview.sections.unshift({
      label: 'Arguments',
      lines: [object.signature === '' ? 'None' : cutSignature(object.signature)]
    });
  }

  // The footnote names the action, and what runs.
  if (browseLocatorOf(object)) {
    const draft = secondaryChord
      ? ` ${secondaryChord} opens a SELECT draft that does not run.`
      : '';
    preview.footnote = `Enter opens Browse, which runs its SELECT once.${draft}`;
  } else {
    preview.footnote = `Enter opens the ${kind}'s details, which read the server's catalog. Nothing runs.`;
  }
  return preview;
}
