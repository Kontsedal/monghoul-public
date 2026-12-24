import type { SqlSampling } from './providers/sql/sqlSampling';

// Connection types shared by the sidecar and the renderer.

export type SSHConfig = {
  enabled: boolean;
  host: string;
  port: number; // default 22
  username: string;
  authMethod: 'password' | 'privateKey';
  password?: string; // Will be encrypted or stored in keychain
  privateKeyPath?: string;
  /** The trusted SSH host key; cleared when the SSH host or port changes. */
  hostKey?: SSHHostKey;
};

/** An SSH host key as OpenSSH shows it: the key type and the SHA-256 fingerprint. */
export type SSHHostKey = {
  /** The key type, for example `ssh-ed25519`. */
  keyType: string;
  /** `SHA256:` and the unpadded base64 of the key's SHA-256. */
  sha256: string;
};

/** A host key the server offered, with the SSH server it came from. */
export type OfferedHostKey = SSHHostKey & { host: string; port: number };

/** A host-key failure's `data.hostKey`: the offered key, and the recorded one when it changed. */
export type HostKeyErrorData = {
  offered: OfferedHostKey;
  recorded: SSHHostKey | null;
};

export type SSLConfig = {
  enabled: boolean;
  allowInvalidCertificates: boolean;
  caCertificatePath?: string;
};

export type AuthMethod =
  | 'none'
  | 'username-password'
  | 'scram-sha-1'
  | 'scram-sha-256'
  | 'x509'
  | 'ldap'
  | 'kerberos'
  | 'aws-iam'
  | 'oidc';

export type ConnectionType = 'direct' | 'replica-set';

export type ReadPreference =
  'primary' | 'primaryPreferred' | 'secondary' | 'secondaryPreferred' | 'nearest';

// When enabled, the user confirms every write on the connection.
type WriteProtectionConfig = {
  enabled: boolean;
  protectedDatabases?: string[]; // Specific databases to protect (empty = all)
  protectedCollections?: string[]; // Specific collections to protect (empty = all)
};

/** One sampled value and its count. `type` is the BSON type name; `item` marks an array element. */
export type SchemaValue = {
  value: string;
  type: string;
  count: number;
  item?: true;
};

/** One analyzed field. Members after `enumValues` are absent on older schemas. */
export type SchemaField = {
  name: string;
  /** Sorted type names: BSON names such as `Int32` and `Date`, and `array<string>` for arrays. */
  types: string[];
  /** How many sampled ROOT documents reach this key. */
  count: number;
  nested?: SchemaField[];
  /** The values completion and Generate Data offer, from `values`, rules and edits. */
  enumValues?: string[];
  /** How many parent instances hold the key: documents, sub-documents or array items. */
  present?: number;
  /** How many parent instances could hold it. `present` of `eligible` is the field's presence. */
  eligible?: number;
  /** How many of the `present` values have each type in `types`. */
  typeCounts?: Record<string, number>;
  /** How many of the values are an empty array. They are not counted as a type of their own. */
  emptyArrays?: number;
  /** For an array field: how many items its arrays hold in total. */
  items?: number;
  /** Up to `MAX_TRACKED_VALUES` distinct values, most frequent first. */
  values?: SchemaValue[];
  /** More than 50 distinct values: `values` holds the first 50. */
  valuesOverflow?: true;
  /** A SQL column's NULLs in the sample; absent on a MongoDB field. */
  nulls?: number;
  /** NaN and infinity came back as NULL, so this column's statistics are unknown and absent. */
  statsUnknown?: true;
  /** A SQL column's distinct non-null values in the sample. */
  distinct?: number;
  /** A SQL column's smallest and largest value in the sample, as the server's text, when its type has an order. */
  min?: string;
  max?: string;
};

/** Which caller asked for an analysis. */
export type SchemaOrigin = 'modal' | 'editor' | 'mcp' | 'databaseMap';

export type CollectionSchema = {
  fields: SchemaField[];
  sampleSize: number;
  /** When the analysis was saved. A curation edit does not move it. */
  analyzedAt: string;
  /** 2 for the v2 analyzer. Absent on an older schema. */
  version?: 2;
  /** When the sample started. The store refuses an analysis that started before this one. */
  sampledAt?: string;
  /** The collection's estimated document count when it was sampled. */
  documentCount?: number;
  origin?: SchemaOrigin;
  /** Set when the analyzer stopped following new paths at this many. */
  pathLimit?: number;
  /** The first write from Monghoul to the collection after `analyzedAt`. */
  changedAt?: string;
  /** True when the values were copied from a schema older than v2, so they have no counts. */
  legacyValues?: true;
  /** How a SQL table's sample was drawn; absent on a MongoDB analysis. */
  sampling?: SqlSampling;
  /** Set when a SQL table had more columns than the analysis describes, at this many. */
  columnLimit?: number;
  /** What a SQL sample's values cannot show exactly, such as NaN sent as NULL. */
  notices?: string[];
};

/** The rules that decide which observed values become `enumValues`. */
export type SchemaRules = {
  enabled: boolean;
  /** At most this many distinct values. */
  maxValues: number;
  /** At most this many distinct values per value seen: 0.2 means each is seen 5 times on average. */
  maxRatio: number;
  includeNumbers: boolean;
  includeArrayItems: boolean;
};

/** One value the user added to a field, or removed from it. */
export type SchemaValueEdit = {
  value: string;
  kind: 'add' | 'remove';
  at: string;
  /** Kept from a schema older than v2, which could not tell detected values from edits. */
  legacy?: true;
};

/** What the user decided about one field. `path` is the field names from the root. */
export type SchemaFieldCuration = {
  path: string[];
  /** Absent means "the rules decide". */
  mode?: 'always' | 'never';
  edits?: SchemaValueEdit[];
};

/** What the user decided about one collection's schema. It outlives every analysis. */
export type SchemaCuration = {
  rules: SchemaRules;
  fields: SchemaFieldCuration[];
};

/** One change to a collection's curation. The store applies it to the stored curation. */
export type SchemaCurationEdit =
  | { kind: 'addValue'; path: string[]; value: string }
  | { kind: 'removeValue'; path: string[]; value: string }
  | { kind: 'undoEdit'; path: string[]; value: string }
  | { kind: 'setMode'; path: string[]; mode: 'auto' | 'always' | 'never' }
  | { kind: 'setRules'; rules: SchemaRules }
  | { kind: 'reset' };

/** Every field, nested included, as the schema modal and the analysis toast count them. */
export function countSchemaFields(fields: SchemaField[]): number {
  return fields.reduce(
    (total, field) => total + 1 + (field.nested ? countSchemaFields(field.nested) : 0),
    0
  );
}

export type DbSizeStats = {
  dataSize: number; // Total size of data in bytes
  storageSize: number; // Total size of storage in bytes
  indexSize: number; // Total size of indexes in bytes
  calculatedAt: string;
};

export type CollectionSizeStats = {
  dataSize: number; // Total size of documents in bytes
  storageSize: number; // Total storage size in bytes
  documentCount: number; // Number of documents
  avgDocumentSize: number; // Average document size in bytes
  totalIndexSize: number; // Total size of all indexes
  indexCount: number; // Number of indexes
  calculatedAt: string;
};

/** Stored, "no override" is absent; the form sends `'default'` and the wire `null`. */
type AutoSchemaAnalysis = 'on' | 'off';
export type SchemaSampleSize = 50 | 100 | 500;

/** `off` keeps result documents in session memory only; absent is `on`. */
export type StoreResultDocs = 'on' | 'off';

/** How a form or the wire spells "no override" — see the note above. */
export type AutoSchemaAnalysisInput = AutoSchemaAnalysis | 'default';
export type SchemaSampleSizeInput = SchemaSampleSize | 'default';
export type StoreResultDocsInput = StoreResultDocs | 'default';

/** Hostname canonicalization for the service principal. */
export type KerberosCanonicalization = 'off' | 'forward' | 'forwardAndReverse';

/** The modal's "no setting": the old rule, where a credential-cache path turns it on. */
export type KerberosCanonicalizationInput = KerberosCanonicalization | 'default';

/** How a list of names filters: `ignore` hides the names, `allow` shows only the names. */
export type FilterMode = 'ignore' | 'allow';

/** The children a container hides or shows; `path` is `[database]` or `[database, schema]`. */
export interface TreeChildFilter {
  path: string[];
  mode: FilterMode;
  names: string[];
}

export type ConnectionData = {
  id: string; // Unique identifier for the connection
  /** The revision when read; the pool tags clients with it. Server-written. */
  configRevision?: number;
  uri: string;
  name: string; // Display name
  color?: string;
  timeout?: number; // Query timeout in milliseconds
  dbFilterMode?: 'ignore' | 'allow'; // Mode for filtering databases
  filteredDatabases?: string[]; // Databases to ignore or allow based on mode
  collectionFilterMode?: 'ignore' | 'allow'; // Mode for filtering collections
  filteredCollections?: string[]; // Collections to ignore or allow based on mode
  /** The rules of each database's collections (`@shared/tree/treeChildFilters`). */
  childFilters?: TreeChildFilter[];

  // Advanced Connection Options
  connectionMode?: 'uri' | 'form'; // Mode used to configure connection

  // SSH Tunneling
  sshConfig?: SSHConfig;

  // SSL/TLS
  sslConfig?: SSLConfig;

  // Authentication
  authMethod?: AuthMethod;
  authSource?: string; // Database for authentication (default: 'admin')
  username?: string;
  password?: string; // Will be encrypted or stored in keychain
  savePassword?: boolean; // Whether to persist password

  // X.509 Authentication
  x509CertificatePath?: string; // Path to X.509 certificate file
  x509CertificatePassphrase?: string; // Passphrase for certificate (optional)

  // LDAP Authentication
  ldapUsername?: string; // LDAP-specific username (can be different from username)

  // Kerberos Authentication
  kerberosServiceName?: string; // Service principal name (default: 'mongodb')
  // `kerberos` reads the cache from `KRB5CCNAME`; the modal says so.
  kerberosCredentialCache?: string; // Path to credential cache — NOT read; see above
  // `undefined`: a cache path turns canonicalization on.
  kerberosCanonicalizeHostName?: KerberosCanonicalization;

  // AWS IAM Authentication
  awsAccessKeyId?: string; // AWS access key ID
  awsSecretAccessKey?: string; // AWS secret access key
  awsSessionToken?: string; // AWS session token (for temporary credentials)

  // MONGODB-OIDC. `oidcTrustServer` adds the hosts to `ALLOWED_HOSTS`; `oidcStaySignedIn` absent is
  // on.
  oidcRedirectUri?: string;
  oidcTrustServer?: boolean;
  oidcStaySignedIn?: boolean;

  // URI option passwords, stored apart and put back on open (`URI_OPTION_SECRETS`).
  proxyPassword?: string;
  tlsCertificateKeyFilePassword?: string;

  /** `AWS_SESSION_TOKEN` from the URI (`URI_RECORD_SECRETS`). */
  uriAwsSessionToken?: string;

  // Replica Set Configuration
  connectionType?: ConnectionType;
  replicaSetName?: string;
  readPreference?: ReadPreference;

  // Result auto-cap (max documents per query; undefined = default 1000)
  resultCap?: number;

  // Auto-explain (collect execution plan stats; undefined = enabled)
  autoExplain?: boolean;

  // Auto-run on first activation in a session.
  autoRunOnOpen?: boolean;

  // Absent means the global setting.
  autoSchemaAnalysis?: AutoSchemaAnalysis;
  schemaSampleSize?: SchemaSampleSize;

  // Whether result documents reach disk; absent is the default.
  storeResultDocs?: StoreResultDocs;

  // Inline edits wait in a draft for Apply; absent is off.
  stageEdits?: boolean;

  // Write Protection
  writeProtection?: WriteProtectionConfig;

  // Cached server metadata
  serverVersion?: string;

  // Sidebar folder
  folderId?: string;

  // Form mode fields (when not using URI)
  host?: string;
  port?: number;
  defaultDatabase?: string;
};

/** The two schema overrides as a form or the wire may send them — see `AutoSchemaAnalysis`. */
export type ConnectionOverrideInput = {
  autoSchemaAnalysis?: AutoSchemaAnalysisInput;
  schemaSampleSize?: SchemaSampleSizeInput;
  storeResultDocs?: StoreResultDocsInput;
};

/** The same three as a stored row holds them: present means overridden, absent means default. */
export type ConnectionOverrides = {
  autoSchemaAnalysis?: AutoSchemaAnalysis;
  schemaSampleSize?: SchemaSampleSize;
  storeResultDocs?: StoreResultDocs;
};

/** Turn `'default'` into an absent key, at the router right after Zod. */
export function clearDefaultOverrides<T extends ConnectionOverrideInput>(
  input: T
): Omit<T, keyof ConnectionOverrideInput> & ConnectionOverrides {
  const { autoSchemaAnalysis, schemaSampleSize, storeResultDocs, ...rest } = input;
  return {
    ...(rest as Omit<T, keyof ConnectionOverrideInput>),
    ...(autoSchemaAnalysis !== undefined && autoSchemaAnalysis !== 'default'
      ? { autoSchemaAnalysis }
      : {}),
    ...(schemaSampleSize !== undefined && schemaSampleSize !== 'default'
      ? { schemaSampleSize }
      : {}),
    ...(storeResultDocs !== undefined && storeResultDocs !== 'default' ? { storeResultDocs } : {})
  };
}

/** Visibility under the ignore or show-only list. An empty show-only list shows everything. */
export function isVisibleUnderFilter(
  name: string,
  mode: 'ignore' | 'allow' | undefined,
  list: string[] | undefined
): boolean {
  const names = list ?? [];
  if ((mode ?? 'ignore') === 'ignore') return !names.includes(name);
  return names.length === 0 || names.includes(name);
}
