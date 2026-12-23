/**
 * Refresh All of a connection of any engine: from its row, from the palette for every open
 * connection, and quietly after a DDL push.
 */
import type { Ctx, ReadSignal } from '@kontsedal/olas-core';
import { encodeTreeId } from '@renderer/utils/treeIds';
import type { UserDisconnects } from '../sidebar.userDisconnects';
import { ownerRowOf, resolveContextMenuTarget } from '../utils/treeIdHelpers';
import { indexListKeyOf, type TreeConnection } from './mongodb/sidebar.catalog';
import type { SqlTrees } from './sidebar.sqlTrees';

export interface SidebarRefreshAllCollaborators {
  connections: ReadSignal<TreeConnection[]>;
  expandedItems: ReadSignal<string[]>;
  /** `sidebar.freshness.ts`. */
  refreshList: (listId: string) => Promise<void>;
  sqlTrees:
    | Pick<SqlTrees, 'refresh' | 'targetOf' | 'profileOf' | 'refreshAll' | 'connectionOf'>
    | undefined;
  /** Each connection's status: the palette's Refresh All skips one that is not online. */
  connectionStatuses: ReadSignal<Readonly<Record<string, string | undefined>>>;
  /** The connections the user disconnected: the palette's Refresh All skips them. */
  userDisconnects: Pick<UserDisconnects, 'has'>;
}

export function createSidebarRefreshAll(ctx: Ctx, deps: SidebarRefreshAllCollaborators) {
  const { connections, expandedItems, refreshList, sqlTrees, connectionStatuses, userDisconnects } =
    deps;

  /** Relist every open level of a connection, top first. */
  async function refreshConnectionAll(connectionId: string, quiet = false): Promise<void> {
    const root = encodeTreeId('connection', connectionId);
    const open = new Set(expandedItems.peek());
    if (sqlTrees?.profileOf(connectionId)) {
      // A collapsed root keeps the listings of the levels open under it, so they list again too
      // and show the server when it opens. A tree never opened has none: its F5 opens and
      // lists the root.
      if (!(await sqlTrees.refreshAll(connectionId, quiet))) sqlTrees.refresh(root);
      return;
    }
    await refreshList(root);
    // An index list counts only while its collection and database rows are open too: collapsing
    // a database leaves its children's IDs in the expansion.
    const indexes = [...open].flatMap((id) => {
      const key = indexListKeyOf(id);
      if (key?.connectionId !== connectionId) return [];
      const database = encodeTreeId('db', connectionId, key.database);
      const collection = encodeTreeId('collection', connectionId, key.database, key.collection);
      return open.has(database) && open.has(collection) ? [key.listId] : [];
    });
    await Promise.all(indexes.map((listId) => refreshList(listId)));
  }

  const refreshAll = {
    connection: refreshConnectionAll,
    /** Shift+F5 and the menu's Refresh All: the connection of the row. */
    row(itemId: string): void {
      const owner = ownerRowOf(itemId);
      const target =
        sqlTrees?.targetOf(owner) ?? resolveContextMenuTarget(owner, connections.value);
      // A Redis entry row has no menu target: its tree still knows its connection.
      const connectionId =
        (target as { connectionId?: string } | null)?.connectionId ?? sqlTrees?.connectionOf(owner);
      if (connectionId) void refreshConnectionAll(connectionId);
    },
    /** Refresh every open, online connection; never connects or prompts. */
    async open(): Promise<number> {
      const prefix = encodeTreeId('connection', '');
      const statuses = connectionStatuses.peek();
      const ids = expandedItems
        .peek()
        .filter((id) => id.startsWith(prefix))
        .map((id) => id.slice(prefix.length))
        // A MongoDB refresh connects first, so only an online one counts. A SQL connection goes
        // offline after a minute idle and lists again by itself, quietly, unless the user
        // disconnected it: the palette does not connect it again.
        .filter((id) =>
          sqlTrees?.profileOf(id) !== undefined
            ? statuses[id] === 'online' || !userDisconnects.has(id)
            : statuses[id] === 'online'
        );
      if (ids.length === 0) {
        ctx.deps.toast.info('No open connection to refresh');
        return 0;
      }
      await Promise.all(ids.map((id) => refreshConnectionAll(id, true)));
      return ids.length;
    }
  };

  // A DDL push relists the connection's open levels quietly; runs coalesce per connection.
  const ddlRuns = new Map<string, { again: boolean }>();
  async function relistAfterDdl(connectionId: string): Promise<void> {
    const running = ddlRuns.get(connectionId);
    if (running) {
      running.again = true;
      return;
    }
    const run = { again: true };
    ddlRuns.set(connectionId, run);
    try {
      while (run.again) {
        run.again = false;
        await sqlTrees?.refreshAll(connectionId, true);
      }
    } finally {
      ddlRuns.delete(connectionId);
    }
  }
  ctx.on(ctx.deps.events.sqlCatalogDdl, (change) => {
    void relistAfterDdl((change as { connectionId: string }).connectionId);
  });

  return refreshAll;
}
