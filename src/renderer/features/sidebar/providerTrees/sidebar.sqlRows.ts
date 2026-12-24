/**
 * The row builders every SQL engine's tree shares: the root row, a listing's status line, the
 * refresh button, and the rows of several kinds one kind after another. Each engine's rows module
 * (`sidebar.postgresqlRows.ts`, `sidebar.clickhouseRows.ts` and the others) builds its rows with
 * them, so every tree draws the same rows.
 */

import { isVisibleUnderFilter } from '@shared/connectionTypes';
import type { PostgresqlTreeOptions } from '@shared/providers/providerUiState';
import { drawsHiddenRow, hiddenChild, hiddenRow, splitShown } from '../rows/sidebar.hiddenRows';
import {
  hiddenByFilter,
  type SidebarRow,
  type StatusLine,
  type StatusLineAction,
  statusRow
} from '../rows/sidebar.rows';
import type { SqlListingView } from './sidebar.sqlListing';

/**
 * Whether the tree draws a database: the filter shows it, or it is the profile's own. The
 * SQL engines share it: PostgreSQL's own database shows even when the filter hides `postgres`.
 */
export function isShownDatabase(
  database: string,
  tree: Pick<PostgresqlTreeOptions, 'dbFilterMode' | 'filteredDatabases'>,
  ownDatabase: string | undefined
): boolean {
  return (
    database === ownDatabase ||
    isVisibleUnderFilter(database, tree.dbFilterMode, tree.filteredDatabases)
  );
}

/**
 * The status line of an open listing, or null when its rows say everything. A problem comes
 * first, then the first load, then an empty list, then a refused database listing, then a next
 * page. `hidden` counts the listed databases the connection's filter hides: the line
 * counts the shown ones, and says so when the filter hides them all, in MongoDB's words.
 */
export function listingStatus(
  view: SqlListingView<unknown> | undefined,
  noun: string,
  actions: { retry: () => void; loadMore: () => void },
  hidden = 0
): StatusLine | null {
  const retry: StatusLineAction = { label: 'Retry', title: 'List it again', run: actions.retry };
  if (!view) return { kind: 'note', text: 'Loading…', actions: [] };
  const rows = view.listing?.items.length ?? 0;
  const { problem } = view;
  if (problem?.kind === 'denied') {
    return { kind: 'error', text: 'No access', detail: problem.message, actions: [retry] };
  }
  if (problem?.kind === 'missing') {
    return { kind: 'note', text: 'No longer exists', detail: problem.message, actions: [retry] };
  }
  if (problem?.kind === 'password') {
    return {
      kind: 'note',
      text: 'Password needed',
      detail: 'The connection does not save its password.',
      actions: [{ label: 'Retry', title: 'Ask for the password again', run: actions.retry }]
    };
  }
  // A Retry or a Load more in flight keeps its line, so the focus on it stays.
  if (view.refreshing && rows > 0 && view.refreshFor === 'more') {
    return { kind: 'note', text: `${rows} loaded, loading more…`, actions: [] };
  }
  if (problem && rows === 0) {
    return { kind: 'error', text: 'Could not list', detail: problem.message, actions: [retry] };
  }
  if (problem) {
    return {
      kind: 'note',
      text: 'Cached list. The last refresh failed',
      detail: problem.message,
      actions: [retry]
    };
  }
  if (!view.listing || (rows === 0 && (view.refreshing || view.listing.coverage === 'never'))) {
    return { kind: 'note', text: 'Loading…', actions: [] };
  }
  if (rows === 0 && view.listing.coverage === 'complete') {
    return { kind: 'note', text: `No ${noun}`, actions: [] };
  }
  if (view.listing.listingError) {
    return {
      kind: 'note',
      text: "Only the connection's database",
      detail: view.listing.listingError,
      actions: [retry]
    };
  }
  const shown = rows - hidden;
  if (view.canLoadMore) {
    return {
      kind: 'note',
      // A listing nobody finished, with no row cached.
      text: rows === 0 ? 'Not listed yet' : shown === 0 ? 'None shown' : `${shown} loaded`,
      ...(hidden > 0 ? { detail: `The filter hides ${hidden} of them.` } : {}),
      actions: [{ label: 'More', title: 'Load more', run: actions.loadMore }]
    };
  }
  if (view.listing.coverage === 'stale' && !view.refreshing) {
    return {
      kind: 'note',
      text: rows === 0 ? 'Cached list, empty' : 'Cached list',
      detail: 'The list may be out of date. Retry lists it again.',
      actions: [retry]
    };
  }
  // A refresh from the first page over cached rows keeps a line too.
  if (view.refreshing && view.refreshFor === 'first') {
    return { kind: 'note', text: 'Refreshing…', actions: [] };
  }
  // A filter that hides every row would leave the parent with no line at all.
  if (rows > 0 && shown === 0) {
    return { kind: 'note', text: hiddenByFilter(rows, 'database'), actions: [] };
  }
  return null;
}

/** What the row builders read of a navigation member. */
export interface SqlRowsSource<Item> {
  listings: ReadonlyMap<string, SqlListingView<Item>>;
  loadMore(rowId: string): void;
  refresh(rowId: string): void;
}

/** A kind's listing below a parent: its row ID, its label and its noun. */
export interface SqlKindListing {
  id: string;
  label: string;
  noun: string;
}

/** The root row's input, every engine's. */
export interface SqlRootInput {
  connectionId: string;
  name: string;
  color: string | undefined;
  /** The provider's display name, the root's quiet type label. */
  typeLabel: string;
  /** The provider's id: the root's icon is its logo; none keeps the link. */
  engine?: string;
  /** The filter's term; a root shows only when its name matches it. */
  searchTerm: string;
  /** The profile's context is open: the root's icon and accessible name say so. */
  connected?: boolean;
}

export interface SqlRootRows {
  row: SidebarRow;
  /** What Enter does on each status row, by its ID. */
  statusActions: Map<string, () => void>;
}

/** The row builders over one member's listings; `term` is the filter's lower-case term. */
export function createSqlRowKit<Item>(source: SqlRowsSource<Item> | undefined, term: string) {
  const statusActions = new Map<string, () => void>();

  const refreshSuffix = (rowId: string, label: string): SidebarRow['suffix'] =>
    source
      ? {
          refresh: {
            rowId,
            label,
            busy: source.listings.get(rowId)?.refreshing === true,
            onRefresh: () => source.refresh(rowId)
          }
        }
      : undefined;

  /** A listing's children with its status row: first, or last when it offers Load more. */
  const withStatus = (
    rowId: string,
    noun: string,
    rows: SidebarRow[],
    /** A kind's name before its line, where no group row names the kind. */
    kind?: string,
    /** The listed rows the connection's filter hides (`listingStatus`). */
    hidden = 0
  ): SidebarRow[] => {
    if (!source || term) return rows;
    const view = source.listings.get(rowId);
    const found = listingStatus(
      view,
      noun,
      {
        retry: () => source.refresh(rowId),
        loadMore: () => source.loadMore(rowId)
      },
      hidden
    );
    if (!found) return rows;
    const line =
      kind && found.text !== 'Loading…' ? { ...found, text: `${kind}: ${found.text}` } : found;
    const status = statusRow(rowId, line);
    const first = line.actions[0];
    if (first) statusActions.set(status.id, first.run);
    return line.actions[0]?.label === 'More' ? [...rows, status] : [status, ...rows];
  };

  const itemsOf = (rowId: string): Item[] => source?.listings.get(rowId)?.listing?.items ?? [];

  /** A kind's listing has ended with no row: it draws nothing, not even its line. */
  const emptyListing = (rowId: string): boolean => {
    const view = source?.listings.get(rowId);
    return (
      !!view &&
      (view.listing?.items.length ?? 0) === 0 &&
      view.listing?.coverage === 'complete' &&
      !view.problem &&
      !view.canLoadMore &&
      !view.refreshing
    );
  };

  /**
   * The rows of several kinds, one kind after another: each kind's rows with its
   * line, no line for an empty kind, and one Loading line for the kinds that still load. The
   * items `shown` refuses are left out and answered as `hidden`, in the kinds' order.
   */
  const kindRows = (
    kinds: readonly SqlKindListing[],
    rowOf: (item: Item) => SidebarRow,
    /** Each kind's name before its line; false where a group row names the kind. */
    named = true,
    shown: (item: Item) => boolean = () => true
  ) => {
    const rows: SidebarRow[] = [];
    const hidden: Item[] = [];
    let loading = false;
    for (const kind of kinds) {
      if (emptyListing(kind.id)) continue;
      const split = splitShown(itemsOf(kind.id), shown);
      hidden.push(...split.hidden);
      const items = split.visible.map(rowOf);
      const view = source && !term ? source.listings.get(kind.id) : undefined;
      const status = listingStatus(view, kind.noun, {
        retry: () => source?.refresh(kind.id),
        loadMore: () => source?.loadMore(kind.id)
      });
      if (status?.text === 'Loading…' && items.length === 0) {
        if (loading) continue;
        loading = true;
      }
      rows.push(...withStatus(kind.id, kind.noun, items, named ? kind.label : undefined));
    }
    return { rows, empty: kinds.every((kind) => emptyListing(kind.id)), hidden };
  };

  /**
   * A container's hidden row with its hidden children (`sidebar.hiddenRows.ts`), or none: no
   * hidden child, only system databases, the filter's term, or no Show Again to offer.
   */
  const hiddenRows = (
    providerId: string,
    parentId: string,
    path: string[],
    hidden: readonly { name: string; row: SidebarRow }[],
    noun: string,
    showAgain: ((path: string[], name: string) => void) | undefined
  ): SidebarRow[] => {
    const names = hidden.map((one) => one.name);
    if (!showAgain || term || !drawsHiddenRow(providerId, path, names)) return [];
    const children = hidden.map(({ name, row }) =>
      hiddenChild(row, 'Show again', () => showAgain(path, name))
    );
    return [hiddenRow(parentId, children, noun)];
  };

  return { statusActions, refreshSuffix, withStatus, itemsOf, emptyListing, kindRows, hiddenRows };
}

/** The root row of a SQL profile: its name, its type label, its status and its children. */
export function sqlRootRow(
  input: SqlRootInput,
  suffix: SidebarRow['suffix'],
  children: () => SidebarRow[]
): SidebarRow {
  const { connectionId, name, color, typeLabel, connected, engine } = input;
  const term = input.searchTerm.toLowerCase().trim();
  const rootId = `connection:${connectionId}`;
  return {
    id: rootId,
    label: {
      kind: 'name',
      text: name,
      term,
      quiet: typeLabel,
      ...(connected === undefined ? {} : { connected })
    },
    title: `${name} (${typeLabel})`,
    icon: {
      kind: 'item',
      itemId: rootId,
      loading: false,
      color,
      ...(engine ? { engine } : {}),
      ...(connected === undefined ? {} : { connected })
    },
    expandable: true,
    stickyLevel: 0,
    suffix,
    // The filter finds a root by its name only: the catalog search is the palette's.
    children: term ? [] : children()
  };
}

/** Whether the filter's term shows a root: it matches the root's name. */
export function rootMatches(name: string, searchTerm: string): boolean {
  const term = searchTerm.toLowerCase().trim();
  return !term || name.toLowerCase().includes(term);
}

/** The IDs of the rows below `rows`, theirs included, that `pick` takes. */
export function collectRowIds(
  rows: readonly SidebarRow[],
  pick: (row: SidebarRow) => boolean
): ReadonlySet<string> {
  const ids = new Set<string>();
  const walk = (level: readonly SidebarRow[]) => {
    for (const row of level) {
      if (pick(row)) ids.add(row.id);
      if (row.children) walk(row.children);
    }
  };
  walk(rows);
  return ids;
}

/** Marks which action a status line offers first; the menu runs it through the member. */
const STATUS_ACTIONS = { retry: () => {}, loadMore: () => {} };

/**
 * A status row's menu target, or null when its line offers no action. The menu offers the
 * line's own first action, so the two never differ.
 */
export function statusTargetOf(
  view: SqlListingView<unknown> | undefined,
  base: { connectionId: string; configRevision: number; rowId: string; listId: string }
): {
  type: 'catalogStatus';
  connectionId: string;
  configRevision: number;
  rowId: string;
  listId: string;
  action: 'retry' | 'loadMore';
} | null {
  if (!view) return null;
  const run = listingStatus(view, '', STATUS_ACTIONS)?.actions[0]?.run;
  const action =
    run === STATUS_ACTIONS.loadMore ? 'loadMore' : run === STATUS_ACTIONS.retry ? 'retry' : null;
  return action ? { type: 'catalogStatus', ...base, action } : null;
}
