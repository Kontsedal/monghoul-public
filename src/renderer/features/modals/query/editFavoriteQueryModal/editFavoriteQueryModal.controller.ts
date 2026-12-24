/**
 * The edit-favorite-query modal, two-file shape (see `renamePanelModal.controller.ts`). It edits
 * both the name and the description. The trimmed value is what is validated, sent and echoed in the
 * toast. Either field alone is a valid edit: `canSave` means something changed and is valid, and a
 * cleared description reaches the sidecar as `null`. The invalidation sits between the write and
 * the toast, so the toast lands after the sidebar refetch starts.
 */

import { computed, createField, defineController, signal } from '@kontsedal/olas-core';
import { trpcMutation } from '@renderer/data/mutations';
import { favoriteQueriesQuery } from '@renderer/data/queries/favoriteQueries';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { refreshSidebarSection } from '@renderer/data/queries/sidebarTree';

const MAX_NAME_LENGTH = 200;
/** Matches the router's cap on `description`. */
const MAX_DESCRIPTION_LENGTH = 500;

export interface EditFavoriteQueryModalProps {
  favoriteQueryId: string;
  currentName: string;
  /** Absent for a favourite that has never had one. */
  currentDescription?: string;
  connectionName: string;
  connectionColor?: string;
  /** From the modal system's context; a controller can't read it itself. */
  modalId: string;
}

export const editFavoriteQueryModalController = defineController(
  (ctx, props: EditFavoriteQueryModalProps) => {
    const startingDescription = props.currentDescription ?? '';
    const newName = createField<string>(ctx, props.currentName);
    const newDescription = createField<string>(ctx, startingDescription);
    const submitting = signal(false);

    const nameChanged = computed(() => newName.value.trim() !== props.currentName);
    const descriptionChanged = computed(
      () => newDescription.value.trim() !== startingDescription.trim()
    );

    const canSave = computed(() => {
      const name = newName.value.trim();
      if (name === '' || name.length > MAX_NAME_LENGTH) return false;
      if (newDescription.value.trim().length > MAX_DESCRIPTION_LENGTH) return false;
      return nameChanged.value || descriptionChanged.value;
    });

    const update = trpcMutation(ctx, ctx.deps.trpc.favoriteQueries.update, {
      name: 'favoriteQueries.update',
      errorFallback: 'Unknown error',
      errorPrefix: 'Failed to update favorite'
    });

    async function submit(): Promise<void> {
      const name = newName.value.trim();
      const description = newDescription.value.trim();

      if (!name) {
        ctx.deps.toast.error('Please enter a name');
        return;
      }
      if (name.length > MAX_NAME_LENGTH) {
        ctx.deps.toast.error(`Name must be ${MAX_NAME_LENGTH} characters or less`);
        return;
      }
      if (description.length > MAX_DESCRIPTION_LENGTH) {
        ctx.deps.toast.error(`Description must be ${MAX_DESCRIPTION_LENGTH} characters or less`);
        return;
      }
      if (!nameChanged.value && !descriptionChanged.value) {
        ctx.deps.toast.error('Nothing to save');
        return;
      }

      submitting.set(true);
      try {
        await update.run({
          id: props.favoriteQueryId,
          // Only the fields that changed. Sending an unchanged name is harmless and sending an
          // unchanged description is not: it would rewrite the column on every rename.
          ...(nameChanged.value ? { name } : {}),
          // `null` clears it. An empty string would be stored as NULL by the repository anyway,
          // but the intent is worth saying at the boundary that carries it.
          ...(descriptionChanged.value
            ? { description: description === '' ? null : description }
            : {})
        });
        // Invalidate the favorites list handle and refresh the sidebar's favorites tree section.
        await bindFor(ctx.deps.trpc, favoriteQueriesQuery).invalidate();
        await refreshSidebarSection(ctx.deps.trpc, 'favorites');
        ctx.deps.toast.success(
          nameChanged.value ? `Favorite query saved as "${name}"` : 'Favorite query saved'
        );
        ctx.deps.modals.close(props.modalId);
      } catch {
        // Error toast already raised by the mutation's onError.
      } finally {
        submitting.set(false);
      }
    }

    return {
      currentName: props.currentName,
      connectionName: props.connectionName,
      connectionColor: props.connectionColor,
      maxNameLength: MAX_NAME_LENGTH,
      maxDescriptionLength: MAX_DESCRIPTION_LENGTH,
      newName,
      newDescription,
      canSave,
      submitting,
      submit,
      close: () => ctx.deps.modals.close(props.modalId)
    };
  }
);
