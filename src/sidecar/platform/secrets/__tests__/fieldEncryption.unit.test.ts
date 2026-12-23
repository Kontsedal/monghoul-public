import { describe, expect, it } from 'bun:test';
import { randomBytes } from 'node:crypto';
import {
  decryptField,
  encryptField,
  encryptSecretV2,
  isLegacyEnvelope,
  isV2Envelope,
  PREFIX_V2,
  tryDecryptSecretV2
} from '@sidecar/platform/secrets/fieldEncryption';

/**
 * Connection passwords, SSH passwords and Atlas private keys go into SQLite through this pair.
 * Two properties carry the design and neither is obvious from the signature:
 *
 *  1. The "device id" is the key. It is NOT a hardware identity: `ensureDeviceId()` mints a
 *     `crypto.randomUUID()` and stores it in `ui_state.device_id` in the SAME database file, so
 *     the key travels with the data. What it protects against is a leaked `connections` table
 *     without its `ui_state` row, not a copied app-data directory.
 *  2. `decryptField` PASSES UNPREFIXED VALUES THROUGH. That is the migration path for rows
 *     written before encryption existed, and it means a plaintext leak reads as a success.
 *
 * AES-256-GCM is authenticated, so tampering has to be rejected rather than silently producing
 * garbage. The tamper cases below prove the auth tag is actually checked.
 */

const DEVICE = 'device-1111-2222-3333';
const OTHER_DEVICE = 'device-9999-8888-7777';

describe('field encryption', () => {
  describe('round trip', () => {
    it('recovers the original value', () => {
      expect(decryptField(encryptField('hunter2', DEVICE), DEVICE)).toBe('hunter2');
    });

    it('recovers a value containing the $ delimiter used by the envelope', () => {
      const secret = 'p$a$s$s';

      expect(decryptField(encryptField(secret, DEVICE), DEVICE)).toBe(secret);
    });

    it('recovers a value that itself looks like an encrypted envelope', () => {
      const secret = '$ENC$aaa$bbb$ccc';

      expect(decryptField(encryptField(secret, DEVICE), DEVICE)).toBe(secret);
    });

    it('recovers multi-byte UTF-8 intact', () => {
      const secret = 'пароль-密码-🔐-café';

      expect(decryptField(encryptField(secret, DEVICE), DEVICE)).toBe(secret);
    });

    it('recovers an empty string', () => {
      expect(decryptField(encryptField('', DEVICE), DEVICE)).toBe('');
    });

    it('recovers a long value', () => {
      const secret = 'x'.repeat(10_000);

      expect(decryptField(encryptField(secret, DEVICE), DEVICE)).toBe(secret);
    });

    it('recovers a value with newlines and control characters', () => {
      const secret = 'line1\nline2\ttabbed\r\n';

      expect(decryptField(encryptField(secret, DEVICE), DEVICE)).toBe(secret);
    });
  });

  describe('ciphertext shape', () => {
    it('is prefixed so decryptField can tell it apart from plaintext', () => {
      expect(encryptField('secret', DEVICE).startsWith('$ENC$')).toBe(true);
    });

    it('does not contain the plaintext', () => {
      expect(encryptField('hunter2', DEVICE)).not.toContain('hunter2');
    });

    /**
     * A random IV per call: the same password under the same key must not produce a stable
     * ciphertext, or the store would leak "these two connections share a password".
     */
    it('differs on every call for the same input', () => {
      expect(encryptField('same', DEVICE)).not.toBe(encryptField('same', DEVICE));
    });

    it('carries an iv, an auth tag and the payload', () => {
      const parts = encryptField('secret', DEVICE).slice('$ENC$'.length).split('$');

      expect(parts).toHaveLength(3);
      // 12-byte IV and 16-byte GCM tag, base64-encoded.
      expect(Buffer.from(parts[0]!, 'base64')).toHaveLength(12);
      expect(Buffer.from(parts[1]!, 'base64')).toHaveLength(16);
    });
  });

  describe('device binding', () => {
    /** The point of the whole scheme: a stolen SQLite file is not a stolen password. */
    it('refuses to decrypt with a different device id', () => {
      const encrypted = encryptField('hunter2', DEVICE);

      expect(() => decryptField(encrypted, OTHER_DEVICE)).toThrow();
    });

    it('refuses to decrypt with an empty device id', () => {
      const encrypted = encryptField('hunter2', DEVICE);

      expect(() => decryptField(encrypted, '')).toThrow();
    });

    it('keeps values from two devices separable', () => {
      const a = encryptField('secret-a', DEVICE);
      const b = encryptField('secret-b', OTHER_DEVICE);

      expect(decryptField(a, DEVICE)).toBe('secret-a');
      expect(decryptField(b, OTHER_DEVICE)).toBe('secret-b');
      expect(() => decryptField(a, OTHER_DEVICE)).toThrow();
    });
  });

  describe('tamper detection', () => {
    it('rejects a modified payload', () => {
      const [prefix, iv, tag, data] = splitEnvelope(encryptField('hunter2', DEVICE));
      const flipped = flipBase64Byte(data);

      expect(() => decryptField(`${prefix}${iv}$${tag}$${flipped}`, DEVICE)).toThrow();
    });

    it('rejects a modified auth tag', () => {
      const [prefix, iv, tag, data] = splitEnvelope(encryptField('hunter2', DEVICE));

      expect(() => decryptField(`${prefix}${iv}$${flipBase64Byte(tag)}$${data}`, DEVICE)).toThrow();
    });

    it('rejects a modified iv', () => {
      const [prefix, iv, tag, data] = splitEnvelope(encryptField('hunter2', DEVICE));

      expect(() => decryptField(`${prefix}${flipBase64Byte(iv)}$${tag}$${data}`, DEVICE)).toThrow();
    });

    it('rejects a payload swapped in from a different value', () => {
      const [prefix, iv, tag] = splitEnvelope(encryptField('hunter2', DEVICE));
      const otherData = splitEnvelope(encryptField('completely-different', DEVICE))[3];

      expect(() => decryptField(`${prefix}${iv}$${tag}$${otherData}`, DEVICE)).toThrow();
    });
  });

  describe('plaintext passthrough', () => {
    /**
     * The migration path for rows written before encryption. A caller CANNOT tell "decrypted
     * successfully" from "was never encrypted" by the return value alone. The prefix is the only
     * signal, so it is pinned rather than left implicit.
     */
    it('returns an unprefixed value unchanged', () => {
      expect(decryptField('legacy-plaintext-password', DEVICE)).toBe('legacy-plaintext-password');
    });

    it('returns an empty string unchanged', () => {
      expect(decryptField('', DEVICE)).toBe('');
    });

    it('returns a value with the wrong number of envelope segments unchanged', () => {
      // Prefixed but malformed — two segments, not three. Treated as opaque, not an error.
      expect(decryptField('$ENC$only$two', DEVICE)).toBe('$ENC$only$two');
      expect(decryptField('$ENC$a$b$c$d', DEVICE)).toBe('$ENC$a$b$c$d');
      expect(decryptField('$ENC$', DEVICE)).toBe('$ENC$');
    });

    it('does not treat a partial prefix as an envelope', () => {
      expect(decryptField('$EN', DEVICE)).toBe('$EN');
      expect(decryptField('ENC$a$b$c', DEVICE)).toBe('ENC$a$b$c');
    });

    /**
     * Three segments but not real base64 ciphertext. This is NOT passed through: the length check
     * is already satisfied, so a corrupted row fails loudly rather than returning junk.
     */
    it('throws on a well-shaped envelope holding garbage', () => {
      expect(() => decryptField('$ENC$aaaa$bbbb$cccc', DEVICE)).toThrow();
    });
  });
});

/** `[prefix, iv, tag, data]`. The prefix keeps its trailing `$` so re-joining is unambiguous. */
function splitEnvelope(encrypted: string): [string, string, string, string] {
  const parts = encrypted.slice('$ENC$'.length).split('$');
  return ['$ENC$', parts[0]!, parts[1]!, parts[2]!];
}

/** Flip every bit of the first byte of a base64-encoded blob, preserving its length. */
function flipBase64Byte(b64: string): string {
  const buf = Buffer.from(b64, 'base64');
  buf[0] = buf[0]! ^ 0xff;
  return buf.toString('base64');
}

describe('the v2 envelope', () => {
  const key = randomBytes(32);
  const aad = 'connections.config.password.1';
  const sealed = encryptSecretV2('the-secret', key, aad);

  it('opens under its own key and AAD, and under no other AAD', () => {
    expect(tryDecryptSecretV2(sealed, key, aad)).toBe('the-secret');
    expect(tryDecryptSecretV2(sealed, key, 'connections.config.password.2')).toBeNull();
  });

  it('refuses a tag cut short, which GCM would otherwise check on fewer bytes', () => {
    const [iv, tag, data] = sealed.slice(PREFIX_V2.length).split('$');
    const short = Buffer.from(tag ?? '', 'base64')
      .subarray(0, 12)
      .toString('base64');
    expect(tryDecryptSecretV2(`${PREFIX_V2}${iv}$${short}$${data}`, key, aad)).toBeNull();
  });

  it('is never read as a legacy envelope, and the device key refuses it by name', () => {
    expect([isV2Envelope(sealed), isLegacyEnvelope(sealed)]).toEqual([true, false]);
    expect(isLegacyEnvelope(encryptField('x', 'device'))).toBe(true);
    expect(() => decryptField(sealed, 'device')).toThrow('keychain-keyed envelope');
  });
});
