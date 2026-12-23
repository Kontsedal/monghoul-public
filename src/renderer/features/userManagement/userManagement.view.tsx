import { Menu, type MenuItem, useContextMenu } from '@renderer/components/menu';
import { TabToolbar } from '@renderer/components/tabToolbar';
import { useOptionalToast } from '@renderer/components/toast';
import { ToolbarButton } from '@renderer/components/toolbarButton';
import { type CapabilityFlags, canEditRow } from '@renderer/features/userManagement/capability';
import { byRiskDescending } from '@renderer/features/userManagement/roleRisk';
import {
  USER_MANAGEMENT_ACTION_REGISTRY,
  userActionHandlers,
  userManagementRows
} from '@renderer/features/userManagement/userManagement.actions';
import type {
  UserManagementController,
  UserManagementViewMode
} from '@renderer/features/userManagement/userManagement.types';
import { AlertBox } from '@renderer/primitives/feedback/alertBox';
import { Loader } from '@renderer/primitives/feedback/loader';
import { Button } from '@renderer/primitives/form/button';
import { Input } from '@renderer/primitives/form/input';
import { SegmentedGroup, type SegmentedOption } from '@renderer/primitives/form/segmentedGroup';
import { toMenuSections } from '@renderer/workspace/menus/actionMenuSections';
import { createActionMenu } from '@renderer/workspace/providers/actionMenu';
import type { MongoRole, MongoUser } from '@shared/types';
import { memo, useMemo, useRef } from 'react';
import {
  MdAdd,
  MdCloudQueue,
  MdMoreVert,
  MdPeople,
  MdRefresh,
  MdSearch,
  MdShield
} from 'react-icons/md';
import { CAPABILITY_WORD, CapabilityChip } from './components/capabilityChip';
import { HiddenRolesBadge, RoleBadge } from './components/roleBadge';
import { RoleDetail } from './components/roleDetail';
import { type RoleRowActions, RolesTable } from './components/rolesTable';
import { EmptyState, th } from './components/tableChrome';

interface UserRowActions {
  onEdit: (user: MongoUser) => void;
  onChangePassword: (user: MongoUser) => void;
  onDelete: (user: MongoUser) => void;
}

/**
 * Users and Roles, on the shared `SegmentedGroup` (which carries the contrast numbers). No icons: a
 * `MdPeople` beside "Users" adds nothing (`guides/ui-guide.md` principle 1), as on the cluster
 * monitor's switch. The group is `shrink-0` in a `flex-wrap` row, so at a narrow width it wraps
 * rather than squeezing its labels. Slow Queries keeps icons: three segments in a 280px panel where
 * the words drop.
 */
const VIEW_OPTIONS: SegmentedOption<UserManagementViewMode>[] = [
  { key: 'users', label: 'Users' },
  { key: 'roles', label: 'Roles' }
];

const UserRow = memo(function UserRow({
  user,
  showActions,
  onMenu
}: {
  user: MongoUser;
  showActions: boolean;
  onMenu: (e: React.MouseEvent, user: MongoUser) => void;
}) {
  /* Loudest first, THEN truncate — `slice` over the server's order hid a `root` grant in fifth
     place behind a neutral `+2`. See `byRiskDescending`. */
  const ranked = useMemo(() => byRiskDescending(user.roles), [user.roles]);
  const shownRoles = ranked.slice(0, 4);
  const hiddenRoles = ranked.slice(4);
  return (
    <tr
      className="border-t"
      style={{ borderColor: 'var(--color-border)' }}
      onContextMenu={showActions ? (e) => onMenu(e, user) : undefined}
    >
      <td className="px-3 py-1.5 align-top">
        {/*
          No `_id` line: it is `<db>.<user>`, already on the line above, and the widest token in
          the column. The database is a dim `@db` suffix, as a role chip draws it. `truncate` with
          a `title`, because a user name is unbounded (`decisions/no-width-may-break-the-content.md`).
        */}
        <div
          className="font-mono text-xs truncate min-w-0"
          style={{ color: 'var(--color-foreground)' }}
          title={`${user.user}@${user.db}. Authentication database: ${user.db}`}
        >
          {user.user}
          <span className="text-foreground-secondary">@{user.db}</span>
        </div>
      </td>
      <td className="px-3 py-1.5 align-top">
        <div className="flex flex-wrap gap-1">
          {shownRoles.map((r) => (
            <RoleBadge key={`${r.role}.${r.db}`} role={r} showDb={r.db !== user.db} />
          ))}
          {hiddenRoles.length > 0 && <HiddenRolesBadge hidden={hiddenRoles} />}
          {user.roles.length === 0 && (
            <span className="text-10 italic" style={{ color: 'var(--color-foreground-tertiary)' }}>
              no roles
            </span>
          )}
        </div>
      </td>
      <td className="px-3 py-1.5 align-top">
        <span className="text-10 font-mono" style={{ color: 'var(--color-foreground-secondary)' }}>
          {user.db === '$external' ? 'external' : user.mechanisms.join(', ') || '—'}
        </span>
      </td>
      {showActions && (
        <td className="px-2 py-1.5 align-top text-right">
          <button
            type="button"
            onClick={(e) => onMenu(e, user)}
            /* A hover needs a change to transition to: `guides/ui-guide.md` lists a dead hover
               among the marks of a generated control. */
            className="p-1 rounded transition-colors hover:bg-hover hover:text-foreground"
            style={{ color: 'var(--color-foreground-tertiary)' }}
            aria-label={`Actions for ${user._id}`}
          >
            <MdMoreVert size={16} />
          </button>
        </td>
      )}
    </tr>
  );
});

const UsersTable = memo(function UsersTable({
  users,
  cap,
  actions
}: {
  users: MongoUser[];
  cap: CapabilityFlags;
  actions: UserRowActions;
}) {
  const menu = useContextMenu<MongoUser>();
  const showActions = cap.canManageRoles || cap.canEditUser || cap.canDeleteUser;

  // A row a refresh removed while its menu is open runs nothing.
  const usersRef = useRef(users);
  usersRef.current = users;
  const toast = useOptionalToast();
  const actionMenu = useMemo(
    () =>
      createActionMenu({
        registry: USER_MANAGEMENT_ACTION_REGISTRY,
        handlers: userActionHandlers(actions),
        kindOf: (target) => target.kind,
        isLive: (target) =>
          target.kind === 'user' && usersRef.current.some((u) => u._id === target.user._id),
        ...(toast ? { toast } : {})
      }),
    [actions, toast]
  );
  const menuItems = useMemo<MenuItem[]>(() => {
    const u = menu.data;
    if (!u) return [];
    // A row the connected user has no privilege for is left out.
    const ids: [string, string][] = [];
    if (cap.canManageRoles) ids.push(['edit', 'mongodb.user.editRoles']);
    if (canEditRow(cap, u)) ids.push(['password', 'mongodb.user.changePassword']);
    if (cap.canDeleteUser) ids.push(['delete', 'mongodb.user.delete']);
    const rows = userManagementRows(actionMenu, { kind: 'user', user: u }, ids);
    return toMenuSections([{ id: 'user', items: rows }])[0]!.items;
  }, [menu.data, cap, actionMenu]);

  if (users.length === 0) {
    return <EmptyState label="No users found." />;
  }

  return (
    <>
      <table className="w-full text-xs" style={{ tableLayout: 'fixed' }}>
        {/*
          The ACTIONS column is sized to its content for the same reason the roles table's grants
          column is: it holds a fixed 24px icon button inside `px-2`, which is 40px whatever the
          table is. A percentage would scroll a narrow table sideways.
        */}
        <colgroup>
          {/* `auto` first, so it absorbs the remainder and nothing is over-subscribed. A fixed
              column beside percentages that sum to 95% overflows once the table is narrow
              enough for the fixed one to be worth more than its share. */}
          <col />
          <col style={{ width: showActions ? '38%' : '40%' }} />
          <col style={{ width: '15%' }} />
          {showActions && <col style={{ width: '2.5rem' }} />}
        </colgroup>
        <thead
          className="sticky top-0 z-10"
          style={{ backgroundColor: 'var(--color-background-secondary)' }}
        >
          <tr style={{ color: 'var(--color-foreground-tertiary)' }}>
            <th className={th}>User</th>
            <th className={th}>Roles</th>
            <th className={th}>Auth</th>
            {showActions && <th className={th} />}
          </tr>
        </thead>
        <tbody>
          {users.map((u) => (
            <UserRow key={u._id} user={u} showActions={showActions} onMenu={menu.open} />
          ))}
        </tbody>
      </table>
      <Menu
        open={menu.isOpen}
        position={menu.position}
        onClose={menu.close}
        items={menuItems}
        portal
      />
    </>
  );
});

/**
 * What the tab is, below the width where its table fits: plain text, not a squeezed table
 * (`decisions/no-width-may-break-the-content.md`), as the sidebar, the query tab and the cluster
 * monitor do. It leads with the count, which decides whether a reader widens the panel, and keeps
 * the degraded-mode word.
 */
function NarrowSummary({
  activeView,
  users,
  roles,
  cap
}: {
  activeView: UserManagementViewMode;
  users: MongoUser[];
  roles: MongoRole[];
  cap: CapabilityFlags;
}) {
  const custom = roles.filter((r) => !r.isBuiltin).length;
  const Icon = activeView === 'users' ? MdPeople : MdShield;
  const count = activeView === 'users' ? users.length : roles.length;
  const noun = activeView === 'users' ? 'user' : 'role';
  return (
    <div
      /* `h-full`, not the `h-40` an empty state uses: this is what the whole region shows, so it
         centres in the whole region. The query tab's summary does the same. */
      className="flex h-full flex-col items-center justify-center gap-1.5 px-2 text-center"
      data-testid="user-management-too-narrow"
    >
      <Icon size={16} style={{ color: 'var(--color-foreground-tertiary)' }} aria-hidden="true" />
      <span className="text-10" style={{ color: 'var(--color-foreground-secondary)' }}>
        {count} {count === 1 ? noun : `${noun}s`}
      </span>
      {activeView === 'roles' && custom > 0 && (
        <span className="text-10" style={{ color: 'var(--color-foreground-tertiary)' }}>
          {custom} custom
        </span>
      )}
      {cap.banner && (
        <span
          className="text-10"
          style={{ color: 'var(--color-foreground-tertiary)' }}
          title={cap.banner.message}
        >
          {CAPABILITY_WORD[cap.mode] ?? cap.mode}
        </span>
      )}
    </div>
  );
}

export const UserManagementView = memo(function UserManagementView({
  controller
}: {
  controller: UserManagementController;
}) {
  const {
    activeView,
    setActiveView,
    cap,
    openConnectAtlas,
    users,
    userSearch,
    setUserSearch,
    roles,
    roleSearch,
    setRoleSearch,
    isLoading,
    isError,
    errorMessage,
    refetch,
    openCreateUser,
    openEditUser,
    openChangePassword,
    confirmDeleteUser,
    openCreateRole,
    openEditRole,
    confirmDeleteRole,
    selectedRole,
    selectRole,
    closeRoleDetail,
    rolePrivileges,
    roleActionCount,
    roleInheritedCount,
    roleMembers,
    roleDetailIsLoading,
    roleMembersIsLoading,
    roleDetailError,
    containerRef,
    isTooNarrowForTable,
    toolbarTier: tier
  } = controller;

  const search = activeView === 'users' ? userSearch : roleSearch;
  const setSearch = activeView === 'users' ? setUserSearch : setRoleSearch;
  /** Every button's label answers to this. The capability chip's word goes one tier later. */
  const labels = tier === 'full';

  const userActions = useMemo<UserRowActions>(
    () => ({
      onEdit: openEditUser,
      onChangePassword: openChangePassword,
      onDelete: confirmDeleteUser
    }),
    [openEditUser, openChangePassword, confirmDeleteUser]
  );

  const roleActions = useMemo<RoleRowActions>(
    () => ({ onEdit: openEditRole, onDelete: confirmDeleteRole }),
    [openEditRole, confirmDeleteRole]
  );

  return (
    <div
      className="flex flex-col h-full"
      style={{ backgroundColor: 'var(--color-background)' }}
      data-testid="user-management"
    >
      {/*
        `TabToolbar` owns the box: 33px, `px-2 py-1`, `background-secondary`, and the `ml-auto`
        that puts Refresh on the right.

        Every control in it is `xs`, the 24px rung the query toolbar runs at
        (`guides/tab-conventions.md`).
      */}
      <TabToolbar
        nowrap
        right={
          <ToolbarButton
            onClick={refetch}
            title="Refresh"
            aria-label={activeView === 'users' ? 'Refresh users' : 'Refresh roles'}
          >
            <MdRefresh size={14} />
          </ToolbarButton>
        }
      >
        <SegmentedGroup
          options={VIEW_OPTIONS}
          value={activeView}
          onChange={setActiveView}
          ariaLabel="User management view"
        />
        {/*
          A REGION'S TOOLBAR HAS TO COLLAPSE WITH ITS BODY.
          `decisions/no-width-may-break-the-content.md`: a body of four lines must not carry five
          ragged rows of controls. Below the floor this row keeps the view
          switch and the two things with no other route — the create button and Refresh — and
          drops the filter field, which filters a list that is no longer on screen. The capability
          word is not lost: it moves into the summary, where there is room to read it.
        */}
        {!isTooNarrowForTable && <CapabilityChip cap={cap} compact={tier === 'noChipLabel'} />}
        {cap.mode === 'atlas-readonly' && (
          <Button
            size="xs"
            variant="secondary"
            onClick={openConnectAtlas}
            title="Connect Atlas API keys"
            aria-label="Connect Atlas API keys"
          >
            <MdCloudQueue size={13} className={labels ? 'inline mr-1' : 'inline'} />
            {labels && 'Connect Atlas API keys'}
          </Button>
        )}
        {cap.mode === 'atlas-managed' && (
          <button
            type="button"
            onClick={openConnectAtlas}
            title="Manage Atlas API keys"
            aria-label="Manage Atlas API keys"
            className="inline-flex items-center gap-1 h-6 px-2 rounded-md border text-10 font-medium whitespace-nowrap shrink-0"
            style={{
              color: 'var(--color-foreground-secondary)',
              borderColor: 'var(--color-border-control)',
              backgroundColor: 'var(--color-background-secondary)'
            }}
          >
            <MdCloudQueue size={13} />
            {labels && `atlas${cap.atlasClusterName ? ` · ${cap.atlasClusterName}` : ''}`}
          </button>
        )}
        {/* The one ELASTIC item, and `min-w-0` is what lets it be one: a flex item keeps
            `min-width: auto`, so without it the field refuses to shrink and the row it cannot
            wrap out of overflows instead. `userManagement.widths.ts` prices it at the width its
            placeholder still fits in. */}
        {!isTooNarrowForTable && (
          <div className="relative flex-1 min-w-0 max-w-xs">
            <MdSearch
              size={13}
              className="absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none"
              style={{ color: 'var(--color-foreground-tertiary)' }}
            />
            <Input
              aria-label={activeView === 'users' ? 'Filter users' : 'Filter roles'}
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={activeView === 'users' ? 'Filter users…' : 'Filter roles…'}
              inputSize="xs"
              className="pl-6"
            />
          </div>
        )}
        {/* A LABEL goes at a width; the control never does. `guides/ui-guide.md` principle 9:
            hiding a control leaves no way to reach it. */}
        {activeView === 'users' && cap.canCreateUser && (
          <Button
            size="xs"
            variant="secondary"
            onClick={openCreateUser}
            title="New User"
            aria-label="New User"
          >
            <MdAdd size={13} className={labels ? 'inline mr-1' : 'inline'} />
            {labels && 'New User'}
          </Button>
        )}
        {activeView === 'roles' && cap.canManageRoles && (
          <Button
            size="xs"
            variant="secondary"
            onClick={openCreateRole}
            title="New Role"
            aria-label="New Role"
          >
            <MdAdd size={13} className={labels ? 'inline mr-1' : 'inline'} />
            {labels && 'New Role'}
          </Button>
        )}
      </TabToolbar>

      {/*
        The measuring ref lives on the SCROLLER, which is present in both branches — including the
        summary. Attach it only to the table and the panel stops being measured the moment the
        summary renders, the width never updates again, and the panel can never widen its way back
        out. `decisions/no-width-may-break-the-content.md` calls that a trapdoor rather than a
        state, and `queryTab.view.client.test.tsx` asserts against it for the same reason.
      */}
      <div ref={containerRef} className="flex-1 overflow-auto">
        {isLoading ? (
          <div className="flex items-center justify-center h-40">
            <Loader size="small" />
          </div>
        ) : isError ? (
          <div className="p-4">
            <AlertBox variant="error" title="Couldn't load user data">
              {errorMessage ?? 'An unknown error occurred.'}
            </AlertBox>
            <div className="mt-3">
              <Button size="sm" variant="secondary" onClick={refetch}>
                Retry
              </Button>
            </div>
          </div>
        ) : isTooNarrowForTable ? (
          <NarrowSummary activeView={activeView} users={users} roles={roles} cap={cap} />
        ) : activeView === 'users' ? (
          <UsersTable users={users} cap={cap} actions={userActions} />
        ) : (
          <RolesTable
            roles={roles}
            canList={cap.canList}
            canManage={cap.canManageRoles}
            selectedKey={selectedRole ? `${selectedRole.db}.${selectedRole.role}` : null}
            onSelect={selectRole}
            onClose={closeRoleDetail}
            actions={roleActions}
            detail={
              selectedRole && (
                <RoleDetail
                  role={selectedRole}
                  privileges={rolePrivileges}
                  actionCount={roleActionCount}
                  inheritedCount={roleInheritedCount}
                  members={roleMembers}
                  isLoading={roleDetailIsLoading}
                  membersIsLoading={roleMembersIsLoading}
                  error={roleDetailError}
                />
              )
            }
          />
        )}
      </div>
    </div>
  );
});
