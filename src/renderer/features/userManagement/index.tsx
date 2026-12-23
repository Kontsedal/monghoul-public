/**
 * The user-management tab's mount point. It ATTACHES to the collection-owned
 * `userManagementController` via `useTabMember<UserManagementApi>(tabId)`.
 *
 * `api` is `null` until the member is in the collection, so nothing paints in between; the `Bound`
 * split keeps the bridge's hooks out of that conditional.
 */

import type { UserManagementApi } from '@renderer/features/userManagement/userManagement.controller';
import { useTabMember } from '@renderer/hooks/useTabMember';
import { useUserManagementBridge } from './userManagement.bridge';
import { UserManagementView } from './userManagement.view';

export interface UserManagementProps {
  tabId: string;
  isActive?: boolean;
}

export function UserManagement({ tabId, isActive }: UserManagementProps) {
  const api = useTabMember<UserManagementApi>(tabId);
  if (api === null) return null;
  return <UserManagementBound api={api} isActive={isActive} />;
}

/** Split out so the bridge's hooks are never called conditionally. */
function UserManagementBound({ api, isActive }: { api: UserManagementApi; isActive?: boolean }) {
  const controller = useUserManagementBridge(api, { isActive });
  return <UserManagementView controller={controller} />;
}

export default UserManagement;
