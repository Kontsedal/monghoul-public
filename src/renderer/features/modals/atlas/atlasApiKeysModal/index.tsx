/**
 * ATTACH, not construct: the controller is owned by the root's modal child
 * (`workspace/modals/modalChild.ts`), keyed by the id this modal was opened with and constructed from the
 * props `openModal(id, props)` carried.
 */

import type { CtrlApi } from '@kontsedal/olas-core';
import type { atlasApiKeysController } from '@renderer/features/modals/atlas/atlasApiKeysModal/atlasApiKeysModal.controller';
import type { AtlasApiKeysProps } from '@renderer/features/modals/atlas/atlasApiKeysModal/atlasApiKeysModal.types';
import { useModalApi } from '@renderer/workspace/modals/useModalApi';
import { useAtlasApiKeysBridge } from './atlasApiKeysModal.bridge';
import { AtlasApiKeysView } from './atlasApiKeysModal.view';

export function AtlasApiKeysModal(_props: AtlasApiKeysProps) {
  const api = useModalApi<CtrlApi<typeof atlasApiKeysController>>();

  // Null for the one render before the layout effect builds the controller;
  // a layout effect means this never paints.
  if (api === null) return null;
  return <AtlasApiKeysBound api={api} />;
}

/** Split out so the bridge's hooks are never called conditionally. */
function AtlasApiKeysBound({ api }: { api: CtrlApi<typeof atlasApiKeysController> }) {
  const controller = useAtlasApiKeysBridge(api);
  return <AtlasApiKeysView c={controller} />;
}
