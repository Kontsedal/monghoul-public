import type { Ctx } from '@kontsedal/olas-core';
import { openDatabaseMapTab } from '@renderer/data/writes/tabs';
import { encodeTreeId } from '@renderer/utils/treeIds';
import { adminProtection } from '@renderer/utils/writeProtection';
import type { DatabaseMenuTarget } from '../../sidebar.types';
import type { SidebarWrites } from '../../sidebar.writes';
import type { MenuActionTools } from './sidebar.menuActionTools';

/** The handlers of a database row's menu: its size, its map, rename, drop, export and import. */
export function createDatabaseMenuActions(
  ctx: Ctx,
  tools: MenuActionTools,
  writes: Pick<SidebarWrites, 'calculateDbSizeMutation' | 'dropDatabaseMutation'>
) {
  const {
    closeMenu,
    openMenuModal,
    addLoadingKey,
    removeLoadingKey,
    refreshList,
    rereadList,
    findConnection,
    connectionNameOf,
    errorText
  } = tools;
  const { calculateDbSizeMutation, dropDatabaseMutation } = writes;

  function refreshDatabase(target: DatabaseMenuTarget): Promise<void> {
    closeMenu();
    return refreshList(encodeTreeId('db', target.connectionId, target.dbName));
  }

  async function calculateDbSize(target: DatabaseMenuTarget): Promise<void> {
    const { connectionId, dbName } = target;
    const connectionName = connectionNameOf(connectionId);
    const dbId = encodeTreeId('db', connectionId, dbName);
    closeMenu();

    try {
      addLoadingKey(dbId);
      await calculateDbSizeMutation.run({ connectionId, dbName });
      // The size is in the connection's descriptions.
      await rereadList(encodeTreeId('connection', connectionId));
      ctx.deps.toast.success(`Calculated size for database "${dbName}" (${connectionName})`);
    } catch (error) {
      ctx.deps.toast.error('Failed to calculate size', { detail: errorText(error) });
    } finally {
      removeLoadingKey(dbId);
    }
  }

  /** One map per database: the sidecar opens it, or brings the open one to the front. */
  function openDatabaseMap(target: DatabaseMenuTarget): void {
    closeMenu();
    void openDatabaseMapTab(ctx.deps.trpc, {
      connectionId: target.connectionId,
      dbName: target.dbName,
      title: `Map: ${target.dbName}`
    }).catch(() => {});
  }

  function renameDatabase(target: DatabaseMenuTarget): void {
    openMenuModal({
      kind: 'renameDatabase',
      connectionId: target.connectionId,
      connectionName: connectionNameOf(target.connectionId),
      currentDbName: target.dbName
    });
    closeMenu();
  }

  async function dropDatabase(target: DatabaseMenuTarget): Promise<void> {
    const { connectionId, dbName } = target;
    const connectionName = connectionNameOf(connectionId);
    closeMenu();

    const protection = adminProtection(findConnection(connectionId), dbName);

    if (
      await ctx.deps.confirm.ask({
        title: 'Drop Database',
        message: `Are you sure you want to drop the database "${dbName}" on connection "${connectionName}"? This will permanently delete all collections and data. This cannot be undone.`,
        ...protection.confirmProps
      })
    ) {
      const dbId = encodeTreeId('db', connectionId, dbName);
      try {
        addLoadingKey(dbId);
        await dropDatabaseMutation.run({
          connectionId,
          dbName,
          bypassWriteProtection: protection.bypass
        });
        await rereadList(encodeTreeId('connection', connectionId));
        ctx.deps.toast.success(`Database "${dbName}" dropped from "${connectionName}"`);
      } catch (error) {
        ctx.deps.toast.error('Failed to drop database', { detail: errorText(error) });
      } finally {
        removeLoadingKey(dbId);
      }
    }
  }

  function exportDatabase(target: DatabaseMenuTarget): void {
    openMenuModal({
      kind: 'exportDatabase',
      connectionId: target.connectionId,
      dbName: target.dbName
    });
    closeMenu();
  }

  function importCollectionToDatabase(target: DatabaseMenuTarget): void {
    openMenuModal({
      kind: 'importCollectionToDatabase',
      connectionId: target.connectionId,
      dbName: target.dbName
    });
    closeMenu();
  }

  function createCollection(target: DatabaseMenuTarget): void {
    openMenuModal({
      kind: 'createCollection',
      connectionId: target.connectionId,
      connectionName: connectionNameOf(target.connectionId),
      dbName: target.dbName
    });
    closeMenu();
  }

  return {
    createCollection,
    refreshDatabase,
    importCollectionToDatabase,
    exportDatabase,
    calculateDbSize,
    openDatabaseMap,
    renameDatabase,
    dropDatabase
  };
}
