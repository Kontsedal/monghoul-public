/**
 * The strict profile input the connection modal saves and tests: `MongoProfileInput` with one
 * `SecretUpdate` per secret. The form seeds from the safe view (`providerProfiles.get`), so every
 * secret box starts empty and empty means keep; a typed value is `set`, Clear is the one `clear`.
 * The server keeps a secret only where the removal rules allow, and a Test of a saved profile takes
 * kept secrets from the server's copy. Non-secret fields use the row codec's spelling with `null`
 * for unset, so an unchanged form changes no column.
 */

import type {
  MongoProfileInput,
  MongoSecretField,
  SecretUpdate
} from '@shared/providers/mongodb/mongoProfileInput';
import { stripUriPassword } from '@shared/providers/mongodb/mongoUriEndpoint';
import { buildUriFromForm, type ConnectionFormSnapshot } from '../connectionModal.helpers';
import { usesOidcSignIn } from './connectionModal.oidc';

/** The secrets the user cleared with the Clear button; an empty box keeps, a typed value sets. */
export type ClearedSecrets = ReadonlySet<MongoSecretField>;

/** The methods whose password the form's Password box holds. */
const CREDENTIAL_METHODS = new Set(['username-password', 'scram-sha-1', 'scram-sha-256']);

/** A typed value sets it, a cleared box clears it, an empty box keeps the stored value. */
function intentOf(
  value: string,
  field: MongoSecretField,
  cleared: ClearedSecrets,
  persist = true
): SecretUpdate {
  if (value !== '') return { action: 'set', value, persist };
  if (cleared.has(field)) return { action: 'clear' };
  return { action: 'keep' };
}

/**
 * The form as the strict input. `effectiveName` is the generated name when the field was empty.
 *
 * In URI mode a password typed into the string leaves the string and becomes the password's
 * `set`; in form mode the string is built without it. So no URI the modal sends carries a
 * credential, and "Save password" is the `persist` of the one `set` there is.
 */
export function buildProfileInput(
  form: ConnectionFormSnapshot,
  cleared: ClearedSecrets,
  effectiveName?: string
): MongoProfileInput {
  const isFormMode = form.connectionMode === 'form';
  // In URI mode the authentication lives in the string, so no form method applies.
  const authMethod = isFormMode ? form.authMethod : 'none';
  const usesCredentials = CREDENTIAL_METHODS.has(authMethod);
  const typedInUri = isFormMode ? undefined : stripUriPassword(form.uri);
  const uri = isFormMode ? buildUriFromForm({ ...form, password: '' }) : typedInUri!.uri;

  const savePassword = usesCredentials || !isFormMode ? form.savePassword : null;
  const passwordValue = isFormMode
    ? usesCredentials || authMethod === 'ldap'
      ? form.password
      : ''
    : (typedInUri?.password ?? '');

  // The OIDC settings go with the method, or with a connection string that names MONGODB-OIDC.
  const oidc = usesOidcSignIn(form);
  const redirectUri = form.oidcRedirectUri.trim();

  const sshUsesPassword = form.sshEnabled && form.sshAuthMethod === 'password';
  const protection = form.writeProtectionEnabled;
  const replicaSet = form.connectionType === 'replica-set';

  return {
    providerId: 'mongodb',
    name: effectiveName || form.name,
    color: form.color && form.color.trim() !== '' ? form.color : null,
    storeResultDocs: form.storeResultDocs !== 'default' ? form.storeResultDocs : null,
    writeProtection: protection
      ? {
          enabled: true,
          protectedDatabases: form.protectedDatabases.length > 0 ? form.protectedDatabases : null
        }
      : null,
    native: {
      uri,
      connectionMode: form.connectionMode,
      host: isFormMode ? form.host : null,
      port: isFormMode ? form.port : null,
      defaultDatabase: isFormMode ? form.defaultDatabase : null,
      connectionType: form.connectionType,
      replicaSetName: replicaSet ? form.replicaSetName : null,
      readPreference: replicaSet ? form.readPreference : null,
      timeout: form.timeoutMs,
      resultCap: form.resultCap || null,
      autoExplain: form.autoExplain ? null : false,
      autoRunOnOpen: form.autoRunOnOpen ? null : false,
      stageEdits: form.stageEdits ? true : null,
      autoSchemaAnalysis: form.autoSchemaAnalysis !== 'default' ? form.autoSchemaAnalysis : null,
      schemaSampleSize: form.schemaSampleSize !== 'default' ? form.schemaSampleSize : null,
      filter: {
        dbFilterMode: form.dbFilterMode,
        filteredDatabases: form.filteredDatabases,
        collectionFilterMode: form.collectionFilterMode,
        filteredCollections: form.filteredCollections,
        // The form's rules replace the stored ones; an empty list removes them.
        childFilters: form.childFilters
      },
      ssh: form.sshEnabled
        ? {
            enabled: true,
            host: form.sshHost,
            port: form.sshPort,
            username: form.sshUsername,
            authMethod: form.sshAuthMethod,
            privateKeyPath: form.sshAuthMethod === 'privateKey' ? form.sshPrivateKeyPath : null
          }
        : null,
      ssl: form.sslEnabled
        ? {
            enabled: true,
            allowInvalidCertificates: form.allowInvalidCertificates,
            caCertificatePath: form.caCertificatePath || null
          }
        : null,
      protectedCollections:
        protection && form.protectedCollections.length > 0 ? form.protectedCollections : null,
      auth: {
        authMethod,
        authSource: usesCredentials ? form.authSource : null,
        // OIDC's username is an optional hint; an empty one is not set.
        username: usesCredentials
          ? form.username
          : authMethod === 'oidc' && form.username.trim() !== ''
            ? form.username.trim()
            : null,
        savePassword,
        x509CertificatePath: authMethod === 'x509' ? form.x509CertificatePath : null,
        ldapUsername: authMethod === 'ldap' ? form.ldapUsername : null,
        kerberosServiceName: authMethod === 'kerberos' ? form.kerberosServiceName : null,
        kerberosCredentialCache: authMethod === 'kerberos' ? form.kerberosCredentialCache : null,
        // `'default'` is stored as absent, which is what makes the strategy's fallback reachable.
        kerberosCanonicalizeHostName:
          authMethod === 'kerberos' && form.kerberosCanonicalizeHostName !== 'default'
            ? form.kerberosCanonicalizeHostName
            : null,
        awsAccessKeyId: authMethod === 'aws-iam' ? form.awsAccessKeyId : null,
        // `null` is each setting's default: the default address, no trust, and stay signed in.
        oidcRedirectUri: oidc && redirectUri !== '' ? redirectUri : null,
        oidcTrustServer: oidc && form.oidcTrustServer ? true : null,
        oidcStaySignedIn: oidc && !form.oidcStaySignedIn ? false : null
      }
    },
    secrets: {
      // "Save password" off: the typed password is held for the session only.
      password: intentOf(passwordValue, 'password', cleared, savePassword !== false),
      sshPassword: intentOf(sshUsesPassword ? form.sshPassword : '', 'sshPassword', cleared),
      x509CertificatePassphrase: intentOf(
        authMethod === 'x509' ? form.x509Passphrase : '',
        'x509CertificatePassphrase',
        cleared
      ),
      awsSecretAccessKey: intentOf(
        authMethod === 'aws-iam' ? form.awsSecretAccessKey : '',
        'awsSecretAccessKey',
        cleared
      ),
      awsSessionToken: intentOf(
        authMethod === 'aws-iam' ? form.awsSessionToken : '',
        'awsSessionToken',
        cleared
      )
    }
  };
}

/**
 * Whether `next` differs from `base` in the name and the color only, and changes no secret: such
 * a save goes through `updateDisplay`, which keeps the revision and the running work. Both
 * come from `buildProfileInput`, so equal fields have one spelling.
 */
export function changesDisplayOnly(base: MongoProfileInput, next: MongoProfileInput): boolean {
  if (Object.values(next.secrets).some((update) => update.action !== 'keep')) return false;
  const rest = (input: MongoProfileInput) =>
    JSON.stringify({ ...input, name: '', color: null, secrets: null });
  return rest(base) === rest(next);
}
