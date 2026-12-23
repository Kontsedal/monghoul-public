/**
 * Unwraps `userManagementController`'s signals into the plain-value `UserManagementController`, and
 * pushes `isActive` in a layout effect: a passive latch could show one frame of "No users found"
 * instead of the spinner. `setActive` latches on `true` only.
 *
 * `UserManagementView` is memoised and gets one controller object, so every value must be in the
 * `useMemo` array. `userManagement.bridge.client.test.tsx` pins `activeView` and `isError` with
 * `errorMessage`; the search values always move with `users` and `roles`.
 */
import { useValue } from '@kontsedal/olas-react';
import type { UserManagementApi } from '@renderer/features/userManagement/userManagement.controller';
import type {
  UserManagementController,
  UserManagementViewMode
} from '@renderer/features/userManagement/userManagement.types';
import {
  fitToolbar,
  TOO_NARROW_FOR_TABLE,
  type ToolbarParts,
  type ToolbarTier
} from '@renderer/features/userManagement/userManagement.widths';
import { useContainerWidth } from '@renderer/hooks/useContainerWidth';
import type { MongoRole, MongoUser } from '@shared/types';
import { useLayoutEffect, useMemo, useRef } from 'react';

export function useUserManagementBridge(
  api: UserManagementApi,
  { isActive }: { isActive?: boolean }
): UserManagementController {
  useLayoutEffect(() => {
    api.setActive(isActive ?? false);
  }, [api, isActive]);

  const activeView = useValue(api.activeView);
  const cap = useValue(api.cap);
  const users = useValue(api.users);
  const userSearch = useValue(api.userSearch);
  const roles = useValue(api.roles);
  const roleSearch = useValue(api.roleSearch);
  const isLoading = useValue(api.isLoading);
  const isError = useValue(api.isError);
  const errorMessage = useValue(api.errorMessage);
  const selectedRole = useValue(api.selectedRole);
  const rolePrivileges = useValue(api.rolePrivileges);
  const roleActionCount = useValue(api.roleActionCount);
  const roleInheritedCount = useValue(api.roleInheritedCount);
  const roleMembers = useValue(api.roleMembers);
  const roleDetailIsLoading = useValue(api.roleDetailIsLoading);
  const roleMembersIsLoading = useValue(api.roleMembersIsLoading);
  const roleDetailError = useValue(api.roleDetailError);

  /*
   * TWO TIERS OFF ONE MEASUREMENT, the shape `clusterMonitor.bridge.ts` already uses.
   *
   * `TOO_NARROW_FOR_TABLE` is the floor below which the tab shows what it IS; above it the
   * toolbar ladder narrows the row. The hook already returns `width`, so the second tier costs no
   * second measurement. The breakpoint passed to it is the floor, so `isSmall` IS the floor test
   * and carries the hook's own ±10px dead band.
   */
  const {
    isSmall: isTooNarrowForTable,
    width: panelWidth,
    containerRef
  } = useContainerWidth(TOO_NARROW_FOR_TABLE);

  const toolbarParts = useMemo<ToolbarParts>(
    () => ({
      capabilityChip: cap.banner !== null,
      atlasManaged: cap.mode === 'atlas-managed',
      atlasConnect: cap.mode === 'atlas-readonly',
      createButton: activeView === 'users' ? cap.canCreateUser : cap.canManageRoles
    }),
    [cap, activeView]
  );

  /* The tier the row is showing, fed back in so the dead band has something to hold against. A
     ref rather than state: it is an input to the next computation, not something the view reads,
     and storing it as state would re-render on every measurement. */
  const tierRef = useRef<ToolbarTier>('full');
  const toolbarTier = fitToolbar(panelWidth, toolbarParts, tierRef.current);
  tierRef.current = toolbarTier;

  return useMemo(
    () => ({
      activeView,
      setActiveView: (view: UserManagementViewMode) => api.setActiveView(view),
      cap,

      containerRef,
      isTooNarrowForTable,
      toolbarTier,

      openConnectAtlas: () => api.openConnectAtlas(),

      users,
      userSearch,
      setUserSearch: (search: string) => api.setUserSearch(search),

      roles,
      roleSearch,
      setRoleSearch: (search: string) => api.setRoleSearch(search),

      selectedRole,
      selectRole: (role: MongoRole) => api.selectRole(role),
      closeRoleDetail: () => api.closeRoleDetail(),
      rolePrivileges,
      roleActionCount,
      roleInheritedCount,
      roleMembers,
      roleDetailIsLoading,
      roleMembersIsLoading,
      roleDetailError,

      isLoading,
      isError,
      errorMessage,
      refetch: () => api.refetch(),

      openCreateUser: () => api.openCreateUser(),
      openEditUser: (user: MongoUser) => api.openEditUser(user),
      openChangePassword: (user: MongoUser) => api.openChangePassword(user),
      confirmDeleteUser: (user: MongoUser) => {
        void api.confirmDeleteUser(user);
      },

      openCreateRole: () => api.openCreateRole(),
      openEditRole: (role: MongoRole) => api.openEditRole(role),
      confirmDeleteRole: (role: MongoRole) => {
        void api.confirmDeleteRole(role);
      }
    }),
    [
      api,
      activeView,
      cap,
      containerRef,
      isTooNarrowForTable,
      toolbarTier,
      users,
      userSearch,
      roles,
      roleSearch,
      isLoading,
      isError,
      errorMessage,
      selectedRole,
      rolePrivileges,
      roleActionCount,
      roleInheritedCount,
      roleMembers,
      roleDetailIsLoading,
      roleMembersIsLoading,
      roleDetailError
    ]
  );
}
