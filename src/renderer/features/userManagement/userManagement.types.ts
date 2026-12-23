import type { ElementRefCallback } from '@renderer/platform/viewTypes';
import type { MongoRole, MongoUser, RoleMembers } from '@shared/types';
import type { CapabilityFlags } from './capability';
import type { MergedPrivilege } from './roleDetail';
import type { ToolbarTier } from './userManagement.widths';

export type UserManagementViewMode = 'users' | 'roles';

/**
 * What the VIEW reads. Deliberately narrower than the controller's api: `connectionId`, `title`
 * and `isSoleAdmin` are not on it, because the view reads none of them — the tab strip renders the
 * title, and `isSoleAdmin` is used INSIDE the controller for the last-admin confirm. All three stay
 * on the api, where the integration suite reads them.
 */
export interface UserManagementController {
  activeView: UserManagementViewMode;
  setActiveView: (view: UserManagementViewMode) => void;
  cap: CapabilityFlags;
  /** Open the Atlas API-key connect/manage modal (atlas-readonly / atlas-managed). */
  openConnectAtlas: () => void;

  users: MongoUser[];
  userSearch: string;
  setUserSearch: (search: string) => void;

  roles: MongoRole[];
  roleSearch: string;
  setRoleSearch: (search: string) => void;

  /** The role whose detail pane is open, or `null`. Resolved against the live list. */
  selectedRole: MongoRole | null;
  /** Row click — selecting the open role closes the pane. */
  selectRole: (role: MongoRole) => void;
  closeRoleDetail: () => void;

  /**
   * The tab's own width, and the two decisions that come off it.
   *
   * `containerRef` attaches the observer. It has to stay attached INSIDE the summary branch as
   * well, or the panel stops being measured the moment it renders and can never widen its way
   * back out — `decisions/no-width-may-break-the-content.md` calls that a trapdoor rather than a
   * state.
   */
  containerRef: ElementRefCallback<HTMLDivElement>;
  /** Below `TOO_NARROW_FOR_TABLE` the tab shows what it IS instead of its table. */
  isTooNarrowForTable: boolean;
  /** How much of the toolbar's wording this width can hold. `userManagement.widths.ts`. */
  toolbarTier: ToolbarTier;
  /** Effective privileges of `selectedRole`, each action marked direct or inherited. */
  rolePrivileges: MergedPrivilege[];
  roleActionCount: number;
  roleInheritedCount: number;
  /** Who holds `selectedRole` — `null` until the read lands. */
  roleMembers: RoleMembers | null;
  roleDetailIsLoading: boolean;
  roleMembersIsLoading: boolean;
  roleDetailError: string | null;

  isLoading: boolean;
  isError: boolean;
  errorMessage: string | null;
  refetch: () => void;

  openCreateUser: () => void;
  openEditUser: (user: MongoUser) => void;
  openChangePassword: (user: MongoUser) => void;
  confirmDeleteUser: (user: MongoUser) => void;

  openCreateRole: () => void;
  openEditRole: (role: MongoRole) => void;
  confirmDeleteRole: (role: MongoRole) => void;
}
