/**
 * The command palette's public types and the view's contract, written out since signals defeat
 * inference.
 */

import type {
  SqlObjectLocator,
  SqlObjectProvider
} from '@renderer/data/queries/catalog/sqlCachedObjects';
import type { ProfileRecord } from '@renderer/data/queries/connections/providerProfiles';
import type { CommandId } from '@renderer/keybindings/types';
import type { TrpcClient } from '@renderer/platform/deps';
import type { CachedCoverageState } from '@shared/providers/catalogCoverage';
import type { CodeSnippet } from './utils/fuzzy';

/** The group a row is listed in: a filter pill and a heading. Several kinds share one. */
export type PaletteCategory =
  'openTab' | 'favoriteQuery' | 'collection' | 'database' | 'connection' | 'closedTab' | 'command';

/** A query prefix: narrows the haystack, and the chip names it. */
export type PalettePrefix = 'command' | 'collection' | 'database';

/** Which haystack a result matched in — drawn as a tag when it was NOT the title. */
export type MatchedIn = 'title' | 'path' | 'code';

/** The engine of a row that is not MongoDB's. */
export type PaletteEngine = 'postgresql' | 'clickhouse' | 'sqlite' | 'redis';

/**
 * What every row has. Each kind is its own member of the union, and `kind` tells them apart.
 */
interface CandidateBase {
  /** The stable identity: a tab, favorite or profile ID, or the engine and the locator. */
  id: string;
  /** `''` for a row of no connection: a command, a markdown note. */
  connectionId: string;
  connectionName: string;
  connectionColor?: string;
  /** The row's engine; absent for a MongoDB row and for a row of no connection. */
  providerId?: PaletteEngine;
  /** The title the list prints and the search scores. */
  label: string;
  /** A pinned collection, object or key: the star, and the score's pin boost. */
  isPinned?: boolean;
  /** Why the target does not open: a favorite a newer version saved, a gone pin. */
  unavailableReason?: string;
  /** The searchable text of a tab or a query favorite. */
  code?: string;
}

/** An open tab. Enter switches to it. */
export interface OpenTabCandidate extends CandidateBase {
  kind: 'openTab';
  category: 'openTab';
  tabId: string;
  /** Picks the icon and preview renderer; a closed tab's comes from storage as a string. */
  tabType: string;
  /** A query tab's database, a SQL draft's request database, or a Redis tab's `db<N>`. */
  dbName?: string;
  /** The panel this tab lives in: the differentiator between two same-titled tabs. */
  panelName?: string;
  /** The one tab the user is looking at right now. */
  isCurrentTab: boolean;
  /** When the tab was last brought to the front (ISO). Drives the recency sort. */
  lastActiveAt?: string;
}

/** A recently closed tab. Enter restores it. */
export interface ClosedTabCandidate extends CandidateBase {
  kind: 'closedTab';
  category: 'closedTab';
  tabId: string;
  tabType: string;
  dbName?: string;
  /** When the tab was closed (ISO). */
  closedAt?: string;
}

/** A favorite query or note. */
export interface FavoriteCandidate extends CandidateBase {
  kind: 'favorite';
  category: 'favoriteQuery';
  /** The whole row, since `openFavorite` needs the type and the view settings. */
  favorite: FavoriteQueryRow;
  /** Its database; a Redis favorite's index as `db<N>`. */
  dbName: string;
  /** ISO, when the favourite was last opened. Feeds both the subline and the recency sort. */
  lastUsedAt?: string;
}

/** A profile of any engine. Enter reveals it in the sidebar. */
export interface ConnectionCandidate extends CandidateBase {
  kind: 'connection';
  category: 'connection';
}

/** A cached MongoDB database. */
export interface MongoDatabaseCandidate extends CandidateBase {
  kind: 'mongoDatabase';
  category: 'database';
  dbName: string;
  /** Its collections were never synced into the local tree, so the palette has none to find. */
  isUnsynced: boolean;
}

/** A cached MongoDB collection. */
export interface MongoCollectionCandidate extends CandidateBase {
  kind: 'mongoCollection';
  category: 'collection';
  dbName: string;
  collectionName: string;
}

/** A PostgreSQL, ClickHouse or SQLite object from the cache or a pin. */
export interface SqlObjectCandidate extends CandidateBase {
  kind: 'sqlObject';
  category: 'collection';
  providerId: SqlObjectProvider;
  dbName: string;
  /** A PostgreSQL object's schema, between its database and its name in the path. */
  schemaName?: string;
  object: PaletteObject;
}

/** A Redis profile's cached database: Enter reveals it, Mod+Enter opens its key browser. */
export interface RedisDatabaseCandidate extends CandidateBase {
  kind: 'redisDatabase';
  category: 'database';
  providerId: 'redis';
  /** `db<N>`, as the tree shows it. */
  dbName: string;
  database: number;
}

/** A pinned Redis key: Enter opens the key browser on it, reading the key only. */
export interface RedisKeyCandidate extends CandidateBase {
  kind: 'redisKey';
  category: 'collection';
  providerId: 'redis';
  dbName: string;
  key: { database: number; base64: string };
}

/** A registered command (`commandPalette.commands.ts`). */
export interface CommandCandidate extends CandidateBase {
  kind: 'command';
  category: 'command';
  commandId: CommandId;
  /** The catalog's category, such as Tabs or Query. */
  commandCategory: string;
  description?: string;
  /** Human-readable chords for the command, e.g. `['⌘⇧T']`. Empty when unbound. */
  keys: string[];
  /** The tab a tab command acts on; it runs only while that tab is current. */
  targetTitle?: string;
  targetTabId?: string;
  /** A log command's scope in words: "Connection attempts for Orders (PostgreSQL)". */
  scope?: string;
  /** The connection a scoped log command binds when the palette opens. */
  scopeConnectionId?: string;
}

/** One palette row: a discriminated union on `kind`. */
export type PaletteCandidate =
  | OpenTabCandidate
  | ClosedTabCandidate
  | FavoriteCandidate
  | ConnectionCandidate
  | MongoDatabaseCandidate
  | MongoCollectionCandidate
  | SqlObjectCandidate
  | RedisDatabaseCandidate
  | RedisKeyCandidate
  | CommandCandidate;

export type PaletteKind = PaletteCandidate['kind'];

/** A SQL object as its palette row holds it (`commandPalette.cached.ts`). */
export interface PaletteObject {
  providerId: SqlObjectProvider;
  /** The native kind: `table`, `view`, `function`, `sequence`, … */
  kind: string;
  locator: SqlObjectLocator;
  /** The locator's canonical text, which the row's ID carries. */
  locatorKey: string;
  /** A routine's argument types, as PostgreSQL writes them. */
  signature?: string;
  /** A PostgreSQL relation's row estimate; null when PostgreSQL has none. */
  estimatedRows?: number | null;
  /** The coverage of the object's parent; `never` for a pin the cache holds no row of. */
  coverage: CachedCoverageState;
  /** The kinds of the parent that no listing covered; the preview names them. */
  missing?: readonly string[];
  /** When the listing that wrote the row started; null for a pin the cache holds no row of. */
  cachedAt: number | null;
  /** `unavailable`: the pinned object is gone; the row stays and Enter does nothing. */
  availability: 'available' | 'unavailable';
}

/** An engine the Database type filter names (`commandPalette.typeFilter.ts`). */
export type PaletteType = 'mongodb' | 'postgresql' | 'sqlite' | 'redis' | 'clickhouse';

/** The type filter's value: `null` for All types. */
export type TypeFilter = PaletteType | null;

/** One message of the palette, with the action it offers (`commandPalette.messages.ts`). */
export interface PaletteNote {
  text: string;
  /** Open catalog shows this profile in the sidebar. Absent in a detached window. */
  openCatalogFor?: string;
  /** Retry reads the local cache again. */
  retry?: true;
}

/** One choice of the palette's connection filter (`commandPalette.filters.ts`). */
export interface ConnectionChoice {
  id: string;
  name: string;
  color?: string;
  /** The chosen connection is no longer in the profiles list. */
  unavailable?: boolean;
}

/** A search result paired with its match metadata for ranking + highlighting. */
export type ScoredResult = {
  result: PaletteCandidate;
  score: number;
  /** Matched character indices in the result's display title (for highlighting). */
  titlePositions: number[];
  /** A snippet of matched code, when the match was found inside code. */
  snippet: CodeSnippet | null;
  /** Tagged for `path` and `code`, so a match with no title highlight is explained. */
  matchedIn: MatchedIn | null;
};

export type GroupedResults = Partial<Record<PaletteCategory, ScoredResult[]>>;
export type CategoryCounts = Partial<Record<PaletteCategory, number>>;

/**
 * The preview pane's one shape, filled from fetched data only, so it renders on every arrow press.
 */
export type PalettePreview = {
  title: string;
  /** A short kind label beside the title — `query`, `markdown`, `pinned`, `not indexed`, … */
  badge?: string;
  /** Breadcrumb, host, or category. */
  subtitle: string;
  /** The connection's colour, for the dot beside the title. */
  accentColor?: string;
  /** Prose: a favourite's note, a command's description, why a database is empty. */
  description?: string;
  /** The stat tiles — documents / size / indexes. */
  stats?: { label: string; value: string }[];
  /** Labelled lines in monospace; `prose` lines are wrapped sentences. */
  sections?: { label: string; lines: string[]; prose?: true }[];
  /** At most 40 lines and 16 KiB, `truncated` when cut; Copy copies all. */
  code?: {
    text: string;
    language: 'javascript' | 'markdown' | 'json' | 'sql' | 'plaintext';
    truncated: boolean;
  };
  /** One line under the fold saying what Enter will actually do. */
  footnote?: string;
};

/** The verbs a row offers. `primary` is Enter; the rest hang off modifiers. */
export type PaletteActionId = 'primary' | 'secondary' | 'copy';

export type PaletteAction = {
  id: PaletteActionId;
  /** Display chord, e.g. `↵` or `⌘↵`. */
  keys: string;
  label: string;
};

/** Derived from the procedures, like `data/queries/tab.ts`'s row type. */
export type ConnectionTreeNode = ProfileRecord;
export type PinnedCollectionRow = Extract<
  Awaited<ReturnType<TrpcClient['providerCatalog']['listPins']['query']>>[number],
  { dbName: string }
>;
export type FavoriteQueryRow = Awaited<
  ReturnType<TrpcClient['favoriteQueries']['getAll']['query']>
>[number];

export interface CommandPaletteController {
  /** Always `true` in the app; kept for the view's guard. */
  isOpen: boolean;
  search: string;
  setSearch: (value: string) => void;
  /** The active prefix mode, or `null` for the everything-search. */
  prefix: PalettePrefix | null;
  mode: 'recents' | 'search';
  grouped: GroupedResults;
  recents: ScoredResult[];
  counts: CategoryCounts;
  availableCategories: PaletteCategory[];
  activeCategory: PaletteCategory | null;
  toggleCategory: (type: PaletteCategory | null) => void;
  cycleCategory: (direction: 1 | -1) => void;
  /** The connection filter, `null` for All connections. */
  connectionFilter: string | null;
  setConnectionFilter: (connectionId: string | null) => void;
  connectionChoices: ConnectionChoice[];
  /** The current tab's connection: the Current connection choice, absent when `null`. */
  currentConnectionId: string | null;
  /** The Database type filter, `null` for All types. */
  typeFilter: PaletteType | null;
  setTypeFilter: (type: PaletteType | null) => void;
  /** The engines the type filter offers; empty when there is one engine, and then it is hidden. */
  typeChoices: PaletteType[];
  /** The next type from the keyboard; false when the filter is hidden. */
  cycleTypeFilter: () => boolean;
  /** That key's chord, such as Alt+T; empty when unbound. */
  typeChord: string;
  /** The line above a search's results: what the search covers. */
  coverageNote: PaletteNote | null;
  /** The list's text when a search finds nothing. */
  emptyNote: PaletteNote | null;
  /** Shows the profile in the sidebar and lists nothing. */
  openCatalog: (connectionId: string) => void;
  /** Reads the local cache again. */
  retryIndex: () => void;
  /** Runs the note's action from the keyboard; false when the note offers none. */
  runNoteAction: () => boolean;
  /** The note action's chord, such as Ctrl+O; empty when unbound. */
  noteChord: string;
  matchedCount: number;
  /** How many rows the list is actually showing — `matchedCount` minus the category filter. */
  visibleCount: number;
  hasResults: boolean;
  isCapped: boolean;
  handleClose: () => void;
  handleSelect: (resultId: string) => void;
  /** By each group's best score, since cmdk selects the first row in the DOM. */
  groupOrder: PaletteCategory[];
  groupLabels: Record<PaletteCategory, string>;
  /** The highlighted row. Owned here, not by cmdk, because the preview is derived from it. */
  selectedId: string | null;
  /**
   * The user's row left the list; the view gives cmdk a value no row has, so nothing auto-selects.
   */
  selectionLost: boolean;
  setSelected: (resultId: string) => void;
  preview: PalettePreview | null;
  /** The verbs available on the selected row, for the footer. */
  actions: PaletteAction[];
  runAction: (id: PaletteActionId) => void;
  isPreviewOpen: boolean;
  togglePreview: () => void;
  /** The preview chord as this platform writes it, via `formatChord`. */
  previewChord: string;
}
