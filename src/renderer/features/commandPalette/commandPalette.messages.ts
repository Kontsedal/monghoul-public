/**
 * What the palette says about its cached SQL objects: the line above a search's results, and the
 * list's own text when a search finds nothing. Pure functions of the index, the profiles and the
 * filters, so each wording has one place and one test.
 *
 * The palette searches what the sidebar's listings cached, never the server. So it never says an
 * object does not exist: it says what the search covers, and offers Open catalog, which shows the
 * profile in the sidebar and lists nothing by itself.
 */
import type { SqlCachedIndex } from '@renderer/data/queries/catalog/sqlCachedObjects';
import type { CachedCoverageState } from '@shared/providers/catalogCoverage';
import { CLICKHOUSE_OBJECT_GROUPS } from '@shared/providers/clickhouse/clickhouseCatalog';
import type { ProfileSummary } from '@shared/providers/mongodb/mongoProfileInput';
import { POSTGRESQL_NAVIGATION_GROUPS } from '@shared/providers/postgresql/postgresqlNavigation';
import type { PaletteNote, TypeFilter } from './commandPalette.types';

export type { PaletteNote } from './commandPalette.types';

/** Every text, in one place. */
export const PALETTE_TEXT = {
  partial: 'Search covers cached items.',
  partialPickConnection: 'Search covers cached items. Choose a connection to open its catalog.',
  noMatch: 'No matching cached items.',
  noResults: 'No results found',
  knownEmpty: 'This catalog is known empty.',
  nothingCached:
    'Nothing is cached for this connection yet. Open it in the sidebar to list its objects.',
  readFailed: 'Could not read the cached objects.'
} as const;

export interface NoteInputs {
  index: SqlCachedIndex | undefined;
  /** The index read failed; the palette keeps its other rows. */
  indexFailed: boolean;
  profiles: readonly ProfileSummary[];
  connectionFilter: string | null;
  typeFilter: TypeFilter;
  /** A detached window has no sidebar to show. */
  detached: boolean;
  /**
   * A SQL object or a SQL connection is among the rows the list shows. A
   * parent that was never listed then says something about the results; with no such row, it
   * does not.
   */
  sqlMatched: boolean;
}

/** The engines whose cached objects the notes speak of; the controller's `sqlMatched` reads it. */
export const SQL_ENGINES: readonly string[] = ['postgresql', 'clickhouse', 'sqlite'];
const INCOMPLETE: readonly CachedCoverageState[] = ['never', 'partial', 'stale'];

type ProfileState = 'nothing' | 'empty' | 'incomplete' | 'complete';

/** The profiles the filters leave, of every engine. */
function inScope(inputs: NoteInputs): ProfileSummary[] {
  return inputs.profiles.filter(
    (profile) =>
      (inputs.typeFilter === null || profile.providerId === inputs.typeFilter) &&
      (inputs.connectionFilter === null || profile.id === inputs.connectionFilter)
  );
}

/** What the index knows of one SQL profile's catalog. */
function stateOf(index: SqlCachedIndex | undefined, connectionId: string): ProfileState {
  const entries = index?.coverage.filter((entry) => entry.connectionId === connectionId) ?? [];
  const hasObjects = index?.objects.some((object) => object.connectionId === connectionId) ?? false;
  const root = entries.find((entry) => entry.parentKey === 'root');
  // A cut index or coverage list may hold none of the profile: that is not "never listed".
  if (index?.truncated && !hasObjects && entries.length === 0) return 'incomplete';
  if (!hasObjects && (entries.length === 0 || root?.state === 'never')) return 'nothing';
  if (entries.some((entry) => INCOMPLETE.includes(entry.state))) return 'incomplete';
  return hasObjects ? 'complete' : 'empty';
}

/** The SQL profiles in scope with their state, and whether the index is cut short. */
function survey(inputs: NoteInputs) {
  const scope = inScope(inputs);
  const sql = scope
    .filter((profile) => SQL_ENGINES.includes(profile.providerId))
    .map((profile) => ({ profile, state: stateOf(inputs.index, profile.id) }));
  return { scope, sql, truncated: inputs.index?.truncated ?? false };
}

/** The profile Open catalog shows: the chosen connection, or the one profile left to list. */
function catalogTarget(
  inputs: NoteInputs,
  sql: { profile: ProfileSummary; state: ProfileState }[]
): string | undefined {
  if (inputs.detached) return undefined;
  const chosen = sql.find((entry) => entry.profile.id === inputs.connectionFilter);
  if (chosen) return chosen.profile.id;
  if (sql.length === 1) return sql[0]?.profile.id;
  const open = sql.filter((entry) => entry.state === 'incomplete' || entry.state === 'nothing');
  return open.length === 1 ? open[0]?.profile.id : undefined;
}

/** The kinds the tree lists, in the tree's order, with the words the tree uses for them. */
const KIND_WORDS = new Map<string, string>(
  [...POSTGRESQL_NAVIGATION_GROUPS, ...CLICKHOUSE_OBJECT_GROUPS].flatMap((group) =>
    group.kinds.map((kind): [string, string] => [kind, group.label.toLowerCase()])
  )
);
const KIND_ORDER = [...KIND_WORDS.keys()];

/** `a`, `a and b`, `a, b and c`. */
const listOf = (words: readonly string[]) =>
  words.length < 2 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;

/**
 * The kinds the profiles in scope list in their tree and that no listing cached, where another
 * kind of the same parent was listed: "Functions and types are not cached yet." Null
 * when none is missing. A schema the tree shows all object types of is the usual case.
 */
function missingText(
  inputs: NoteInputs,
  sql: { profile: ProfileSummary; state: ProfileState }[]
): string | null {
  const ids = new Set(sql.map((entry) => entry.profile.id));
  const kinds = new Set(
    (inputs.index?.coverage ?? [])
      .filter((entry) => ids.has(entry.connectionId))
      .flatMap((entry) => entry.missing ?? [])
  );
  if (kinds.size === 0) return null;
  const text = kindsInWords([...kinds]);
  return `${text.charAt(0).toUpperCase()}${text.slice(1)} are not cached yet.`;
}

/**
 * Native kinds in the tree's words and order: "functions and types". A kind the tree has no word
 * for goes last, as it is. The note and the object preview read it.
 */
export function kindsInWords(kinds: readonly string[]): string {
  const set = new Set(kinds);
  const ordered = [
    ...KIND_ORDER.filter((kind) => set.has(kind)),
    ...[...set].filter((kind) => !KIND_WORDS.has(kind))
  ];
  return listOf(ordered.map((kind) => KIND_WORDS.get(kind) ?? kind));
}

/** The "covers cached items" note, with its action. */
const PICK_CONNECTION_TEXT = 'Choose a connection to open its catalog.';

function partialNote(
  inputs: NoteInputs,
  sql: { profile: ProfileSummary; state: ProfileState }[],
  text: string = PALETTE_TEXT.partial
): PaletteNote {
  const target = catalogTarget(inputs, sql);
  if (target) return { text, openCatalogFor: target };
  if (inputs.detached) return { text };
  if (text === PALETTE_TEXT.partial) return { text: PALETTE_TEXT.partialPickConnection };
  // The kinds not cached yet: the same way forward as the plain note.
  if (text.startsWith(PALETTE_TEXT.partial)) {
    return { text: `${text} ${PICK_CONNECTION_TEXT}` };
  }
  return { text };
}

/**
 * The line above a search's results: the index failed or stopped at its bound, or it does not
 * hold the whole catalog of a SQL profile in scope and a SQL row matched. Null when every SQL
 * profile in scope is cached whole, or there is none.
 */
export function coverageNoteOf(inputs: NoteInputs): PaletteNote | null {
  const { sql, truncated } = survey(inputs);
  if (sql.length === 0) return null;
  if (inputs.indexFailed) return { text: PALETTE_TEXT.readFailed, retry: true };
  if (truncated) return partialNote(inputs, sql);
  const incomplete = sql.some((entry) => entry.state === 'incomplete' || entry.state === 'nothing');
  if (!incomplete || !inputs.sqlMatched) return null;
  // The note names the kinds that are not cached yet.
  const missing = missingText(inputs, sql);
  return partialNote(inputs, sql, missing ? `${PALETTE_TEXT.partial} ${missing}` : undefined);
}

/** The list's text when a search finds nothing. */
export function emptyNoteOf(inputs: NoteInputs): PaletteNote {
  const { scope, sql, truncated } = survey(inputs);
  if (sql.length === 0) return { text: PALETTE_TEXT.noResults };
  if (inputs.indexFailed) return { text: PALETTE_TEXT.readFailed, retry: true };
  // One profile in scope, a SQL one: the text can speak of its catalog.
  const only = scope.length === 1 ? sql[0] : undefined;
  if (only?.state === 'nothing') {
    return partialNote(inputs, sql, PALETTE_TEXT.nothingCached);
  }
  if (only?.state === 'empty' && !truncated) return { text: PALETTE_TEXT.knownEmpty };
  const incomplete = sql.some((entry) => entry.state === 'incomplete' || entry.state === 'nothing');
  if (truncated || incomplete) {
    const missing = missingText(inputs, sql);
    const text = `${PALETTE_TEXT.noMatch} ${PALETTE_TEXT.partial}`;
    return partialNote(inputs, sql, missing ? `${text} ${missing}` : text);
  }
  return { text: PALETTE_TEXT.noMatch };
}
