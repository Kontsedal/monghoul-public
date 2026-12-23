/**
 * ATTACH, not construct: the controller is owned by the root's modal child
 * (`workspace/modals/modalChild.ts`), keyed by the id this modal was opened with and constructed from the
 * props `openModal(id, props)` carried.
 */

import type { CtrlApi } from '@kontsedal/olas-core';
import type { hotkeysModalController } from '@renderer/features/modals/system/hotkeysModal/hotkeysModal.controller';
import { useModalApi } from '@renderer/workspace/modals/useModalApi';
import { useHotkeysModalBridge } from './hotkeysModal.bridge';
import { HotkeysModalView } from './hotkeysModal.view';

export function HotkeysModal(): React.JSX.Element | null {
  const api = useModalApi<CtrlApi<typeof hotkeysModalController>>();
  if (api === null) return null;
  return <HotkeysModalBound api={api} />;
}

/** Split out so the bridge's hooks are never called conditionally. */
function HotkeysModalBound({ api }: { api: CtrlApi<typeof hotkeysModalController> }) {
  const controller = useHotkeysModalBridge(api);
  return <HotkeysModalView controller={controller} />;
}
