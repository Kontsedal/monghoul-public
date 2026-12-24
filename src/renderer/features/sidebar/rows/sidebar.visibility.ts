/**
 * The tree's Hide and Show Again (`@shared/tree/treeChildFilters`): the write, and the visibility of a
 * menu's target. The menus of MongoDB's, PostgreSQL's and ClickHouse's rows and a hidden child's
 * Show Again button all go through `change`.
 *
 * The write applies at once, with no confirm: Show Again undoes a Hide, and a Hide only hides a row.
 * The sidecar changes the filter in one transaction and tells every window. This window reads the
 * filter again at once, so the row moves before the push arrives. No client closes and no listing
 * starts again: a MongoDB filter is a view column, and a SQL filter is a tree option.
 */
import type { Ctx, ReadSignal } from '@kontsedal/olas-core';
import { providerStateQuery } from '@renderer/data/queries/catalog/postgresqlCatalog';
import { profilesQuery } from '@renderer/data/queries/connections/providerProfiles';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { encodeTreeId } from '@renderer/utils/treeIds';
import { isChildVisible, TREE_FILTER_NAMES_MAX } from '@shared/tree/treeChildFilters';
import type { TreeConnection } from '../providerTrees/mongodb/sidebar.catalog';
import type { ContextMenuTarget } from '../sidebar.types';
import { hiddenRowId } from '../utils/hiddenRowIds';
import { type RowVisibility, rowVisibility } from './sidebar.hiddenRows';

export interface TreeVisibility {
  /** Hides or shows one row. A failure says so in a toast, and the tree stays as it was. */
  change(visibility: RowVisibility, action: 'hide' | 'show'): Promise<void>;
  /** MongoDB's Show Again of a hidden child's button. */
  showMongo(connectionId: string, path: string[], name: string): void;
  /** The visibility of a MongoDB database or collection target; undefined for any other. */
  mongoTargetVisibility(target: ContextMenuTarget): RowVisibility | undefined;
  /**
   * The hidden rows a reveal of a MongoDB database or collection opens, so a hidden one shows,
   * dim, under its container's hidden row.
   */
  mongoHiddenRows(connectionId: string, dbName: string, collectionName?: string): string[];
}

/** What a row's change is called in a toast: "the database app", "the table public.orders". */
function nameOf(visibility: RowVisibility): string {
  return [...visibility.path.slice(1), visibility.name].join('.');
}

export function createTreeVisibility(
  ctx: Ctx,
  deps: { treeConnections: ReadSignal<readonly TreeConnection[]> }
): TreeVisibility {
  const { treeConnections } = deps;

  /** A MongoDB row's visibility, from the tree's data: the filter and the listed names. */
  function mongoVisibility(
    connectionId: string,
    path: string[],
    name: string
  ): RowVisibility | undefined {
    const connection = treeConnections.peek().find((c) => c.id === connectionId);
    if (!connection) return undefined;
    const databases = connection.databases;
    const listed =
      path.length === 0
        ? databases.map((db) => db.name)
        : (databases.find((db) => db.name === path[0])?.collections ?? []).map((c) => c.name);
    return rowVisibility(connection, { providerId: 'mongodb', connectionId, path, name }, listed);
  }

  async function change(visibility: RowVisibility, action: 'hide' | 'show'): Promise<void> {
    const { connectionId, providerId, path, name, listed, lastShown } = visibility;
    // A Hide of the one name an "only these" rule shows hides every listed child.
    const needsListed = action === 'hide' && lastShown;
    if (needsListed && listed.length > TREE_FILTER_NAMES_MAX) {
      ctx.deps.toast.info(`Cannot hide ${nameOf(visibility)} here`, {
        detail: `The filter shows only this one of ${listed.length} names. Edit the connection's filter.`
      });
      return;
    }
    try {
      await ctx.deps.trpc.uiState.setTreeVisibility.mutate({
        connectionId,
        action,
        path,
        name,
        listed: needsListed ? listed : []
      });
      await (providerId === 'mongodb'
        ? bindFor(ctx.deps.trpc, profilesQuery).invalidate()
        : bindFor(ctx.deps.trpc, providerStateQuery).invalidate(connectionId));
    } catch (error) {
      ctx.deps.toast.error(
        action === 'hide'
          ? `Could not hide ${nameOf(visibility)}`
          : `Could not show ${nameOf(visibility)}`,
        { detail: error instanceof Error ? error.message : 'Unknown error' }
      );
    }
  }

  return {
    change,
    showMongo(connectionId, path, name) {
      const visibility = mongoVisibility(connectionId, path, name);
      if (visibility) void change(visibility, 'show');
    },
    mongoHiddenRows(connectionId, dbName, collectionName) {
      const connection = treeConnections.peek().find((c: TreeConnection) => c.id === connectionId);
      if (!connection) return [];
      const rows: string[] = [];
      if (!isChildVisible(connection, [], dbName)) {
        rows.push(hiddenRowId(encodeTreeId('connection', connectionId)));
      }
      if (collectionName !== undefined && !isChildVisible(connection, [dbName], collectionName)) {
        rows.push(hiddenRowId(encodeTreeId('db', connectionId, dbName)));
      }
      return rows;
    },
    mongoTargetVisibility(target) {
      if (target.type === 'database') {
        return mongoVisibility(target.connectionId, [], target.dbName);
      }
      if (target.type === 'collection') {
        return mongoVisibility(target.connectionId, [target.dbName], target.collectionName);
      }
      return undefined;
    }
  };
}
