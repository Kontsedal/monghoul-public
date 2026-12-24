/**
 * The Sidebar's context-menu handlers. Close the menu first, then write, re-read and toast, so the
 * toast follows the change on screen. A `catch` toasts on top of the mutation's own `onError`.
 */

import type { Ctx } from '@kontsedal/olas-core';
import type { ProfileRecord } from '@renderer/data/queries/connections/providerProfiles';
import { addClusterMonitorTab, addUserManagementTab } from '@renderer/data/writes/tabs';
import { encodeTreeId } from '@renderer/utils/treeIds';
import type { SidebarInputs } from '../sidebar.inputs';
import type {
  CollectionMenuTarget,
  ConnectionMenuTarget,
  ControllerHeldMenuActions,
  DatabaseMenuTarget,
  MenuModalRequest
} from '../sidebar.types';
import type { SidebarWrites } from '../sidebar.writes';
import { type ConnectPrompts, createConnectPrompts } from './mongodb/sidebar.connectPrompts';
import { createCollectionMenuActions } from './mongodb/sidebar.menuActions.collection';
import { createCollectionChildMenuActions } from './mongodb/sidebar.menuActions.collectionChildren';
import { createDatabaseMenuActions } from './mongodb/sidebar.menuActions.database';
import type { MenuActionTools } from './mongodb/sidebar.menuActionTools';
import type { ContextMenuActions } from './sidebar.menu';
import type { FavoriteMenuActions } from './sidebar.menuActions.favorite';

/** What the handlers reach on the controller, listed so the coupling is visible. */
export interface SidebarMenuActionsCollaborators
  extends Pick<
      SidebarInputs,
      | 'connections'
      | 'pinnedCollections'
      | 'openMenuModalCommand'
      | 'openSchemaModalCommand'
      | 'openQueryTab'
      | 'getDefaultCode'
      | 'addTabPending'
    >,
    Pick<
      SidebarWrites,
      | 'disconnectMutation'
      | 'connectMutation'
      | 'pinCollectionMutation'
      | 'calculateDbSizeMutation'
      | 'calculateCollectionStatsMutation'
      | 'clearCollectionMutation'
      | 'deleteCollectionMutation'
      | 'dropDatabaseMutation'
      | 'removeValidationMutation'
      | 'rebuildIndexMutation'
      | 'dropIndexMutation'
    > {
  /** `providerProfiles.trustHostKey`: records the key the user trusted. */
  trustHostKeyMutation: SidebarWrites['trustHostKeyMutation'];
  closeMenu: () => void;
  addLoadingKey: (key: string) => void;
  removeLoadingKey: (key: string) => void;
  onUnpin: (connectionId: string, dbName: string, collectionName: string) => Promise<void>;
  /** `sidebar.catalog.ts`'s refresh of one listing. */
  refreshListing: (listId: string) => Promise<unknown>;
  /** `sidebar.catalog.ts`'s re-read of a list a write changed. */
  rereadList: (listId: string) => Promise<void>;
  /** `sidebar.freshness.ts`: the one refresh the three Refresh items share with F5 and the row. */
  refreshList: (listId: string) => Promise<void>;
  recheckAfterConnect: (connectionId: string) => void;
  /** Refresh All of a connection (`sidebar.rowInteraction.ts`). */
  refreshAllOf: (connectionId: string) => void;
}

/** What the controller needs back: the action object, and the pinned check `menuSections` shares. */
export interface SidebarMenuActionsResult extends ConnectPrompts {
  /** All but the favorite actions and the ones the controller holds. */
  actions: Omit<ContextMenuActions, keyof FavoriteMenuActions | ControllerHeldMenuActions>;
  isCollectionPinned: (connectionId: string, dbName: string, collectionName: string) => boolean;
}

export function createSidebarMenuActions(
  ctx: Ctx,
  collaborators: SidebarMenuActionsCollaborators
): SidebarMenuActionsResult {
  const {
    connections,
    pinnedCollections,
    closeMenu,
    openMenuModalCommand,
    addLoadingKey,
    removeLoadingKey,
    rereadList,
    disconnectMutation,
    refreshList,
    recheckAfterConnect
  } = collaborators;

  const errorText = (error: unknown): string =>
    error instanceof Error ? error.message : 'Unknown error';

  /** Read at *click* time, not at menu-build time. */
  const findConnection = (connectionId: string): ProfileRecord | undefined =>
    connections.value.find((c) => c.id === connectionId);

  const connectionNameOf = (connectionId: string): string =>
    findConnection(connectionId)?.name || 'Unknown';

  const openMenuModal = (request: MenuModalRequest): void => {
    openMenuModalCommand.value?.(request);
  };

  const isCollectionPinned = (
    connectionId: string,
    dbName: string,
    collectionName: string
  ): boolean =>
    pinnedCollections.value.some(
      (p) =>
        p.connectionId === connectionId &&
        p.dbName === dbName &&
        p.collectionName === collectionName
    );

  const { needsConnectPrompt, connectWithPrompts } = createConnectPrompts(ctx, collaborators);

  /**
   * Opens the editor with the profile's safe view; a failed read or unsupported provider opens
   * nothing.
   */
  async function editConnection(target: ConnectionMenuTarget, section?: 'filter'): Promise<void> {
    closeMenu();
    try {
      const profile = await ctx.deps.trpc.providerProfiles.get.query({
        connectionId: target.connectionId
      });
      // A SQL or Redis profile opens its engine's form.
      if (
        profile.availability !== 'available' ||
        (profile.providerId !== 'mongodb' &&
          profile.providerId !== 'postgresql' &&
          profile.providerId !== 'clickhouse' &&
          profile.providerId !== 'sqlite' &&
          profile.providerId !== 'redis')
      ) {
        throw new Error('This version of Monghoul cannot edit this connection.');
      }
      openMenuModal({ kind: 'editConnection', profile, ...(section ? { section } : {}) });
    } catch (error) {
      ctx.deps.toast.error('Could not open the connection', { detail: errorText(error) });
    }
  }

  /** `refreshList`, as the row button and F5 do. No success toast. */
  function refreshConnection(target: ConnectionMenuTarget): Promise<void> {
    closeMenu();
    return refreshList(encodeTreeId('connection', target.connectionId));
  }

  /** The confirmation asks about favorites; the delete's invalidate re-reads everything. */
  function deleteConnection(target: ConnectionMenuTarget): void {
    closeMenu();
    openMenuModal({
      kind: 'deleteConnection',
      connectionId: target.connectionId,
      connectionName: target.connectionName
    });
  }

  /** No toast here: `createTab` already toasts and rethrows. */
  async function openClusterMonitor(target: ConnectionMenuTarget): Promise<void> {
    const { connectionId, connectionName } = target;
    closeMenu();

    try {
      await addClusterMonitorTab(ctx.deps.trpc, {
        connectionId,
        title: `Monitor: ${connectionName}`
      });
    } catch {
      // Toasted by the write. Nothing left to report.
    }
  }

  async function openUserManagement(target: ConnectionMenuTarget): Promise<void> {
    const { connectionId, connectionName } = target;
    closeMenu();

    try {
      await addUserManagementTab(ctx.deps.trpc, {
        connectionId,
        title: `Users: ${connectionName}`
      });
    } catch {
      // As above.
    }
  }

  function importDatabase(target: ConnectionMenuTarget): void {
    openMenuModal({ kind: 'importDatabase', connectionId: target.connectionId });
    closeMenu();
  }

  /** Refreshes nothing: the `connectionStatus:changed` push invalidates the statuses. */
  async function connect(target: ConnectionMenuTarget): Promise<void> {
    const { connectionId, connectionName } = target;
    closeMenu();
    if ((await connectWithPrompts(connectionId, connectionName)) === 'connected') {
      recheckAfterConnect(connectionId);
    }
  }

  async function disconnect(target: ConnectionMenuTarget): Promise<void> {
    const { connectionId, connectionName } = target;
    closeMenu();

    try {
      await disconnectMutation.run({ connectionId });
      ctx.deps.toast.success(`Disconnected from "${connectionName}"`);
    } catch {
      // Error toast handled by the mutation's onError
    }
  }

  function createDatabase(target: ConnectionMenuTarget): void {
    openMenuModal({
      kind: 'createDatabase',
      connectionId: target.connectionId,
      connectionName: connectionNameOf(target.connectionId)
    });
    closeMenu();
  }

  const tools: MenuActionTools = {
    closeMenu,
    openMenuModal,
    addLoadingKey,
    removeLoadingKey,
    refreshList,
    rereadList,
    findConnection,
    connectionNameOf,
    errorText
  };
  const databaseActions = createDatabaseMenuActions(ctx, tools, collaborators);
  const collectionActions = createCollectionMenuActions(ctx, { ...collaborators, ...tools });
  const collectionChildActions = createCollectionChildMenuActions(ctx, tools, collaborators);

  /** The name as the server holds it; a pinned row whose collection is gone keeps it. */
  function copyName(target: DatabaseMenuTarget | CollectionMenuTarget): void {
    closeMenu();
    const name = target.type === 'collection' ? target.collectionName : target.dbName;
    void ctx.deps.clipboard
      .writeText(name)
      .then(() => ctx.deps.toast.success('Copied to clipboard'))
      .catch(() => ctx.deps.toast.error('Failed to copy to clipboard'));
  }

  const menuActions: SidebarMenuActionsResult['actions'] = {
    connect,
    disconnect,
    createDatabase,
    refreshConnection,
    refreshAll: (target) => collaborators.refreshAllOf(target.connectionId),
    openClusterMonitor,
    openUserManagement,
    importDatabase,
    editConnection,
    deleteConnection,
    ...databaseActions,
    ...collectionActions,
    ...collectionChildActions,
    copyName
  };
  return {
    actions: menuActions,
    isCollectionPinned,
    needsConnectPrompt,
    connectWithPrompts
  };
}
