import type { Ctx, ReadSignal, Signal } from '@kontsedal/olas-core';
import { pinnedCollectionsQuery } from '@renderer/data/queries/connections/connectionTree';
import type { ProfileRecord } from '@renderer/data/queries/connections/providerProfiles';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { refreshSidebarSection } from '@renderer/data/queries/sidebarTree';
import { collectionTabTitle, openDatabaseMapTab } from '@renderer/data/writes/tabs';
import { encodeTreeId } from '@renderer/utils/treeIds';
import { adminProtection } from '@renderer/utils/writeProtection';
import type { SidebarInputs } from '../../sidebar.inputs';
import type { CollectionMenuTarget, CollectionRef, MenuModalRequest } from '../../sidebar.types';
import type { SidebarWrites } from '../../sidebar.writes';

/**
 * The collection half of the context menu: open, pin/unpin, schema, validation rules, index
 * creation, export/import, generate, rename, clear, drop, and the size-stats read.
 *
 * It is cut from `sidebar.menuActions.ts` by TARGET TYPE rather than by mechanism, which is the
 * seam the menu itself has: `buildContextMenuSections` dispatches on `target.type`, and no
 * handler here is reachable from a connection or database row.
 */
export interface CollectionMenuActionsCollaborators
  extends Pick<
    SidebarWrites,
    | 'pinCollectionMutation'
    | 'calculateCollectionStatsMutation'
    | 'clearCollectionMutation'
    | 'deleteCollectionMutation'
  > {
  closeMenu: () => void;
  openMenuModal: (request: MenuModalRequest) => void;
  openSchemaModalCommand: ReadSignal<((ref: CollectionRef) => void) | null>;
  openQueryTab: SidebarInputs['openQueryTab'];
  getDefaultCode: (collectionName: string) => string;
  addTabPending: Signal<boolean>;
  addLoadingKey: (key: string) => void;
  removeLoadingKey: (key: string) => void;
  /** Re-read the list a write changed, before the success toast. */
  rereadList: (listId: string) => Promise<void>;
  onUnpin: (connectionId: string, dbName: string, collectionName: string) => Promise<void>;
  findConnection: (connectionId: string) => ProfileRecord | undefined;
  connectionNameOf: (connectionId: string) => string;
  errorText: (error: unknown) => string;
}

export function createCollectionMenuActions(ctx: Ctx, deps: CollectionMenuActionsCollaborators) {
  const {
    closeMenu,
    openMenuModal,
    openSchemaModalCommand,
    openQueryTab,
    getDefaultCode,
    addTabPending,
    addLoadingKey,
    removeLoadingKey,
    rereadList,
    onUnpin,
    findConnection,
    connectionNameOf,
    errorText,
    pinCollectionMutation,
    calculateCollectionStatsMutation,
    clearCollectionMutation,
    deleteCollectionMutation
  } = deps;

  /**
   * One handler serves `analyze-schema` from the collection menu and from the `schema` child row,
   * because the builder enforces the target type. Same for `validation-rules` and `create-index`
   * below.
   */
  function openSchema(ref: CollectionRef): void {
    openSchemaModalCommand.value?.({
      connectionId: ref.connectionId,
      dbName: ref.dbName,
      collectionName: ref.collectionName
    });
    closeMenu();
  }

  function openValidationRules(ref: CollectionRef): void {
    openMenuModal({
      kind: 'validationRules',
      connectionId: ref.connectionId,
      connectionName: connectionNameOf(ref.connectionId),
      dbName: ref.dbName,
      collectionName: ref.collectionName
    });
    closeMenu();
  }

  function createIndex(ref: CollectionRef): void {
    ctx.deps.modals.openRegistry('create-index', {
      connectionId: ref.connectionId,
      connectionName: connectionNameOf(ref.connectionId),
      dbName: ref.dbName,
      collectionName: ref.collectionName
    });
    closeMenu();
  }

  function exportCollection(target: CollectionMenuTarget): void {
    openMenuModal({
      kind: 'exportCollection',
      connectionId: target.connectionId,
      dbName: target.dbName,
      collectionName: target.collectionName
    });
    closeMenu();
  }

  function generateData(target: CollectionMenuTarget): void {
    openMenuModal({
      kind: 'generateData',
      connectionId: target.connectionId,
      dbName: target.dbName,
      collectionName: target.collectionName
    });
    closeMenu();
  }

  function importIntoCollection(target: CollectionMenuTarget): void {
    openMenuModal({
      kind: 'importIntoCollection',
      connectionId: target.connectionId,
      dbName: target.dbName,
      collectionName: target.collectionName
    });
    closeMenu();
  }

  function renameCollection(target: CollectionMenuTarget): void {
    openMenuModal({
      kind: 'renameCollection',
      connectionId: target.connectionId,
      connectionName: connectionNameOf(target.connectionId),
      dbName: target.dbName,
      currentCollectionName: target.collectionName
    });
    closeMenu();
  }

  async function deleteCollection(target: CollectionMenuTarget): Promise<void> {
    const { connectionId, dbName, collectionName } = target;
    const connectionName = connectionNameOf(connectionId);
    closeMenu();

    const protection = adminProtection(findConnection(connectionId), dbName, collectionName);

    if (
      await ctx.deps.confirm.ask({
        title: 'Delete Collection',
        message: `Are you sure you want to delete the collection "${collectionName}" from database "${dbName}" on connection "${connectionName}"? This cannot be undone.`,
        ...protection.confirmProps
      })
    ) {
      const collectionIdStr = encodeTreeId('collection', connectionId, dbName, collectionName);
      try {
        addLoadingKey(collectionIdStr);
        await deleteCollectionMutation.run({
          connectionId,
          dbName,
          collectionName,
          bypassWriteProtection: protection.bypass
        });
        await rereadList(encodeTreeId('db', connectionId, dbName));
        ctx.deps.toast.success(
          `Collection "${collectionName}" deleted from "${connectionName} > ${dbName}"`
        );
      } catch (error) {
        ctx.deps.toast.error('Failed to delete collection', { detail: errorText(error) });
      } finally {
        removeLoadingKey(collectionIdStr);
      }
    }
  }

  /**
   * The one toast in this file built from a **pre-refresh** value: `deletedCount` comes from the
   * write's own result, read before the tree re-read lands. The count is what the server deleted,
   * not what the refreshed tree says.
   */
  async function clearCollection(target: CollectionMenuTarget): Promise<void> {
    const { connectionId, dbName, collectionName } = target;
    const connectionName = connectionNameOf(connectionId);
    closeMenu();

    const protection = adminProtection(findConnection(connectionId), dbName, collectionName);

    if (
      await ctx.deps.confirm.ask({
        title: 'Clear Collection',
        message: `Are you sure you want to clear all documents from the collection "${collectionName}" in database "${dbName}" on connection "${connectionName}"? This cannot be undone.`,
        ...protection.confirmProps
      })
    ) {
      const collectionIdStr = encodeTreeId('collection', connectionId, dbName, collectionName);
      try {
        addLoadingKey(collectionIdStr);
        const result = await clearCollectionMutation.run({
          connectionId,
          dbName,
          collectionName,
          bypassWriteProtection: protection.bypass
        });
        await rereadList(encodeTreeId('db', connectionId, dbName));
        ctx.deps.toast.success(
          `Cleared ${result.deletedCount} document${result.deletedCount !== 1 ? 's' : ''} from "${collectionName}" (${connectionName} > ${dbName})`
        );
      } catch (error) {
        ctx.deps.toast.error('Failed to clear collection', { detail: errorText(error) });
      } finally {
        removeLoadingKey(collectionIdStr);
      }
    }
  }

  async function calculateCollectionStats(target: CollectionMenuTarget): Promise<void> {
    const { connectionId, dbName, collectionName } = target;
    const connectionName = connectionNameOf(connectionId);
    const collectionIdStr = encodeTreeId('collection', connectionId, dbName, collectionName);
    closeMenu();

    try {
      addLoadingKey(collectionIdStr);
      await calculateCollectionStatsMutation.run({ connectionId, dbName, collectionName });
      await rereadList(encodeTreeId('db', connectionId, dbName));
      ctx.deps.toast.success(
        `Calculated stats for collection "${collectionName}" (${connectionName} > ${dbName})`
      );
    } catch (error) {
      ctx.deps.toast.error('Failed to calculate stats', { detail: errorText(error) });
    } finally {
      removeLoadingKey(collectionIdStr);
    }
  }

  async function openCollection(target: CollectionMenuTarget): Promise<void> {
    if (addTabPending.value) return;

    const { connectionId, dbName, collectionName } = target;
    const code = getDefaultCode(collectionName);

    closeMenu();
    const connection = findConnection(connectionId);
    try {
      await openQueryTab({
        connectionId,
        dbName,
        code,
        title: collectionTabTitle(connection?.name, dbName, collectionName),
        allowAutorun: true
      });
    } catch (_error) {
      // Error is already handled in the wrapper's onError
    }
  }

  /**
   * A snippet row. It deliberately does **not** close the menu — the `Menu` component does that
   * itself after an item's `onClick`.
   *
   * Awaited in a try/catch rather than `void`ed: `openQueryTab` rejects on a failed
   * `tab.addQuery`, and a `void`ed rejection would be an UNHANDLED promise rejection on top of the
   * wrapper's error toast. The caller is a sync `onClick`, so returning a promise changes nothing
   * for it.
   */
  async function openSnippet(target: CollectionMenuTarget, code: string): Promise<void> {
    if (addTabPending.value) return;
    const connection = findConnection(target.connectionId);
    try {
      await openQueryTab({
        connectionId: target.connectionId,
        dbName: target.dbName,
        code,
        title: collectionTabTitle(connection?.name, target.dbName, target.collectionName),
        allowAutorun: true
      });
    } catch (_error) {
      // Already reported by the wrapper's onError, exactly as in `openCollection`.
    }
  }

  function openSnippetSettings(): void {
    ctx.deps.modals.openRegistry('snippets', {});
  }

  /**
   * The pin pair keeps both awaited refreshes because they are what SEQUENCE the success toast:
   * it lands after the pinned list and the tree section have been re-read. The
   * `pinnedCollections:added` push refreshes the same two caches.
   *
   * `pinCollectionMutation` carries no error toast of its own, so a failure is reported here.
   */
  async function pinCollection(target: CollectionMenuTarget): Promise<void> {
    const { connectionId, dbName, collectionName } = target;
    closeMenu();

    try {
      await pinCollectionMutation.run({ connectionId, dbName, collectionName });
      await bindFor(ctx.deps.trpc, pinnedCollectionsQuery).invalidate();
      // Refreshed through the one mechanism this query has, and awaited, so the toast follows
      // the refresh.
      await refreshSidebarSection(ctx.deps.trpc, 'pinned');
      ctx.deps.toast.success(`Pinned "${collectionName}"`);
    } catch (error: unknown) {
      ctx.deps.toast.error('Failed to pin collection', { detail: errorText(error) });
    }
  }

  /**
   * The menu's unpin is the pinned section's `onUnpin` inside a try/catch — the section's version
   * has none, so a rejection there propagates to the row's click handler instead of toasting.
   */
  async function unpinCollection(target: CollectionMenuTarget): Promise<void> {
    closeMenu();
    try {
      await onUnpin(target.connectionId, target.dbName, target.collectionName);
    } catch (error) {
      ctx.deps.toast.error('Failed to unpin collection', { detail: errorText(error) });
    }
  }
  /**
   * Open the database's map with this collection selected. A map already open is brought to the
   * front and told which collection to select, because its tab data was written when it opened.
   */
  function showOnDatabaseMap(target: CollectionMenuTarget): void {
    closeMenu();
    void openDatabaseMapTab(ctx.deps.trpc, {
      connectionId: target.connectionId,
      dbName: target.dbName,
      title: `Map: ${target.dbName}`,
      selectedCollection: target.collectionName
    })
      .then(({ id, existed }) => {
        if (existed) {
          ctx.deps.events.databaseMapFocus.emit({ tabId: id, collection: target.collectionName });
        }
      })
      .catch(() => {});
  }

  return {
    showOnDatabaseMap,
    openSchema,
    openValidationRules,
    createIndex,
    exportCollection,
    generateData,
    importIntoCollection,
    renameCollection,
    deleteCollection,
    clearCollection,
    calculateCollectionStats,
    openCollection,
    openSnippet,
    openSnippetSettings,
    pinCollection,
    unpinCollection
  };
}
