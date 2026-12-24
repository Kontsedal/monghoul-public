import { afterEach, describe, expect, it } from 'bun:test';
import {
  __setSecretKeyForTests,
  fingerprintOf,
  getSecretKey,
  initSecretKey
} from '@sidecar/platform/secrets/secretKey';
import { __recaptureSecretKeyEnvForTests } from '@sidecar/platform/secrets/secretKeyEnv';

/**
 * The root key as it arrives from the Tauri host, in an environment variable.
 *
 * Two behaviours here are load-bearing and neither is obvious:
 *
 * 1. **A key that is not canonical base64 of exactly 32 bytes is treated as ABSENT.** A truncated
 *    or corrupted value is not "nearly a key" — it is one this process cannot tell from a wrong
 *    one, and using it would encrypt every future secret under a key nobody can reproduce. The
 *    app runs on the legacy key and says so instead.
 * 2. **The variable is deleted at IMPORT, not on first read.** `dataTransfer/workers/workerUtils.ts`
 *    spawns worker threads with no explicit `env`, so they inherit this process's. A worker needs
 *    a connection URI and never the root key. The delete lives in `secretKeyEnv.ts`, which is why
 *    every case below has to recapture after writing `process.env` — the capture ran when this
 *    file was imported. `loggerSecretKeyScrub.unit.test.ts` covers the ordering that motivated it.
 */

const VALID = Buffer.alloc(32, 3).toString('base64');

function setEnv(key?: string, source?: string) {
  __setSecretKeyForTests(null);
  if (key === undefined) delete process.env['MONGHOUL_SECRET_KEY'];
  else process.env['MONGHOUL_SECRET_KEY'] = key;
  if (source === undefined) delete process.env['MONGHOUL_SECRET_KEY_SOURCE'];
  else process.env['MONGHOUL_SECRET_KEY_SOURCE'] = source;
  __recaptureSecretKeyEnvForTests();
}

afterEach(() => {
  setEnv(undefined, undefined);
  __setSecretKeyForTests(null);
});

describe('the secrets root key', () => {
  it('reads a valid key and reports where it came from', () => {
    setEnv(VALID, 'keychain');
    const info = getSecretKey();
    expect(info.key?.length).toBe(32);
    expect(info.source).toBe('keychain');
    expect(info.fingerprint).toBe(fingerprintOf(Buffer.alloc(32, 3)));
  });

  it('deletes both variables so a worker thread cannot inherit them', () => {
    // The capture inside `setEnv` is what deletes them, which is the point: by the time anything
    // asks for the key the environment is already clean.
    setEnv(VALID, 'keychain');
    expect(process.env['MONGHOUL_SECRET_KEY']).toBeUndefined();
    initSecretKey();
    expect(process.env['MONGHOUL_SECRET_KEY']).toBeUndefined();
    expect(process.env['MONGHOUL_SECRET_KEY_SOURCE']).toBeUndefined();
  });

  it('answers from cache, so the scrub cannot cost the second caller its key', () => {
    setEnv(VALID, 'keychain');
    const first = getSecretKey();
    expect(getSecretKey().key?.equals(first.key as Buffer)).toBe(true);
  });

  it('reports no key when the host sent none', () => {
    setEnv(undefined, undefined);
    expect(getSecretKey()).toEqual({ key: null, source: 'none', fingerprint: null });
  });

  it('labels an unlabelled key `env`, which is never called keychain protection', () => {
    // A developer exporting the variable by hand gets a working key and an honest label. The
    // settings drawer says "system keychain" for exactly one source.
    setEnv(VALID, undefined);
    expect(getSecretKey().source).toBe('env');
  });

  it('keeps the host label for a development key file', () => {
    setEnv(VALID, 'devfile');
    expect(getSecretKey().source).toBe('devfile');
  });

  describe('a value that is not a key is treated as absent', () => {
    const bad = [
      ['an empty string', ''],
      ['not base64', 'not base64!!'],
      ['too few bytes', Buffer.alloc(16, 1).toString('base64')],
      ['too many bytes', Buffer.alloc(48, 1).toString('base64')],
      // Buffer.from is lenient and skips characters it does not recognise, so this still decodes
      // to 32 bytes. Re-encoding and comparing is what rejects it.
      ['embedded whitespace', `${VALID.slice(0, 8)}\n${VALID.slice(8)}`]
    ] as const;

    for (const [name, value] of bad) {
      it(`rejects ${name}`, () => {
        setEnv(value, 'keychain');
        expect(getSecretKey().key).toBeNull();
      });
    }
  });

  describe('values that decode to 32 bytes but are not what the host sent', () => {
    // `Buffer.from(…, 'base64')` skips characters it does not recognise, so several wrong strings
    // still produce 32 bytes. Re-encoding and comparing is what rejects them, and it has to,
    // because a key this process cannot reproduce encrypts every future secret unrecoverably.
    // A byte pattern whose base64 contains `+`, so the url-safe swap below actually changes the
    // string. `Buffer.alloc(32, 3)` does not, and a test built on it proves nothing — that is the
    // "passes by luck" shape, and it is asserted below rather than assumed.
    const canonical = Buffer.from(
      Array.from({ length: 32 }, (_, i) => (i % 3 === 0 ? 0xfb : 0))
    ).toString('base64');
    const sneaky = [
      ['url-safe base64', canonical.replaceAll('+', '-').replaceAll('/', '_')],
      ['an unpadded value', canonical.replace(/=+$/, '')],
      ['an interior space', `${canonical.slice(0, 8)} ${canonical.slice(8)}`],
      ['a stray quote', `"${canonical}"`],
      ['33 bytes', Buffer.alloc(33, 3).toString('base64')],
      ['31 bytes', Buffer.alloc(31, 3).toString('base64')]
    ] as const;

    it('uses a fixture whose base64 the url-safe swap actually changes', () => {
      // The guard on the guard. Without a `+` in it the url-safe case below is the same string as
      // the canonical one, and its assertion would hold for a decoder with no canonicality check
      // at all.
      expect(canonical).toContain('+');
      expect(canonical.replaceAll('+', '-')).not.toBe(canonical);
    });

    for (const [name, value] of sneaky) {
      it(`rejects ${name}`, () => {
        setEnv(value, 'keychain');
        expect(getSecretKey().key).toBeNull();
      });
    }

    it('accepts a value the host padded with surrounding whitespace', () => {
      // The host writes the key with `fs::write` and reads it back with `read_to_string`, so a
      // trailing newline is a real possibility. Trimming is deliberate; interior whitespace is not.
      setEnv(`  ${canonical}\n`, 'devfile');
      expect(getSecretKey().key?.length).toBe(32);
    });
  });

  describe('the source label', () => {
    it('falls back to `env` for a value it does not recognise', () => {
      // A label this build does not know must not be reported as keychain protection.
      setEnv(VALID, 'something-new');
      expect(getSecretKey().source).toBe('env');
    });

    it('falls back to `env` for an empty label', () => {
      setEnv(VALID, '');
      expect(getSecretKey().source).toBe('env');
    });
  });

  it('scrubs the environment even when the value was unusable', () => {
    setEnv('not base64!!', 'keychain');
    getSecretKey();
    expect(process.env['MONGHOUL_SECRET_KEY']).toBeUndefined();
    expect(process.env['MONGHOUL_SECRET_KEY_SOURCE']).toBeUndefined();
  });

  describe('fingerprintOf', () => {
    it('is 32 hex characters, stable, and distinguishes keys', () => {
      const a = fingerprintOf(Buffer.alloc(32, 1));
      expect(a).toHaveLength(32);
      expect(a).toMatch(/^[0-9a-f]+$/);
      expect(a).toBe(fingerprintOf(Buffer.alloc(32, 1)));
      expect(a).not.toBe(fingerprintOf(Buffer.alloc(32, 2)));
    });
  });
});
