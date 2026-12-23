import { normalizeChildFilters } from '@shared/tree/treeChildFilters';
import { logger } from '../platform/logger';
import type { SecretsContext } from '../platform/secrets/secrets';
// The set is owned by the rules module, not spelled again here. See its own note on why.
import { ENCRYPTED_AUTH_FIELDS } from '../providers/profile/secretRules';
import type { ConnectionData, SSHConfig } from './connectionsModel';
import { authAAD, sshPasswordAAD } from './profileSecretAAD';

/**
 * The translation between a `connections` row and `ConnectionData`. Auth, filter, ssh, ssl and
 * write-protection fields are JSON blobs whose sensitive fields are AES-256-GCM encrypted; the key
 * is the `SecretsContext`'s choice. Plain text from older versions decrypts to itself, so upgrades
 * are silent. `uri` is not encrypted on purpose: its password is removed before storage
 * (`providers/mongodb/auth/uriCredentials.ts`), so the host and port stay readable without the key.
 */

/** The `auth_config` blob as a read sees it: `ConnectionData`'s fields, with `method` renamed. */
type StoredAuthConfig = Partial<
  Pick<
    ConnectionData,
    | 'authSource'
    | 'username'
    | 'password'
    | 'savePassword'
    | 'x509CertificatePath'
    | 'x509CertificatePassphrase'
    | 'ldapUsername'
    | 'kerberosServiceName'
    | 'kerberosCredentialCache'
    | 'kerberosCanonicalizeHostName'
    | 'awsAccessKeyId'
    | 'awsSecretAccessKey'
    | 'awsSessionToken'
    | 'oidcRedirectUri'
    | 'oidcTrustServer'
    | 'oidcStaySignedIn'
    | 'proxyPassword'
    | 'tlsCertificateKeyFilePassword'
    | 'uriAwsSessionToken'
  >
> & { method?: ConnectionData['authMethod'] };

/** The `filter_config` blob as a read sees it. */
type StoredFilterConfig = Partial<
  Pick<
    ConnectionData,
    | 'dbFilterMode'
    | 'filteredDatabases'
    | 'collectionFilterMode'
    | 'filteredCollections'
    | 'childFilters'
  >
>;

export function packAuthConfig(data: Partial<ConnectionData>): Record<string, unknown> | null {
  const authConfig: Record<string, unknown> = {};
  if (data.authMethod != null) authConfig['method'] = data.authMethod;
  if (data.authSource != null) authConfig['authSource'] = data.authSource;
  if (data.username != null) authConfig['username'] = data.username;
  // `savePassword: false` means the password never reaches disk. The renderer already leaves it
  // out of the URI it builds; dropping it here too is what makes the setting true of the whole
  // row rather than of one column, so a connection saved that way cannot leak a credential
  // through the edit form's read-back either.
  if (data.password != null && data.savePassword !== false) {
    authConfig['password'] = data.password;
  }
  if (data.savePassword != null) authConfig['savePassword'] = data.savePassword;
  if (data.x509CertificatePath != null)
    authConfig['x509CertificatePath'] = data.x509CertificatePath;
  if (data.x509CertificatePassphrase != null)
    authConfig['x509CertificatePassphrase'] = data.x509CertificatePassphrase;
  if (data.ldapUsername != null) authConfig['ldapUsername'] = data.ldapUsername;
  if (data.kerberosServiceName != null)
    authConfig['kerberosServiceName'] = data.kerberosServiceName;
  if (data.kerberosCredentialCache != null)
    authConfig['kerberosCredentialCache'] = data.kerberosCredentialCache;
  if (data.kerberosCanonicalizeHostName != null)
    authConfig['kerberosCanonicalizeHostName'] = data.kerberosCanonicalizeHostName;
  if (data.awsAccessKeyId != null) authConfig['awsAccessKeyId'] = data.awsAccessKeyId;
  if (data.awsSecretAccessKey != null) authConfig['awsSecretAccessKey'] = data.awsSecretAccessKey;
  if (data.awsSessionToken != null) authConfig['awsSessionToken'] = data.awsSessionToken;
  // The OIDC settings hold no secret. The access token stays in the sidecar's memory, and the
  // refresh token "Stay signed in" keeps is in its own kv row (`oidcStoredSignIns.ts`).
  if (data.oidcRedirectUri != null) authConfig['oidcRedirectUri'] = data.oidcRedirectUri;
  if (data.oidcTrustServer != null) authConfig['oidcTrustServer'] = data.oidcTrustServer;
  if (data.oidcStaySignedIn != null) authConfig['oidcStaySignedIn'] = data.oidcStaySignedIn;
  // The URI's option-borne passwords. `savePassword` does NOT gate these: it is the setting for
  // the credential the app can ask for again, and nothing prompts for a proxy password, so
  // dropping one would break the connection with no way back. `NO_PROMPT_RECOVERY` in
  // `providers/profile/secretRules.ts` is the same reasoning applied to a launch that cannot write.
  if (data.proxyPassword != null) authConfig['proxyPassword'] = data.proxyPassword;
  if (data.tlsCertificateKeyFilePassword != null) {
    authConfig['tlsCertificateKeyFilePassword'] = data.tlsCertificateKeyFilePassword;
  }
  if (data.uriAwsSessionToken != null) authConfig['uriAwsSessionToken'] = data.uriAwsSessionToken;

  return Object.keys(authConfig).length > 0 ? authConfig : null;
}

/**
 * The `filter_config` blob of a write. The child rules (`@shared/tree/treeChildFilters`) come from the
 * write when it carries them, else from `stored`, the row's blob before the write: the connection
 * form has no field for them yet, so its save keeps them.
 */
export function packFilterConfig(
  data: Partial<ConnectionData>,
  stored?: unknown
): Record<string, unknown> | null {
  const filterConfig: Record<string, unknown> = {};
  if (data.dbFilterMode != null) filterConfig['dbFilterMode'] = data.dbFilterMode;
  if (data.filteredDatabases != null) filterConfig['filteredDatabases'] = data.filteredDatabases;
  if (data.collectionFilterMode != null)
    filterConfig['collectionFilterMode'] = data.collectionFilterMode;
  if (data.filteredCollections != null)
    filterConfig['filteredCollections'] = data.filteredCollections;
  const rules =
    data.childFilters ??
    normalizeChildFilters((stored as Record<string, unknown> | null | undefined)?.['childFilters']);
  if (rules.length > 0) filterConfig['childFilters'] = rules;

  return Object.keys(filterConfig).length > 0 ? filterConfig : null;
}

/**
 * Encrypt the secret auth fields, or drop them when this launch may not write a secret.
 *
 * Dropping rather than throwing is deliberate. In the degraded and mismatched key states the user
 * can still add and edit connections — refusing the whole save because one field is a secret would
 * make the app unusable over a missing keychain. What they cannot do is PERSIST a new credential,
 * because writing it under the weaker key is the thing this design exists to prevent.
 *
 * The connection then behaves exactly like one saved with "Save password" off: the URI names a
 * user and carries no credential, `PasswordRequiredError` fires, and the renderer prompts.
 */
export function encryptAuthFields(
  authConfig: Record<string, unknown>,
  secrets: SecretsContext,
  id: string
): void {
  for (const field of ENCRYPTED_AUTH_FIELDS) {
    if (!authConfig[field] || typeof authConfig[field] !== 'string') continue;
    if (!secrets.canWriteSecrets) {
      logger.warn(
        { connectionId: id, field, state: secrets.state },
        'Secrets are read-only this launch; the credential was not written to disk'
      );
      delete authConfig[field];
      continue;
    }
    authConfig[field] = secrets.encrypt(authConfig[field], authAAD(field, id));
  }
}

/**
 * One unreadable secret must not take the whole list with it.
 *
 * Every read of a connection goes through here, the profile view (`providerProfiles.get`) and
 * the MCP `profile_list` included. Letting the decrypt throw means a single row encrypted under
 * another device's id hides every healthy connection behind a crypto error, and the obvious remedy
 * is unreachable: a delete and an edit both read the connection first, so the bad row could be
 * neither removed nor renamed from inside the app.
 */
function decryptAuthFields(
  authConfig: StoredAuthConfig,
  secrets: SecretsContext,
  id: string
): void {
  for (const field of ENCRYPTED_AUTH_FIELDS) {
    if (authConfig[field] && typeof authConfig[field] === 'string') {
      const plain = secrets.tryDecrypt(authConfig[field], authAAD(field, id));
      if (plain === null) {
        logger.warn(
          { connectionId: id, field },
          'Stored credential could not be decrypted with this device key; treating it as empty'
        );
      }
      authConfig[field] = plain ?? '';
    }
  }
}

export function encryptSshPassword(
  sshConfig: Partial<SSHConfig> | null | undefined,
  secrets: SecretsContext,
  id: string
): Partial<SSHConfig> | null | undefined {
  if (!sshConfig?.['password']) return sshConfig;
  if (!secrets.canWriteSecrets) {
    logger.warn(
      { connectionId: id, field: 'sshPassword', state: secrets.state },
      'Secrets are read-only this launch; the SSH password was not written to disk'
    );
    const { password: _dropped, ...rest } = sshConfig;
    return rest;
  }
  const aad = sshPasswordAAD(id);
  return { ...sshConfig, password: secrets.encrypt(sshConfig['password'], aad) };
}

function decryptSshPassword(
  sshConfig: Partial<SSHConfig> | null | undefined,
  secrets: SecretsContext,
  id: string
): Partial<SSHConfig> | null | undefined {
  if (!sshConfig?.['password']) return sshConfig;
  const plain = secrets.tryDecrypt(sshConfig['password'], sshPasswordAAD(id));
  if (plain === null) {
    logger.warn(
      { connectionId: id, field: 'sshPassword' },
      'Stored credential could not be decrypted with this device key; treating it as empty'
    );
  }
  return { ...sshConfig, password: plain ?? '' };
}

/** The stored child rules as a field, or nothing when the blob holds none (an old value). */
function childFiltersOf(filterConfig: StoredFilterConfig): Pick<ConnectionData, 'childFilters'> {
  const rules = normalizeChildFilters(filterConfig['childFilters']);
  return rules.length > 0 ? { childFilters: rules } : {};
}

/**
 * Convert a database row to the flat `ConnectionData` interface: unpacks `authConfig` and
 * `filterConfig`, and decrypts sensitive fields.
 */
export function toConnectionData(
  // biome-ignore lint/suspicious/noExplicitAny: nullable row columns pass through to `ConnectionData`'s optional fields, so the row type does not fit it
  conn: any,
  secrets: SecretsContext
): ConnectionData {
  const authConfig = (conn.authConfig ?? {}) as StoredAuthConfig;
  decryptAuthFields(authConfig, secrets, conn.id);
  const sshConfig = decryptSshPassword(conn.sshConfig, secrets, conn.id);
  const filterConfig = (conn.filterConfig ?? {}) as StoredFilterConfig;

  return {
    id: conn.id,
    configRevision: conn.configRevision,
    name: conn.name,
    uri: conn.uri,
    color: conn.color,
    timeout: conn.timeout,
    connectionMode: conn.connectionMode,
    host: conn.host,
    port: conn.port,
    defaultDatabase: conn.defaultDatabase,
    connectionType: conn.connectionType,
    replicaSetName: conn.replicaSetName,
    readPreference: conn.readPreference,
    resultCap: conn.resultCap ?? undefined,
    autoExplain: conn.autoExplain === 0 ? false : undefined,
    // On by default: 0 is an explicit off; an old 1 is on as no value is.
    autoRunOnOpen: conn.autoRunOnOpen === 0 ? false : undefined,
    autoSchemaAnalysis: (conn.autoSchemaAnalysis as 'on' | 'off') || undefined,
    schemaSampleSize: conn.schemaSampleSize
      ? (Number(conn.schemaSampleSize) as 50 | 100 | 500)
      : undefined,
    storeResultDocs: (conn.storeResultDocs as 'on' | 'off') || undefined,
    // Off by default: only a stored 1 is on.
    stageEdits: conn.stageEdits === 1 ? true : undefined,

    authMethod: authConfig['method'],
    authSource: authConfig['authSource'],
    username: authConfig['username'],
    password: authConfig['password'],
    savePassword: authConfig['savePassword'],
    x509CertificatePath: authConfig['x509CertificatePath'],
    x509CertificatePassphrase: authConfig['x509CertificatePassphrase'],
    ldapUsername: authConfig['ldapUsername'],
    kerberosServiceName: authConfig['kerberosServiceName'],
    kerberosCredentialCache: authConfig['kerberosCredentialCache'],
    kerberosCanonicalizeHostName: authConfig['kerberosCanonicalizeHostName'],
    awsAccessKeyId: authConfig['awsAccessKeyId'],
    awsSecretAccessKey: authConfig['awsSecretAccessKey'],
    awsSessionToken: authConfig['awsSessionToken'],
    oidcRedirectUri: authConfig['oidcRedirectUri'],
    oidcTrustServer: authConfig['oidcTrustServer'],
    oidcStaySignedIn: authConfig['oidcStaySignedIn'],
    proxyPassword: authConfig['proxyPassword'],
    tlsCertificateKeyFilePassword: authConfig['tlsCertificateKeyFilePassword'],
    uriAwsSessionToken: authConfig['uriAwsSessionToken'],

    dbFilterMode: filterConfig['dbFilterMode'],
    filteredDatabases: filterConfig['filteredDatabases'],
    collectionFilterMode: filterConfig['collectionFilterMode'],
    filteredCollections: filterConfig['filteredCollections'],
    ...childFiltersOf(filterConfig),

    sshConfig: (sshConfig as ConnectionData['sshConfig']) ?? undefined,
    sslConfig: conn.sslConfig,
    writeProtection: conn.writeProtection,

    serverVersion: conn.serverVersion ?? undefined
  };
}
