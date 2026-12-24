/**
 * The rows of the connection form's tree select, as data, for MongoDB, PostgreSQL and ClickHouse
 * (the engine names its levels, a source gives what the server listed). A checkbox is the row's own
 * rule in its container (checked means shown); a container counts the listed children its rule
 * hides. A name only a rule holds is a `stale` row, shown only where the container was listed, so
 * it can be removed. Under MongoDB's every-database rule a collection's row is off with
 * `everyDatabase` as the reason. Long lists page by `PAGE_ROWS` with a `more` row; a search keeps
 * matching rows and opens their containers.
 */

import { pathKey } from '@shared/schemaCuration';
import {
  type FilterMode,
  hiddenByEveryDatabaseRule,
  isChildVisible,
  ruleAt,
  type TreeFilter
} from '@shared/tree/treeChildFilters';

/** The rows a container shows before its `more` row. */
export const PAGE_ROWS = 100;

/** An engine's levels under the connection, from the databases down. */
export interface TreeFilterEngine {
  providerId: 'mongodb' | 'postgresql' | 'clickhouse';
  /** The plural noun of each level: `databases`, then `collections` or `schemas`, and so on. */
  nouns: readonly string[];
}

export const TREE_FILTER_ENGINES: Readonly<
  Record<TreeFilterEngine['providerId'], TreeFilterEngine>
> = {
  mongodb: { providerId: 'mongodb', nouns: ['databases', 'collections'] },
  postgresql: { providerId: 'postgresql', nouns: ['databases', 'schemas', 'tables and views'] },
  clickhouse: { providerId: 'clickhouse', nouns: ['databases', 'tables and views'] }
};

/** What the form knows of one container's children. */
export interface ContainerListing {
  /** The names the server listed, in its order; undefined when the container was never listed. */
  names?: readonly string[];
  /** A listing in flight. */
  loading?: boolean;
  /** The last listing failed. */
  error?: string;
}

/** A line inside an open container that says why it shows no rows, or offers more. */
export interface TreeFilterNote {
  text: string;
  tone: 'quiet' | 'error';
  action?: 'retry' | 'more';
}

export interface TreeFilterRow {
  /** The row's ID in the tree: its path and name, or a note's container and kind. */
  id: string;
  /** The container the row belongs to: `[]` for a database. */
  path: string[];
  name: string;
  checked: boolean;
  /** A rule holds the name and the listed container has no such child. */
  stale: boolean;
  /** MongoDB's every-database rule hides it. */
  everyDatabase: boolean;
  /** The row has children of its own. */
  container: boolean;
  /** Its listed children that its rule hides. */
  hiddenCount: number;
  /** Its rule's mode, when its rule holds a name. */
  mode?: FilterMode;
  /** Why the row's checkbox does nothing: the connection's own database always shows. */
  locked?: string;
  /** A note in place of a row. */
  note?: TreeFilterNote;
  children?: TreeFilterRow[];
}

/** A row's tree ID. Notes take their container's key with a suffix. */
export function treeFilterRowId(path: readonly string[], name: string): string {
  return `tf:${JSON.stringify([...path, name])}`;
}

export interface TreeFilterInput {
  engine: TreeFilterEngine;
  filter: TreeFilter;
  listingOf: (path: readonly string[]) => ContainerListing;
  /** Whether a container's listing can load now: the connection is open. */
  canLoad: boolean;
  /** The open containers' keys (`pathKey`). */
  expanded: ReadonlySet<string>;
  /** The rows each container shows, by its key; `PAGE_ROWS` when absent. */
  limits: ReadonlyMap<string, number>;
  /** The search term, lower case and trimmed; empty for none. */
  term: string;
  /** A SQL connection's own database, which the tree always shows. */
  ownDatabase?: string | undefined;
}

/** The names of a container's rows: the listed ones, then the names its rule holds and no
 * listing has. */
function namesOf(input: TreeFilterInput, path: readonly string[]) {
  const listing = input.listingOf(path);
  const listed = listing.names ?? [];
  const rule = ruleAt(input.filter, path);
  const listedSet = new Set(listed);
  const extra = rule.names.filter((name) => !listedSet.has(name));
  return { listing, listed, extra };
}

/** The note an open container shows when it has no row to show. */
function emptyNote(
  input: TreeFilterInput,
  listing: ContainerListing,
  noun: string,
  depth: number
): TreeFilterNote | undefined {
  if (listing.loading) return { text: 'Loading…', tone: 'quiet' };
  if (listing.error) {
    return { text: `Could not list the ${noun}. ${listing.error}`, tone: 'error', action: 'retry' };
  }
  if (listing.names === undefined) {
    return input.canLoad
      ? { text: `The ${noun} are not listed yet.`, tone: 'quiet', action: 'retry' }
      : {
          text:
            depth === 0
              ? `The ${noun} show here after the connection is saved and connected. Type a name below to hide or show it now.`
              : `The ${noun} show here after a connect.`,
          tone: 'quiet'
        };
  }
  if (listing.names.length === 0) return { text: `No ${noun}`, tone: 'quiet' };
  return undefined;
}

/** Whether a row's name, or a row under it, holds the term. */
function matches(input: TreeFilterInput, path: readonly string[], name: string): boolean {
  if (!input.term) return true;
  if (name.toLowerCase().includes(input.term)) return true;
  const childPath = [...path, name];
  if (childPath.length >= input.engine.nouns.length) return false;
  const { listed, extra } = namesOf(input, childPath);
  return [...listed, ...extra].some((child) => matches(input, childPath, child));
}

function rowsOf(input: TreeFilterInput, path: string[]): TreeFilterRow[] {
  // The every-database rule is a row's own reason, so the checkbox reads the other rules.
  const ownRules = {
    ...input.filter,
    collectionFilterMode: undefined,
    filteredCollections: undefined
  };
  const depth = path.length;
  const noun = input.engine.nouns[depth] ?? 'objects';
  const { listing, listed, extra } = namesOf(input, path);
  const all = [...listed, ...extra].filter((name) => matches(input, path, name));
  const limit = input.term ? all.length : (input.limits.get(pathKey(path)) ?? PAGE_ROWS);
  const listedSet = new Set(listed);
  const rows: TreeFilterRow[] = all.slice(0, limit).map((name) => {
    const childPath = [...path, name];
    const container = childPath.length < input.engine.nouns.length;
    const childRule = container ? ruleAt(input.filter, childPath) : undefined;
    const childListed = container ? (input.listingOf(childPath).names ?? []) : [];
    const everyDatabase = hiddenByEveryDatabaseRule(input.filter, path, name);
    const own = path.length === 0 && name === input.ownDatabase;
    const open = container && (input.expanded.has(pathKey(childPath)) || !!input.term);
    return {
      id: treeFilterRowId(path, name),
      path,
      name,
      // The row's own rule: the every-database rule is its own reason.
      checked: own || (!everyDatabase && isChildVisible(ownRules, path, name)),
      ...(own ? { locked: 'The tree always shows the database this connection opens.' } : {}),
      stale: listing.names !== undefined && !listedSet.has(name),
      everyDatabase,
      container,
      hiddenCount: container
        ? childListed.filter((child) => !isChildVisible(input.filter, childPath, child)).length
        : 0,
      ...(childRule && childRule.names.length > 0 ? { mode: childRule.mode } : {}),
      ...(open ? { children: rowsOf(input, childPath) } : container ? { children: [] } : {})
    };
  });
  const empty =
    all.length === 0 && !input.term ? emptyNote(input, listing, noun, depth) : undefined;
  const more = all.length - limit;
  const tail: TreeFilterNote | undefined =
    empty ?? (more > 0 ? { text: `${more} more`, tone: 'quiet', action: 'more' } : undefined);
  // A failed reload keeps the rows it had, with its line first.
  const failed: TreeFilterNote | undefined =
    !empty && listing.error
      ? { text: `Could not list the ${noun}. ${listing.error}`, tone: 'error', action: 'retry' }
      : undefined;
  // A container never listed says so above the names its rule holds, such as a new
  // connection's system databases.
  const unlisted: TreeFilterNote | undefined =
    !empty && !failed && !input.term && listing.names === undefined && !listing.loading
      ? emptyNote(input, listing, noun, depth)
      : undefined;
  return [
    ...(failed ? [noteRow(path, 'error', failed)] : []),
    ...(unlisted ? [noteRow(path, 'unlisted', unlisted)] : []),
    ...rows,
    ...(tail ? [noteRow(path, 'note', tail)] : [])
  ];
}

function noteRow(path: string[], kind: string, note: TreeFilterNote): TreeFilterRow {
  return {
    id: `tf-${kind}:${pathKey(path)}`,
    path,
    name: '',
    checked: false,
    stale: false,
    everyDatabase: false,
    container: false,
    hiddenCount: 0,
    note
  };
}

/** The tree select's rows: the databases, each with the rows of its open levels. */
export function treeFilterRows(input: TreeFilterInput): TreeFilterRow[] {
  return rowsOf(input, []);
}

export { pathKey as treeFilterPathKey };
