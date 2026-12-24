/**
 * ATTACH, not construct: the controller is owned by the root's modal child
 * (`workspace/modals/modalChild.ts`), keyed by the id this modal was opened with and constructed from the
 * props `openModal(id, props)` carried.
 */

import type { CtrlApi } from '@kontsedal/olas-core';
import type { userModalController } from '@renderer/features/modals/users/userModal/userModal.controller';
import type { UserModalProps } from '@renderer/features/modals/users/userModal/userModal.types';
import { useModalApi } from '@renderer/workspace/modals/useModalApi';
import { useUserModalBridge } from './userModal.bridge';
import { UserModalView } from './userModal.view';

/**
 * `modalId` is supplied here rather than by the caller: it comes from the modal
 * system's own context, which an olas controller cannot read.
 */
export type UserModalOwnProps = Omit<UserModalProps, 'modalId'>;

export function UserModal(_props: UserModalOwnProps) {
  const api = useModalApi<CtrlApi<typeof userModalController>>();

  // Null for the single render before the layout effect constructs the
  // controller. A layout effect (not a passive one) means this never paints.
  if (api === null) return null;
  return <UserModalBound api={api} />;
}

/**
 * Split out so the bridge's hooks are never called conditionally — `api` is
 * non-null by construction here.
 */
function UserModalBound({ api }: { api: CtrlApi<typeof userModalController> }) {
  const controller = useUserModalBridge(api);
  return <UserModalView c={controller} />;
}
