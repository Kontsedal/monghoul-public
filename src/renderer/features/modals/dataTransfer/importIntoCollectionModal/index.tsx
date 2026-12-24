/**
 * ATTACH, not construct: the controller is owned by the root's modal child
 * (`workspace/modals/modalChild.ts`), keyed by the id this modal was opened with and constructed from the
 * props `openModal(id, props)` carried.
 */

import type { CtrlApi } from '@kontsedal/olas-core';
import type { importIntoCollectionController } from '@renderer/features/modals/dataTransfer/importIntoCollectionModal/importIntoCollectionModal.controller';
import type { ImportIntoCollectionModalProps } from '@renderer/features/modals/dataTransfer/importIntoCollectionModal/importIntoCollectionModal.types';
import { useModalApi } from '@renderer/workspace/modals/useModalApi';
import { useImportIntoCollectionBridge } from './importIntoCollectionModal.bridge';
import { ImportIntoCollectionView } from './importIntoCollectionModal.view';

export type { ImportIntoCollectionModalProps };

export function ImportIntoCollectionModal(_props: ImportIntoCollectionModalProps) {
  const api = useModalApi<CtrlApi<typeof importIntoCollectionController>>();
  if (api === null) return null;
  return <ImportIntoCollectionBound api={api} />;
}

/** Split out so the bridge's hooks are never called conditionally. */
function ImportIntoCollectionBound({
  api
}: {
  api: CtrlApi<typeof importIntoCollectionController>;
}) {
  const controller = useImportIntoCollectionBridge(api);
  return <ImportIntoCollectionView controller={controller} />;
}
