/**
 * The rename-database modal, two-file shape (see `renamePanelModal.controller.ts`). A rename copies
 * every collection and drops the source, so it can run for minutes and goes through `longTask`
 * (progress, cancel and close come from the operation's status). The mutation returns once the
 * operation is registered, so the success toast and the `connectionTree:invalidate` broadcast run
 * on the server, in the procedure's `onSuccessEvents` at 100%.
 */
import { computed, createField, createQuery, defineController } from '@kontsedal/olas-core';
import { trpcMutation } from '@renderer/data/mutations';
import { profilesQuery } from '@renderer/data/queries/connections/providerProfiles';
import { adminProtection } from '@renderer/utils/writeProtection';
import { longTask } from '@renderer/workspace/longTask';

/** Letters, numbers, underscores, hyphens. Narrower than the collection rule, which allows dots. */
const VALID_NAME = /^[a-zA-Z0-9_-]+$/;

export interface RenameDatabaseModalProps {
  connectionId: string;
  connectionName: string;
  currentDbName: string;
  /** From the modal system's context; a controller can't read it itself. */
  modalId: string;
}

export const renameDatabaseModalController = defineController(
  (ctx, props: RenameDatabaseModalProps) => {
    const newDbName = createField<string>(ctx, props.currentDbName);

    const canRename = computed(() => {
      const value = newDbName.value.trim();
      return value !== '' && value !== props.currentDbName;
    });

    const rename = trpcMutation(ctx, ctx.deps.trpc.connectionTree.renameDatabase, {
      name: 'connectionTree.renameDatabase',
      errorFallback: 'Unknown error',
      errorPrefix: 'Failed to rename database'
    });

    const task = longTask(ctx, {
      onClose: () => ctx.deps.modals.close(props.modalId)
    });

    /** Read at submit time only — see the note in `createIndexModal.controller.ts`. */
    const connectionsSub = createQuery(ctx, profilesQuery, { key: () => [] });

    async function submit(): Promise<void> {
      // TRIMMED, like the button's own gate (`canRename` trims), so " orders_v2" is trimmed
      // rather than enabling the button and then failing the character rule below.
      const value = newDbName.value.trim();
      if (!value || value === props.currentDbName) {
        ctx.deps.toast.error('Please enter a different database name');
        return;
      }
      if (!VALID_NAME.test(value)) {
        ctx.deps.toast.error(
          'Database name can only contain letters, numbers, underscores, and hyphens'
        );
        return;
      }

      // A rename copies every collection across and then DROPS the original, so the source is
      // what protection is about. Asked before the task starts, as in the collection form.
      const protection = adminProtection(
        connectionsSub.data.peek()?.find((c) => c.id === props.connectionId),
        props.currentDbName
      );
      if (protection.bypass) {
        const confirmed = await ctx.deps.confirm.ask({
          title: 'Rename Database',
          message: `Renaming copies every collection to "${value}" and then drops "${props.currentDbName}". Continue?`,
          confirmLabel: 'Rename Anyway',
          ...protection.confirmProps
        });
        if (!confirmed) return;
      }

      // After the validation and the confirm, per `modal-conventions-tasks.md`: starting first flashes
      // the progress bar on for a frame before the error toast and the `reset()` that undoes it.
      const operationId = task.start('Starting rename...');
      try {
        await rename.run({
          connectionId: props.connectionId,
          oldDbName: props.currentDbName,
          newDbName: value,
          operationId,
          bypassWriteProtection: protection.bypass
        });
      } catch {
        // The error toast is already raised by the mutation's own onError. Abandon tracking and
        // leave the dialog open, because a rejected rename is a name the user can correct — a
        // taken target name is checked on the request path for exactly that reason.
        task.reset();
      }
    }

    return {
      connectionName: props.connectionName,
      currentDbName: props.currentDbName,
      newDbName,
      canRename,
      renaming: task.isRunning,
      renameProgress: task.progress,
      cancel: task.cancel,
      submit,
      close: () => ctx.deps.modals.close(props.modalId)
    };
  }
);
