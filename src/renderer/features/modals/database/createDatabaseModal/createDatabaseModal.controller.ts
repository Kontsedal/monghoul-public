/**
 * Olas controller for the create-database modal. Two-file shape — see the shape
 * note in `renamePanelModal.controller.ts`.
 *
 * Two fields, one required. The initial collection is optional but MongoDB will
 * not persist an empty database, so a blank value becomes `_init`.
 *
 * Both names are trimmed before the character rules run and before they are sent.
 */

import { computed, createField, createQuery, defineController, signal } from '@kontsedal/olas-core';
import { trpcMutation } from '@renderer/data/mutations';
import { catalogListQuery } from '@renderer/data/queries/catalog/providerCatalog';
import { profilesQuery } from '@renderer/data/queries/connections/providerProfiles';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { adminProtection } from '@renderer/utils/writeProtection';

/** Letters, numbers, underscores, hyphens. Narrower than the collection rule, which allows dots. */
const VALID_DB_NAME = /^[a-zA-Z0-9_-]+$/;
/** Letters, numbers, underscores, hyphens, dots. */
const VALID_COLLECTION_NAME = /^[a-zA-Z0-9_.-]+$/;

export interface CreateDatabaseModalProps {
  connectionId: string;
  connectionName: string;
  /** From the modal system's context; a controller can't read it itself. */
  modalId: string;
}

export const createDatabaseModalController = defineController(
  (ctx, props: CreateDatabaseModalProps) => {
    const dbName = createField<string>(ctx, '');
    const collectionName = createField<string>(ctx, '');
    const submitting = signal(false);

    const canCreate = computed(() => dbName.value.trim() !== '');

    const createDatabase = trpcMutation(ctx, ctx.deps.trpc.connectionTree.createDatabase, {
      name: 'connectionTree.createDatabase',
      errorFallback: 'Unknown error',
      errorPrefix: 'Failed to create database'
    });

    /** Read at submit time only — see the note in `createIndexModal.controller.ts`. */
    const connectionsSub = createQuery(ctx, profilesQuery, { key: () => [] });

    async function submit(): Promise<void> {
      // TRIMMED, like the button's own gate (`canCreate` trims), so " orders_v2" is trimmed
      // rather than enabling the button and then failing the character rules below.
      const db = dbName.value.trim();
      const collection = collectionName.value.trim();

      if (!db) {
        ctx.deps.toast.error('Please enter a database name');
        return;
      }
      if (!VALID_DB_NAME.test(db)) {
        ctx.deps.toast.error(
          'Database name can only contain letters, numbers, underscores, and hyphens'
        );
        return;
      }
      if (collection && !VALID_COLLECTION_NAME.test(collection)) {
        ctx.deps.toast.error(
          'Collection name can only contain letters, numbers, underscores, hyphens, and dots'
        );
        return;
      }

      const initialCollection = collection || '_init';

      // Creating destroys nothing, and a connection marked write-protected still refuses every
      // write by default. Asked on the COLLECTION this creates rather than on the database,
      // because the database-wide question fails safe for a drop and would warn about a database
      // the user never protected. Asked before `submitting` goes true, as in the rename forms.
      const protection = adminProtection(
        connectionsSub.data.peek()?.find((c) => c.id === props.connectionId),
        db,
        initialCollection
      );
      if (protection.bypass) {
        const confirmed = await ctx.deps.confirm.ask({
          title: 'Create Database',
          message: `Creating "${db}" writes collection "${initialCollection}" into it. Continue?`,
          confirmLabel: 'Create Anyway',
          ...protection.confirmProps
        });
        if (!confirmed) return;
      }

      submitting.set(true);
      try {
        await createDatabase.run({
          connectionId: props.connectionId,
          dbName: db,
          collectionName: initialCollection,
          bypassWriteProtection: protection.bypass
        });
        // Awaited before the toast + close, and olas's `invalidate()` resolves after the refetch,
        // so the tree has the new database by the time the modal goes. The connection's list and
        // the new database's list are the catalog reads the write changed.
        await Promise.all([
          bindFor(ctx.deps.trpc, catalogListQuery).invalidate(props.connectionId, null),
          bindFor(ctx.deps.trpc, catalogListQuery).invalidate(props.connectionId, db)
        ]);
        ctx.deps.toast.success(`Database "${db}" created`);
        ctx.deps.modals.close(props.modalId);
      } catch {
        // Error toast already raised by the mutation's onError.
      } finally {
        submitting.set(false);
      }
    }

    return {
      connectionName: props.connectionName,
      dbName,
      collectionName,
      canCreate,
      submitting,
      submit,
      close: () => ctx.deps.modals.close(props.modalId)
    };
  }
);
