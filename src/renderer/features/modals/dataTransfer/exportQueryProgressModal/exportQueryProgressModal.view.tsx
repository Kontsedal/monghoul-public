import { ProgressBar } from '@renderer/primitives/feedback/progressBar';
import { ModalContent } from '@renderer/primitives/modal/modalContent';
import { ModalFooter } from '@renderer/primitives/modal/modalFooter';
import { Modal } from '@renderer/workspace/modals/modalSystem';
import { memo } from 'react';
import { MdFileDownload } from 'react-icons/md';
import type { ExportQueryProgressController as Controller } from './exportQueryProgressModal.view.types';

export const ExportQueryProgressView = memo(function ExportQueryProgressView({
  controller: ctrl
}: {
  controller: Controller;
}) {
  // We render an indeterminate-looking bar by setting progress to a small
  // animated value while the task is running. The description carries the
  // running document count from the server.
  const description = ctrl.progress?.description ?? 'Starting export…';
  const isComplete = !ctrl.isRunning && ctrl.progress?.progress === 100;
  const displayProgress = isComplete
    ? 100
    : Math.max(0, Math.min(99, ctrl.progress?.progress ?? 0));

  return (
    <Modal dismissable={!ctrl.isRunning} title="Export Query Results" size="sm">
      <ModalContent>
        <div
          className="flex items-start gap-3 p-3 rounded-lg border"
          style={{
            borderColor: 'var(--color-border)',
            backgroundColor: 'var(--color-background-secondary)'
          }}
        >
          <MdFileDownload size={20} style={{ color: 'var(--color-primary)' }} />
          <div className="flex-1 min-w-0">
            <div className="text-sm font-medium" style={{ color: 'var(--color-foreground)' }}>
              Streaming query results to {ctrl.formatLabel}
            </div>
            <div
              className="text-11 mt-0.5 truncate"
              style={{ color: 'var(--color-foreground-tertiary)' }}
              title={ctrl.filePath}
            >
              {ctrl.filePath}
            </div>
          </div>
        </div>

        <div className="mt-3">
          <ProgressBar progress={displayProgress} description={description} variant="primary" />
        </div>

        <p className="text-xs mt-2" style={{ color: 'var(--color-foreground-tertiary)' }}>
          The query is being re-executed on the server. <code>.limit()</code> and{' '}
          <code>.skip()</code> are stripped so every matching document is exported.
        </p>
      </ModalContent>

      {/* No `progress` in the task: the bar above is this dialog's body. `secondary`, because this
          export only ever writes a FILE, so stopping it leaves a partial file at a path the user
          chose and nothing in any database. Red is for a cancel that abandons half-written
          documents, see `exportCollectionModal.view.tsx`. `Close` once the task ends, because
          there is nothing left to cancel. */}
      <ModalFooter
        onCancel={() => ctrl.closeModal(ctrl.modalId)}
        cancelLabel="Close"
        task={
          ctrl.isRunning
            ? { cancelLabel: 'Cancel Export', onCancel: ctrl.cancel, cancelVariant: 'secondary' }
            : undefined
        }
      />
    </Modal>
  );
});
