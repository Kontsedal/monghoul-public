/**
 * The streaming-export progress modal, on `workspace/longTask.ts`. `index.tsx` starts the export once,
 * behind a `startedRef`, because StrictMode runs the mount effect twice and would enqueue two
 * server jobs. A cover and uncover rebuilds both, so the first controller stores the operation id
 * in `coveredModalMemory`, and a rebuilt one for the same entry follows it (`longTask.follow`) and
 * sends nothing. Any modal that fires a one-shot job on open needs the same care.
 */
import { createMutation, defineController } from '@kontsedal/olas-core';
import { errorMessage } from '@renderer/data/mutations';
import { longTask } from '@renderer/workspace/longTask';
import {
  coveredModalKey,
  recallCoveredState,
  rememberCoveredState
} from '@renderer/workspace/modals/coveredModalMemory';

export interface ExportQueryProgressModalProps {
  tabId: string;
  format: 'json' | 'csv' | 'xlsx';
  filePath: string;
  /** The save dialog's grant for `filePath`. */
  grant: string;
  /** Sane defaults are used when not provided. */
  options?: {
    ejsonMode?: 'canonical' | 'relaxed';
    jsonFormat?: 'array' | 'ndjson';
    prettyPrint?: boolean;
    csvDelimiter?: string;
    csvFlattenArrays?: boolean;
    compress?: boolean;
  };
}

export type ExportQueryProgressControllerProps = ExportQueryProgressModalProps & {
  /** From the modal system's context; a controller can't read it itself. */
  modalId: string;
};

export const exportQueryProgressController = defineController(
  (ctx, props: ExportQueryProgressControllerProps) => {
    /** The stack entry's memory: the export an earlier controller of this entry sent. */
    const coveredKey = coveredModalKey(props.modalId);
    const sent = recallCoveredState<{ operationId: string; ended?: boolean }>(coveredKey);
    let disposed = false;
    ctx.onDispose(() => {
      disposed = true;
    });

    const task = longTask(ctx, {
      onClose: () => ctx.deps.modals.close(props.modalId),
      // A cover keeps the export watched, so the modal built again sees how it ended.
      keepWatchOnDispose: true,
      // And the entry remembers that it ended: a modal built again after that closes at once.
      onEnd: (operationId) => rememberCoveredState(coveredKey, { operationId, ended: true })
    });

    /**
     * Enqueues the export. Not `trpcMutation`: the failure path here does more
     * than toast — it also closes the modal, since a progress dialog for a job
     * that never started is just a stuck bar.
     */
    const enqueue = createMutation(ctx, {
      id: 'export.exportQuery',
      mutate: (
        vars: {
          tabId: string;
          format: 'json' | 'csv' | 'xlsx';
          grant: string;
          operationId: string;
        },
        { signal }
      ) =>
        ctx.deps.trpc.export.exportQuery.mutate({ ...vars, ...(props.options ?? {}) }, { signal })
    });

    async function startExport(): Promise<void> {
      if (sent?.ended) {
        ctx.deps.modals.close(props.modalId);
        return;
      }
      if (sent) {
        task.follow(sent.operationId, 'Exporting…');
        return;
      }
      if (task.operationId.peek() !== null) return;
      const operationId = task.start('Starting export…');
      rememberCoveredState(coveredKey, { operationId });
      try {
        await enqueue.run({
          tabId: props.tabId,
          format: props.format,
          grant: props.grant,
          operationId
        });
      } catch (err) {
        // A cover during the enqueue disposed this controller, and that aborted the request. The
        // modal built again follows the remembered operation and finds out whether it arrived;
        // this one says and closes nothing.
        if (disposed) return;
        const message = errorMessage(err, 'Unknown error');
        ctx.deps.log.error('Streaming query export failed to enqueue', err, {
          errorMessage: message
        });
        ctx.deps.toast.error('Export failed', { detail: message });
        task.reset();
        ctx.deps.modals.close(props.modalId);
      }
    }

    return {
      modalId: props.modalId,
      format: props.format,
      /** The file type's name: a CSV with tabs is TSV. */
      formatLabel:
        props.format === 'csv' && props.options?.csvDelimiter === '\t'
          ? 'TSV'
          : props.format.toUpperCase(),
      filePath: props.filePath,
      isRunning: task.isRunning,
      progress: task.progress,
      startExport,
      cancel: task.cancel,
      closeModal: (id: string) => ctx.deps.modals.close(id)
    };
  }
);
