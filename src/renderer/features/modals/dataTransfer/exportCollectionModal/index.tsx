/**
 * ATTACH, not construct: the controller is owned by the root's modal child
 * (`workspace/modals/modalChild.ts`), keyed by the id this modal was opened with and constructed from the
 * props `openModal(id, props)` carried.
 */

import type { CtrlApi } from '@kontsedal/olas-core';
import type { exportCollectionController } from '@renderer/features/modals/dataTransfer/exportCollectionModal/exportCollectionModal.controller';
import type { ExportCollectionModalProps } from '@renderer/features/modals/dataTransfer/exportCollectionModal/exportCollectionModal.types';
import { useModalApi } from '@renderer/workspace/modals/useModalApi';
import { useExportCollectionBridge } from './exportCollectionModal.bridge';
import { ExportCollectionView } from './exportCollectionModal.view';

export type { ExportCollectionModalProps };

export function ExportCollectionModal(_props: ExportCollectionModalProps) {
  const api = useModalApi<CtrlApi<typeof exportCollectionController>>();
  if (api === null) return null;
  return <ExportCollectionBound api={api} />;
}

/** Split out so the bridge's hooks are never called conditionally. */
function ExportCollectionBound({ api }: { api: CtrlApi<typeof exportCollectionController> }) {
  const controller = useExportCollectionBridge(api);
  return <ExportCollectionView controller={controller} />;
}
