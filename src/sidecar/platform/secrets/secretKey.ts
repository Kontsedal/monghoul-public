import { createHash } from 'node:crypto';
import { logger } from '../logger';
import { capturedSecretKeyEnv } from './secretKeyEnv';

/**
 * The root key for secrets at rest. The Tauri host reads or creates it in the OS keychain and
 * passes it in `MONGHOUL_SECRET_KEY`; the sidecar never talks to the keychain. Workers must never
 * see it, so `secretKeyEnv.ts` removes it from the env at import.
 */

export type SecretKeySource = 'keychain' | 'devfile' | 'env' | 'none';

export interface SecretKeyInfo {
  /** The 32-byte AES key, or null when no usable key reached this process. */
  key: Buffer | null;
  source: SecretKeySource;
  /** SHA-256 of the key, first 32 hex characters. Safe to store and to log. */
  fingerprint: string | null;
}

const ENV_KEY = 'MONGHOUL_SECRET_KEY';
const KEY_BYTES = 32;

const NO_KEY: SecretKeyInfo = { key: null, source: 'none', fingerprint: null };

let cached: SecretKeyInfo | null = null;

/** The key's fingerprint: what gets stored in `ui_state.secret_key_id` and written to the log. */
export function fingerprintOf(key: Buffer): string {
  return createHash('sha256').update(key).digest('hex').slice(0, 32);
}

/** Strict: anything but canonical base64 of 32 bytes is absent, never a near-miss key. */
function decodeKey(raw: string): Buffer | null {
  const trimmed = raw.trim();
  if (trimmed === '') return null;

  // Lenient decoding never throws, so re-encode and compare.
  const decoded = Buffer.from(trimmed, 'base64');
  if (decoded.length !== KEY_BYTES) return null;
  if (decoded.toString('base64') !== trimmed) return null;
  return decoded;
}

function readSource(raw: string | undefined): SecretKeySource {
  return raw === 'keychain' || raw === 'devfile' ? raw : 'env';
}

function read(): SecretKeyInfo {
  // The label comes from the capture, or every key would report as `env`.
  const { raw, source: rawSource } = capturedSecretKeyEnv();
  const source = readSource(rawSource);

  if (raw === undefined) return NO_KEY;
  const key = decodeKey(raw);
  if (!key) {
    logger.error(
      { source },
      `${ENV_KEY} is set but is not canonical base64 of ${KEY_BYTES} bytes; ignoring it and running with reduced protection`
    );
    return NO_KEY;
  }

  const fingerprint = fingerprintOf(key);
  logger.info({ source, fingerprint }, 'Secrets root key loaded');
  return { key, source, fingerprint };
}

/** The root key for this launch. Reads the environment once, then answers from cache. */
export function getSecretKey(): SecretKeyInfo {
  cached ??= read();
  return cached;
}

/** Resolve now, so source and fingerprint are logged at boot; others use `getSecretKey()`. */
export function initSecretKey(): SecretKeyInfo {
  return getSecretKey();
}

/** Tests only: the env is read once per process. */
export function __setSecretKeyForTests(info: SecretKeyInfo | null): void {
  cached = info;
}
