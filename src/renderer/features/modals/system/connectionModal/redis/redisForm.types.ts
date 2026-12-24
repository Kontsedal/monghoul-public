/**
 * The Redis connection form's props, test state and view contract.
 */
import type { SSHHostKey } from '@shared/connectionTypes';
import type { RedisProfileView, RedisSecretField } from '@shared/providers/redis/redisProfile';
import type { SecretBoxState } from '../connectionModal.types';
import type { AppliedUrl, PasteUrlState } from '../sql/sqlForm.types';
import type { RedisDraft, RedisFormErrors, RedisFormTab } from './redisForm.draft';

export interface RedisFormProps {
  mode: 'add' | 'edit';
  modalId: string;
  /** The edited profile's safe view; absent in add mode. */
  profile?: RedisProfileView;
  /** The name and color a Database type switch keeps. */
  carry?: { name: string; color: string };
}

/** What a passed Test shows: the server, the user, the role, the guard and the notices. */
export interface RedisTestAnswer {
  serverKind: 'redis' | 'valkey';
  serverVersion: string;
  role: 'primary' | 'replica';
  user: { name: string; verified: boolean };
  database: number;
  notices: string[];
  guard: null | { kind: 'server' | 'app-only' | 'unchecked'; text: string };
}

/** A Test's state: a result belongs to the draft fingerprint it tested. */
export type RedisTestState =
  | { status: 'idle' }
  | { status: 'testing'; fingerprint: string }
  | { status: 'cancelled'; fingerprint: string }
  | { status: 'succeeded'; fingerprint: string; answer: RedisTestAnswer }
  | { status: 'failed'; fingerprint: string; message: string };

/** The form as its view reads it: plain values and actions (`redisForm.bridge.ts`). */
export interface RedisFormModel {
  mode: 'add' | 'edit';
  draft: RedisDraft;
  update: (patch: Partial<RedisDraft>) => void;
  errors: RedisFormErrors;
  formError: string | null;
  /** The TLS warning of an edit with a saved password (`connectionModal.tlsWeaker`). */
  tlsWeaker: string | null;
  activeTab: RedisFormTab;
  setActiveTab: (tab: RedisFormTab) => void;
  secrets: Record<RedisSecretField, SecretBoxState>;
  clearSecret: (field: RedisSecretField) => void;
  undoClearSecret: (field: RedisSecretField) => void;
  recordedHostKey: SSHHostKey | null;
  forgetHostKey: () => void;
  browseFile: (field: 'caPath' | 'clientCertPath' | 'clientKeyPath' | 'sshPrivateKeyPath') => void;
  pasteUrl: PasteUrlState;
  openPasteUrl: () => void;
  setPasteUrl: (value: string) => void;
  cancelPasteUrl: () => void;
  applyPasteUrl: () => void;
  appliedUrl: AppliedUrl | null;
  testState: RedisTestState;
  testConnection: () => void;
  cancelTest: () => void;
  isLoading: boolean;
  handleSubmit: (event: { preventDefault(): void }) => void;
  cancel: () => void;
  staleSave: boolean;
  reloading: boolean;
  profileDeleted: boolean;
  reloadProfile: () => void;
}
