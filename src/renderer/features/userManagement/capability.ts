/**
 * The server capability descriptor projected into view-friendly flags. A plain function rather
 * than a hook, so a controller can read it inside a `computed`.
 */
import type { UserMgmtCapability, UserMgmtMode } from '@shared/types';

/** Derived, view-friendly flags from the server capability descriptor. */
export interface CapabilityFlags {
  mode: UserMgmtMode;
  loading: boolean;
  readOnly: boolean;
  /** Can enumerate all users/roles (vs. self-only). */
  canList: boolean;
  canCreateUser: boolean;
  /**
   * Whether the Edit affordance exists AT ALL in this mode. **Mode-wide, not per row** — in
   * `self-only` it means "you may edit yourself", which is not the same claim as "you may edit
   * the row in front of you". Ask `canEditRow` for a specific user.
   */
  canEditUser: boolean;
  canDeleteUser: boolean;
  canManageRoles: boolean;
  authEnabled: boolean;
  connectedUser: { user: string; db: string } | null;
  banner: { variant: 'info' | 'warning'; message: string } | null;
  /** Resolved Atlas cluster name (present in `atlas-managed`). */
  atlasClusterName?: string;
}

/**
 * What the view shows before the probe answers — and also whenever the subscription is detached
 * (no connection id yet, or the tab is suspended), since a detached olas subscription reports
 * `data: undefined`.
 *
 * A module constant rather than a fresh object per call: the controller reads this inside a
 * `computed`, and a new identity on every recompute would churn every downstream memo.
 */
const LOADING_FLAGS: CapabilityFlags = {
  mode: 'self-only',
  loading: true,
  readOnly: true,
  canList: false,
  canCreateUser: false,
  canEditUser: false,
  canDeleteUser: false,
  canManageRoles: false,
  authEnabled: true,
  connectedUser: null,
  banner: null
};

/**
 * Whether this user's row may be edited. `canEditUser` is mode-wide: in `self-only` it means "you
 * may edit yourself", so applying it to every row would offer Change Password on rows the server
 * refuses once a mode lists more users than it lets you edit. `$external` users are never editable:
 * their credentials live in LDAP or Kerberos.
 */
export function canEditRow(flags: CapabilityFlags, user: { user: string; db: string }): boolean {
  if (!flags.canEditUser) return false;
  if (user.db === '$external') return false;
  if (flags.mode !== 'self-only') return true;
  // The one mode whose edit right is about a specific identity rather than the whole list.
  const self = flags.connectedUser;
  return self !== null && self.user === user.user && self.db === user.db;
}

export function capabilityFlags(cap: UserMgmtCapability | undefined): CapabilityFlags {
  if (!cap) return LOADING_FLAGS;
  const full = cap.mode === 'full';
  const authDisabled = cap.mode === 'auth-disabled';
  const atlasManaged = cap.mode === 'atlas-managed';
  const canList = full || authDisabled || atlasManaged;
  return {
    mode: cap.mode,
    loading: false,
    readOnly: !canList,
    canList,
    canCreateUser: canList,
    canEditUser: canList || cap.mode === 'self-only',
    canDeleteUser: full || atlasManaged,
    canManageRoles: cap.canManageRoles && canList,
    authEnabled: cap.authEnabled,
    connectedUser: cap.connectedUser,
    atlasClusterName: cap.atlasClusterName,
    banner: cap.message
      ? { variant: cap.mode === 'auth-disabled' ? 'warning' : 'info', message: cap.message }
      : null
  };
}
