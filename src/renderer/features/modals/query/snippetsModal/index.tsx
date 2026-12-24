/**
 * ATTACH, not construct: the controller is owned by the root's modal child
 * (`workspace/modals/modalChild.ts`), keyed by the id this modal was opened with and constructed from the
 * props `openModal(id, props)` carried.
 */

import type { CtrlApi } from '@kontsedal/olas-core';
import type { snippetsModalController } from '@renderer/features/modals/query/snippetsModal/snippetsModal.controller';
import type { SnippetsModalProps } from '@renderer/features/modals/query/snippetsModal/snippetsModal.types';
import { useModalApi } from '@renderer/workspace/modals/useModalApi';
import { useSnippetsModalBridge } from './snippetsModal.bridge';
import { SnippetsModalView } from './snippetsModal.view';

export type { SnippetsModalProps };

export function SnippetsModal(_props: SnippetsModalProps) {
  const api = useModalApi<CtrlApi<typeof snippetsModalController>>();
  if (api === null) return null;
  return <SnippetsModalBound api={api} />;
}

/** Split out so the bridge's hooks are never called conditionally. */
function SnippetsModalBound({ api }: { api: CtrlApi<typeof snippetsModalController> }) {
  const controller = useSnippetsModalBridge(api);
  return <SnippetsModalView controller={controller} />;
}
