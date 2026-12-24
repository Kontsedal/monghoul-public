/**
 * ATTACH, not construct: the controller is owned by the root's modal child
 * (`workspace/modals/modalChild.ts`), keyed by the id this modal was opened with and constructed from the
 * props `openModal(id, props)` carried.
 */

import type { CtrlApi } from '@kontsedal/olas-core';
import type { generateDataController } from '@renderer/features/modals/dataTransfer/generateDataModal/generateDataModal.controller';
import type { GenerateDataModalProps } from '@renderer/features/modals/dataTransfer/generateDataModal/generateDataModal.types';
import { useModalApi } from '@renderer/workspace/modals/useModalApi';
import { useGenerateDataBridge } from './generateDataModal.bridge';
import { GenerateDataView } from './generateDataModal.view';

export type { GenerateDataModalProps };

export function GenerateDataModal(_props: GenerateDataModalProps) {
  const api = useModalApi<CtrlApi<typeof generateDataController>>();
  if (api === null) return null;
  return <GenerateDataBound api={api} />;
}

/** Split out so the bridge's hooks are never called conditionally. */
function GenerateDataBound({ api }: { api: CtrlApi<typeof generateDataController> }) {
  const controller = useGenerateDataBridge(api);
  return <GenerateDataView controller={controller} />;
}
