/**
 * A SQL connection form's props, test state and view contract, for every SQL engine.
 */
import type { SSHHostKey } from '@shared/connectionTypes';
import type { PostgresqlTreeOptions } from '@shared/providers/providerUiState';
import type { SqlNetworkProfileView as SqlProfileView } from '@shared/providers/sql/sqlProfile';
import type { SecretBoxState } from '../connectionModal.types';
import type { TreeFilterEditor } from '../treeFilter/treeFilter.editor';
import type {
  SqlDraft,
  SqlFormEngine,
  SqlFormErrors,
  SqlFormTab,
  SqlSecretField
} from './sqlForm.draft';

export interface SqlFormProps {
  mode: 'add' | 'edit';
  modalId: string;
  /** The edited profile's safe view; absent in add mode. */
  profile?: SqlProfileView;
  /** The name and color a Database type switch keeps. */
  carry?: { name: string; color: string };
}

/**
 * A Test's state: idle, testing, succeeded, failed or cancelled. A result belongs to
 * the draft fingerprint it tested; the form shows `idle` once the draft moves away from it.
 */
export type SqlTestState =
  | { status: 'idle' }
  | { status: 'testing'; fingerprint: string }
  | { status: 'cancelled'; fingerprint: string }
  | { status: 'succeeded'; fingerprint: string; serverVersion: string; database: string }
  | { status: 'failed'; fingerprint: string; message: string };

/** Paste URL's temporary input in General: open or not, its text and its parse error. */
export interface PasteUrlState {
  open: boolean;
  value: string;
  error: string | null;
  /** The box just closed by Apply or Cancel: the Paste URL button takes the focus back. */
  returnFocus: boolean;
}

/** After an Apply: the endpoint with no credential, and the notes the parser gave. */
export interface AppliedUrl {
  summary: string;
  notes: string[];
}

/** The form as its view reads it: plain values and actions (`postgresqlForm.bridge.ts`). */
export interface SqlFormModel {
  /**
   * The engine whose form this is: its name and its TLS and limit rules for the views. Absent
   * reads as PostgreSQL's.
   */
  engine?: SqlFormEngine;
  mode: 'add' | 'edit';
  draft: SqlDraft;
  update: (patch: Partial<SqlDraft>) => void;
  errors: SqlFormErrors;
  formError: string | null;
  /** The TLS warning of an edit with a saved password (`connectionModal.tlsWeaker`). */
  tlsWeaker: string | null;
  activeTab: SqlFormTab;
  setActiveTab: (tab: SqlFormTab) => void;
  secrets: Record<SqlSecretField, SecretBoxState>;
  clearSecret: (field: SqlSecretField) => void;
  undoClearSecret: (field: SqlSecretField) => void;
  recordedHostKey: SSHHostKey | null;
  forgetHostKey: () => void;
  browseCaFile: () => void;
  browseSshKey: () => void;
  pasteUrl: PasteUrlState;
  openPasteUrl: () => void;
  setPasteUrl: (value: string) => void;
  cancelPasteUrl: () => void;
  applyPasteUrl: () => void;
  appliedUrl: AppliedUrl | null;
  testState: SqlTestState;
  testConnection: () => void;
  cancelTest: () => void;
  isLoading: boolean;
  handleSubmit: (event: { preventDefault(): void }) => void;
  cancel: () => void;
  staleSave: boolean;
  reloading: boolean;
  profileDeleted: boolean;
  reloadProfile: () => void;
  /** The connection tree's options, saved with the profile. */
  tree: PostgresqlTreeOptions;
  updateTree: (patch: Partial<PostgresqlTreeOptions>) => void;
  /** The tree select: the databases and their children (`treeFilter/`). */
  treeFilter: TreeFilterEditor;
}
