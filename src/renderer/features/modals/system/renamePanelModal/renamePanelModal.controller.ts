/**
 * The rename-panel modal. A small single-file feature takes two files, this controller and an
 * `index.tsx` that reads its signals with `use()` and `useField()`, with no bridge or separate view
 * (`.wiki/guides/client-architecture.md`). A `submitting` signal, not `rename.isPending`, because
 * the flag must span the cache invalidation after the mutation.
 */

import { computed, createField, defineController, signal } from '@kontsedal/olas-core';
import { trpcMutation } from '@renderer/data/mutations';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { getShellQuery } from '@renderer/data/queries/workspace';

export interface RenamePanelModalProps {
  panelId: string;
  currentName?: string;
  /** From the modal system's context; a controller can't read it itself. */
  modalId: string;
}

export const renamePanelModalController = defineController((ctx, props: RenamePanelModalProps) => {
  const name = createField<string>(ctx, props.currentName ?? '');
  const submitting = signal(false);

  const canRename = computed(() => {
    const trimmed = name.value.trim();
    return trimmed !== '' && trimmed.length <= 100;
  });

  const rename = trpcMutation(ctx, ctx.deps.trpc.panel.rename, {
    name: 'panel.rename',
    errorFallback: 'Unknown error',
    errorPrefix: 'Failed to rename panel'
  });

  async function submit(): Promise<void> {
    const trimmed = name.value.trim();
    if (!trimmed) {
      ctx.deps.toast.error('Please enter a panel name');
      return;
    }

    submitting.set(true);
    try {
      await rename.run({ panelId: props.panelId, name: trimmed });
      // Awaited before the close, and olas's `invalidate` resolves after the refetch, so the
      // panel's new name is on screen when the modal goes.
      await bindFor(ctx.deps.trpc, getShellQuery).invalidateAll();
      ctx.deps.modals.close(props.modalId);
    } catch {
      // Error toast already raised by the mutation's onError.
    } finally {
      submitting.set(false);
    }
  }

  return {
    name,
    canRename,
    submitting,
    submit,
    close: () => ctx.deps.modals.close(props.modalId)
  };
});
