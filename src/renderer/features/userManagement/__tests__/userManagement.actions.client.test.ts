import {
  roleActionHandlers,
  USER_MANAGEMENT_ACTION_REGISTRY,
  type UserManagementTarget,
  userActionHandlers,
  userManagementRows
} from '@renderer/features/userManagement/userManagement.actions';
import { createActionMenu } from '@renderer/workspace/providers/actionMenu';
import type { MongoRole, MongoUser } from '@shared/types';
import { describe, expect, it, vi } from 'vitest';

/** The User Management row menus' registered actions. */
describe('the User Management row actions', () => {
  const user = { _id: 'admin.ana', user: 'ana', db: 'admin', roles: [] } as unknown as MongoUser;
  const role = { _id: 'admin.reader', role: 'reader', db: 'admin' } as unknown as MongoRole;
  const userActions = { onEdit: vi.fn(), onChangePassword: vi.fn(), onDelete: vi.fn() };
  const roleActions = { onEdit: vi.fn(), onDelete: vi.fn() };
  const menu = createActionMenu({
    registry: USER_MANAGEMENT_ACTION_REGISTRY,
    handlers: { ...userActionHandlers(userActions), ...roleActionHandlers(roleActions) },
    kindOf: (target: UserManagementTarget) => target.kind
  });
  const onUser: UserManagementTarget = { kind: 'user', user };
  const onRole: UserManagementTarget = { kind: 'role', role };

  it('registers a handler for every ID, between the two menus', () => {
    expect(
      Object.keys({ ...userActionHandlers(userActions), ...roleActionHandlers(roleActions) }).sort()
    ).toEqual([...USER_MANAGEMENT_ACTION_REGISTRY.ids].sort());
  });

  it.each([
    ['mongodb.user.editRoles', onUser, userActions.onEdit, user],
    ['mongodb.user.changePassword', onUser, userActions.onChangePassword, user],
    ['mongodb.user.delete', onUser, userActions.onDelete, user],
    ['mongodb.role.edit', onRole, roleActions.onEdit, role],
    ['mongodb.role.delete', onRole, roleActions.onDelete, role]
  ] as const)('dispatches %s to its handler with the row it opened on', (id, target, fn, row) => {
    fn.mockClear();
    expect(menu.dispatch(id, target)).toBe(true);
    expect(fn).toHaveBeenCalledWith(row);
  });

  it('refuses a user action on a role row and a role action on a user row', () => {
    expect(menu.dispatch('mongodb.user.delete', onRole)).toBe(false);
    expect(menu.dispatch('mongodb.role.delete', onUser)).toBe(false);
  });

  it('builds rows with their icons, danger and action IDs', () => {
    const rows = userManagementRows(menu, onUser, [
      ['edit', 'mongodb.user.editRoles'],
      ['delete', 'mongodb.user.delete']
    ]);
    expect(rows.map((row) => [row.id, row.label, row.actionId, row.icon, !!row.danger])).toEqual([
      ['edit', 'Edit Roles', 'mongodb.user.editRoles', 'edit', false],
      ['delete', 'Delete User', 'mongodb.user.delete', 'delete', true]
    ]);
  });
});
