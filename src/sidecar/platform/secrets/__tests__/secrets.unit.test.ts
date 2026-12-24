import { describe, expect, it } from 'bun:test';
import { createDecipheriv, pbkdf2Sync } from 'node:crypto';
import {
  encryptField,
  encryptSecretV2,
  isV2Envelope,
  PREFIX_V2,
  secretAAD,
  tryDecryptField,
  tryDecryptSecretV2
} from '@sidecar/platform/secrets/fieldEncryption';
import { fingerprintOf, type SecretKeyInfo } from '@sidecar/platform/secrets/secretKey';
import { createSecretsContext, createSecretsProvider } from '@sidecar/platform/secrets/secrets';
import { rejection } from '@tests/helpers/rejection';

/**
 * The envelope and the four key states.
 *
 * Two properties carry the design, and neither is visible from a signature:
 *
 * 1. **The v2 envelope hides INSIDE the legacy `$ENC$` prefix.** An older build passes an unknown
 *    prefix through as plain text, hands the ciphertext to a driver as a password, and on the next
 *    save wraps that string in a legacy envelope. Kept inside the prefix, the older build throws
 *    instead, and every production caller reads through the catching wrapper.
 * 2. **Writing is refused in ONE of the four states.** `degraded` has no key at all, so the only
 *    thing available is the weaker device key, and putting that over a value the keychain key
 *    protects is the mistake this design exists to prevent. `mismatch` HAS a working key and does
 *    write.
 */

const KEY = Buffer.alloc(32, 7);
const OTHER_KEY = Buffer.alloc(32, 9);
const DEVICE = 'device-1111-2222-3333';
const AAD = secretAAD('connections', 'auth_config', 'password', 'conn-1');

const keyInfo = (key: Buffer | null): SecretKeyInfo =>
  key
    ? { key, source: 'keychain', fingerprint: fingerprintOf(key) }
    : { key: null, source: 'none', fingerprint: null };

describe('the v2 envelope', () => {
  it('round trips', () => {
    const sealed = encryptSecretV2('hunter2', KEY, AAD);
    expect(tryDecryptSecretV2(sealed, KEY, AAD)).toBe('hunter2');
  });

  it('marks itself inside the legacy prefix, so an older build does not pass it through', () => {
    const sealed = encryptSecretV2('hunter2', KEY, AAD);
    expect(sealed.startsWith('$ENC$')).toBe(true);
    expect(sealed.startsWith(PREFIX_V2)).toBe(true);
    expect(isV2Envelope(sealed)).toBe(true);
  });

  it('reads as UNREADABLE to the legacy device-key path, never as plain text', () => {
    // `tryDecryptField` is what every 1.11 caller uses, and null is its "a secret that cannot be
    // read is a missing secret" degrade.
    const sealed = encryptSecretV2('hunter2', KEY, AAD);
    expect(tryDecryptField(sealed, DEVICE)).toBeNull();
  });

  /**
   * The downgrade claim, pinned against the ACTUAL 1.11 algorithm rather than today's code.
   *
   * `tryDecryptField` above carries an explicit v2 guard that 1.11 does not have, so asserting
   * through it proves nothing about what an older build does. The 1.11 body is reproduced here. If
   * a future change to the envelope makes an old build decode or pass through a v2 value, this is
   * what fails.
   *
   * The failure comes from the authentication tag, not from the IV length: GCM accepts an IV of
   * any length, and the `v2.` marker decodes to a short one it is happy to use.
   */
  it('is unreadable by the real 1.11 decryptor, for every envelope', () => {
    const PREFIX = '$ENC$';
    const legacyDecrypt = (value: string, deviceId: string): { passedThrough: boolean } => {
      if (!value.startsWith(PREFIX)) return { passedThrough: true };
      const parts = value.slice(PREFIX.length).split('$');
      if (parts.length !== 3) return { passedThrough: true };
      const key = pbkdf2Sync(deviceId, 'monghoul-field-encryption', 100_000, 32, 'sha256');
      const decipher = createDecipheriv(
        'aes-256-gcm',
        key,
        Buffer.from(parts[0] as string, 'base64')
      );
      decipher.setAuthTag(Buffer.from(parts[1] as string, 'base64'));
      decipher.update(Buffer.from(parts[2] as string, 'base64'));
      decipher.final('utf8');
      return { passedThrough: false };
    };

    // Several keys and payload lengths, because the marker's effect on the decoded IV depends on
    // the bytes that follow it.
    for (let i = 0; i < 64; i++) {
      const sealed = encryptSecretV2(`secret-${'x'.repeat(i)}`, Buffer.alloc(32, i), AAD);
      expect(() => legacyDecrypt(sealed, `${DEVICE}-${i}`)).toThrow();
    }
  });

  it('refuses a different key', () => {
    const sealed = encryptSecretV2('hunter2', KEY, AAD);
    expect(tryDecryptSecretV2(sealed, OTHER_KEY, AAD)).toBeNull();
  });

  it('refuses the right key with the wrong field', () => {
    // The AAD names table, column, field and row. Without it, a database WRITER could move the
    // MCP token into a connection password, or swap the SSH password for the AWS secret, and the
    // auth tag would still verify.
    const sealed = encryptSecretV2('hunter2', KEY, AAD);
    const otherField = secretAAD('connections', 'auth_config', 'awsSecretAccessKey', 'conn-1');
    const otherRow = secretAAD('connections', 'auth_config', 'password', 'conn-2');
    expect(tryDecryptSecretV2(sealed, KEY, otherField)).toBeNull();
    expect(tryDecryptSecretV2(sealed, KEY, otherRow)).toBeNull();
  });

  it('refuses a tampered payload', () => {
    const sealed = encryptSecretV2('hunter2', KEY, AAD);
    const tampered = `${sealed.slice(0, -4)}AAAA`;
    expect(tryDecryptSecretV2(tampered, KEY, AAD)).toBeNull();
  });

  describe('strict parsing', () => {
    // A malformed envelope must read as unreadable. Falling through as plain text is how
    // ciphertext reaches a MongoDB driver as a password.
    const bad = [
      ['too few fields', `${PREFIX_V2}aaa$bbb`],
      ['too many fields', `${PREFIX_V2}a$b$c$d`],
      ['an IV that is not 12 bytes', `${PREFIX_V2}AAAA$${'A'.repeat(24)}$AAAA`],
      ['non-canonical base64', `${PREFIX_V2}not base64!$AAAA$AAAA`],
      // An empty payload is LEGAL — GCM over an empty plaintext produces zero ciphertext bytes
      // and a valid tag — so this one is rejected by the tag, not by the length check.
      [
        'a hand-built envelope with an empty payload',
        `${PREFIX_V2}AAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAA==$`
      ]
    ] as const;

    for (const [name, value] of bad) {
      it(`rejects ${name}`, () => {
        expect(tryDecryptSecretV2(value, KEY, AAD)).toBeNull();
      });
    }

    describe('and the ones built by mangling a real envelope', () => {
      const good = encryptSecretV2('hunter2', KEY, AAD);
      const [iv, tag, data] = good.slice(PREFIX_V2.length).split('$') as [string, string, string];

      const mangled: Array<[string, string]> = [
        ['a truncated tag', `${PREFIX_V2}${iv}$${tag.slice(0, -4)}$${data}`],
        [
          'a tag of the wrong length',
          `${PREFIX_V2}${iv}$${Buffer.alloc(12).toString('base64')}$${data}`
        ],
        ['an empty iv', `${PREFIX_V2}$${tag}$${data}`],
        ['an empty tag', `${PREFIX_V2}${iv}$$${data}`],
        ['no separators at all', `${PREFIX_V2}${iv}${tag}${data}`],
        ['the marker alone', PREFIX_V2],
        ['a swapped iv and tag', `${PREFIX_V2}${tag}$${iv}$${data}`],
        ['an extra separator', `${PREFIX_V2}${iv}$${tag}$${data}$`]
      ];

      for (const [name, value] of mangled) {
        it(`rejects ${name}`, () => {
          expect(tryDecryptSecretV2(value, KEY, AAD)).toBeNull();
        });
      }
    });

    /**
     * The canonicality rule, written so that DELETING the rule fails the test.
     *
     * A space does the job. `Buffer.from` skips it, so the decoded bytes are identical and the tag
     * VERIFIES, which leaves the re-encode comparison as the only thing that can reject the value.
     * (A mangle into the url-safe alphabet would not work: `-` and `+` decode to the same byte, so
     * the auth tag rejects it whether or not `strictBase64` compares the re-encoding.) The
     * canonical original is asserted to decrypt in the same test, so the pair discriminates instead
     * of saying null twice.
     */
    it('rejects a non-canonical spelling whose decoded bytes are identical', () => {
      const sealed = encryptSecretV2('hunter2', KEY, AAD);
      const [iv, tag, data] = sealed.slice(PREFIX_V2.length).split('$') as [string, string, string];

      // The control. Without this the three assertions below hold for a decoder that rejects
      // everything.
      expect(tryDecryptSecretV2(sealed, KEY, AAD)).toBe('hunter2');

      const spaced = (part: string): string => `${part.slice(0, 4)} ${part.slice(4)}`;
      // The premise, asserted rather than assumed: the mangle changes the string and not the
      // bytes, so nothing but the canonicality test is left to reject it.
      expect(Buffer.from(spaced(iv), 'base64').equals(Buffer.from(iv, 'base64'))).toBe(true);
      expect(spaced(iv)).not.toBe(iv);

      expect(tryDecryptSecretV2(`${PREFIX_V2}${spaced(iv)}$${tag}$${data}`, KEY, AAD)).toBeNull();
      expect(tryDecryptSecretV2(`${PREFIX_V2}${iv}$${spaced(tag)}$${data}`, KEY, AAD)).toBeNull();
      // The payload is checked too. `allowEmpty` loosened its LENGTH, not its spelling.
      expect(tryDecryptSecretV2(`${PREFIX_V2}${iv}$${tag}$${spaced(data)}`, KEY, AAD)).toBeNull();
    });

    it('refuses a value that is not a v2 envelope at all', () => {
      expect(tryDecryptSecretV2('plain text', KEY, AAD)).toBeNull();
      expect(tryDecryptSecretV2(encryptField('legacy', DEVICE), KEY, AAD)).toBeNull();
    });
  });

  describe('plaintext shapes it has to carry', () => {
    // Whatever a user can type into a password field has to survive a round trip. The AAD is a
    // separate string with its own encoding, so it gets the same treatment.
    const payloads: Array<[string, string]> = [
      ['empty', ''],
      ['one byte', 'x'],
      ['unicode and an emoji', 'pä§§wörd-üø-π-😀'],
      ['a newline and a tab', 'line1\nline2\tend'],
      ['a null character', 'before\0after'],
      ['every base64 character', 'ABCabc012+/='],
      ['4 KB', 'x'.repeat(4096)],
      ['a JSON document', JSON.stringify({ user: 'a', pw: 'b' })]
    ];

    for (const [name, plain] of payloads) {
      it(`round-trips ${name}`, () => {
        expect(tryDecryptSecretV2(encryptSecretV2(plain, KEY, AAD), KEY, AAD)).toBe(plain);
      });
    }

    it('round-trips under a unicode AAD, which a row id could be', () => {
      const aad = secretAAD('connections', 'auth_config', 'password', 'ключ-🔑');
      expect(tryDecryptSecretV2(encryptSecretV2('pw', KEY, aad), KEY, aad)).toBe('pw');
    });

    it('produces a different ciphertext each time, because the IV is random', () => {
      const a = encryptSecretV2('same', KEY, AAD);
      const b = encryptSecretV2('same', KEY, AAD);
      expect(a).not.toBe(b);
      expect(tryDecryptSecretV2(a, KEY, AAD)).toBe(tryDecryptSecretV2(b, KEY, AAD));
    });
  });
});

describe('the states reading each other', () => {
  it('legacy cannot read a v2 value, and reports it unreadable rather than empty', () => {
    const legacy = createSecretsContext(keyInfo(null), DEVICE, null);
    const sealed = encryptSecretV2('hunter2', KEY, AAD);
    expect(legacy.tryDecrypt(sealed, AAD)).toBeNull();
    expect(legacy.isUnreadable(sealed, AAD)).toBe(true);
  });

  it('keychain cannot read a legacy value written under a DIFFERENT device id', () => {
    const secrets = createSecretsContext(keyInfo(KEY), DEVICE, fingerprintOf(KEY));
    expect(secrets.tryDecrypt(encryptField('hunter2', 'another-device'), AAD)).toBeNull();
  });

  it('never calls bare plain text unreadable, in any state', () => {
    // Plain text reads as itself. Calling it unreadable would make the carry-forward keep a value
    // the user is trying to change.
    for (const secrets of [
      createSecretsContext(keyInfo(KEY), DEVICE, fingerprintOf(KEY)),
      createSecretsContext(keyInfo(null), DEVICE, null),
      createSecretsContext(keyInfo(null), DEVICE, fingerprintOf(KEY)),
      createSecretsContext(keyInfo(OTHER_KEY), DEVICE, fingerprintOf(KEY))
    ]) {
      expect(secrets.isUnreadable('plain', AAD)).toBe(false);
    }
  });

  it('a value written in mismatch is readable by the key that wrote it, and not by the stamped one', () => {
    const mismatch = createSecretsContext(keyInfo(OTHER_KEY), DEVICE, fingerprintOf(KEY));
    const sealed = mismatch.encrypt('new-one', AAD);
    expect(mismatch.tryDecrypt(sealed, AAD)).toBe('new-one');
    // Unreadable to the key the stamp names, which is why the stamp is not moved.
    const stamped = createSecretsContext(keyInfo(KEY), DEVICE, fingerprintOf(KEY));
    expect(stamped.tryDecrypt(sealed, AAD)).toBeNull();
  });

  it('reports the source it was given, which is what the UI copy turns on', () => {
    expect(createSecretsContext(keyInfo(KEY), DEVICE, null).source).toBe('keychain');
    expect(createSecretsContext(keyInfo(null), DEVICE, null).source).toBe('none');
  });
});

describe('the secrets context', () => {
  describe('keychain — a root key that matches the stamp', () => {
    const secrets = createSecretsContext(keyInfo(KEY), DEVICE, fingerprintOf(KEY));

    it('is writable and writes the v2 envelope', () => {
      expect(secrets.state).toBe('keychain');
      expect(secrets.canWriteSecrets).toBe(true);
      expect(isV2Envelope(secrets.encrypt('hunter2', AAD))).toBe(true);
    });

    it('still reads a legacy value, which is what makes the upgrade silent', () => {
      expect(secrets.tryDecrypt(encryptField('old', DEVICE), AAD)).toBe('old');
    });

    it('reads bare plain text as itself', () => {
      expect(secrets.tryDecrypt('plain', AAD)).toBe('plain');
    });

    it('treats an unstamped database as healthy, because the sweep is about to stamp it', () => {
      expect(createSecretsContext(keyInfo(KEY), DEVICE, null).state).toBe('keychain');
    });
  });

  describe('legacy — no root key and none ever used', () => {
    const secrets = createSecretsContext(keyInfo(null), DEVICE, null);

    it('behaves exactly as the app did before 1.12.0', () => {
      expect(secrets.state).toBe('legacy');
      expect(secrets.canWriteSecrets).toBe(true);
      const sealed = secrets.encrypt('hunter2', AAD);
      expect(isV2Envelope(sealed)).toBe(false);
      expect(secrets.tryDecrypt(sealed, AAD)).toBe('hunter2');
    });
  });

  describe('degraded — rows written under a key this launch has not got', () => {
    const secrets = createSecretsContext(keyInfo(null), DEVICE, fingerprintOf(KEY));

    it('is the ONE read-only state: no key means nothing safe to write with', () => {
      expect(secrets.state).toBe('degraded');
      expect(secrets.canWriteSecrets).toBe(false);
      expect(() => secrets.encrypt('hunter2', AAD)).toThrow();
    });

    it('reports a v2 value as unreadable rather than empty', () => {
      const sealed = encryptSecretV2('hunter2', KEY, AAD);
      expect(secrets.tryDecrypt(sealed, AAD)).toBeNull();
      expect(secrets.isUnreadable(sealed, AAD)).toBe(true);
    });
  });

  describe('mismatch — a root key arrived, and it is the wrong one', () => {
    const secrets = createSecretsContext(keyInfo(OTHER_KEY), DEVICE, fingerprintOf(KEY));

    /**
     * WRITABLE, unlike `degraded`, and the difference is the key.
     *
     * There is a working key here; it is just not the one the old rows were written under. Refusing
     * to write with it would leave a copied profile unable to store any credential: every save
     * would drop the password, a brand-new connection included, and the app would prompt forever.
     * What stays refused is the STAMP, so the state and its warning persist, and the migration, so
     * an existing value is never re-encrypted under a key the stamp does not name.
     */
    it('writes new secrets, because it has a key to write them with', () => {
      expect(secrets.state).toBe('mismatch');
      expect(secrets.canWriteSecrets).toBe(true);
      const sealed = secrets.encrypt('a-new-password', AAD);
      expect(secrets.tryDecrypt(sealed, AAD)).toBe('a-new-password');
    });

    it('still cannot read what the old key wrote, and says so', () => {
      expect(secrets.isUnreadable(encryptSecretV2('hunter2', KEY, AAD), AAD)).toBe(true);
    });
  });

  it('never calls an empty value unreadable', () => {
    // An absent secret and an unreadable one are different answers, and the repository's
    // carry-forward rule turns on exactly that difference.
    const secrets = createSecretsContext(keyInfo(null), DEVICE, fingerprintOf(KEY));
    expect(secrets.isUnreadable('', AAD)).toBe(false);
  });
});

describe('createSecretsProvider', () => {
  it('resolves once per launch rather than once per operation', async () => {
    // Two indexed reads on EVERY repository call slowed `deleteConnection` enough that an approved
    // MCP deletion had not finished when the caller polled for its result.
    let deviceReads = 0;
    let stampReads = 0;
    const provider = createSecretsProvider({
      getDeviceId: async () => {
        deviceReads++;
        return DEVICE;
      },
      getStoredFingerprint: async () => {
        stampReads++;
        return null;
      },
      keyInfo: keyInfo(KEY)
    });

    await Promise.all([provider(), provider(), provider()]);
    await provider();

    expect(deviceReads).toBe(1);
    expect(stampReads).toBe(1);
  });

  it('does not cache a REJECTION, so one transient error cannot poison the process', async () => {
    let attempts = 0;
    const provider = createSecretsProvider({
      getDeviceId: async () => {
        attempts++;
        if (attempts === 1) throw new Error('database busy');
        return DEVICE;
      },
      getStoredFingerprint: async () => null,
      keyInfo: keyInfo(KEY)
    });

    const first = await rejection(provider());
    expect(first.message).toBe('database busy');

    // The second call retries rather than replaying the failure for ever.
    expect((await provider()).state).toBe('keychain');
  });

  it('re-reads after invalidate, which is what a re-key needs', async () => {
    let stamp: string | null = null;
    const provider = createSecretsProvider({
      getDeviceId: async () => DEVICE,
      getStoredFingerprint: async () => stamp,
      keyInfo: keyInfo(KEY)
    });

    expect((await provider()).state).toBe('keychain');

    stamp = fingerprintOf(OTHER_KEY);
    // Still cached, so still the old answer.
    expect((await provider()).state).toBe('keychain');

    provider.invalidate();
    expect((await provider()).state).toBe('mismatch');
  });
});
