import { fingerprintOf, type SecretKeyInfo } from '@sidecar/platform/secrets/secretKey';
import { createSecretsProvider, type SecretsProvider } from '@sidecar/platform/secrets/secrets';

/**
 * The secrets key states a test can put a repository into.
 *
 * The production key is read from the environment exactly once per process, and the bun runner
 * shares one process across a file, so no test can reach the interesting states by writing
 * `process.env`. Every state is therefore constructed here and injected.
 *
 * | state | what it models |
 * |---|---|
 * | `keychain` | the Tauri host handed over a root key and it matches the stamp |
 * | `legacy` | no root key, and none has ever written here. What shipped before 1.12.0 |
 * | `degraded` | rows were written under a root key that has not arrived this launch |
 * | `mismatch` | a root key arrived, and it is not the one the rows were written under |
 */
export type TestSecretsState = 'keychain' | 'legacy' | 'degraded' | 'mismatch';

export const TEST_DEVICE_ID = 'test-device-0000-1111-2222';

/** A deterministic 32-byte key, so a fixture written in one test reads in the next. */
export function testRootKey(seed = 1): Buffer {
  return Buffer.alloc(32, seed);
}

export function testKeyInfo(seed = 1): SecretKeyInfo {
  const key = testRootKey(seed);
  return { key, source: 'keychain', fingerprint: fingerprintOf(key) };
}

const NO_KEY: SecretKeyInfo = { key: null, source: 'none', fingerprint: null };

/**
 * A `SecretsProvider` in one of the four states.
 *
 * `deviceId` stays fixed across all of them because it is still real in every one: the legacy
 * envelope is still read with it long after it stops being written.
 */
export function testSecretsProvider(
  state: TestSecretsState = 'keychain',
  deviceId: string = TEST_DEVICE_ID
): SecretsProvider {
  const keyInfo = state === 'legacy' || state === 'degraded' ? NO_KEY : testKeyInfo(1);

  const storedFingerprint =
    state === 'legacy'
      ? null
      : state === 'mismatch'
        ? fingerprintOf(testRootKey(2))
        : fingerprintOf(testRootKey(1));

  return createSecretsProvider({
    getDeviceId: async () => deviceId,
    getStoredFingerprint: async () => storedFingerprint,
    keyInfo
  });
}
