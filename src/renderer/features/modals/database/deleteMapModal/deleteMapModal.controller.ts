/**
 * Database Map's Delete Map: the scans of a database with their history, the references they
 * found, and the hidden findings. The map lives in the app's own store, so nothing is written to
 * the database itself.
 *
 * A person can keep their decisions: each reference that they or an assistant added, confirmed
 * or dismissed, and the findings they hid. The next scan uses them again, the way a rescan keeps
 * a verdict. Kept references still show on the map, so the tab opens on the map and not on the
 * first-run screen.
 */
import { defineController, signal } from '@kontsedal/olas-core';
import { errorMessage } from '@renderer/data/mutations';

export interface DeleteMapModalProps {
  connectionId: string;
  connectionName: string;
  dbName: string;
  /** The references that a person or an assistant added or gave a verdict. */
  decisions: number;
  /** The findings a person hid. */
  hiddenFindings: number;
  /** From the modal system's context; a controller cannot read it itself. */
  modalId: string;
}

/** What "Keep your decisions" keeps, in one line. Empty when there is nothing to keep. */
export function keptText(decisions: number, hiddenFindings: number): string {
  const parts = [
    ...(decisions > 0
      ? [
          `${decisions} ${decisions === 1 ? 'reference' : 'references'} you added, confirmed or dismissed`
        ]
      : []),
    ...(hiddenFindings > 0
      ? [`${hiddenFindings} hidden ${hiddenFindings === 1 ? 'finding' : 'findings'}`]
      : [])
  ];
  return parts.length ? `${parts.join(' and ')}. The next scan uses them again.` : '';
}

export const deleteMapModalController = defineController((ctx, props: DeleteMapModalProps) => {
  const keepDecisions = signal(true);
  const deleting = signal(false);

  async function submit(): Promise<void> {
    if (deleting.peek()) return;
    deleting.set(true);
    try {
      await ctx.deps.trpc.databaseMap.deleteMap.mutate({
        connectionId: props.connectionId,
        dbName: props.dbName,
        keepDecisions: keepDecisions.peek()
      });
      ctx.deps.modals.close(props.modalId);
      ctx.deps.toast.success(`The map of ${props.dbName} is deleted`);
    } catch (error) {
      ctx.deps.toast.error('The map was not deleted', {
        detail: errorMessage(error, 'Unknown error')
      });
    } finally {
      deleting.set(false);
    }
  }

  return {
    connectionName: props.connectionName,
    dbName: props.dbName,
    kept: keptText(props.decisions, props.hiddenFindings),
    keepDecisions,
    deleting,
    submit,
    close: () => ctx.deps.modals.close(props.modalId)
  };
});
