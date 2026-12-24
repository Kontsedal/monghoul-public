/**
 * ATTACH, not construct: the controller is owned by the root's modal child
 * (`workspace/modals/modalChild.ts`), keyed by the id this modal was opened with and constructed from the
 * props `openModal(id, props)` carried.
 */

import type { CtrlApi } from '@kontsedal/olas-core';
import type { logsModalController } from '@renderer/features/modals/system/logsModal/logsModal.controller';
import { useModalApi } from '@renderer/workspace/modals/useModalApi';
import { useLogsModalBridge } from './logsModal.bridge';
import { LogsModalView } from './logsModal.view';

export function LogsModal(): React.JSX.Element | null {
  const api = useModalApi<CtrlApi<typeof logsModalController>>();
  if (api === null) return null;
  return <LogsModalBound api={api} />;
}

/** Split out so the bridge's hooks are never called conditionally. */
function LogsModalBound({ api }: { api: CtrlApi<typeof logsModalController> }) {
  const controller = useLogsModalBridge(api);
  return <LogsModalView controller={controller} />;
}
