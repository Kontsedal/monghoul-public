/**
 * The view contract, written out rather than inferred: an inferred controller type cannot survive
 * an api that holds signals. Writing it out keeps the view file's JSX plain values in, no signals.
 */
import type { AtlasConfigState } from '@shared/types';

export interface AtlasApiKeysProps {
  connectionId: string;
  connectionName?: string;
}

/** Which credential kind the modal is editing. Mirrors `AtlasApiConfig`'s discriminator. */
export type AtlasAuthType = 'api-key' | 'service-account';

/**
 * The credential half of `atlas.saveCredentials` / `atlas.discoverProject` input.
 *
 * Written out here rather than inferred from the router, because the sidecar's schema DEFAULTS
 * `authType` for back-compat — inferring the input type would make the discriminator optional and
 * let a caller omit it, which is the one thing the renderer should never do now that there are two
 * kinds to choose between.
 */
export type AtlasCredentialsPayload =
  | { authType: 'api-key'; publicKey: string; privateKey: string }
  | { authType: 'service-account'; clientId: string; clientSecret: string };

/** What `atlas.discoverProject` found, once. Cleared when a detect fails. */
export interface DetectedProject {
  projectId: string;
  clusterName?: string;
  projectName?: string;
}

export interface AtlasApiKeysController {
  connectionName?: string;
  modalId: string;
  closeModal: (id: string) => void;

  /** From `atlas.getConfigState` — false until it loads. */
  configured: boolean;
  existingProjectId: AtlasConfigState['projectId'];
  existingClusterName: AtlasConfigState['clusterName'];
  existingAuthType: AtlasConfigState['authType'];
  /**
   * ISO date the stored service-account secret expires, when Atlas told us. An API key has none,
   * and a project the account cannot list service accounts in yields none either.
   */
  existingSecretExpiresAt: AtlasConfigState['secretExpiresAt'];
  /** Days until that date — negative once past. `null` when there is no date. */
  secretExpiresInDays: number | null;

  authType: AtlasAuthType;
  setAuthType: (value: AtlasAuthType) => void;

  publicKey: string;
  setPublicKey: (value: string) => void;
  privateKey: string;
  setPrivateKey: (value: string) => void;
  clientId: string;
  setClientId: (value: string) => void;
  clientSecret: string;
  setClientSecret: (value: string) => void;
  /** Reveals whichever secret field the active kind has. */
  revealPrivate: boolean;
  setRevealPrivate: (value: boolean) => void;
  projectId: string;
  setProjectId: (value: string) => void;

  detected: DetectedProject | null;
  autoDetect: () => Promise<void>;
  submit: () => Promise<void>;
  disconnect: () => Promise<void>;
  canSubmit: boolean;
  isPending: boolean;
}
