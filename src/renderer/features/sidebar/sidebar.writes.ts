/**
 * Every sidecar write the Sidebar owns. Folder writes `invalidateAll` and toast nothing; wrappers
 * fire and forget with the rejection reported. Some handlers toast again in their own `catch`.
 */

import { type Ctx, createMutation, isAbortError } from '@kontsedal/olas-core';
import { trpcMutation } from '@renderer/data/mutations';
import { profilesQuery } from '@renderer/data/queries/connections/providerProfiles';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { sidebarTreeQuery } from '@renderer/data/queries/sidebarTree';
import { getUiStateQuery } from '@renderer/data/queries/uiState';
import type { SidebarInputs } from '@renderer/features/sidebar/sidebar.inputs';
import type { TrpcClient } from '@renderer/platform/deps';
import type { CollapsedSections } from './sidebar.types';
import type { UserDisconnects } from './sidebar.userDisconnects';

type MutationInput<F extends (...args: never[]) => unknown> = Parameters<F>[0];

type CreateFolderInput = MutationInput<TrpcClient['sidebarTree']['createFolder']['mutate']>;
type RenameFolderInput = MutationInput<TrpcClient['sidebarTree']['renameFolder']['mutate']>;
type RemoveNodeInput = MutationInput<TrpcClient['sidebarTree']['removeNode']['mutate']>;
type ToggleCollapsedInput = MutationInput<TrpcClient['sidebarTree']['toggleCollapsed']['mutate']>;
type MoveNodeInput = MutationInput<TrpcClient['sidebarTree']['moveNode']['mutate']>;
type ExpandedItemsInput = MutationInput<TrpcClient['uiState']['updateExpandedTreeItems']['mutate']>;
/** The sidebar's pin target: a collection by its names (the route takes its locator). */
type PinCollectionInput = { connectionId: string; dbName: string; collectionName: string };

/** The `uiState.get` subscription, for the optimistic collapsed-sections patch. */
export interface SidebarWritesCollaborators {
  uiStateSub: { data: Pick<SidebarInputs['uiStateSub']['data'], 'peek'> };
  /** The user's Disconnects: a connect removes one. */
  userDisconnects: Pick<UserDisconnects, 'add' | 'remove'>;
}

/** What `createSidebarWrites` answers, for the modules that take a part of it. */
export type SidebarWrites = ReturnType<typeof createSidebarWrites>;

export function createSidebarWrites(ctx: Ctx, collaborators: SidebarWritesCollaborators) {
  const { uiStateSub, userDisconnects } = collaborators;

  // `invalidateAll` on success, no toast on failure, no signal forwarded. Fire-and-forget:
  // `invalidateAll` returns a Promise, but this stays void so the mutation settles rather than
  // waiting on the refetch.
  const refreshEverySection = (): void => {
    void bindFor(ctx.deps.trpc, sidebarTreeQuery).invalidateAll();
  };

  const createFolderMutation = createMutation<CreateFolderInput, unknown>(ctx, {
    id: 'sidebarTree.createFolder',
    mutate: (vars) => ctx.deps.trpc.sidebarTree.createFolder.mutate(vars),
    onSuccess: refreshEverySection
  });
  const renameFolderMutation = createMutation<RenameFolderInput, unknown>(ctx, {
    id: 'sidebarTree.renameFolder',
    mutate: (vars) => ctx.deps.trpc.sidebarTree.renameFolder.mutate(vars),
    onSuccess: refreshEverySection
  });
  const removeNodeMutation = createMutation<RemoveNodeInput, unknown>(ctx, {
    id: 'sidebarTree.removeNode',
    mutate: (vars) => ctx.deps.trpc.sidebarTree.removeNode.mutate(vars),
    onSuccess: refreshEverySection
  });
  const toggleCollapsedMutation = createMutation<ToggleCollapsedInput, unknown>(ctx, {
    id: 'sidebarTree.toggleCollapsed',
    mutate: (vars) => ctx.deps.trpc.sidebarTree.toggleCollapsed.mutate(vars),
    onSuccess: refreshEverySection
  });
  const moveNodeMutation = createMutation<MoveNodeInput, unknown>(ctx, {
    id: 'sidebarTree.moveNode',
    mutate: (vars) => ctx.deps.trpc.sidebarTree.moveNode.mutate(vars),
    onSuccess: refreshEverySection
  });
  /** A bare persist: the tree's open state lives in the `expandedItems` signal. */
  const expandedItemsMutation = createMutation<ExpandedItemsInput, unknown>(ctx, {
    id: 'uiState.updateExpandedTreeItems',
    detached: true,
    mutate: (vars) => ctx.deps.trpc.uiState.updateExpandedTreeItems.mutate(vars)
  });

  /** Optimistic with an auto-rolled-back `Snapshot`; no invalidation, since there is one reader. */
  const updateCollapsedSectionsMutation = createMutation<{ sections: CollapsedSections }, unknown>(
    ctx,
    {
      id: 'uiState.updateCollapsedSections',
      // Detached: hiding the sidebar must not roll back a toggle the server already stored.
      detached: true,
      mutate: (vars) => ctx.deps.trpc.uiState.updateCollapsedSections.mutate(vars),
      onMutate: ({ sections }) => {
        // Before `uiState.get` resolves there is nothing to patch; the write still persists.
        const prev = uiStateSub.data.peek();
        if (!prev) return;
        // Cancel a resume refetch first, or it would overwrite the toggle.
        bindFor(ctx.deps.trpc, getUiStateQuery).cancel();
        return bindFor(ctx.deps.trpc, getUiStateQuery).setData(() => ({
          ...prev,
          collapsedSections: sections
        }));
      }
    }
  );

  /** Fire and forget the request, not the failure: a rejection toasts and re-reads. */
  const reportingWrite =
    <V>(
      what: string,
      mutation: { run: (vars: V) => Promise<unknown> },
      reread: () => Promise<unknown>
    ) =>
    (vars: V): void => {
      void mutation.run(vars).catch((error: unknown) => {
        // An abort is a reset or a superseded write, not a failure.
        if (isAbortError(error)) return;
        void reread().catch(() => {});
        const message = error instanceof Error ? error.message : 'Unknown error';
        ctx.deps.toast.error(`Failed to ${what}`, { detail: message });
      });
    };

  /** The five folder writes can land in any section, so they all re-read every one. */
  const rereadTree = () => bindFor(ctx.deps.trpc, sidebarTreeQuery).invalidateAll();
  const rereadUiState = () => bindFor(ctx.deps.trpc, getUiStateQuery).invalidate();

  const createFolderWrite = reportingWrite<CreateFolderInput>(
    'create the folder',
    createFolderMutation,
    rereadTree
  );
  const renameFolderWrite = reportingWrite<RenameFolderInput>(
    'rename the folder',
    renameFolderMutation,
    rereadTree
  );
  const removeNodeWrite = reportingWrite<RemoveNodeInput>(
    'delete the folder',
    removeNodeMutation,
    rereadTree
  );
  const toggleCollapsedWrite = reportingWrite<ToggleCollapsedInput>(
    'save the folder state',
    toggleCollapsedMutation,
    rereadTree
  );
  const moveNodeWrite = reportingWrite<MoveNodeInput>(
    'move the item',
    moveNodeMutation,
    rereadTree
  );
  const persistExpandedItemsWrite = reportingWrite<ExpandedItemsInput>(
    'save the expanded items',
    expandedItemsMutation,
    rereadUiState
  );
  const updateCollapsedSectionsWrite = reportingWrite<{ sections: CollapsedSections }>(
    'save the collapsed sections',
    updateCollapsedSectionsMutation,
    rereadUiState
  );

  // Listing children goes through `sidebar.catalog.ts`.
  /** Reported by the caller: `PASSWORD_REQUIRED` means show the prompt, not a failure. */
  const connectMutation = trpcMutation(ctx, ctx.deps.trpc.connectionTree.connect, {
    name: 'connectionTree.connect',
    errorFallback: 'Unknown error',
    errorPrefix: 'Failed to connect',
    reportedByCaller: true,
    onSuccess: (_result, vars) => userDisconnects.remove(vars.connectionId)
  });
  /** Record a trusted host key; the caller reports a failure, which ends the connect. */
  const trustHostKeyMutation = trpcMutation(ctx, ctx.deps.trpc.providerProfiles.trustHostKey, {
    name: 'providerProfiles.trustHostKey',
    errorFallback: 'Unknown error',
    errorPrefix: 'Failed to trust the SSH host key',
    reportedByCaller: true,
    onSuccess: () => {
      void bindFor(ctx.deps.trpc, profilesQuery).invalidate();
    }
  });
  const disconnectMutation = trpcMutation(ctx, ctx.deps.trpc.providerProfiles.disconnect, {
    name: 'providerProfiles.disconnect',
    errorFallback: 'Unknown error',
    errorPrefix: 'Failed to disconnect',
    // The palette's Refresh all open connections leaves it alone from now.
    onSuccess: (_result, vars) => userDisconnects.add(vars.connectionId)
  });
  /** `detached` writes sit behind a confirm, so hiding the sidebar meanwhile cannot drop them. */
  const calculateDbSizeMutation = trpcMutation(ctx, ctx.deps.trpc.connectionTree.calculateDbSize, {
    name: 'connectionTree.calculateDbSize',
    errorFallback: 'Unknown error',
    errorPrefix: 'Failed to calculate database size',
    reportedByCaller: true
  });
  const calculateCollectionStatsMutation = trpcMutation(
    ctx,
    ctx.deps.trpc.connectionTree.calculateCollectionStats,
    {
      name: 'connectionTree.calculateCollectionStats',
      errorFallback: 'Unknown error',
      errorPrefix: 'Failed to calculate collection stats',
      reportedByCaller: true
    }
  );
  const dropDatabaseMutation = trpcMutation(ctx, ctx.deps.trpc.connectionTree.dropDatabase, {
    name: 'connectionTree.dropDatabase',
    errorFallback: 'Unknown error',
    errorPrefix: 'Failed to drop database',
    detached: true,
    reportedByCaller: true
  });
  const deleteCollectionMutation = trpcMutation(
    ctx,
    ctx.deps.trpc.connectionTree.deleteCollection,
    {
      name: 'connectionTree.deleteCollection',
      errorFallback: 'Unknown error',
      errorPrefix: 'Failed to delete collection',
      detached: true,
      reportedByCaller: true
    }
  );
  const clearCollectionMutation = trpcMutation(ctx, ctx.deps.trpc.connectionTree.clearCollection, {
    name: 'connectionTree.clearCollection',
    errorFallback: 'Unknown error',
    errorPrefix: 'Failed to clear collection',
    detached: true,
    reportedByCaller: true
  });
  const dropIndexMutation = trpcMutation(ctx, ctx.deps.trpc.connectionTree.dropIndex, {
    name: 'connectionTree.dropIndex',
    errorFallback: 'Unknown error',
    errorPrefix: 'Failed to drop index',
    detached: true,
    reportedByCaller: true
  });
  const rebuildIndexMutation = trpcMutation(ctx, ctx.deps.trpc.connectionTree.rebuildIndex, {
    name: 'connectionTree.rebuildIndex',
    errorFallback: 'Unknown error',
    errorPrefix: 'Failed to rebuild index',
    detached: true,
    reportedByCaller: true
  });
  /**
   * No error toast of its own: the handler's own `catch` toasts "Failed to pin collection".
   */
  const pinCollectionMutation = createMutation<PinCollectionInput, unknown>(ctx, {
    id: 'providerCatalog.pin',
    mutate: (vars, { signal }) =>
      ctx.deps.trpc.providerCatalog.pin.mutate(
        {
          connectionId: vars.connectionId,
          locator: {
            providerId: 'mongodb',
            version: 1,
            kind: 'collection',
            database: vars.dbName,
            collection: vars.collectionName
          }
        },
        { signal }
      )
  });
  /** Unpin by names: read the pins for the id. A missing pin is not a failure. */
  const unpinCollectionMutation = createMutation<PinCollectionInput, unknown>(ctx, {
    id: 'providerCatalog.unpin',
    mutate: async (vars, { signal }) => {
      const pins = await ctx.deps.trpc.providerCatalog.listPins.query(undefined, { signal });
      const pin = pins.find(
        (p) =>
          'dbName' in p &&
          p.connectionId === vars.connectionId &&
          p.dbName === vars.dbName &&
          p.collectionName === vars.collectionName
      );
      if (!pin) return undefined;
      try {
        return await ctx.deps.trpc.providerCatalog.unpin.mutate({ pinId: pin.id }, { signal });
      } catch (error) {
        // Another window removed the pin between the read and the write: the unpin is done.
        if ((error as { data?: { code?: string } } | null)?.data?.code === 'NOT_FOUND') {
          return undefined;
        }
        throw error;
      }
    }
  });
  const removeValidationMutation = trpcMutation(
    ctx,
    ctx.deps.trpc.connectionTree.removeCollectionValidation,
    {
      name: 'connectionTree.removeCollectionValidation',
      errorFallback: 'Unknown error',
      errorPrefix: 'Failed to remove validation',
      detached: true,
      reportedByCaller: true
    }
  );

  return {
    // The five folder persists, as the fire-and-forget wrappers every caller uses.
    createFolderWrite,
    renameFolderWrite,
    removeNodeWrite,
    toggleCollapsedWrite,
    moveNodeWrite,
    // The two `uiState` persists (the second one optimistic).
    persistExpandedItemsWrite,
    updateCollapsedSectionsWrite,
    // The `connectionTree` writes. `sidebar.menuActions.ts` takes most of them; the navigation
    // listeners take the stats one. The index list refreshes through the catalog.
    connectMutation,
    trustHostKeyMutation,
    disconnectMutation,
    calculateDbSizeMutation,
    calculateCollectionStatsMutation,
    dropDatabaseMutation,
    deleteCollectionMutation,
    clearCollectionMutation,
    dropIndexMutation,
    rebuildIndexMutation,
    pinCollectionMutation,
    unpinCollectionMutation,
    removeValidationMutation
  };
}
