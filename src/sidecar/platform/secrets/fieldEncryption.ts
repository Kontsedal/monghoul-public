import { createCipheriv, createDecipheriv, pbkdf2Sync, randomBytes } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const PREFIX = '$ENC$';
/**
 * The v2 envelope nests inside the legacy prefix (`$ENC$v2.<iv>$…`), so an older build fails to
 * decrypt it instead of using the ciphertext as a password: lost on a downgrade, never corrupted.
 */
const V2_MARKER = 'v2.';
export const PREFIX_V2 = `${PREFIX}${V2_MARKER}`;
const KEY_ITERATIONS = 100_000;
const SALT = 'monghoul-field-encryption';
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** PBKDF2 costs ~0.1 s per field, so the one device id's key is cached. */
let legacyKeyCache: { deviceId: string; key: Buffer } | null = null;

function deriveKey(deviceId: string): Buffer {
  if (legacyKeyCache?.deviceId === deviceId) return legacyKeyCache.key;
  const key = pbkdf2Sync(deviceId, SALT, KEY_ITERATIONS, 32, 'sha256');
  legacyKeyCache = { deviceId, key };
  return key;
}

export function encryptField(value: string, deviceId: string): string {
  const key = deriveKey(deviceId);
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${PREFIX}${iv.toString('base64')}$${authTag.toString('base64')}$${encrypted.toString('base64')}`;
}

/** Null when this device's key cannot read it; a throw would hide every connection. */
export function tryDecryptField(value: string, deviceId: string): string | null {
  try {
    return decryptField(value, deviceId);
  } catch {
    return null;
  }
}

export function decryptField(value: string, deviceId: string): string {
  if (!value.startsWith(PREFIX)) return value; // plain text (not yet encrypted)
  // A v2 envelope needs the keychain key; refuse instead of failing authentication.
  if (value.startsWith(PREFIX_V2)) {
    throw new Error('Value is a keychain-keyed envelope and cannot be read with the device key');
  }
  const parts = value.slice(PREFIX.length).split('$');
  if (parts.length !== 3) return value;
  const [ivB64, tagB64, dataB64] = parts;
  const key = deriveKey(deviceId);
  const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(ivB64!, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64!, 'base64'));
  return decipher.update(Buffer.from(dataB64!, 'base64')) + decipher.final('utf8');
}

/** Binds a ciphertext to its exact field, so one cannot be moved into another. */
export function secretAAD(
  table: string,
  column: string,
  field: string,
  rowId: string | number
): string {
  return `${table}.${column}.${field}.${rowId}`;
}

export function encryptSecretV2(value: string, key: Buffer, aad: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${PREFIX_V2}${iv.toString('base64')}$${authTag.toString('base64')}$${encrypted.toString('base64')}`;
}

/** True when the value carries the keychain-keyed envelope. */
export function isV2Envelope(value: string): boolean {
  return value.startsWith(PREFIX_V2);
}

/** The old envelope only: `PREFIX_V2` also starts with `PREFIX`. */
export function isLegacyEnvelope(value: string): boolean {
  return value.startsWith(PREFIX) && !value.startsWith(PREFIX_V2);
}

/**
 * Canonical base64 of an expected length, or null. `allowEmpty` for the payload only: AES-GCM of
 * `''` is zero bytes with a valid tag.
 */
function strictBase64(
  part: string | undefined,
  expectedBytes?: number,
  allowEmpty = false
): Buffer | null {
  if (part === undefined) return null;
  if (part === '') return allowEmpty ? Buffer.alloc(0) : null;
  const buf = Buffer.from(part, 'base64');
  if (buf.toString('base64') !== part) return null;
  if (expectedBytes !== undefined && buf.length !== expectedBytes) return null;
  return buf;
}

/**
 * Null for any failure: wrong key, tampering, another install, malformed. A malformed v2 value is
 * never passed through as plaintext.
 */
export function tryDecryptSecretV2(value: string, key: Buffer, aad: string): string | null {
  if (!value.startsWith(PREFIX_V2)) return null;

  const parts = value.slice(PREFIX_V2.length).split('$');
  if (parts.length !== 3) return null;

  const iv = strictBase64(parts[0], IV_BYTES);
  const tag = strictBase64(parts[1], TAG_BYTES);
  const data = strictBase64(parts[2], undefined, true);
  if (!iv || !tag || !data) return null;

  try {
    const decipher = createDecipheriv(ALGORITHM, key, iv);
    decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(tag);
    return decipher.update(data) + decipher.final('utf8');
  } catch {
    return null;
  }
}
