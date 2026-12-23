/**
 * The pure half of `ConnectionModal`, over an explicit form snapshot. `parseMongoUri` and
 * `buildUriFromForm` are inverses for the modelled fields; `extraParams` carries the rest.
 */
import type { AutocompleteOption } from '@renderer/platform/viewTypes';
import type {
  AutoSchemaAnalysisInput,
  KerberosCanonicalizationInput,
  SchemaSampleSizeInput,
  StoreResultDocsInput,
  TreeChildFilter
} from '@shared/connectionTypes';
import { stripUriPassword } from '@shared/providers/mongodb/mongoUriEndpoint';
import {
  AWS_SESSION_TOKEN_KEY,
  isEntry,
  splitRecord,
  writeRecord
} from '@shared/providers/mongodb/mongoUriOptions';
import type { AuthMethod, ConnectionType, ReadPreference } from '@shared/types';

export const SYSTEM_DATABASES = ['admin', 'config', 'local'];

export const PRESET_COLORS = [
  '#ef4444',
  '#f97316',
  '#f59e0b',
  '#eab308',
  '#00D474',
  '#22c55e',
  '#14b8a6',
  '#06b6d4',
  '#3b82f6',
  '#8b5cf6',
  '#d946ef',
  '#ec4899'
];

export const DEFAULT_TIMEOUT_MS = 30000;

/** The bounds the Advanced tab's Timeout Duration field offers, in seconds. */
export const MIN_TIMEOUT_SECONDS = 1;
export const MAX_TIMEOUT_SECONDS = 3600;

/** Seconds to milliseconds, 1-3600s; an empty or NaN input lands on the minimum. */
export function timeoutMsFromSecondsInput(input: string | number): number {
  const seconds = Number(input);
  // NaN only. `Infinity` is left to the clamp, which answers the MAXIMUM for it — a blanket
  // `!Number.isFinite` guard would send it to the minimum instead, which is surprising.
  if (Number.isNaN(seconds)) return MIN_TIMEOUT_SECONDS * 1000;
  return Math.min(MAX_TIMEOUT_SECONDS, Math.max(MIN_TIMEOUT_SECONDS, seconds)) * 1000;
}
export const DEFAULT_SSH_PORT = 22;
export const DEFAULT_MONGO_PORT = 27017;

export interface ParsedMongoUri {
  host: string;
  port: number;
  isSrv: boolean;
  username: string;
  password: string;
  /** Taken out of `authMechanismProperties`; empty when absent. */
  awsSessionToken: string;
  defaultDatabase: string;
  authSource: string;
  authMethod: AuthMethod;
  sslEnabled: boolean;
  allowInvalidCertificates: boolean;
  connectionType: ConnectionType;
  replicaSetName: string;
  readPreference: ReadPreference;
  extraParams: string;
  /** Seed-list hosts after the first, which the form cannot hold; the caller reports them. */
  additionalHosts: string[];
  /** OIDC with an `ENVIRONMENT`: a machine sign-in the app does not offer. */
  oidcMachineSignIn: boolean;
}

/** The `authMechanismProperties` entries of an OIDC machine sign-in. */
const OIDC_MACHINE_KEYS = ['ENVIRONMENT', 'TOKEN_RESOURCE'];

export function parseMongoUri(raw: string): ParsedMongoUri | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('mongodb://') && !trimmed.startsWith('mongodb+srv://')) return null;

  try {
    // Replace mongodb:// with http:// so the URL parser can handle it
    const isSrv = trimmed.startsWith('mongodb+srv://');
    const withoutScheme = trimmed.replace(/^mongodb(\+srv)?:\/\//, '');

    // `new URL()` throws on a seed list's comma, so split the authority by hand and report the
    // rest.
    const authorityEnd = Math.min(
      ...[withoutScheme.indexOf('/'), withoutScheme.indexOf('?')]
        .filter((i) => i >= 0)
        .concat(withoutScheme.length)
    );
    const authority = withoutScheme.slice(0, authorityEnd);
    const rest = withoutScheme.slice(authorityEnd);
    // The LAST `@`: a password may legally contain one once percent-encoded, and an
    // unencoded one is malformed either way.
    const at = authority.lastIndexOf('@');
    const credentials = at >= 0 ? authority.slice(0, at + 1) : '';
    const hosts = (at >= 0 ? authority.slice(at + 1) : authority).split(',').filter(Boolean);
    const [firstHost = '', ...additionalHosts] = hosts;

    const url = new URL(`http://${credentials}${firstHost}${rest}`);

    const host = url.hostname || 'localhost';
    const port = url.port ? Number.parseInt(url.port, 10) : isSrv ? 27017 : DEFAULT_MONGO_PORT;
    const username = decodeURIComponent(url.username || '');
    const password = decodeURIComponent(url.password || '');
    const defaultDatabase = decodeURIComponent(url.pathname.replace(/^\//, '') || '');

    const params = url.searchParams;
    // With no `authSource` the driver uses the path database, so defaulting to `admin` would
    // change it on a round trip.
    const authSource = params.get('authSource') || (username ? defaultDatabase || 'admin' : '');

    // Determine auth method from URI params
    const mechanism = params.get('authMechanism') || '';
    let authMethod: AuthMethod = 'none';
    if (mechanism === 'SCRAM-SHA-1') authMethod = 'scram-sha-1';
    else if (mechanism === 'SCRAM-SHA-256') authMethod = 'scram-sha-256';
    else if (mechanism === 'MONGODB-X509') authMethod = 'x509';
    else if (mechanism === 'PLAIN') authMethod = 'ldap';
    else if (mechanism === 'GSSAPI') authMethod = 'kerberos';
    else if (mechanism === 'MONGODB-AWS') authMethod = 'aws-iam';
    // The username of an OIDC string is a hint for the identity provider, not a database user.
    else if (mechanism.toUpperCase() === 'MONGODB-OIDC') authMethod = 'oidc';
    else if (username) authMethod = 'username-password';

    const sslParam = params.get('ssl') || params.get('tls') || '';
    const sslEnabled = sslParam === 'true';
    const allowInvalidCertificates =
      params.get('tlsAllowInvalidCertificates') === 'true' ||
      params.get('sslAllowInvalidCertificates') === 'true';

    const replicaSetName = params.get('replicaSet') || '';
    const connectionType: ConnectionType = replicaSetName ? 'replica-set' : 'direct';

    const rpParam = params.get('readPreference') || '';
    const validRps: ReadPreference[] = [
      'primary',
      'primaryPreferred',
      'secondary',
      'secondaryPreferred',
      'nearest'
    ];
    const readPreference: ReadPreference = validRps.includes(rpParam as ReadPreference)
      ? (rpParam as ReadPreference)
      : 'primary';

    // Collect params not handled by form fields so they survive round-trip
    const knownParams = new Set([
      'authSource',
      'authMechanism',
      'ssl',
      'tls',
      'tlsAllowInvalidCertificates',
      'sslAllowInvalidCertificates',
      'replicaSet',
      'readPreference'
    ]);
    /*
     * `AWS_SESSION_TOKEN` gets its own field: left in `extraParams` it would reach the URI and
     * never the AWS IAM form. The record layer is shared with the sidecar.
     */
    const entries = splitRecord(params.get('authMechanismProperties') ?? '');
    const awsSessionToken =
      entries.find((entry) => isEntry(entry, AWS_SESSION_TOKEN_KEY))?.value ?? '';
    const oidcMachineSignIn =
      authMethod === 'oidc' && entries.some((entry) => isEntry(entry, 'ENVIRONMENT'));
    const keptRecord = writeRecord(
      entries.filter(
        (entry) =>
          !isEntry(entry, AWS_SESSION_TOKEN_KEY) &&
          !(oidcMachineSignIn && OIDC_MACHINE_KEYS.some((key) => isEntry(entry, key)))
      )
    );

    const extra: string[] = [];
    params.forEach((v, k) => {
      if (knownParams.has(k)) return;
      if (k === 'authMechanismProperties') {
        // The driver refuses an empty record, so drop it.
        if (keptRecord !== '') extra.push(`authMechanismProperties=${keptRecord}`);
        return;
      }
      extra.push(`${encodeURIComponent(k)}=${encodeURIComponent(v)}`);
    });

    return {
      host,
      port,
      isSrv,
      username,
      password,
      awsSessionToken,
      defaultDatabase,
      authSource,
      authMethod,
      sslEnabled,
      allowInvalidCertificates,
      connectionType,
      replicaSetName,
      readPreference,
      extraParams: extra.join('&'),
      additionalHosts,
      oidcMachineSignIn
    };
  } catch {
    return null;
  }
}

/** "localhost", "Production (db.example.com)", or "localhost:27018" for a non-default port. */
export function generateConnectionName(opts: {
  connectionMode: 'uri' | 'form';
  uri: string;
  host: string;
  port: number;
  defaultDatabase: string;
  existingNames: Set<string>;
}): string {
  let hostPart = 'localhost';
  let portPart = DEFAULT_MONGO_PORT;
  let dbPart = '';

  if (opts.connectionMode === 'uri') {
    const parsed = parseMongoUri(opts.uri);
    if (parsed) {
      hostPart = parsed.host;
      portPart = parsed.port;
      dbPart = parsed.defaultDatabase;
    }
  } else {
    hostPart = opts.host || 'localhost';
    portPart = opts.port || DEFAULT_MONGO_PORT;
    dbPart = opts.defaultDatabase;
  }

  // Build base name
  let baseName = hostPart;
  if (portPart && portPart !== DEFAULT_MONGO_PORT) {
    baseName += `:${portPart}`;
  }
  if (dbPart) {
    baseName += `/${dbPart}`;
  }

  // Deduplicate against existing connections
  let finalName = baseName;
  let counter = 2;
  while (opts.existingNames.has(finalName)) {
    finalName = `${baseName} (${counter})`;
    counter++;
  }

  return finalName;
}

/** Every form value the builders read, assembled at build time so none sees a half-updated form. */
export interface ConnectionFormSnapshot {
  connectionMode: 'uri' | 'form';
  uri: string;
  name: string;
  color: string;
  host: string;
  port: number;
  srvMode: boolean;
  extraParams: string;
  defaultDatabase: string;
  authMethod: AuthMethod;
  username: string;
  password: string;
  authSource: string;
  savePassword: boolean;
  x509CertificatePath: string;
  x509Passphrase: string;
  ldapUsername: string;
  kerberosServiceName: string;
  kerberosCredentialCache: string;
  kerberosCanonicalizeHostName: KerberosCanonicalizationInput;
  awsAccessKeyId: string;
  awsSecretAccessKey: string;
  awsSessionToken: string;
  /** OIDC: empty means `OIDC_DEFAULT_REDIRECT_URI`. */
  oidcRedirectUri: string;
  oidcTrustServer: boolean;
  oidcStaySignedIn: boolean;
  sshEnabled: boolean;
  sshHost: string;
  sshPort: number;
  sshUsername: string;
  sshAuthMethod: 'password' | 'privateKey';
  sshPassword: string;
  sshPrivateKeyPath: string;
  sslEnabled: boolean;
  allowInvalidCertificates: boolean;
  caCertificatePath: string;
  timeoutMs: number;
  connectionType: ConnectionType;
  replicaSetName: string;
  readPreference: ReadPreference;
  resultCap: number | undefined;
  autoExplain: boolean;
  autoRunOnOpen: boolean;
  /** Stage edits: off unless the profile says on. */
  stageEdits: boolean;
  autoSchemaAnalysis: AutoSchemaAnalysisInput;
  storeResultDocs: StoreResultDocsInput;
  schemaSampleSize: SchemaSampleSizeInput;
  writeProtectionEnabled: boolean;
  protectedDatabases: string[];
  protectedCollections: string[];
  dbFilterMode: 'ignore' | 'allow';
  filteredDatabases: string[];
  collectionFilterMode: 'ignore' | 'allow';
  filteredCollections: string[];
  /** Each database's rule of its collections; the form's value wins on save. */
  childFilters: TreeChildFilter[];
}

/** The subset `buildUriFromForm` reads — it is also called on its own, from the view. */
export type UriFormFields = Pick<
  ConnectionFormSnapshot,
  | 'srvMode'
  | 'authMethod'
  | 'username'
  | 'password'
  | 'host'
  | 'port'
  | 'defaultDatabase'
  | 'authSource'
  | 'connectionType'
  | 'replicaSetName'
  | 'sslEnabled'
  | 'allowInvalidCertificates'
  | 'extraParams'
>;

/** The endpoint fields in either spelling, which a Reload takes as one group. */
export const ENDPOINT_FIELDS = [
  'connectionMode',
  'uri',
  'srvMode',
  'host',
  'port',
  'defaultDatabase',
  'extraParams',
  'authMethod',
  'username',
  'authSource',
  'connectionType',
  'replicaSetName',
  'readPreference',
  'sslEnabled',
  'allowInvalidCertificates'
] as const satisfies readonly (keyof ConnectionFormSnapshot)[];

/** One key per endpoint, the same in either display mode. */
export function endpointKey(form: ConnectionFormSnapshot): string {
  const fields: UriFormFields =
    form.connectionMode === 'form' ? form : (fieldsOfUri(form.uri) ?? form);
  const uri =
    form.connectionMode === 'form' || fieldsOfUri(form.uri)
      ? buildUriFromForm({ ...fields, password: '' })
      : stripUriPassword(form.uri).uri;
  return JSON.stringify({
    uri,
    connectionType: form.connectionType,
    replicaSetName: form.replicaSetName,
    readPreference: form.readPreference
  });
}

/** A typed string as the form's URI fields, or `null` when it does not parse. */
function fieldsOfUri(uri: string): UriFormFields | null {
  const parsed = parseMongoUri(uri);
  if (!parsed) return null;
  return {
    srvMode: parsed.isSrv,
    authMethod: parsed.authMethod,
    username: parsed.username,
    password: '',
    host: parsed.host,
    port: parsed.port,
    defaultDatabase: parsed.defaultDatabase,
    authSource: parsed.authSource,
    connectionType: parsed.connectionType,
    replicaSetName: parsed.replicaSetName,
    sslEnabled: parsed.sslEnabled,
    allowInvalidCertificates: parsed.allowInvalidCertificates,
    extraParams: parsed.extraParams
  };
}

export function buildUriFromForm(form: UriFormFields): string {
  const {
    srvMode,
    authMethod,
    username,
    password,
    host,
    port,
    defaultDatabase,
    authSource,
    connectionType,
    replicaSetName,
    sslEnabled,
    allowInvalidCertificates,
    extraParams
  } = form;

  let builtUri = srvMode ? 'mongodb+srv://' : 'mongodb://';

  // Add credentials for username/password and SCRAM methods
  if (
    (authMethod === 'username-password' ||
      authMethod === 'scram-sha-1' ||
      authMethod === 'scram-sha-256') &&
    username
  ) {
    builtUri += `${encodeURIComponent(username)}`;
    if (password) builtUri += `:${encodeURIComponent(password)}`;
    builtUri += '@';
  } else if (authMethod === 'oidc' && username) {
    // OIDC's username is the hint for the identity provider. There is never a password.
    builtUri += `${encodeURIComponent(username)}@`;
  }

  builtUri += srvMode ? host : `${host}:${port}`;
  if (defaultDatabase) builtUri += `/${defaultDatabase}`;

  const params: string[] = [];

  // Always include authSource when using auth — the driver defaults to the
  // database in the URI path (not 'admin') when authSource is omitted.
  if (
    (authMethod === 'username-password' ||
      authMethod === 'scram-sha-1' ||
      authMethod === 'scram-sha-256') &&
    authSource
  ) {
    params.push(`authSource=${encodeURIComponent(authSource)}`);
  }

  // Auth mechanism for SCRAM (username-password lets driver auto-negotiate)
  if (authMethod === 'scram-sha-1') {
    params.push('authMechanism=SCRAM-SHA-1');
  } else if (authMethod === 'scram-sha-256') {
    params.push('authMechanism=SCRAM-SHA-256');
  } else if (authMethod === 'oidc') {
    // No `authSource`: the sidecar sets `$external`, the only source this mechanism takes.
    params.push('authMechanism=MONGODB-OIDC');
  }

  if (connectionType === 'replica-set' && replicaSetName) {
    params.push(`replicaSet=${encodeURIComponent(replicaSetName)}`);
  }
  if (sslEnabled) {
    params.push('ssl=true');
    if (allowInvalidCertificates) params.push('tlsAllowInvalidCertificates=true');
  }
  if (extraParams) params.push(extraParams);
  if (params.length > 0) builtUri += `?${params.join('&')}`;
  return builtUri;
}

/** A cached database and its cached collections, as the name suggestions read them. */
export interface CatalogDatabase {
  name: string;
  collections: { name: string }[];
}

/** Cached database or collection names, minus the ones already listed. */
export function databaseAutocompleteOptions(
  databases: readonly CatalogDatabase[] | undefined,
  exclude: string[]
): AutocompleteOption[] {
  if (!databases) return [];
  return databases
    .filter((db) => !exclude.includes(db.name))
    .map((db) => ({
      value: db.name,
      label: db.name,
      description: `${db.collections.length} collections`
    }));
}

export function collectionAutocompleteOptions(
  databases: readonly CatalogDatabase[] | undefined,
  exclude: string[]
): AutocompleteOption[] {
  if (!databases) return [];
  return databases.flatMap((db) =>
    db.collections
      .filter((collection) => !exclude.includes(collection.name))
      .map((collection) => ({
        value: collection.name,
        label: collection.name,
        description: db.name
      }))
  );
}
