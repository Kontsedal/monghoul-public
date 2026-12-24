/**
 * ATTACH, not construct: the controller is owned by the root's modal child
 * (`workspace/modals/modalChild.ts`), keyed by the id this modal was opened with and constructed from the
 * props `openModal(id, props)` carried.
 */

import type { CtrlApi } from '@kontsedal/olas-core';
import type { importCollectionController } from '@renderer/features/modals/dataTransfer/importCollectionModal/importCollectionModal.controller';
import type { ImportCollectionModalProps } from '@renderer/features/modals/dataTransfer/importCollectionModal/importCollectionModal.types';
import { useModalApi } from '@renderer/workspace/modals/useModalApi';
import { useImportCollectionBridge } from './importCollectionModal.bridge';
import { ImportCollectionView } from './importCollectionModal.view';

export type { ImportCollectionModalProps };

export function ImportCollectionModal(_props: ImportCollectionModalProps) {
  const api = useModalApi<CtrlApi<typeof importCollectionController>>();
  if (api === null) return null;
  return <ImportCollectionBound api={api} />;
}

/** Split out so the bridge's hooks are never called conditionally. */
function ImportCollectionBound({ api }: { api: CtrlApi<typeof importCollectionController> }) {
  const controller = useImportCollectionBridge(api);
  return <ImportCollectionView controller={controller} />;
}
