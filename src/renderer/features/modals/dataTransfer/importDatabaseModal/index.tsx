/**
 * ATTACH, not construct: the controller is owned by the root's modal child
 * (`workspace/modals/modalChild.ts`), keyed by the id this modal was opened with and constructed from the
 * props `openModal(id, props)` carried.
 */

import type { CtrlApi } from '@kontsedal/olas-core';
import type { importDatabaseController } from '@renderer/features/modals/dataTransfer/importDatabaseModal/importDatabaseModal.controller';
import type { ImportDatabaseModalProps } from '@renderer/features/modals/dataTransfer/importDatabaseModal/importDatabaseModal.types';
import { useModalApi } from '@renderer/workspace/modals/useModalApi';
import { useImportDatabaseBridge } from './importDatabaseModal.bridge';
import { ImportDatabaseView } from './importDatabaseModal.view';

export type { ImportDatabaseModalProps };

export function ImportDatabaseModal(_props: ImportDatabaseModalProps) {
  const api = useModalApi<CtrlApi<typeof importDatabaseController>>();
  if (api === null) return null;
  return <ImportDatabaseBound api={api} />;
}

/** Split out so the bridge's hooks are never called conditionally. */
function ImportDatabaseBound({ api }: { api: CtrlApi<typeof importDatabaseController> }) {
  const controller = useImportDatabaseBridge(api);
  return <ImportDatabaseView controller={controller} />;
}
