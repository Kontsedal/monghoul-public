/**
 * Unwraps `exportQueryProgressController`'s signals into the plain-value
 * controller the view expects.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import { useValue } from '@kontsedal/olas-react';
import type { exportQueryProgressController } from '@renderer/features/modals/dataTransfer/exportQueryProgressModal/exportQueryProgressModal.controller';
import { useMemo } from 'react';
import type { ExportQueryProgressController } from './exportQueryProgressModal.view.types';

type Api = CtrlApi<typeof exportQueryProgressController>;

export function useExportQueryProgressBridge(api: Api): ExportQueryProgressController {
  const isRunning = useValue(api.isRunning);
  const progress = useValue(api.progress);

  return useMemo(
    () => ({
      modalId: api.modalId,
      closeModal: api.closeModal,
      format: api.format,
      formatLabel: api.formatLabel,
      filePath: api.filePath,
      isRunning,
      progress,
      cancel: api.cancel
    }),
    [api, isRunning, progress]
  );
}
