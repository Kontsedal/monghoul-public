/**
 * The User Management tab's row actions: the IDs of the user and role row menus. The view builds
 * each row from its descriptor and dispatches it through the registry with the row it opened on.
 *
 * Which rows a menu shows stays the view's: it leaves out a row the connected user has no
 * privilege for.
 */
import type {
  ActionHandlers,
  ActionMenu,
  ActionMenuRow
} from '@renderer/workspace/providers/actionMenu';
import {
  type ActionDescriptor,
  createActionRegistry
} from '@renderer/workspace/providers/providerActions';
import type { MongoRole, MongoUser } from '@shared/types';

/** The row a menu opened on. */
export type UserManagementTarget =
  { kind: 'user'; user: MongoUser } | { kind: 'role'; role: MongoRole };

type Descriptor = ActionDescriptor<UserManagementTarget['kind'], UserManagementTarget>;

const USER_MANAGEMENT_ACTIONS: readonly Descriptor[] = [
  { id: 'mongodb.user.editRoles', label: 'Edit Roles', icon: 'edit', targets: ['user'] },
  {
    id: 'mongodb.user.changePassword',
    label: 'Change Password',
    icon: 'password',
    targets: ['user']
  },
  {
    id: 'mongodb.user.delete',
    label: 'Delete User',
    icon: 'delete',
    targets: ['user'],
    danger: true
  },
  { id: 'mongodb.role.edit', label: 'Edit Role', icon: 'edit', targets: ['role'] },
  {
    id: 'mongodb.role.delete',
    label: 'Delete Role',
    icon: 'delete',
    targets: ['role'],
    danger: true
  }
];

/** The User Management tab's row actions. */
export const USER_MANAGEMENT_ACTION_REGISTRY = createActionRegistry(USER_MANAGEMENT_ACTIONS);

export type UserManagementActionMenu = ActionMenu<
  UserManagementTarget['kind'],
  UserManagementTarget
>;

/** The rows of `ids` (a row ID and its action ID each) on `target`, each with its icon. */
export function userManagementRows(
  menu: UserManagementActionMenu,
  target: UserManagementTarget,
  ids: readonly [rowId: string, actionId: string][]
): ActionMenuRow[] {
  return ids.map(([rowId, actionId]) => menu.row(actionId, target, { rowId, icon: true }));
}

/** The user row menu's handlers: the view's own functions. */
export function userActionHandlers(actions: {
  onEdit(user: MongoUser): void;
  onChangePassword(user: MongoUser): void;
  onDelete(user: MongoUser): void;
}): ActionHandlers<UserManagementTarget> {
  return {
    'mongodb.user.editRoles': (t) => (t.kind === 'user' ? actions.onEdit(t.user) : undefined),
    'mongodb.user.changePassword': (t) =>
      t.kind === 'user' ? actions.onChangePassword(t.user) : undefined,
    'mongodb.user.delete': (t) => (t.kind === 'user' ? actions.onDelete(t.user) : undefined)
  };
}

/** The role row menu's handlers: the view's own functions. */
export function roleActionHandlers(actions: {
  onEdit(role: MongoRole): void;
  onDelete(role: MongoRole): void;
}): ActionHandlers<UserManagementTarget> {
  return {
    'mongodb.role.edit': (t) => (t.kind === 'role' ? actions.onEdit(t.role) : undefined),
    'mongodb.role.delete': (t) => (t.kind === 'role' ? actions.onDelete(t.role) : undefined)
  };
}
