/**
 * ATTACH, not construct: the controller is owned by the root's modal child
 * (`workspace/modals/modalChild.ts`), keyed by the id this modal was opened with and constructed from the
 * props `openModal(id, props)` carried.
 */

import type { CtrlApi } from '@kontsedal/olas-core';
import type { roleModalController } from '@renderer/features/modals/users/roleModal/roleModal.controller';
import type { RoleModalProps } from '@renderer/features/modals/users/roleModal/roleModal.types';
import { useModalApi } from '@renderer/workspace/modals/useModalApi';
import { useRoleModalBridge } from './roleModal.bridge';
import { RoleModalView } from './roleModal.view';

/** `modalId` comes from the modal system's context, not from the caller. */
export type RoleModalOwnProps = Omit<RoleModalProps, 'modalId'>;

export function RoleModal(_props: RoleModalOwnProps) {
  const api = useModalApi<CtrlApi<typeof roleModalController>>();

  // Null for the one render before the layout effect builds the controller;
  // a layout effect means this never paints.
  if (api === null) return null;
  return <RoleModalBound api={api} />;
}

/** Split out so the bridge's hooks are never called conditionally. */
function RoleModalBound({ api }: { api: CtrlApi<typeof roleModalController> }) {
  const controller = useRoleModalBridge(api);
  return <RoleModalView c={controller} />;
}
