/**
 * The user-management tab's controller, a tab collection member. Every read gates on the record's
 * `connectionId`, which gates on the never-unset `hasBeenActive` latch, so a tab never shown
 * fetches nothing and an inactive one does not blank.
 */

import {
  type CtrlApi,
  computed,
  createQuery,
  defineController,
  signal
} from '@kontsedal/olas-core';
import { errorMessage, isPreconditionFailed, trpcMutation } from '@renderer/data/mutations';
import {
  roleMembersQuery,
  roleQuery,
  rolesQuery,
  userCapabilityQuery,
  userQuery,
  usersListQuery
} from '@renderer/data/queries/connections/users';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { tabGetQuery } from '@renderer/data/queries/tab';
import type { MongoRole, MongoUser, RoleMembers, UserManagementTab } from '@shared/types';
import { capabilityFlags } from './capability';
import { countActions, countInherited, type MergedPrivilege, mergePrivileges } from './roleDetail';
import type { UserManagementViewMode } from './userManagement.types';

export interface UserManagementControllerProps {
  tabId: string;
  /** Seeds the `hasBeenActive` latch. Required: a missing value would mean a tab never shown. */
  initialActive: boolean;
}

const USER_ADMIN_ROLES = new Set(['userAdmin', 'userAdminAnyDatabase', 'root']);

/** Stable empty identities — a fresh `[]` per recompute would churn the view's memos. */
const NO_USERS: MongoUser[] = [];
const NO_ROLES: MongoRole[] = [];

export const userManagementController = defineController(
  (ctx, props: UserManagementControllerProps) => {
    const { tabId } = props;

    const hasBeenActive = signal(props.initialActive);
    const tabSub = createQuery(ctx, tabGetQuery, {
      key: (): [string] => [tabId],
      enabled: () => !!tabId && hasBeenActive.value
    });
    const tab = computed<UserManagementTab | undefined>(() => {
      const d = tabSub.data.value;
      return d?.type === 'user-management' ? d : undefined;
    });
    const connectionId = computed(() => tab.value?.connectionId);
    /** The connection name the modals are labelled with. */
    const connectionName = computed(() => tab.value?.title?.replace(/^Users:\s*/, '') || undefined);

    const activeView = signal<UserManagementViewMode>('users');
    const userSearch = signal('');
    const roleSearch = signal('');
    /** The `db.role` key, which survives a refetch; a deleted role closes the pane. */
    const selectedRoleKey = signal<string | null>(null);

    const capabilitySub = createQuery(ctx, userCapabilityQuery, {
      key: (): [string] => [connectionId.value ?? ''],
      enabled: () => !!connectionId.value
    });
    const cap = computed(() => capabilityFlags(capabilitySub.data.value));
    const connectedUser = computed(() => capabilitySub.data.value?.connectedUser ?? null);

    // Full/auth-disabled/atlas-managed: enumerate every user. Otherwise fall back to
    // the connected account only (a scoped user can always read itself).
    const usersListSub = createQuery(ctx, usersListQuery, {
      key: (): [string] => [connectionId.value ?? ''],
      enabled: () => !!connectionId.value && cap.value.canList
    });
    const selfUserSub = createQuery(ctx, userQuery, {
      key: (): [string, string, string] => [
        connectionId.value ?? '',
        connectedUser.value?.user ?? '',
        connectedUser.value?.db ?? ''
      ],
      enabled: () =>
        !!connectionId.value && !cap.value.loading && !cap.value.canList && !!connectedUser.value
    });

    const allUsers = computed<MongoUser[]>(() => {
      if (cap.value.canList) return usersListSub.data.value ?? NO_USERS;
      const self = selfUserSub.data.value;
      return self ? [self] : NO_USERS;
    });

    const users = computed<MongoUser[]>(() => {
      const q = userSearch.value.trim().toLowerCase();
      const all = allUsers.value;
      if (!q) return all;
      return all.filter(
        (u) =>
          u.user.toLowerCase().includes(q) ||
          u.db.toLowerCase().includes(q) ||
          u.roles.some((r) => r.role.toLowerCase().includes(q))
      );
    });

    /** Shared with the user and role modals; fetched only once Roles is opened. */
    const rolesSub = createQuery(ctx, rolesQuery, {
      key: (): [string, boolean] => [connectionId.value ?? '', true],
      enabled: () => !!connectionId.value && cap.value.canList && activeView.value === 'roles'
    });

    const roles = computed<MongoRole[]>(() => {
      const all = rolesSub.data.value ?? NO_ROLES;
      const q = roleSearch.value.trim().toLowerCase();
      if (!q) return all;
      return all.filter((r) => r.role.toLowerCase().includes(q) || r.db.toLowerCase().includes(q));
    });

    /** From the unfiltered list, so typing a filter does not close the pane. */
    const selectedRole = computed<MongoRole | null>(() => {
      const key = selectedRoleKey.value;
      if (!key) return null;
      return (rolesSub.data.value ?? NO_ROLES).find((r) => `${r.db}.${r.role}` === key) ?? null;
    });

    /** Shared with `RoleModal`'s edit form, so a just-edited role is a cache hit. */
    const roleDetailSub = createQuery(ctx, roleQuery, {
      key: (): [string, string, string] => [
        connectionId.value ?? '',
        selectedRole.value?.role ?? '',
        selectedRole.value?.db ?? ''
      ],
      enabled: () => !!connectionId.value && !!selectedRole.value
    });

    const roleMembersSub = createQuery(ctx, roleMembersQuery, {
      key: (): [string, string, string] => [
        connectionId.value ?? '',
        selectedRole.value?.role ?? '',
        selectedRole.value?.db ?? ''
      ],
      enabled: () => !!connectionId.value && !!selectedRole.value
    });

    /** Empty until the single-role read lands; the list entry has no privileges. */
    const rolePrivileges = computed<MergedPrivilege[]>(() =>
      mergePrivileges(
        roleDetailSub.data.value?.privileges,
        roleDetailSub.data.value?.inheritedPrivileges
      )
    );

    const adminCount = computed(
      () => allUsers.value.filter((u) => u.roles.some((r) => USER_ADMIN_ROLES.has(r.role))).length
    );

    /** Per-field computeds over whichever user read the capability selects. */
    const activeUsersIsLoading = computed(() =>
      cap.value.canList ? usersListSub.isLoading.value : selfUserSub.isLoading.value
    );
    const activeUsersError = computed(() =>
      cap.value.canList ? usersListSub.error.value : selfUserSub.error.value
    );

    const messageOf = (err: unknown): string | undefined =>
      err instanceof Error ? err.message : undefined;

    const dropUser = trpcMutation(ctx, ctx.deps.trpc.users.dropUser, {
      name: 'users.dropUser',
      errorFallback: 'Failed to drop user'
    });
    const dropRole = trpcMutation(ctx, ctx.deps.trpc.users.dropRole, {
      name: 'users.dropRole',
      errorFallback: 'Failed to drop role'
    });

    const isSoleAdmin = (u: MongoUser): boolean =>
      u.roles.some((r) => USER_ADMIN_ROLES.has(r.role)) && adminCount.peek() <= 1;

    return {
      tab,
      connectionId,
      title: computed(() => tab.value?.title ?? 'User Management'),

      /** Latches the once-shown gate; the bridge pushes it when `isActive` turns true. */
      setActive(active: boolean): void {
        if (active) hasBeenActive.set(true);
      },

      activeView,
      setActiveView(view: UserManagementViewMode): void {
        activeView.set(view);
      },
      userSearch,
      setUserSearch(search: string): void {
        userSearch.set(search);
      },
      roleSearch,
      setRoleSearch(search: string): void {
        roleSearch.set(search);
      },

      cap,
      users,
      roles,

      selectedRole,
      /** Selecting the role already open closes the pane, so the row is a toggle. */
      selectRole(role: MongoRole): void {
        const key = `${role.db}.${role.role}`;
        selectedRoleKey.set(selectedRoleKey.peek() === key ? null : key);
      },
      closeRoleDetail(): void {
        selectedRoleKey.set(null);
      },
      rolePrivileges,
      roleActionCount: computed(() => countActions(rolePrivileges.value)),
      roleInheritedCount: computed(() => countInherited(rolePrivileges.value)),
      roleMembers: computed<RoleMembers | null>(() => roleMembersSub.data.value ?? null),
      /** Per-section flags: the slow members read must not blank landed privileges. */
      roleDetailIsLoading: computed(() => roleDetailSub.isLoading.value),
      roleMembersIsLoading: computed(() => roleMembersSub.isLoading.value),
      roleDetailError: computed<string | null>(() => messageOf(roleDetailSub.error.value) ?? null),

      /** The three-term expression, per view — plus the record read (see `isError`). */
      isLoading: computed(
        () =>
          tabSub.isLoading.value ||
          capabilitySub.isLoading.value ||
          (activeView.value === 'users' && activeUsersIsLoading.value) ||
          (activeView.value === 'roles' && rolesSub.isLoading.value)
      ),
      /**
       * The record read leads: a failed `tab.get` detaches the rest, which then report no error.
       */
      isError: computed(
        () =>
          tabSub.error.value !== undefined ||
          capabilitySub.error.value !== undefined ||
          (activeView.value === 'users' && activeUsersError.value !== undefined) ||
          (activeView.value === 'roles' && rolesSub.error.value !== undefined)
      ),
      /** Record, capability, users, then roles on Roles. The users error counts on Roles too. */
      errorMessage: computed<string | null>(
        () =>
          messageOf(tabSub.error.value) ??
          messageOf(capabilitySub.error.value) ??
          messageOf(activeUsersError.value) ??
          (activeView.value === 'roles' ? (messageOf(rolesSub.error.value) ?? null) : null)
      ),

      /** Refresh and Retry. The record read goes first: only it can recover a failed `tab.get`. */
      refetch(): void {
        tabSub.refetch().catch(() => {});
        capabilitySub.refetch().catch(() => {});
        if (cap.peek().canList) usersListSub.refetch().catch(() => {});
        else selfUserSub.refetch().catch(() => {});
        if (activeView.peek() === 'roles') rolesSub.refetch().catch(() => {});
        if (selectedRoleKey.peek()) {
          roleDetailSub.refetch().catch(() => {});
          roleMembersSub.refetch().catch(() => {});
        }
      },

      isSoleAdmin,

      openConnectAtlas(): void {
        const id = connectionId.peek();
        if (!id) return;
        ctx.deps.modals.openRegistry('atlas-api-keys', {
          connectionId: id,
          connectionName: connectionName.peek()
        });
      },

      openCreateUser(): void {
        const id = connectionId.peek();
        if (!id) return;
        ctx.deps.modals.openRegistry('user-editor', {
          connectionId: id,
          connectionName: connectionName.peek(),
          mode: 'create'
        });
      },

      openEditUser(user: MongoUser): void {
        const id = connectionId.peek();
        if (!id) return;
        ctx.deps.modals.openRegistry('user-editor', {
          connectionId: id,
          connectionName: connectionName.peek(),
          mode: 'edit',
          user
        });
      },

      openChangePassword(user: MongoUser): void {
        const id = connectionId.peek();
        if (!id) return;
        ctx.deps.modals.openRegistry('user-editor', {
          connectionId: id,
          connectionName: connectionName.peek(),
          mode: 'password',
          user
        });
      },

      /**
       * Delete a user. The loaded list may miss a sole administrator, so the server checks too; its
       * `PRECONDITION_FAILED` asks again and retries with `confirmLastUserAdmin`.
       */
      async confirmDeleteUser(user: MongoUser): Promise<void> {
        const id = connectionId.peek();
        if (!id) return;
        const sole = isSoleAdmin(user);
        const ok = await ctx.deps.confirm.ask({
          title: 'Delete user',
          message: `Delete user "${user._id}"?`,
          details: sole
            ? 'This appears to be the last user-administrator. Deleting it may lock everyone out of user management.'
            : undefined,
          confirmLabel: 'Delete',
          variant: 'danger'
        });
        if (!ok) return;

        const drop = async (confirmLastUserAdmin: boolean): Promise<void> => {
          await dropUser.run({
            connectionId: id,
            user: user.user,
            db: user.db,
            confirmLastUserAdmin
          });
          ctx.deps.toast.success(`User "${user._id}" deleted`);
          await bindFor(ctx.deps.trpc, usersListQuery).invalidateAll();
        };

        try {
          await drop(sole);
        } catch (err) {
          if (!isPreconditionFailed(err)) return; // the mutation's onError toast has spoken
          const proceed = await ctx.deps.confirm.ask({
            title: 'Delete user',
            message: `Delete user "${user._id}" anyway?`,
            details: errorMessage(err, 'The last-administrator check did not pass.'),
            confirmLabel: 'Delete Anyway',
            variant: 'danger'
          });
          if (!proceed) return;
          try {
            await drop(true);
          } catch {
            // Errors are surfaced by the mutation's onError toast.
          }
        }
      },

      openCreateRole(): void {
        const id = connectionId.peek();
        if (!id) return;
        ctx.deps.modals.openRegistry('role-editor', {
          connectionId: id,
          connectionName: connectionName.peek(),
          mode: 'create'
        });
      },

      openEditRole(role: MongoRole): void {
        const id = connectionId.peek();
        if (!id) return;
        ctx.deps.modals.openRegistry('role-editor', {
          connectionId: id,
          connectionName: connectionName.peek(),
          mode: 'edit',
          role: { role: role.role, db: role.db }
        });
      },

      async confirmDeleteRole(role: MongoRole): Promise<void> {
        const id = connectionId.peek();
        if (!id) return;
        const ok = await ctx.deps.confirm.ask({
          title: 'Delete role',
          message: `Delete custom role "${role.db}.${role.role}"?`,
          details: 'It will be revoked from every user and role that references it.',
          confirmLabel: 'Delete',
          variant: 'danger'
        });
        if (!ok) return;
        try {
          await dropRole.run({ connectionId: id, role: role.role, db: role.db });
          ctx.deps.toast.success(`Role "${role.db}.${role.role}" deleted`);
          await bindFor(ctx.deps.trpc, rolesQuery).invalidateAll();
        } catch {
          // Errors are surfaced by the mutation's onError toast.
        }
      }
    };
  }
);

export type UserManagementApi = CtrlApi<typeof userManagementController>;
