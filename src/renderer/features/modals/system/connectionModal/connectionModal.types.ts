/**
 * The view contract, stated field for field, including three pieces of choreography that stay in
 * the view's event handlers on purpose: mode switching (build or parse the URI in the toggle
 * buttons' `onClick`, re-parse on paste after `setTimeout(0)`), `setTestStatus('idle')` from eleven
 * change handlers so any edit invalidates a test result, and the timeout field's seconds-to-ms
 * clamp in `onChange`. Event handlers, so they cannot go stale.
 */
import type { AutocompleteOption, FormSubmitEvent } from '@renderer/platform/viewTypes';
import type {
  AutoSchemaAnalysisInput,
  KerberosCanonicalizationInput,
  SchemaSampleSizeInput,
  SSHHostKey,
  StoreResultDocsInput
} from '@shared/connectionTypes';
import type {
  MongoProfilePayload,
  MongoProfileView,
  MongoSecretField,
  SecretPresence
} from '@shared/providers/mongodb/mongoProfileInput';
import type { AuthMethod, ConnectionType, ReadPreference } from '@shared/types';
import type { UriFormFields } from './connectionModal.helpers';
import type { TreeFilterEditor } from './treeFilter/treeFilter.editor';

export type TabType = 'general' | 'security' | 'advanced';

export type ConnectionMode = 'uri' | 'form';

export type TestStatus = 'idle' | 'testing' | 'success' | 'error';

/** Only these fields can carry a message; `name` is written by a failed save. */
export interface ConnectionFormErrors {
  name?: string;
  uri?: string;
  host?: string;
  oidcRedirectUri?: string;
}

/** The OIDC block's three settings, in Individual Fields and under an OIDC connection string. */
export interface OidcFieldsModel {
  redirectUri: string;
  setRedirectUri: (value: string) => void;
  /** The live Redirect URI rule, or null. An empty field means the default address. */
  redirectUriProblem: string | null;
  trustServer: boolean;
  setTrustServer: (value: boolean) => void;
  /** The server is outside the driver's list and not trusted: the hint under the checkbox. */
  serverNeedsTrust: boolean;
  staySignedIn: boolean;
  setStaySignedIn: (value: boolean) => void;
}

/** The browser sign-in that a running Test waits for (`connectionModal.signInWait.ts`). */
export interface SignInWaitModel {
  /** The identity provider's host while the Test waits for the person, else null. */
  waitingAt: string | null;
  /** Opens the same sign-in page again, for a person who closed the tab. */
  openPageAgain: () => void;
  /** The sentence of a sign-in that ended without a token, for the footer; null otherwise. */
  endedMessage: string | null;
}

/**
 * What the component takes from its opener. In edit mode `profile` is the safe view the opener
 * read with `providerProfiles.get`: the configuration and each secret's presence, never
 * a secret value. It is a snapshot taken when the modal opened, not a live record; every seed
 * reads it once at construction, and only Reload after a stale save reads the profile again.
 */
export interface ConnectionModalProps {
  profile?: MongoProfileView;
  mode: 'add' | 'edit';
  /** The name and color a Database type switch keeps. */
  carry?: { name: string; color: string };
}

/** What the form seeds from: the view's configuration with the profile's ID (`seedOfView`). */
export type ConnectionSeed = MongoProfilePayload & { id: string };

/**
 * What a secret box shows: the profile's presence for the secret, or `cleared` once the user
 * pressed Clear. The box never shows a stored value.
 */
export type SecretBoxState = SecretPresence | 'cleared';

/** Construction props: the component's props plus the id only the modal system knows. */
export interface ConnectionModalControllerProps extends ConnectionModalProps {
  modalId: string;
}

export interface ConnectionModalController {
  // Meta
  mode: 'add' | 'edit';
  modalId: string;

  /**
   * Each secret's box state. An empty box keeps what is stored, a typed value replaces
   * it, and `clearSecret` removes it on the save.
   */
  secrets: Record<MongoSecretField, SecretBoxState>;
  clearSecret: (field: MongoSecretField) => void;
  undoClearSecret: (field: MongoSecretField) => void;

  /**
   * True after a save another window or an assistant overtook: the modal says so and offers
   * Reload, which takes the newer profile into the fields the user did not change.
   */
  staleSave: boolean;
  reloadProfile: () => void;
  reloading: boolean;
  /** A Reload found the profile deleted in another window: Save is off. */
  profileDeleted: boolean;

  // Tab navigation
  activeTab: TabType;
  setActiveTab: (tab: TabType) => void;

  // Tab indicators
  securityActive: boolean;
  advancedActive: boolean;
  generalHasError: boolean;

  // General tab — name & color
  name: string;
  setName: (value: string) => void;
  color: string;
  setColor: (value: string) => void;
  connectionMode: ConnectionMode;
  setConnectionMode: (value: ConnectionMode) => void;
  /**
   * Switch to "Connection String", asking first when the form holds credentials a URI cannot
   * describe. Not `setConnectionMode('uri')` — that would drop them silently.
   */
  switchToUriMode: () => void;

  // General tab — URI mode
  uri: string;
  setUri: (value: string) => void;
  errors: ConnectionFormErrors;

  // General tab — form mode: server config
  host: string;
  setHost: (value: string) => void;
  port: number;
  setPort: (value: number) => void;
  srvMode: boolean;
  setSrvMode: (value: boolean) => void;
  defaultDatabase: string;
  setDefaultDatabase: (value: string) => void;

  // General tab — form mode: auth
  authMethod: AuthMethod;
  setAuthMethod: (value: AuthMethod) => void;
  username: string;
  setUsername: (value: string) => void;
  password: string;
  setPassword: (value: string) => void;
  authSource: string;
  setAuthSource: (value: string) => void;
  /** Hardcoded `true`; there is no UI for it. Kept because the builders read it. */
  /**
   * Whether the password is written to disk. When off, the sidecar asks for it at connect time and
   * holds the answer in memory for the session only.
   */
  savePassword: boolean;
  setSavePassword: (value: boolean) => void;
  /**
   * Whether URI mode has a password to withhold — one inline in the string, or one the
   * repository stripped out and stored. The checkbox is hidden when neither holds one, because a
   * control that cannot act is a question about a password the user does not have.
   */
  uriHasPassword: boolean;

  // General tab — form mode: X.509
  x509CertificatePath: string;
  setX509CertificatePath: (value: string) => void;
  x509Passphrase: string;
  setX509Passphrase: (value: string) => void;
  browseX509Certificate: () => void;

  // General tab — form mode: LDAP
  ldapUsername: string;
  setLDAPUsername: (value: string) => void;

  // General tab — form mode: Kerberos
  kerberosServiceName: string;
  setKerberosServiceName: (value: string) => void;
  kerberosCredentialCache: string;
  setKerberosCredentialCache: (value: string) => void;
  browseKerberosCredentialCache: () => void;
  kerberosCanonicalizeHostName: KerberosCanonicalizationInput;
  setKerberosCanonicalizeHostName: (value: KerberosCanonicalizationInput) => void;

  // General tab — form mode: AWS IAM
  awsAccessKeyId: string;
  setAwsAccessKeyId: (value: string) => void;
  awsSecretAccessKey: string;
  setAwsSecretAccessKey: (value: string) => void;
  awsSessionToken: string;
  setAwsSessionToken: (value: string) => void;

  // General tab — OIDC, in either mode
  oidc: OidcFieldsModel;
  /** The connection string names MONGODB-OIDC: URI mode shows the OIDC settings under it. */
  uriUsesOidc: boolean;
  /** The live URI problem: an OIDC machine sign-in the app cannot do, or null. */
  uriProblem: string | null;
  signIn: SignInWaitModel;
  /**
   * Escape and the header's close work: no Test or Save runs, or the Test waits for a sign-in in
   * the browser. Closing then cancels the Test, and the sign-in with it.
   */
  dismissable: boolean;

  // Security tab — SSH
  sshEnabled: boolean;
  setSshEnabled: (value: boolean) => void;
  sshHost: string;
  setSshHost: (value: string) => void;
  sshPort: number;
  setSshPort: (value: number) => void;
  sshUsername: string;
  setSshUsername: (value: string) => void;
  sshAuthMethod: 'password' | 'privateKey';
  setSshAuthMethod: (value: 'password' | 'privateKey') => void;
  sshPassword: string;
  setSshPassword: (value: string) => void;
  sshPrivateKeyPath: string;
  setSshPrivateKeyPath: (value: string) => void;
  browseSSHPrivateKey: () => void;
  /** The saved profile's recorded SSH host key, or `null`. */
  recordedHostKey: SSHHostKey | null;
  /** Asks, then removes the recorded key, so the next connection asks again. */
  forgetHostKey: () => void;

  // Security tab — SSL/TLS
  sslEnabled: boolean;
  setSslEnabled: (value: boolean) => void;
  allowInvalidCertificates: boolean;
  setAllowInvalidCertificates: (value: boolean) => void;
  caCertificatePath: string;
  setCaCertificatePath: (value: string) => void;
  browseCACertificate: () => void;

  // Advanced tab — query settings
  timeoutMs: number;
  /** Takes the field's raw value — the seconds-to-ms rule is the controller's, not the view's. */
  setTimeoutSeconds: (input: string) => void;
  resultCap: number | undefined;
  setResultCap: (value: number | undefined) => void;
  autoExplain: boolean;
  setAutoExplain: (value: boolean) => void;
  autoRunOnOpen: boolean;
  setAutoRunOnOpen: (value: boolean) => void;
  stageEdits: boolean;
  setStageEdits: (value: boolean) => void;
  autoSchemaAnalysis: AutoSchemaAnalysisInput;
  storeResultDocs: StoreResultDocsInput;
  setStoreResultDocs: (value: StoreResultDocsInput) => void;
  setAutoSchemaAnalysis: (value: AutoSchemaAnalysisInput) => void;
  schemaSampleSize: SchemaSampleSizeInput;
  setSchemaSampleSize: (value: SchemaSampleSizeInput) => void;

  // Advanced tab — replica set
  connectionType: ConnectionType;
  setConnectionType: (value: ConnectionType) => void;
  replicaSetName: string;
  setReplicaSetName: (value: string) => void;
  readPreference: ReadPreference;
  setReadPreference: (value: ReadPreference) => void;

  // Advanced tab — write protection
  writeProtectionEnabled: boolean;
  setWriteProtectionEnabled: (value: boolean) => void;
  protectedDatabases: string[];
  setProtectedDatabases: (value: string[]) => void;
  protectedCollections: string[];
  setProtectedCollections: (value: string[]) => void;
  newProtectedDbInput: string;
  setNewProtectedDbInput: (value: string) => void;
  newProtectedCollInput: string;
  setNewProtectedCollInput: (value: string) => void;
  protectedDbAutocompleteOptions: AutocompleteOption[];
  protectedCollAutocompleteOptions: AutocompleteOption[];
  /** For each protected collection, the cached databases that hold one by that name. */
  protectedCollectionDatabases: Record<string, string[]>;

  // Display & Filtering
  //
  // The section is a `Disclosure` (a native `<details>`), which owns its own open state.
  /** The tree select: the databases and each database's collections (`treeFilter/`). */
  treeFilter: TreeFilterEditor;
  /** MongoDB's every-database collection rule, under the tree select. */
  collectionFilterMode: 'ignore' | 'allow';
  setCollectionFilterMode: (value: 'ignore' | 'allow') => void;
  filteredCollections: string[];
  setFilteredCollections: (value: string[]) => void;
  newCollectionInput: string;
  setNewCollectionInput: (value: string) => void;
  collectionAutocompleteOptions: AutocompleteOption[];

  // Actions
  /** The form event stops at the bridge; the controller exposes `submit()`. */
  handleSubmit: (e: FormSubmitEvent) => void;
  handleTestConnection: () => void;
  /** Resets the UI, not the request — see the controller's note on the abort token. */
  handleCancelRequest: () => void;
  handleCancel: () => void;
  /** Mode-switch choreography, still owned by the view. */
  applyParsedUri: (uriStr: string) => void;
  buildUriFromForm: (overrides?: Partial<UriFormFields>) => string;
  setTestStatus: (status: TestStatus) => void;
  setErrors: (errors: ConnectionFormErrors) => void;

  // Status
  testStatus: TestStatus;
  isLoading: boolean;
}
