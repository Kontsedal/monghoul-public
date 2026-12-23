import type { Ctx } from '@kontsedal/olas-core';
import { collectionValidationQuery } from '@renderer/data/queries/connections/connectionTree';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { encodeTreeId } from '@renderer/utils/treeIds';
import { adminProtection } from '@renderer/utils/writeProtection';
import { collectionChildId } from '@shared/tree/treeChildIds';
import type { IndexesMenuTarget, IndexMenuTarget, ValidationMenuTarget } from '../../sidebar.types';
import type { SidebarWrites } from '../../sidebar.writes';
import type { MenuActionTools } from './sidebar.menuActionTools';

export interface CollectionChildMenuActionsWrites
  extends Pick<
    SidebarWrites,
    'removeValidationMutation' | 'rebuildIndexMutation' | 'dropIndexMutation'
  > {
  /** `sidebar.catalog.ts`'s refresh of one listing. */
  refreshListing: (listId: string) => Promise<unknown>;
}

/** The handlers of the rows under a collection: `validation`, `indexes` and one index. */
export function createCollectionChildMenuActions(
  ctx: Ctx,
  tools: MenuActionTools,
  writes: CollectionChildMenuActionsWrites
) {
  const {
    closeMenu,
    addLoadingKey,
    removeLoadingKey,
    refreshList,
    rereadList,
    findConnection,
    connectionNameOf,
    errorText
  } = tools;
  const { refreshListing, removeValidationMutation, rebuildIndexMutation, dropIndexMutation } =
    writes;

  /** Two writes in sequence before the single refresh — the order is load-bearing. */
  async function removeValidation(target: ValidationMenuTarget): Promise<void> {
    const { connectionId, dbName, collectionName } = target;
    const connectionName = connectionNameOf(connectionId);
    closeMenu();

    const protection = adminProtection(findConnection(connectionId), dbName, collectionName);
    if (
      await ctx.deps.confirm.ask({
        title: 'Remove Validation',
        message: `Are you sure you want to remove validation rules from "${collectionName}" in "${dbName}" on "${connectionName}"?`,
        ...protection.confirmProps
      })
    ) {
      try {
        await removeValidationMutation.run({
          connectionId,
          dbName,
          collectionName,
          bypassWriteProtection: protection.bypass
        });
        // The validation rules are their own entry; refetch it so the modal does not show stale
        // rules.
        await bindFor(ctx.deps.trpc, collectionValidationQuery).invalidate(
          connectionId,
          dbName,
          collectionName
        );
        // The listing carries the validation; the details re-read shows the badge go.
        await refreshListing(encodeTreeId('db', connectionId, dbName));
        await rereadList(encodeTreeId('db', connectionId, dbName));
        ctx.deps.toast.success(`Validation removed from "${collectionName}"`);
      } catch (error) {
        ctx.deps.toast.error('Failed to remove validation', { detail: errorText(error) });
      }
    }
  }

  function refreshIndexes(target: IndexesMenuTarget): Promise<void> {
    const { connectionId, dbName, collectionName } = target;
    closeMenu();
    return refreshList(
      collectionChildId('indexes', encodeTreeId('collection', connectionId, dbName, collectionName))
    );
  }

  async function dropIndex(target: IndexMenuTarget): Promise<void> {
    const { connectionId, dbName, collectionName, indexName } = target;
    const connectionName = connectionNameOf(connectionId);
    closeMenu();

    const protection = adminProtection(findConnection(connectionId), dbName, collectionName);

    if (
      !(await ctx.deps.confirm.ask({
        title: 'Drop Index',
        message: `Are you sure you want to drop the index "${indexName}" from collection "${collectionName}" in database "${dbName}" on connection "${connectionName}"? This cannot be undone.`,
        ...protection.confirmProps
      }))
    ) {
      return;
    }

    const collectionIdStr = encodeTreeId('collection', connectionId, dbName, collectionName);
    const indexesId = collectionChildId('indexes', collectionIdStr);

    try {
      addLoadingKey(indexesId);
      await dropIndexMutation.run({
        connectionId,
        dbName,
        collectionName,
        indexName,
        bypassWriteProtection: protection.bypass
      });
      await rereadList(indexesId);
      ctx.deps.toast.success(
        `Index "${indexName}" dropped from "${collectionName}" (${connectionName} > ${dbName})`
      );
    } catch (error) {
      ctx.deps.toast.error('Failed to drop index', { detail: errorText(error) });
    } finally {
      removeLoadingKey(indexesId);
    }
  }

  async function rebuildIndex(target: IndexMenuTarget): Promise<void> {
    const { connectionId, dbName, collectionName, indexName } = target;
    const connectionName = connectionNameOf(connectionId);
    const collectionIdStr = encodeTreeId('collection', connectionId, dbName, collectionName);
    const indexesId = collectionChildId('indexes', collectionIdStr);
    closeMenu();

    /** Asks only on protected scope: a rebuild drops and recreates the index. */
    const protection = adminProtection(findConnection(connectionId), dbName, collectionName);
    if (protection.bypass) {
      const confirmed = await ctx.deps.confirm.ask({
        title: 'Rebuild Index',
        message: `Rebuilding drops the index "${indexName}" and recreates it. Continue?`,
        confirmLabel: 'Rebuild Anyway',
        ...protection.confirmProps
      });
      if (!confirmed) return;
    }

    try {
      addLoadingKey(indexesId);
      await rebuildIndexMutation.run({
        connectionId,
        dbName,
        collectionName,
        indexName,
        bypassWriteProtection: protection.bypass
      });
      await rereadList(indexesId);
      ctx.deps.toast.success(
        `Index "${indexName}" rebuilt in "${collectionName}" (${connectionName} > ${dbName})`
      );
    } catch (error) {
      ctx.deps.toast.error('Failed to rebuild index', { detail: errorText(error) });
    } finally {
      removeLoadingKey(indexesId);
    }
  }

  return { removeValidation, refreshIndexes, rebuildIndex, dropIndex };
}
