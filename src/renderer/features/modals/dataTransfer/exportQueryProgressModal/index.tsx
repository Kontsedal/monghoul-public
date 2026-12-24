/**
 * ATTACH, not construct: the controller is owned by the root's modal child
 * (`workspace/modals/modalChild.ts`), keyed by the id this modal was opened with and constructed from the
 * props `openModal(id, props)` carried.
 */

import type { CtrlApi } from '@kontsedal/olas-core';
import type {
  ExportQueryProgressModalProps,
  exportQueryProgressController
} from '@renderer/features/modals/dataTransfer/exportQueryProgressModal/exportQueryProgressModal.controller';
import { useModalApi } from '@renderer/workspace/modals/useModalApi';
import { memo, useEffect, useRef } from 'react';
import { useExportQueryProgressBridge } from './exportQueryProgressModal.bridge';
import { ExportQueryProgressView } from './exportQueryProgressModal.view';

export type { ExportQueryProgressModalProps };

export const ExportQueryProgressModal = memo(function ExportQueryProgressModal(
  _props: ExportQueryProgressModalProps
) {
  const api = useModalApi<CtrlApi<typeof exportQueryProgressController>>();
  if (api === null) return null;
  return <ExportQueryProgressBound api={api} />;
});

/** Split out so the bridge's hooks are never called conditionally. */
function ExportQueryProgressBound({ api }: { api: CtrlApi<typeof exportQueryProgressController> }) {
  const controller = useExportQueryProgressBridge(api);

  // The one-shot kick-off stays on the React side deliberately: StrictMode runs
  // this effect twice, and the ref stops the second run from starting a second
  // export. See the note at the top of `exportQueryProgressModal.controller.ts`.
  const startedRef = useRef(false);
  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    void api.startExport();
  }, [api]);

  return <ExportQueryProgressView controller={controller} />;
}
