/**
 * The engines' parts of the connection tree as one list: each entry is an engine's tree with the
 * provider ID its locators name and the menu targets it owns. Each call asks the entries in the
 * list's order, so a new engine joins with one entry, not with a new arm in every method.
 * `sidebar.sqlTrees.ts` builds the entries.
 */
import { computed, type ReadSignal } from '@kontsedal/olas-core';

/** What every engine's tree answers. Method syntax: each tree takes its own target type. */
export interface EngineTree<TTarget, TLocator, TRoot> {
  readonly roots: ReadSignal<ReadonlyMap<string, TRoot>>;
  readonly profileCount: ReadSignal<number>;
  owns(rowId: string): boolean;
  isExpandable(rowId: string): boolean;
  refresh(rowId: string): boolean;
  targetOf(rowId: string): TTarget | null;
  isLive(target: TTarget): boolean;
  profileOf(connectionId: string): { configRevision: number; name: string } | undefined;
  revealOf(
    connectionId: string,
    locator: TLocator
  ): Promise<{ open: string[]; row: string } | { hidden: string }>;
  /** Absent on an engine whose lists have no Load more (SQLite's). */
  loadMore?(listId: string): void;
  /** An entry row's own action (Redis's); true when the row is one. Absent on the others. */
  openEntry?(rowId: string): boolean;
  /**
   * The connection of any of its rows, an entry row too, whose menu target is null (Redis's).
   * Absent on an engine whose every row has a target.
   */
  connectionOf?(rowId: string): string | undefined;
  /**
   * Refresh All of a connection: its open listings list the server again, top level
   * first. False when the connection is not this tree's, or its tree was never opened.
   */
  refreshAll?(connectionId: string, quiet?: boolean): Promise<boolean>;
}

/** One engine of the list: its tree (absent when this build has none), its ID, its targets. */
export interface EngineTreeEntry<TTarget, TLocator, TRoot> {
  /** The provider ID its locators name, which routes `revealOf`. */
  providerId: string;
  tree: EngineTree<TTarget, TLocator, TRoot> | undefined;
  /** Whether a menu target is this engine's. */
  ownsTarget(target: TTarget): boolean;
  /** The text of a reveal when the tree is absent. */
  missing?: string;
}

/** The list's answers: every entry's, in its order. */
export interface ProviderTrees<TTarget, TLocator, TRoot> {
  readonly roots: ReadSignal<ReadonlyMap<string, TRoot>>;
  readonly profileCount: ReadSignal<number>;
  owns(rowId: string): boolean;
  isExpandable(rowId: string): boolean;
  refresh(rowId: string): boolean;
  targetOf(rowId: string): TTarget | null;
  isLive(target: TTarget): boolean;
  profileOf(connectionId: string): { configRevision: number; name: string } | undefined;
  loadMore(listId: string): void;
  /** Runs an entry row's action; true when an engine's tree holds the row. */
  openEntry(rowId: string): boolean;
  /** The connection of a row that has no menu target, such as a Redis entry row. */
  connectionOf(rowId: string): string | undefined;
  /** Refresh All of a SQL or Redis connection; false when no tree of it is open. */
  refreshAll(connectionId: string, quiet?: boolean): Promise<boolean>;
  revealOf(
    connectionId: string,
    locator: TLocator
  ): Promise<{ open: string[]; row: string } | { hidden: string }>;
}

/** A status row is every engine's: its connection names the tree. */
const statusConnection = (target: unknown): string | undefined => {
  const row = target as { type?: string; connectionId?: string };
  return row.type === 'catalogStatus' ? row.connectionId : undefined;
};

/**
 * The trees of `entries` behind one API. The first entry is the default: it takes a target or a
 * locator no other entry owns.
 */
export function createProviderTrees<TTarget, TLocator extends { providerId: string }, TRoot>(
  entries: readonly EngineTreeEntry<TTarget, TLocator, TRoot>[]
): ProviderTrees<TTarget, TLocator, TRoot> {
  const trees = () => entries.flatMap((entry) => (entry.tree ? [entry.tree] : []));
  const first = entries[0];
  return {
    roots: computed(() => new Map(trees().flatMap((tree) => [...tree.roots.value]))),
    profileCount: computed(() =>
      trees().reduce((count, tree) => count + tree.profileCount.value, 0)
    ),
    owns: (rowId) => trees().some((tree) => tree.owns(rowId)),
    isExpandable: (rowId) => trees().some((tree) => tree.isExpandable(rowId)),
    refresh: (rowId) => trees().some((tree) => tree.refresh(rowId)),
    targetOf(rowId) {
      for (const tree of trees()) {
        const target = tree.targetOf(rowId);
        if (target !== null) return target;
      }
      return null;
    },
    isLive(target) {
      const connectionId = statusConnection(target);
      if (connectionId !== undefined) {
        const holder = entries.find((entry) => entry.tree?.profileOf(connectionId));
        if (holder?.tree) return holder.tree.isLive(target);
      } else {
        const owner = entries.find((entry) => entry !== first && entry.ownsTarget(target));
        // A target of an engine this build has no tree of is not live.
        if (owner) return owner.tree?.isLive(target) === true;
      }
      return first?.tree?.isLive(target) === true;
    },
    profileOf(connectionId) {
      for (const tree of trees()) {
        const profile = tree.profileOf(connectionId);
        if (profile) return profile;
      }
      return undefined;
    },
    loadMore(listId) {
      for (const tree of trees()) tree.loadMore?.(listId);
    },
    openEntry: (rowId) => trees().some((tree) => tree.openEntry?.(rowId) === true),
    connectionOf(rowId) {
      for (const tree of trees()) {
        const connectionId = tree.connectionOf?.(rowId);
        if (connectionId !== undefined) return connectionId;
      }
      return undefined;
    },
    async refreshAll(connectionId, quiet) {
      for (const tree of trees()) {
        if (tree.profileOf(connectionId))
          return (await tree.refreshAll?.(connectionId, quiet)) ?? false;
      }
      return false;
    },
    revealOf(connectionId, locator) {
      const entry = entries.find((one) => one.providerId === locator.providerId) ?? first;
      if (!entry?.tree) {
        return Promise.resolve({ hidden: entry?.missing ?? 'This build shows no such tree.' });
      }
      return entry.tree.revealOf(connectionId, locator);
    }
  };
}
