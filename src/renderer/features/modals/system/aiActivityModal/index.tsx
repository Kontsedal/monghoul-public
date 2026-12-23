/**
 * ATTACH, not construct: the controller is owned by the root's modal child
 * (`workspace/modals/modalChild.ts`), keyed by the id this modal was opened with.
 */

import type { CtrlApi } from '@kontsedal/olas-core';
import { useValue } from '@kontsedal/olas-react';
import type { aiActivityModalController } from '@renderer/features/modals/system/aiActivityModal/aiActivityModal.controller';
import { useModalApi } from '@renderer/workspace/modals/useModalApi';
import { useAiActivityBridge } from './aiActivityModal.bridge';
import { AiActivityModalView } from './aiActivityModal.view';

type Api = CtrlApi<typeof aiActivityModalController>;

export function AiActivityModal(): React.JSX.Element | null {
  const api = useModalApi<Api>();
  if (api === null) return null;
  return <AiActivityModalBound api={api} />;
}

/** Split out so the bridge's hooks are never called conditionally. */
function AiActivityModalBound({ api }: { api: Api }) {
  const ai = useAiActivityBridge(api);
  const isAvailable = useValue(api.isAvailable);
  return <AiActivityModalView ai={ai} isAvailable={isAvailable} />;
}
