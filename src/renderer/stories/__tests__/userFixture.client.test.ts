import { classifyMongoRole } from '@renderer/features/userManagement/roleRisk';
import { describe, expect, it } from 'vitest';
import {
  NO_ROLE_MEMBERS,
  ROLE_MEMBERS_BY_KEY,
  ROLES,
  ROLES_LIST
} from '../../../../.storybook/fixtures';

/**
 * The user-management fixture, tested because a screenshot cannot test it.
 *
 * ## The list read and the single read answer different shapes, and the difference is the point
 *
 * `usersService.listRoles` sends `{ rolesInfo: 1, showBuiltinRoles }` with NO `showPrivileges`,
 * and MongoDB then omits `privileges` and `inheritedPrivileges` from every role it returns
 * (checked on a running server, for a custom role and a built-in one alike). `mapRole` turns the
 * absent keys into `undefined`. `getRole` sends `showPrivileges: true` and gets both.
 *
 * That matters because the roles table GRADES each role from what it was handed, and a custom
 * role with nothing loaded is `unknown` on purpose: inferring `read` from an empty list would tell
 * a user that a role whose grants they cannot see is harmless. So the fixture answers the LIST
 * read without privileges, as a self-hosted server does, and the scenes show that state.
 *
 * A screenshot cannot catch this, because the wrong answer is a plausible-looking chip.
 */
describe('the roles list read carries no privileges', () => {
  it('strips both privilege keys from every role', () => {
    expect(ROLES_LIST.length).toBe(ROLES.length);
    expect(ROLES_LIST.length).toBeGreaterThan(0);
    for (const role of ROLES_LIST) {
      expect(role.privileges, `${role.db}.${role.role}`).toBeUndefined();
      expect(role.inheritedPrivileges, `${role.db}.${role.role}`).toBeUndefined();
    }
  });

  it('keeps them on the single-role read, which is where they come from', () => {
    // The guard on the guard: if `ROLES` also lost its privileges the case above would pass while
    // measuring nothing, and the detail would have nothing to draw.
    const withPrivileges = ROLES.filter((r) => (r.inheritedPrivileges?.length ?? 0) > 0);
    expect(withPrivileges.length).toBeGreaterThanOrEqual(3);
  });

  it('leaves every custom role ungraded in the list, which is what a real server produces', () => {
    const custom = ROLES_LIST.filter((r) => !r.isBuiltin);
    expect(custom.length).toBeGreaterThan(0);
    for (const role of custom) {
      const { risk } = classifyMongoRole({ role: role.role, db: role.db }, role.privileges);
      expect(risk, `${role.db}.${role.role}`).toBe('unknown');
    }
  });

  it('still grades a built-in from its name alone, with no privileges loaded', () => {
    // The other half: a built-in needs no privileges to be graded, so the list is not uniformly
    // unknown and the two cases above are distinguishable.
    const builtin = ROLES_LIST.filter((r) => r.isBuiltin);
    expect(builtin.length).toBeGreaterThan(0);
    for (const role of builtin) {
      const { risk } = classifyMongoRole({ role: role.role, db: role.db }, role.privileges);
      expect(risk, `${role.db}.${role.role}`).not.toBe('unknown');
    }
  });
});

/**
 * One static `getRoleMembers` answer for every role put `shop.shopOperator` in its own `Held by`
 * list, which no server can return: a role cannot inherit itself.
 */
describe('a role is never listed as holding itself', () => {
  it.each(Object.entries(ROLE_MEMBERS_BY_KEY))('%s', (key, members) => {
    for (const r of members.roles) {
      expect(`${r.db}.${r.role}`, `${key} holds itself`).not.toBe(key);
    }
  });

  it('answers for a role the table does not list', () => {
    expect(NO_ROLE_MEMBERS.users).toEqual([]);
    expect(NO_ROLE_MEMBERS.roles).toEqual([]);
  });
});
