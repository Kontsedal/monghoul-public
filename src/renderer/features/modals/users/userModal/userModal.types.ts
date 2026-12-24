import type { AtlasUserScope, MongoRole, MongoUser, RoleRef } from '@shared/types';

export type UserModalMode = 'create' | 'edit' | 'password';

export interface UserModalProps {
  connectionId: string;
  connectionName?: string;
  mode: UserModalMode;
  /** Existing user (edit / password modes). */
  user?: MongoUser;
  /**
   * Id this modal was opened with, so the controller can close itself. It arrives as a prop because
   * an olas controller runs outside React and cannot read `useModalSettings()`.
   */
  modalId: string;
}

export interface UserRoleDiff {
  added: RoleRef[];
  removed: RoleRef[];
}

/**
 * The contract between controller and view. All plain values: the bridge hook unwraps the
 * controller's signals before the view ever sees them.
 */
export interface UserModalController {
  mode: UserModalMode;
  connectionName?: string;
  modalId: string;
  closeModal: (id: string) => void;

  username: string;
  setUsername: (value: string) => void;
  authDb: string;
  setAuthDb: (value: string) => void;
  password: string;
  setPassword: (value: string) => void;
  revealPassword: boolean;
  setRevealPassword: (value: boolean) => void;
  generatePassword: () => void;
  hasSpecialChars: boolean;
  /** The `mongosh` command Create would run, or `null` when there is nothing to show. */
  shellCommand: string | null;
  copyShellCommand: () => void;

  roles: RoleRef[];
  setRoles: (roles: RoleRef[]) => void;
  availableRoles: MongoRole[];
  rolesLoading: boolean;
  rolesError: boolean;
  wantsRoles: boolean;
  roleDiff: UserRoleDiff;

  isAtlas: boolean;
  description: string;
  setDescription: (value: string) => void;
  deleteAfterDate: string;
  setDeleteAfterDate: (value: string) => void;

  /**
   * Which clusters and data lakes the user may reach. **Empty means every cluster in the
   * project** — that is Atlas's own default, which is why there is no "all" row to add.
   */
  scopes: AtlasUserScope[];
  addScope: () => void;
  removeScope: (index: number) => void;
  setScope: (index: number, next: AtlasUserScope) => void;
  /** The cluster this connection resolved to, offered as the obvious first scope. */
  atlasClusterName: string | undefined;

  canSubmit: boolean;
  isPending: boolean;
  submit: () => void;
}
