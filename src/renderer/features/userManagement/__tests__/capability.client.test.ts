/**
 * The projection is pure, so the cases need no `renderHook` and read the return
 * value directly. Same six cases, same assertions.
 */

import { canEditRow, capabilityFlags } from '@renderer/features/userManagement/capability';
import type { UserMgmtCapability } from '@shared/types';
import { describe, expect, it } from 'vitest';

function make(partial: Partial<UserMgmtCapability>): UserMgmtCapability {
  return {
    mode: 'full',
    isAtlas: false,
    authEnabled: true,
    canManageUsers: true,
    canManageRoles: true,
    canViewOtherUsers: true,
    serverType: 'self-hosted',
    connectedUser: null,
    ...partial
  };
}

describe('capabilityFlags', () => {
  it('reports loading when the capability is undefined', () => {
    const c = capabilityFlags(undefined);
    expect(c.loading).toBe(true);
    expect(c.canList).toBe(false);
    expect(c.readOnly).toBe(true);
  });

  it('returns the same LOADING_FLAGS identity for undefined, twice', () => {
    // The controller reads this inside a `computed`; a fresh object each call would
    // churn every downstream memo.
    expect(capabilityFlags(undefined)).toBe(capabilityFlags(undefined));
  });

  it('full mode enables listing, create, delete, and role management', () => {
    const c = capabilityFlags(make({ mode: 'full' }));
    expect(c.readOnly).toBe(false);
    expect(c.canList).toBe(true);
    expect(c.canCreateUser).toBe(true);
    expect(c.canDeleteUser).toBe(true);
    expect(c.canManageRoles).toBe(true);
    expect(c.banner).toBeNull();
  });

  it('self-only mode is read-only except editing your own account', () => {
    const c = capabilityFlags(
      make({
        mode: 'self-only',
        canManageUsers: false,
        canManageRoles: false,
        canViewOtherUsers: false,
        message: 'only your own account'
      })
    );
    expect(c.canList).toBe(false);
    expect(c.canCreateUser).toBe(false);
    expect(c.canDeleteUser).toBe(false);
    expect(c.canManageRoles).toBe(false);
    expect(c.canEditUser).toBe(true);
    expect(c.readOnly).toBe(true);
    expect(c.banner?.variant).toBe('info');
  });

  it('atlas-readonly disables every mutating affordance with an info banner', () => {
    const c = capabilityFlags(
      make({
        mode: 'atlas-readonly',
        isAtlas: true,
        canManageUsers: false,
        canManageRoles: false,
        canViewOtherUsers: false,
        serverType: 'atlas',
        message: 'managed in Atlas'
      })
    );
    expect(c.readOnly).toBe(true);
    expect(c.canCreateUser).toBe(false);
    expect(c.canManageRoles).toBe(false);
    expect(c.banner?.variant).toBe('info');
  });

  it('atlas-managed enables full CRUD via the API and exposes the cluster name', () => {
    const c = capabilityFlags(
      make({
        mode: 'atlas-managed',
        isAtlas: true,
        serverType: 'atlas',
        atlasProjectId: 'p1',
        atlasClusterName: 'Cluster0'
      })
    );
    expect(c.readOnly).toBe(false);
    expect(c.canList).toBe(true);
    expect(c.canCreateUser).toBe(true);
    expect(c.canDeleteUser).toBe(true);
    expect(c.canManageRoles).toBe(true);
    expect(c.atlasClusterName).toBe('Cluster0');
    expect(c.banner).toBeNull();
  });

  it('auth-disabled allows management but warns that RBAC is off', () => {
    const c = capabilityFlags(
      make({ mode: 'auth-disabled', authEnabled: false, message: 'rbac off' })
    );
    expect(c.canList).toBe(true);
    expect(c.canCreateUser).toBe(true);
    expect(c.canManageRoles).toBe(true);
    expect(c.banner?.variant).toBe('warning');
  });
});

/**
 * The per-row half of the edit right, split out of `canEditUser` because the view was asking the
 * mode-wide flag a per-row question. In `self-only` the list holds nothing but the self row today,
 * so the two agreed and the mistake was invisible; these cases are what keep it visible.
 */
describe('canEditRow', () => {
  const SELF = { user: 'scoped', db: 'admin' };

  it('is false in every mode that grants no edit at all', () => {
    const atlasReadonly = capabilityFlags(make({ mode: 'atlas-readonly' }));

    expect(atlasReadonly.canEditUser).toBe(false);
    expect(canEditRow(atlasReadonly, SELF)).toBe(false);
    expect(canEditRow(capabilityFlags(undefined), SELF)).toBe(false);
  });

  it('never edits an $external row, whatever the mode says', () => {
    // Those credentials live in LDAP or Kerberos, so there is no password here to change.
    const full = capabilityFlags(make({ mode: 'full' }));

    expect(full.canEditUser).toBe(true);
    expect(canEditRow(full, { user: 'ldapuser', db: '$external' })).toBe(false);
    expect(canEditRow(full, SELF)).toBe(true);
  });

  it('in self-only, edits ONLY the connected identity', () => {
    // The claim the mode-wide flag cannot make. `canEditUser` is true for the whole list here.
    const selfOnly = capabilityFlags(make({ mode: 'self-only', connectedUser: SELF }));

    expect(selfOnly.canEditUser).toBe(true);
    expect(canEditRow(selfOnly, SELF)).toBe(true);
    expect(canEditRow(selfOnly, { user: 'someone-else', db: 'admin' })).toBe(false);
    // Same name, different auth database, is a different user.
    expect(canEditRow(selfOnly, { user: 'scoped', db: 'other' })).toBe(false);
  });

  it('in self-only with no connected identity, edits nothing', () => {
    // `connectedUser` is null whenever the server could not read it back off `connectionStatus`.
    // Answering "yes" there would offer Change Password on a row we cannot show is ours.
    const unknown = capabilityFlags(make({ mode: 'self-only', connectedUser: null }));

    expect(unknown.canEditUser).toBe(true);
    expect(canEditRow(unknown, SELF)).toBe(false);
  });

  it('in a listing mode, edits any row that is not $external', () => {
    for (const mode of ['full', 'auth-disabled', 'atlas-managed'] as const) {
      const flags = capabilityFlags(make({ mode, connectedUser: SELF }));

      expect(canEditRow(flags, { user: 'anyone', db: 'admin' })).toBe(true);
      expect(canEditRow(flags, { user: 'anyone', db: '$external' })).toBe(false);
    }
  });
});
