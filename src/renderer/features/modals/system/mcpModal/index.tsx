/**
 * ATTACH, not construct: the controller is owned by the root's modal child
 * (`workspace/modals/modalChild.ts`), keyed by the id this modal was opened with and constructed from the
 * props `openModal(id, props)` carried.
 */

import type { CtrlApi } from '@kontsedal/olas-core';
import type { mcpModalController } from '@renderer/features/modals/system/mcpModal/mcpModal.controller';
import type { MCPModalProps } from '@renderer/features/modals/system/mcpModal/mcpModal.types';
import { useModalApi } from '@renderer/workspace/modals/useModalApi';
import { useMCPModalBridge } from './mcpModal.bridge';
import { MCPModalView } from './mcpModal.view';

export type { MCPModalProps };

export function MCPModal(_props: MCPModalProps) {
  const api = useModalApi<CtrlApi<typeof mcpModalController>>();
  if (api === null) return null;
  return <MCPModalBound api={api} />;
}

/** Split out so the bridge's hooks are never called conditionally. */
function MCPModalBound({ api }: { api: CtrlApi<typeof mcpModalController> }) {
  const controller = useMCPModalBridge(api);
  return <MCPModalView controller={controller} />;
}
