import type { MongoRole, ResourceSpec, RoleRef } from '@shared/types';

export type RoleModalMode = 'create' | 'edit';

export interface RoleModalProps {
  connectionId: string;
  connectionName?: string;
  mode: RoleModalMode;
  /** Existing role (edit mode). */
  role?: { role: string; db: string };
  /**
   * Id this modal was opened with, so the controller can close itself. It arrives as a prop because
   * a controller outside React cannot read `useModalSettings()`.
   */
  modalId: string;
}

/** One editable privilege row: a resource plus the actions granted on it. */
export interface PrivRow {
  id: string;
  resource: ResourceSpec;
  actions: string[];
}

/** Contract between controller and view. */
export interface RoleModalController {
  mode: RoleModalMode;
  connectionName?: string;
  /**
   * True when the connection's user management goes through the Atlas Admin API.
   *
   * The view narrows two things on it: the action grid drops to the Atlas subset, and the resource
   * picker loses `anyResource`. Atlas can grant neither, and without the narrowing an invalid pick
   * travels all the way to the API and comes back as a mapped 400.
   */
  isAtlasManaged: boolean;
  modalId: string;
  closeModal: (id: string) => void;

  roleName: string;
  setRoleName: (value: string) => void;
  db: string;
  setDb: (value: string) => void;

  privRows: PrivRow[];
  addRow: () => void;
  removeRow: (id: string) => void;
  setRowResource: (id: string, resource: ResourceSpec) => void;
  toggleRowAction: (id: string, action: string) => void;
  toggleRowGroup: (id: string, groupActions: string[], next: boolean) => void;

  inheritedRoles: RoleRef[];
  setInheritedRoles: (roles: RoleRef[]) => void;
  availableRoles: MongoRole[];

  canSubmit: boolean;
  /** The `mongosh` command Create would run, or `null` when there is nothing to show. */
  shellCommand: string | null;
  copyShellCommand: () => void;
  isPending: boolean;
  submit: () => void;
}
