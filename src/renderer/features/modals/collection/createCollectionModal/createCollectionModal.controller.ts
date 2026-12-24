/**
 * Olas controller for the create-collection modal. Same two-file shape as
 * `RenamePanelModal` — see the shape note in that controller for why small
 * single-file features get no bridge and no separate view.
 *
 * The name-format rule is checked on submit and surfaced as a toast, NOT as a
 * field validator. The modal renders no per-field error, so a validator would
 * produce an error message nothing displays.
 */

import { computed, createField, createQuery, defineController, signal } from '@kontsedal/olas-core';
import { trpcMutation } from '@renderer/data/mutations';
import {
  catalogDescriptionsQuery,
  catalogListQuery
} from '@renderer/data/queries/catalog/providerCatalog';
import { profilesQuery } from '@renderer/data/queries/connections/providerProfiles';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { adminProtection } from '@renderer/utils/writeProtection';

/** Letters, numbers, underscores, hyphens, dots. */
const VALID_NAME = /^[a-zA-Z0-9_.-]+$/;

export interface CreateCollectionModalProps {
  connectionId: string;
  connectionName: string;
  dbName: string;
  /** From the modal system's context; a controller can't read it itself. */
  modalId: string;
}

export const createCollectionModalController = defineController(
  (ctx, props: CreateCollectionModalProps) => {
    const collectionName = createField<string>(ctx, '');
    const submitting = signal(false);

    const canCreate = computed(() => collectionName.value.trim() !== '');

    const createCollection = trpcMutation(ctx, ctx.deps.trpc.connectionTree.createCollection, {
      name: 'connectionTree.createCollection',
      errorFallback: 'Unknown error',
      errorPrefix: 'Failed to create collection'
    });

    /** Read at submit time only — see the note in `createIndexModal.controller.ts`. */
    const connectionsSub = createQuery(ctx, profilesQuery, { key: () => [] });

    async function submit(): Promise<void> {
      const name = collectionName.value.trim();
      if (!name) {
        ctx.deps.toast.error('Please enter a collection name');
        return;
      }
      if (!VALID_NAME.test(name)) {
        ctx.deps.toast.error(
          'Collection name can only contain letters, numbers, underscores, hyphens, and dots'
        );
        return;
      }

      // Creating destroys nothing, and a connection marked write-protected still refuses every
      // write by default. Asked before `submitting` goes true, as in the rename forms.
      const protection = adminProtection(
        connectionsSub.data.peek()?.find((c) => c.id === props.connectionId),
        props.dbName,
        name
      );
      if (protection.bypass) {
        const confirmed = await ctx.deps.confirm.ask({
          title: 'Create Collection',
          message: `Create "${name}" in "${props.dbName}" anyway?`,
          confirmLabel: 'Create Anyway',
          ...protection.confirmProps
        });
        if (!confirmed) return;
      }

      submitting.set(true);
      try {
        await createCollection.run({
          connectionId: props.connectionId,
          dbName: props.dbName,
          collectionName: name,
          bypassWriteProtection: protection.bypass
        });
        // Awaited before the toast + close, and olas's `invalidate()` resolves after the refetch,
        // so the tree has the new collection by the time the modal goes. The database's list
        // and its details are the catalog reads the write changed.
        await Promise.all([
          bindFor(ctx.deps.trpc, catalogListQuery).invalidate(props.connectionId, props.dbName),
          bindFor(ctx.deps.trpc, catalogDescriptionsQuery).invalidate(
            props.connectionId,
            props.dbName
          )
        ]);
        ctx.deps.toast.success(`Collection "${name}" created`);
        ctx.deps.modals.close(props.modalId);
      } catch {
        // Error toast already raised by the mutation's onError.
      } finally {
        submitting.set(false);
      }
    }

    return {
      connectionName: props.connectionName,
      dbName: props.dbName,
      collectionName,
      canCreate,
      submitting,
      submit,
      close: () => ctx.deps.modals.close(props.modalId)
    };
  }
);
