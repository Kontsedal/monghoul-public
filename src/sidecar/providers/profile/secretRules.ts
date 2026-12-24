/**
 * Which stored secret survives a save, and which save is refused; `connectionsRepository.ts`
 * applies them. Rule order matters: a wrong rule destroys a credential or revives a removed one.
 */

// From `shared/`: the model's re-export would close an import cycle.
import type { ConnectionData } from '../../../shared/connectionTypes';
import { secretAAD } from '../../platform/secrets/fieldEncryption';
import type { SecretsContext } from '../../platform/secrets/secrets';
import {
  ownsUriOptionSecret,
  stripUriOptionSecrets,
  stripUriPassword,
  URI_OPTION_SECRET_NAMES,
  type UriOptionSecret
} from '../mongodb/auth/uriCredentials';

/** The encrypted auth fields. Serialization, the secrets sweep and the rules here all read it. */
export const ENCRYPTED_AUTH_FIELDS = [
  'password',
  'x509CertificatePassphrase',
  'awsSecretAccessKey',
  'awsSessionToken',
  'proxyPassword',
  'tlsCertificateKeyFilePassword',
  'uriAwsSessionToken'
] as const;

/** True for the three fields that hold a secret the URI carried as an option. */
function isUriOptionSecret(field: string): field is UriOptionSecret {
  return (URI_OPTION_SECRET_NAMES as readonly string[]).includes(field);
}

/** Each encrypted field's auth methods; a field no method uses is cleared, even read-only. */
const FIELD_AUTH_METHODS: Record<(typeof ENCRYPTED_AUTH_FIELDS)[number], readonly string[]> = {
  password: ['username-password', 'scram-sha-1', 'scram-sha-256', 'ldap'],
  x509CertificatePassphrase: ['x509'],
  awsSecretAccessKey: ['aws-iam'],
  awsSessionToken: ['aws-iam'],
  // Option secrets belong to no method (rule 1d clears them). So does `uriAwsSessionToken`, since a
  // URI-mode save sends `authMethod: 'none'`.
  proxyPassword: [],
  tlsCertificateKeyFilePassword: [],
  uriAwsSessionToken: []
};

/** Secrets no prompt can recover, so a launch that cannot write refuses the save instead. */
const NO_PROMPT_RECOVERY = [
  'x509CertificatePassphrase',
  'awsSecretAccessKey',
  'awsSessionToken',
  'proxyPassword',
  'tlsCertificateKeyFilePassword',
  'uriAwsSessionToken'
] as const;

/** Refuse a save that would drop a newly typed secret; a rename still works without a keychain. */
export function assertWritableSecrets(
  data: Partial<ConnectionData>,
  existingAuth: Record<string, unknown> | null | undefined,
  existingSsh: Record<string, unknown> | null | undefined,
  secrets: SecretsContext,
  id: string
): void {
  if (secrets.canWriteSecrets) return;

  const isNew = (incoming: unknown, stored: unknown, aad: string): boolean => {
    if (typeof incoming !== 'string' || incoming === '') return false;
    if (typeof stored !== 'string' || stored === '') return true;
    return secrets.tryDecrypt(stored, aad) !== incoming;
  };

  const blocked = NO_PROMPT_RECOVERY.filter((field) =>
    isNew(
      (data as Record<string, unknown>)[field],
      existingAuth?.[field],
      secretAAD('connections', 'auth_config', field, id)
    )
  );

  const sshBlocked = isNew(
    data.sshConfig?.password,
    existingSsh?.['password'],
    secretAAD('connections', 'ssh_config', 'password', id)
  );

  if (blocked.length > 0 || sshBlocked) {
    throw new Error(
      'This credential cannot be saved while the stored secrets are unreadable. Restart with your system keychain available and try again.'
    );
  }
}

/** Split the password out of the URI; `data.password` wins over a stale URI copy. */
export function splitUriCredential(data: {
  uri: string;
  password?: string;
  savePassword?: boolean;
}): {
  uri: string;
  password?: string;
  optionSecrets: Partial<Record<UriOptionSecret, string>>;
} {
  const { uri: withoutUserInfo, password: fromUri } = stripUriPassword(data.uri);
  // The userinfo password comes out first: an unencoded `?` in it would look like the options.
  const { uri, secrets: optionSecrets } = stripUriOptionSecrets(withoutUserInfo);

  // Drops only the userinfo password, the one credential the app can ask for again.
  if (data.savePassword === false) return { uri, optionSecrets };
  return { uri, password: data.password ?? fromUri, optionSecrets };
}

/**
 * Keep a secret the save did not mean to remove. The rules run in this order:
 *
 * ```
 * 0.  field the save clears                   -> clear     the `clear` intent
 * 1.  password + "Save password" off          -> clear     the one unambiguous delete
 * 1b. field the auth method no longer uses    -> clear     (password exempt in URI mode)
 * 1c. server credential + another server      -> clear     a credential does not follow a repoint
 * 1d. option secret + its option is gone      -> clear     the driver refuses it without its owner
 * 1e. field absent + the save keeps it        -> preserve  the `keep` intent
 * 2.  cannot write + field absent             -> preserve  the write was suppressed, not cleared
 * 3.  password absent in URI mode             -> preserve  that mode never round-trips it
 * 3b. option secret absent                    -> preserve  nothing round-trips these
 * 4.  stored value unreadable                 -> preserve  never blank what you cannot read
 * 5.  anything else                           -> clear
 * ```
 */
export function preserveUnchangedSecrets(
  next: Record<string, unknown> | null,
  existing: Record<string, unknown> | null | undefined,
  secrets: SecretsContext,
  id: string,
  /** An empty password is not a delete: an unreadable secret reads back as `''`. */
  savePasswordOff: boolean,
  /** True in form mode, where an absent field means "this method has no password". */
  clearOnAbsent: boolean,
  /** URI mode always sends `'none'`, so `password` is exempt there (1b). */
  authMethod: string | undefined,
  /** False once the URI names another scheme, user or host, or the SSH route changed (rule 1c). */
  sameServer: boolean,
  /** The sanitised URI this save is writing, read by rule 1d for the options it still names. */
  uri: string,
  /** The fields the save keeps with the `keep` intent (rule 1e). */
  kept: readonly string[] = [],
  /** Fields with the `clear` intent (rule 0). */
  cleared: readonly string[] = []
): Record<string, unknown> | null {
  if (!existing) return next;
  let result = next;

  for (const field of ENCRYPTED_AUTH_FIELDS) {
    const stored = existing[field];
    if (typeof stored !== 'string' || stored === '') continue;

    const incoming = result?.[field];
    const absent = incoming === undefined;
    const empty = incoming === '';
    if (!absent && !empty) continue;

    // 0. Readable or not: an unreadable copy would come back with the key.
    if (cleared.includes(field)) {
      if (result && field in result) {
        result = { ...result };
        delete result[field];
      }
      continue;
    }

    // Rules 1, 1b and 1c: `storedSecretMayStay`.
    if (!storedSecretMayStay(field, { savePasswordOff, clearOnAbsent, authMethod, sameServer })) {
      continue;
    }

    // 1d. Taking the proxy out of the URI is how the user deletes its password.
    if (isUriOptionSecret(field) && !ownsUriOptionSecret(uri, field)) continue;

    // 1e. The stored envelope, byte for byte; rules 1-1d still remove a kept field.
    if (absent && kept.includes(field)) {
      result ??= {};
      result[field] = stored;
      continue;
    }

    // 2. A suppressed write arrives here as `absent`, and must not delete the secret.
    if (!secrets.canWriteSecrets && absent) {
      result ??= {};
      result[field] = stored;
      continue;
    }

    // 3. Absent means unchanged; rule 1c already checked the server.
    if (field === 'password' && absent && !clearOnAbsent) {
      result ??= {};
      result[field] = stored;
      continue;
    }

    // 3b. In both modes; rule 1d and deleting the connection remove them.
    if (isUriOptionSecret(field) && absent) {
      result ??= {};
      result[field] = stored;
      continue;
    }

    // 4. Whatever is left: never blank a value this launch could not read.
    if (secrets.isUnreadable(stored, secretAAD('connections', 'auth_config', field, id))) {
      result ??= {};
      result[field] = stored;
    }
  }

  return result;
}

/** What a save says about the stored secrets, for `storedSecretMayStay`. */
export interface SecretSave {
  savePasswordOff: boolean;
  /** True in form mode, where an absent field means "this method has no password". */
  clearOnAbsent: boolean;
  authMethod: string | undefined;
  /** False once the URI names a different scheme, user or host than the stored one. */
  sameServer: boolean;
}

/** Rules 1, 1b and 1c; false is final. A saved test reads the same answer. */
export function storedSecretMayStay(
  field: (typeof ENCRYPTED_AUTH_FIELDS)[number],
  save: SecretSave
): boolean {
  const { savePasswordOff, clearOnAbsent, authMethod, sameServer } = save;

  // 1. In every state, or the credential would come back with the key.
  if (field === 'password' && savePasswordOff) return false;

  // 1b. `password` is exempt in URI mode; option secrets fall to rule 1d.
  const methodOwnsField = !isUriOptionSecret(field) && (field !== 'password' || clearOnAbsent);
  if (
    methodOwnsField &&
    authMethod !== undefined &&
    !FIELD_AUTH_METHODS[field].includes(authMethod)
  ) {
    return false;
  }

  // 1c. Before rule 2, which would carry it to the new host. Only secrets the server receives.
  if (SERVER_CREDENTIALS.includes(field) && !sameServer) return false;
  return true;
}

/** The stored secrets the server itself receives, which rule 1c removes on a repoint. */
const SERVER_CREDENTIALS: readonly string[] = ['password', 'awsSecretAccessKey', 'awsSessionToken'];

/**
 * On or off in both, same jump host and port; rule 1c needs it, since a tunnel changes the server.
 */
export function sameSshRoute(
  next: Record<string, unknown> | null | undefined,
  existing: Record<string, unknown> | null | undefined
): boolean {
  const on = (config: Record<string, unknown> | null | undefined) => config?.['enabled'] === true;
  if (on(next) !== on(existing)) return false;
  if (!on(next)) return true;
  return (
    String(next?.['host'] ?? '').toLowerCase() === String(existing?.['host'] ?? '').toLowerCase() &&
    String(next?.['port'] ?? '') === String(existing?.['port'] ?? '')
  );
}

/** Same SSH host, port and user, so an SSH password is not carried to another box. */
export function sameSshEndpoint(
  next: Record<string, unknown> | null | undefined,
  existing: Record<string, unknown> | null | undefined
): boolean {
  if (!existing) return true;
  // The host folds case, as DNS does; the POSIX user name is case-sensitive.
  const same = (key: string, fold: boolean): boolean => {
    const read = (value: unknown): string => {
      const text = String(value ?? '');
      return fold ? text.toLowerCase() : text;
    };
    return read(next?.[key]) === read(existing[key]);
  };
  return same('host', true) && same('port', false) && same('username', false);
}

/** The same carry-forward for the one secret in `ssh_config`. */
export function preserveSshPassword(
  next: Record<string, unknown> | null | undefined,
  existing: Record<string, unknown> | null | undefined,
  secrets: SecretsContext,
  id: string,
  /** False when the save turns SSH off, or switches it to a private key. */
  stillUsesPassword: boolean,
  /** The save keeps the SSH password with the `keep` intent. */
  kept = false,
  /** The save removes the SSH password with the `clear` intent, in every state (rule 0). */
  cleared = false
): Record<string, unknown> | null | undefined {
  const stored = existing?.['password'];
  if (typeof stored !== 'string' || stored === '') return next;
  if (next?.['password']) return next;
  if (cleared) return next;
  // The user removed it. Keeping an unreadable copy would bring it back with the key.
  if (!stillUsesPassword) return next;
  // A repointed tunnel, as rule 1c.
  if (!sameSshEndpoint(next, existing)) return next;
  // Rule 1e: a kept password stays, its envelope carried, in every key state.
  if (kept && next?.['password'] === undefined) return { ...(next ?? {}), password: stored };

  // Rule 2 for the SSH password: absent in a read-only state means the write was suppressed.
  const suppressed = !secrets.canWriteSecrets && next?.['password'] === undefined;
  if (
    !suppressed &&
    !secrets.isUnreadable(stored, secretAAD('connections', 'ssh_config', 'password', id))
  ) {
    return next;
  }
  return { ...(next ?? {}), password: stored };
}
