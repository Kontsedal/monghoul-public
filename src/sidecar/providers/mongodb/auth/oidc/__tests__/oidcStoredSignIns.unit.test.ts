import { afterEach, describe, expect, it } from 'bun:test';
import { fingerprintOf } from '@sidecar/platform/secrets/secretKey';
import { createSecretsProvider, type SecretsProvider } from '@sidecar/platform/secrets/secrets';
import {
  OidcStoredSignIns,
  type StoredOidcSignIn
} from '@sidecar/providers/mongodb/auth/oidc/oidcStoredSignIns';
import { createTestDatabase } from '@tests/helpers/database';
import {
  TEST_DEVICE_ID,
  type TestSecretsState,
  testKeyInfo,
  testRootKey,
  testSecretsProvider
} from '@tests/helpers/secrets';

/**
 * The stored MONGODB-OIDC sign-in alone, over a real store database and the real envelope: a
 * write read back after a restart, the newest of many writes, each removal, the checks against
 * the profile row, the key states, and no token in a log line.
 */

const PROFILE = 'p1';
/** Token text that a leak check can find anywhere. */
const TOKEN = 'SECRET-REFRESH-TOKEN-1';

const signIn = (refreshToken = TOKEN): StoredOidcSignIn => ({
  issuer: 'https://idp.example.com/realm',
  clientId: 'monghoul',
  username: 'alice',
  redirectUri: 'http://localhost:27097/redirect',
  refreshToken
});

const OIDC_AUTH = { method: 'oidc' };

describe('the stored OIDC sign-in', () => {
  const open: Array<{ close: () => void }> = [];
  afterEach(() => {
    for (const database of open.splice(0)) database.close();
  });

  function setup() {
    const created = createTestDatabase(`oidc-stored-${Math.random().toString(36).slice(2)}`);
    open.push(created.sqlite);
    const logs: unknown[] = [];
    const record = (...args: unknown[]) => {
      logs.push(args);
    };
    const storeOf = (getSecrets: SecretsProvider) =>
      new OidcStoredSignIns({
        db: created.db,
        getSecrets,
        log: { info: record, warn: record } as never
      });
    const stores = (state: TestSecretsState = 'keychain') => storeOf(testSecretsProvider(state));
    const addProfile = (
      id: string,
      auth: Record<string, unknown> | null = OIDC_AUTH,
      uri = 'mongodb://db.example.com:27017'
    ) =>
      created.sqlite
        .query(
          'INSERT INTO connections (id, name, uri, auth_config, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
        )
        .run(id, id, uri, auth ? JSON.stringify(auth) : null, Date.now(), Date.now());
    const setAuth = (id: string, auth: Record<string, unknown>) =>
      created.sqlite
        .query('UPDATE connections SET auth_config = ? WHERE id = ?')
        .run(JSON.stringify(auth), id);
    const rawValue = (id: string) =>
      (
        created.sqlite.query('SELECT value FROM kv WHERE key = ?').get(`oidc.signIn:${id}`) as {
          value: string;
        } | null
      )?.value ?? null;
    const setRaw = (id: string, value: string) =>
      created.sqlite
        .query('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)')
        .run(`oidc.signIn:${id}`, value);
    return { created, logs, stores, storeOf, addProfile, setAuth, rawValue, setRaw };
  }

  it('reads after a restart what the last start wrote', async () => {
    const { stores, addProfile } = setup();
    addProfile(PROFILE);

    await stores().save(PROFILE, signIn());
    // A new object over the same database: the app started again.
    const after = await stores().read(PROFILE);

    expect(after).toEqual(signIn());
  });

  it('the database holds an envelope, not the token text', async () => {
    const { stores, addProfile, created } = setup();
    addProfile(PROFILE);

    await stores().save(PROFILE, signIn());
    const dump = JSON.stringify(created.sqlite.query('SELECT * FROM kv').all());

    expect(dump).not.toContain(TOKEN);
    expect(dump).toContain('$ENC$v2.');
  });

  it('the newest of many writes wins, and a write that a newer one overtook does nothing', async () => {
    const { stores, addProfile } = setup();
    addProfile(PROFILE);
    const store = stores();

    await Promise.all([
      store.save(PROFILE, signIn('t1')),
      store.save(PROFILE, signIn('t2')),
      store.save(PROFILE, signIn('t3'))
    ]);

    expect((await store.read(PROFILE))?.refreshToken).toBe('t3');
  });

  it('a remove after a save wins, and a save after a remove wins', async () => {
    const { stores, addProfile } = setup();
    addProfile(PROFILE);
    const store = stores();

    void store.save(PROFILE, signIn('t1'));
    await store.remove(PROFILE);
    expect(await store.read(PROFILE)).toBeNull();

    void store.remove(PROFILE);
    await store.save(PROFILE, signIn('t2'));
    expect((await store.read(PROFILE))?.refreshToken).toBe('t2');
  });

  it('a read waits for the queued remove: a sign-out is never undone by a read', async () => {
    const { stores, addProfile } = setup();
    addProfile(PROFILE);
    const store = stores();
    await store.save(PROFILE, signIn());

    void store.remove(PROFILE);
    const read = await store.read(PROFILE);

    expect(read).toBeNull();
  });

  it('writes nothing for a profile that is gone, and a read removes what a gone profile left', async () => {
    const { stores, addProfile, rawValue, created } = setup();

    await stores().save('nobody', signIn());
    expect(rawValue('nobody')).toBeNull();

    addProfile(PROFILE);
    await stores().save(PROFILE, signIn());
    created.sqlite.query('DELETE FROM connections WHERE id = ?').run(PROFILE);

    expect(await stores().read(PROFILE)).toBeNull();
    expect(rawValue(PROFILE)).toBeNull();
  });

  it('"Stay signed in" off: a write writes nothing, and a read removes what was stored', async () => {
    const { stores, addProfile, setAuth, rawValue } = setup();
    addProfile('off', { method: 'oidc', oidcStaySignedIn: false });
    addProfile(PROFILE);

    await stores().save('off', signIn());
    expect(rawValue('off')).toBeNull();

    await stores().save(PROFILE, signIn());
    setAuth(PROFILE, { method: 'oidc', oidcStaySignedIn: false });
    expect(await stores().read(PROFILE)).toBeNull();
    expect(rawValue(PROFILE)).toBeNull();
  });

  it('keeps a sign-in only for the OIDC browser sign-in, in form mode or in a URI', async () => {
    const { stores, addProfile, rawValue } = setup();
    addProfile('scram', { method: 'username-password', username: 'app' });
    addProfile('uri', { method: 'none' }, 'mongodb://db.example.com/?authMechanism=MONGODB-OIDC');
    addProfile(
      'machine',
      { method: 'none' },
      'mongodb://db.example.com/?authMechanism=MONGODB-OIDC&authMechanismProperties=ENVIRONMENT:azure'
    );

    await Promise.all(['scram', 'uri', 'machine'].map((id) => stores().save(id, signIn())));

    expect(rawValue('scram')).toBeNull();
    expect(rawValue('machine')).toBeNull();
    expect(await stores().read('uri')).toEqual(signIn());
  });

  it('a stored token copied to another profile does not open there', async () => {
    const { stores, addProfile, rawValue, setRaw } = setup();
    addProfile(PROFILE);
    addProfile('p2');
    await stores().save(PROFILE, signIn());

    setRaw('p2', rawValue(PROFILE) as string);

    expect(await stores().read('p2')).toBeNull();
    expect(rawValue('p2')).toBeNull();
    expect(await stores().read(PROFILE)).toEqual(signIn());
  });

  it('text that is not a stored sign-in is absent and removed; a newer version is left alone', async () => {
    const { stores, addProfile, rawValue, setRaw } = setup();
    addProfile(PROFILE);
    addProfile('newer');

    setRaw(PROFILE, '{not json');
    setRaw('newer', JSON.stringify({ version: 2, anything: true }));

    expect(await stores().read(PROFILE)).toBeNull();
    expect(rawValue(PROFILE)).toBeNull();
    expect(await stores().read('newer')).toBeNull();
    expect(rawValue('newer')).not.toBeNull();
  });

  it('degraded: no write, and the stored envelope stays for the key to come back', async () => {
    const { stores, addProfile, rawValue } = setup();
    addProfile(PROFILE);
    await stores('keychain').save(PROFILE, signIn('kept'));
    const sealed = rawValue(PROFILE);

    await stores('degraded').save(PROFILE, signIn('new'));
    expect(rawValue(PROFILE)).toBe(sealed);
    expect(await stores('degraded').read(PROFILE)).toBeNull();
    expect(rawValue(PROFILE)).toBe(sealed);

    expect((await stores('keychain').read(PROFILE))?.refreshToken).toBe('kept');
  });

  it('mismatch: a token the key here cannot open is absent and removed', async () => {
    const { stores, storeOf, addProfile, rawValue } = setup();
    addProfile(PROFILE);
    // Sealed under key 2, the key the `mismatch` stamp names; the launch holds key 1.
    const key2 = createSecretsProvider({
      getDeviceId: async () => TEST_DEVICE_ID,
      getStoredFingerprint: async () => fingerprintOf(testRootKey(2)),
      keyInfo: testKeyInfo(2)
    });
    await storeOf(key2).save(PROFILE, signIn());
    expect(rawValue(PROFILE)).not.toBeNull();

    expect(await stores('mismatch').read(PROFILE)).toBeNull();
    expect(rawValue(PROFILE)).toBeNull();
  });

  it('legacy: no root key writes the device-key envelope, and reads it back', async () => {
    const { stores, addProfile, rawValue } = setup();
    addProfile(PROFILE);

    await stores('legacy').save(PROFILE, signIn());

    const raw = rawValue(PROFILE) as string;
    expect(raw).not.toContain(TOKEN);
    expect(raw).toContain('$ENC$');
    expect(raw).not.toContain('$ENC$v2.');
    expect(await stores('legacy').read(PROFILE)).toEqual(signIn());
  });

  it('a failure is logged with no token, and no method rejects', async () => {
    const { storeOf, addProfile, logs } = setup();
    addProfile(PROFILE);
    const broken = storeOf(async () => {
      throw new Error('the keychain is gone');
    });

    await broken.save(PROFILE, signIn());
    await broken.remove(PROFILE);
    expect(await broken.read(PROFILE)).toBeNull();

    const seen = JSON.stringify(logs);
    expect(logs.length).toBe(3);
    expect(seen).toContain('the keychain is gone');
    expect(seen).not.toContain(TOKEN);
  });

  it('idle resolves after every queued call has run', async () => {
    const { stores, addProfile, rawValue } = setup();
    addProfile(PROFILE);
    addProfile('p2');
    const store = stores();

    void store.save(PROFILE, signIn('a'));
    void store.save('p2', signIn('b'));
    await store.idle();

    expect(rawValue(PROFILE)).not.toBeNull();
    expect(rawValue('p2')).not.toBeNull();
  });
});
