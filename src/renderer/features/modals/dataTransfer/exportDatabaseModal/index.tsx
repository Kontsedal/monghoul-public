/**
 * ATTACH, not construct: the controller is owned by the root's modal child
 * (`workspace/modals/modalChild.ts`), keyed by the id this modal was opened with and constructed from the
 * props `openModal(id, props)` carried.
 */

import type { CtrlApi } from '@kontsedal/olas-core';
import type { exportDatabaseController } from '@renderer/features/modals/dataTransfer/exportDatabaseModal/exportDatabaseModal.controller';
import type { ExportDatabaseModalProps } from '@renderer/features/modals/dataTransfer/exportDatabaseModal/exportDatabaseModal.types';
import { useModalApi } from '@renderer/workspace/modals/useModalApi';
import { useExportDatabaseBridge } from './exportDatabaseModal.bridge';
import { ExportDatabaseView } from './exportDatabaseModal.view';

export type { ExportDatabaseModalProps };

export function ExportDatabaseModal(_props: ExportDatabaseModalProps) {
  const api = useModalApi<CtrlApi<typeof exportDatabaseController>>();
  if (api === null) return null;
  return <ExportDatabaseBound api={api} />;
}

/** Split out so the bridge's hooks are never called conditionally. */
function ExportDatabaseBound({ api }: { api: CtrlApi<typeof exportDatabaseController> }) {
  const controller = useExportDatabaseBridge(api);
  return <ExportDatabaseView controller={controller} />;
}
