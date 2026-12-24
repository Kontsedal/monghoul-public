import {
  encryptField,
  encryptSecretV2,
  isLegacyEnvelope,
  isV2Envelope,
  tryDecryptField,
  tryDecryptSecretV2
} from './fieldEncryption';
import { getSecretKey, type SecretKeyInfo, type SecretKeySource } from './secretKey';

/**
 * Which key protects this database's secrets, and whether this launch can read them.
 *
 * | state | meaning |
 * |---|---|
 * | `keychain` | the root key is here and matches what wrote the rows. Normal. |
 * | `legacy` | no root key and none ever used. Secrets use the device-keyed envelope. |
 * | `degraded` | rows were written under a root key and this launch has not got it. |
 * | `mismatch` | a root key arrived, and it is NOT the one the rows were written under. |
 *
 * `degraded` is read-only for secrets. `mismatch` writes new secrets under the new key, never over
 * envelopes it cannot read, and runs no migration until an explicit re-key.
 */
export type SecretsState = 'keychain' | 'legacy' | 'degraded' | 'mismatch';

export interface SecretsContext {
  readonly state: SecretsState;
  readonly source: SecretKeySource;
  /** The fingerprint of the key this launch holds, not the one the database was stamped with. */
  readonly fingerprint: string | null;
  /** False only in `degraded`, which has no key to write with. */
  readonly canWriteSecrets: boolean;

  /** Encrypt for storage. Throws when `canWriteSecrets` is false — check it first. */
  encrypt(value: string, aad: string): string;

  /** Read a stored value, or null when this launch cannot. Plain text reads as itself. */
  tryDecrypt(value: string, aad: string): string | null;

  /** An envelope this launch cannot read, so an empty value on save is not taken as a clear. */
  isUnreadable(value: string, aad: string): boolean;

  /** `stored` already holds `plaintext` in the current format, so a save rewrites nothing. */
  keepsEnvelope(stored: string, plaintext: string, aad: string): boolean;
}

export type SecretsProvider = () => Promise<SecretsContext>;

export interface SecretsDeps {
  /** The legacy key material. */
  getDeviceId: () => Promise<string>;
  /** `ui_state.secret_key_id` — what the rows were written under, or null on a fresh database. */
  getStoredFingerprint: () => Promise<string | null>;
  /** Injectable for tests; defaults to the key the Tauri host sent. */
  keyInfo?: SecretKeyInfo;
}

function resolveState(key: SecretKeyInfo, storedFingerprint: string | null): SecretsState {
  if (!key.key) return storedFingerprint ? 'degraded' : 'legacy';
  if (storedFingerprint && storedFingerprint !== key.fingerprint) return 'mismatch';
  return 'keychain';
}

export function createSecretsContext(
  key: SecretKeyInfo,
  deviceId: string,
  storedFingerprint: string | null
): SecretsContext {
  const state = resolveState(key, storedFingerprint);
  const canWriteSecrets = state !== 'degraded';

  return {
    state,
    source: key.source,
    fingerprint: key.fingerprint,
    canWriteSecrets,

    encrypt(value, aad) {
      if (key.key && state !== 'degraded') return encryptSecretV2(value, key.key, aad);
      if (state === 'legacy') return encryptField(value, deviceId);
      throw new Error(
        `Refusing to write a secret while the secrets store is ${state}; check canWriteSecrets first`
      );
    },

    tryDecrypt(value, aad) {
      if (isV2Envelope(value)) {
        return key.key ? tryDecryptSecretV2(value, key.key, aad) : null;
      }
      return tryDecryptField(value, deviceId);
    },

    isUnreadable(value, aad) {
      if (value === '') return false;
      return this.tryDecrypt(value, aad) === null;
    },

    keepsEnvelope(stored, plaintext, aad) {
      if (!canWriteSecrets || stored === '' || plaintext === '') return false;
      // Plain text reads as itself, so require an envelope. A readable legacy envelope moves onto
      // the held key on save; in `mismatch` a v2 envelope never decrypts.
      const currentFormat = key.key ? isV2Envelope(stored) : isLegacyEnvelope(stored);
      return currentFormat && this.tryDecrypt(stored, aad) === plaintext;
    }
  };
}

/** Resolved once per launch, since it costs four queries; a re-key calls `invalidate`. */
export function createSecretsProvider(deps: SecretsDeps): SecretsProvider & { invalidate(): void } {
  let cached: Promise<SecretsContext> | null = null;

  const provider = (() => {
    cached ??= (async () => {
      const key = deps.keyInfo ?? getSecretKey();
      const [deviceId, storedFingerprint] = await Promise.all([
        deps.getDeviceId(),
        deps.getStoredFingerprint()
      ]);
      return createSecretsContext(key, deviceId, storedFingerprint);
      // Never cache a rejection: after `invalidate` one transient error would poison every read.
    })().catch((err) => {
      cached = null;
      throw err;
    });
    return cached;
  }) as SecretsProvider & { invalidate(): void };

  provider.invalidate = () => {
    cached = null;
  };

  return provider;
}
