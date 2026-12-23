/**
 * The MongoDB profile input and its mapping to and from the modal's payload. One strict object; a
 * non-secret field is `null` when unset, and each typed secret has an intent: absent is `keep`,
 * empty is `clear`, a value is `set`. `set` with `persist: false` holds a session password. A safe
 * read answers each secret's presence only (`MongoProfileView`).
 */

import {
  type AuthMethod,
  type ConnectionData,
  type ConnectionOverrideInput,
  type ConnectionType,
  clearDefaultOverrides,
  type KerberosCanonicalization,
  type ReadPreference,
  type SchemaSampleSize,
  type SSHConfig,
  type SSLConfig,
  type StoreResultDocs,
  type TreeChildFilter
} from '../../connectionTypes';
import type { ClickhouseProfileView } from '../clickhouse/clickhouseProfile';
import type { PostgresqlProfileView } from '../postgresql/postgresqlProfile';
import type { SecretPresence, SecretUpdate } from '../providerTypes';
import type { RedisProfileView } from '../redis/redisProfile';
import type { SqliteProfileView } from '../sqlite/sqliteProfile';

/** Each provider's profile input uses it, so it lives in `providerTypes.ts`. */
export type { SecretUpdate } from '../providerTypes';

/** The secrets of a MongoDB profile that the user types. */
export const MONGO_SECRET_FIELDS = [
  'password',
  'sshPassword',
  'x509CertificatePassphrase',
  'awsSecretAccessKey',
  'awsSessionToken'
] as const;
export type MongoSecretField = (typeof MONGO_SECRET_FIELDS)[number];

/** Each provider's profile view uses it, so it lives in `providerTypes.ts`. */
export type { SecretPresence } from '../providerTypes';

export interface MongoProfileInput {
  providerId: 'mongodb';
  name: string;
  color: string | null;
  storeResultDocs: StoreResultDocs | null;
  /** Write protection's common part; the collections are native (`native.protectedCollections`). */
  writeProtection: { enabled: boolean; protectedDatabases: string[] | null } | null;
  native: {
    uri: string;
    connectionMode: 'uri' | 'form' | null;
    host: string | null;
    port: number | null;
    defaultDatabase: string | null;
    connectionType: ConnectionType | null;
    replicaSetName: string | null;
    readPreference: ReadPreference | null;
    timeout: number | null;
    resultCap: number | null;
    autoExplain: boolean | null;
    autoRunOnOpen: boolean | null;
    autoSchemaAnalysis: 'on' | 'off' | null;
    schemaSampleSize: SchemaSampleSize | null;
    /** Stage edits: `true` is on; `null` is off, the default. */
    stageEdits: boolean | null;
    filter: {
      dbFilterMode: 'ignore' | 'allow' | null;
      filteredDatabases: string[] | null;
      collectionFilterMode: 'ignore' | 'allow' | null;
      filteredCollections: string[] | null;
      /**
       * Collection rules per database. Absent or `null` keeps the stored ones; `[]` removes them.
       */
      childFilters?: TreeChildFilter[] | null;
    };
    ssh: {
      enabled: boolean;
      host: string;
      port: number;
      username: string;
      authMethod: 'password' | 'privateKey';
      privateKeyPath: string | null;
    } | null;
    ssl: {
      enabled: boolean;
      allowInvalidCertificates: boolean;
      caCertificatePath: string | null;
    } | null;
    protectedCollections: string[] | null;
    auth: {
      authMethod: AuthMethod | null;
      authSource: string | null;
      username: string | null;
      /** Whether the password is stored; a `set` password's `persist` must match. */
      savePassword: boolean | null;
      x509CertificatePath: string | null;
      ldapUsername: string | null;
      kerberosServiceName: string | null;
      kerberosCredentialCache: string | null;
      kerberosCanonicalizeHostName: KerberosCanonicalization | null;
      awsAccessKeyId: string | null;
      /** OIDC: `null` means `OIDC_DEFAULT_REDIRECT_URI` (`@shared/oidcSignIn`). */
      oidcRedirectUri: string | null;
      /** OIDC: the server may receive the token although its host is not on the default list. */
      oidcTrustServer: boolean | null;
      /** OIDC: keep the sign-in; `null` means on. Stored and carried, not yet acted on. */
      oidcStaySignedIn: boolean | null;
    };
  };
  secrets: Record<MongoSecretField, SecretUpdate>;
}

/** The modal's payload: profile fields with plain secrets, minus option-borne passwords. */
export type MongoProfilePayload = Omit<
  ConnectionData,
  | 'id'
  | 'databases'
  | 'configRevision'
  | 'serverVersion'
  | 'folderId'
  | 'proxyPassword'
  | 'tlsCertificateKeyFilePassword'
  | 'uriAwsSessionToken'
>;

const orNull = <T>(value: T | undefined): T | null => (value === undefined ? null : value);

/** An absent secret keeps the stored one, an empty one clears it, a value sets it. */
function toSecret(value: string | undefined, persist: boolean): SecretUpdate {
  if (value === undefined) return { action: 'keep' };
  if (value === '') return { action: 'clear' };
  return { action: 'set', value, persist };
}

/** The secrets the input keeps with the `keep` intent. */
export function keptSecrets(input: MongoProfileInput): MongoSecretField[] {
  return MONGO_SECRET_FIELDS.filter((field) => input.secrets[field].action === 'keep');
}

/** The secrets the input removes with the `clear` intent. */
export function clearedSecrets(input: MongoProfileInput): MongoSecretField[] {
  return MONGO_SECRET_FIELDS.filter((field) => input.secrets[field].action === 'clear');
}

/** A `set` with `persist: false` holds it, `clear` forgets it, `undefined` leaves it. */
export function sessionPasswordOf(input: MongoProfileInput): string | null | undefined {
  const update = input.secrets.password;
  if (update.action === 'set' && !update.persist) return update.value;
  if (update.action === 'clear') return null;
  return undefined;
}

function fromSecret(update: SecretUpdate): string | undefined {
  if (update.action === 'keep') return undefined;
  if (update.action === 'clear') return '';
  return update.value;
}

/** The payload as the strict input; `'default'` overrides mean unset. */
export function toMongoProfileInput(
  wire: Omit<MongoProfilePayload, keyof ConnectionOverrideInput> &
    ConnectionOverrideInput & {
      proxyPassword?: string;
      tlsCertificateKeyFilePassword?: string;
      uriAwsSessionToken?: string;
    }
): MongoProfileInput {
  const payload = clearDefaultOverrides(wire);
  const ssh = payload.sshConfig;
  const ssl = payload.sslConfig;
  const protection = payload.writeProtection;
  return {
    providerId: 'mongodb',
    name: payload.name,
    color: orNull(payload.color),
    storeResultDocs: orNull(payload.storeResultDocs),
    writeProtection: protection
      ? { enabled: protection.enabled, protectedDatabases: orNull(protection.protectedDatabases) }
      : null,
    native: {
      uri: payload.uri,
      connectionMode: orNull(payload.connectionMode),
      host: orNull(payload.host),
      port: orNull(payload.port),
      defaultDatabase: orNull(payload.defaultDatabase),
      connectionType: orNull(payload.connectionType),
      replicaSetName: orNull(payload.replicaSetName),
      readPreference: orNull(payload.readPreference),
      timeout: orNull(payload.timeout),
      resultCap: orNull(payload.resultCap),
      autoExplain: orNull(payload.autoExplain),
      autoRunOnOpen: orNull(payload.autoRunOnOpen),
      autoSchemaAnalysis: orNull(payload.autoSchemaAnalysis),
      schemaSampleSize: orNull(payload.schemaSampleSize),
      stageEdits: payload.stageEdits === true ? true : null,
      filter: {
        dbFilterMode: orNull(payload.dbFilterMode),
        filteredDatabases: orNull(payload.filteredDatabases),
        collectionFilterMode: orNull(payload.collectionFilterMode),
        filteredCollections: orNull(payload.filteredCollections),
        childFilters: orNull(payload.childFilters)
      },
      ssh: ssh
        ? {
            enabled: ssh.enabled,
            host: ssh.host,
            port: ssh.port,
            username: ssh.username,
            authMethod: ssh.authMethod,
            privateKeyPath: orNull(ssh.privateKeyPath)
          }
        : null,
      ssl: ssl
        ? {
            enabled: ssl.enabled,
            allowInvalidCertificates: ssl.allowInvalidCertificates,
            caCertificatePath: orNull(ssl.caCertificatePath)
          }
        : null,
      protectedCollections: protection ? orNull(protection.protectedCollections) : null,
      auth: {
        authMethod: orNull(payload.authMethod),
        authSource: orNull(payload.authSource),
        username: orNull(payload.username),
        savePassword: orNull(payload.savePassword),
        x509CertificatePath: orNull(payload.x509CertificatePath),
        ldapUsername: orNull(payload.ldapUsername),
        kerberosServiceName: orNull(payload.kerberosServiceName),
        kerberosCredentialCache: orNull(payload.kerberosCredentialCache),
        kerberosCanonicalizeHostName: orNull(payload.kerberosCanonicalizeHostName),
        awsAccessKeyId: orNull(payload.awsAccessKeyId),
        oidcRedirectUri: orNull(payload.oidcRedirectUri),
        oidcTrustServer: orNull(payload.oidcTrustServer),
        oidcStaySignedIn: orNull(payload.oidcStaySignedIn)
      }
    },
    secrets: {
      password: toSecret(payload.password, payload.savePassword !== false),
      sshPassword: toSecret(ssh?.password, true),
      x509CertificatePassphrase: toSecret(payload.x509CertificatePassphrase, true),
      awsSecretAccessKey: toSecret(payload.awsSecretAccessKey, true),
      awsSessionToken: toSecret(payload.awsSessionToken, true)
    }
  };
}

/**
 * Copy the non-null entries. Every key is named, so a new `ConnectionData` field fails the
 * typecheck.
 */
function defined<T extends object>(
  fields: {
    [K in Extract<keyof T, string>]: T[K] | null | undefined;
  }
): T {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value !== null && value !== undefined) result[key] = value;
  }
  return result as T;
}

/** The strict input as today's payload: the inverse of `toMongoProfileInput`. */
export function fromMongoProfileInput(input: MongoProfileInput): MongoProfilePayload {
  const { native, secrets } = input;
  const protection = input.writeProtection;
  const ssh: SSHConfig | null = native.ssh
    ? defined<SSHConfig>({
        enabled: native.ssh.enabled,
        host: native.ssh.host,
        port: native.ssh.port,
        username: native.ssh.username,
        authMethod: native.ssh.authMethod,
        password: fromSecret(secrets.sshPassword),
        privateKeyPath: native.ssh.privateKeyPath,
        // A save never carries a host key: only a trust writes one.
        hostKey: null
      })
    : null;
  const ssl: SSLConfig | null = native.ssl
    ? defined<SSLConfig>({
        enabled: native.ssl.enabled,
        allowInvalidCertificates: native.ssl.allowInvalidCertificates,
        caCertificatePath: native.ssl.caCertificatePath
      })
    : null;
  return defined<MongoProfilePayload>({
    name: input.name,
    uri: native.uri,
    color: input.color,
    timeout: native.timeout,
    dbFilterMode: native.filter.dbFilterMode,
    filteredDatabases: native.filter.filteredDatabases,
    collectionFilterMode: native.filter.collectionFilterMode,
    filteredCollections: native.filter.filteredCollections,
    childFilters: native.filter.childFilters,
    connectionMode: native.connectionMode,
    sshConfig: ssh,
    sslConfig: ssl,
    authMethod: native.auth.authMethod,
    authSource: native.auth.authSource,
    username: native.auth.username,
    password: fromSecret(secrets.password),
    savePassword: native.auth.savePassword,
    x509CertificatePath: native.auth.x509CertificatePath,
    x509CertificatePassphrase: fromSecret(secrets.x509CertificatePassphrase),
    ldapUsername: native.auth.ldapUsername,
    kerberosServiceName: native.auth.kerberosServiceName,
    kerberosCredentialCache: native.auth.kerberosCredentialCache,
    kerberosCanonicalizeHostName: native.auth.kerberosCanonicalizeHostName,
    awsAccessKeyId: native.auth.awsAccessKeyId,
    awsSecretAccessKey: fromSecret(secrets.awsSecretAccessKey),
    awsSessionToken: fromSecret(secrets.awsSessionToken),
    oidcRedirectUri: native.auth.oidcRedirectUri,
    oidcTrustServer: native.auth.oidcTrustServer,
    oidcStaySignedIn: native.auth.oidcStaySignedIn,
    connectionType: native.connectionType,
    replicaSetName: native.replicaSetName,
    readPreference: native.readPreference,
    resultCap: native.resultCap,
    autoExplain: native.autoExplain,
    autoRunOnOpen: native.autoRunOnOpen,
    autoSchemaAnalysis: native.autoSchemaAnalysis,
    storeResultDocs: input.storeResultDocs,
    schemaSampleSize: native.schemaSampleSize,
    stageEdits: native.stageEdits === true ? true : null,
    writeProtection: protection
      ? defined<NonNullable<ConnectionData['writeProtection']>>({
          enabled: protection.enabled,
          protectedDatabases: protection.protectedDatabases,
          protectedCollections: native.protectedCollections
        })
      : null,
    host: native.host,
    port: native.port,
    defaultDatabase: native.defaultDatabase
  });
}

/** A profile as every list shows it: no configuration and no secret. */
export interface ProfileSummary {
  id: string;
  providerId: string;
  name: string;
  color: string | null;
  sortOrder: number;
  configRevision: number;
  /** `credentials-required`: a PostgreSQL profile waiting for a typed password. */
  availability: 'available' | 'unsupported' | 'credentials-required';
}

/**
 * A profile as `providerProfiles.get` answers it: secrets as presence, the revision, the SSH key.
 */
export interface MongoProfileView {
  id: string;
  providerId: 'mongodb';
  availability: 'available';
  configRevision: number;
  profile: Omit<MongoProfileInput, 'secrets'>;
  secrets: Record<MongoSecretField, SecretPresence>;
  sshHostKey: NonNullable<SSHConfig['hostKey']> | null;
  /** The server version the catalog last read, or `null` before the first read. */
  serverVersion: string | null;
}

/** The payload fields that hold a secret value: a profile record leaves them out. */
type SecretPayloadField =
  'password' | 'x509CertificatePassphrase' | 'awsSecretAccessKey' | 'awsSessionToken';

/**
 * The renderer's profile: the view's configuration, id, revision and server version, no secrets.
 */
export type MongoProfileRecord = Omit<MongoProfilePayload, SecretPayloadField | 'sshConfig'> & {
  id: string;
  configRevision: number;
  serverVersion?: string;
  sshConfig?: Omit<SSHConfig, 'password'>;
};

/** A profile of a provider this build does not register: its identity only. */
interface UnavailableProfileView {
  id: string;
  providerId: string;
  availability: 'unsupported';
  configRevision: number;
  name: string;
  color: string | null;
}

export type ProfileView =
  | MongoProfileView
  | PostgresqlProfileView
  | ClickhouseProfileView
  | SqliteProfileView
  | RedisProfileView
  | UnavailableProfileView;

/** What a profile delete does with the profile's favorites. */
export type FavoritesChoice = 'keep' | { moveTo: string };
