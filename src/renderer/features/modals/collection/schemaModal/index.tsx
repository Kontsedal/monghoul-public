/**
 * ATTACH, not construct: the controller is owned by the root's modal child
 * (`workspace/modals/modalChild.ts`), keyed by the id this modal was opened with and constructed from the
 * props `openModal(id, props)` carried.
 */

import type { CtrlApi } from '@kontsedal/olas-core';
import type { schemaModalController } from '@renderer/features/modals/collection/schemaModal/schemaModal.controller';
import type { SchemaModalProps } from '@renderer/features/modals/collection/schemaModal/schemaModal.types';
import { useModalApi } from '@renderer/workspace/modals/useModalApi';
import { useSchemaModalBridge } from './schemaModal.bridge';
import { SchemaView } from './schemaModal.view';

export type { SchemaModalProps };

export function SchemaModal(_props: SchemaModalProps) {
  const api = useModalApi<CtrlApi<typeof schemaModalController>>();
  if (api === null) return null;
  return <SchemaModalBound api={api} />;
}

/** Split out so the bridge's hooks are never called conditionally. */
function SchemaModalBound({ api }: { api: CtrlApi<typeof schemaModalController> }) {
  const controller = useSchemaModalBridge(api);
  return <SchemaView controller={controller} />;
}
