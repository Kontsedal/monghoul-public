import { POSTGRESQL_FORM } from '@renderer/features/modals/system/connectionModal/postgresql/postgresqlForm.draft';
import {
  applyRedisUrl,
  generateRedisName,
  HOST_URL_ERROR,
  isLoopbackHost,
  keepsUnusedTls,
  keptTlsText,
  type RedisDraft,
  redisFingerprintOf,
  redisProfileInputOf,
  seedRedisDraft,
  shownErrors,
  tabOfRedisErrors,
  tlsOf,
  validateRedisDraft
} from '@renderer/features/modals/system/connectionModal/redis/redisForm.draft';
import { seedDraft } from '@renderer/features/modals/system/connectionModal/sql/sqlForm.draft';
import { describe, expect, it } from 'vitest';

/**
 * The Redis form's rules: the defaults, each check and its words, TLS written only as the mode uses
 * it, the paste merge, the secret intent, and a fingerprint that ignores a hidden TLS field.
 */

const draft = (patch: Partial<RedisDraft> = {}): RedisDraft => ({
  ...seedRedisDraft(undefined),
  ...patch
});
const NONE = new Set<'password' | 'sshPassword'>();

describe('the Redis draft', () => {
  it('starts on localhost:6379, database 0, the default user and TLS off', () => {
    expect(draft()).toMatchObject({
      host: 'localhost',
      port: '6379',
      database: '0',
      username: '',
      tlsMode: 'disable',
      keySeparator: ':',
      scanCount: '500',
      databaseFilter: 'with-keys'
    });
    expect(validateRedisDraft(draft())).toEqual({});
  });

  it('refuses a URL in Host with the Paste URL words', () => {
    for (const host of ['redis://h', 'u:p@h', 'h/0', 'a b']) {
      expect(validateRedisDraft(draft({ host })).host).toBe(HOST_URL_ERROR);
    }
    expect(validateRedisDraft(draft({ host: '' })).host).toBe('Host is required.');
  });

  it('checks the port, the database 0-65,535, the user and the limits', () => {
    const errors = validateRedisDraft(
      draft({
        port: '0',
        database: '65536',
        username: 'a b',
        connectTimeoutSeconds: '0',
        queryTimeoutSeconds: '601',
        scanCount: '99'
      })
    );
    expect(Object.keys(errors).sort()).toEqual(
      [
        'connectTimeoutSeconds',
        'database',
        'port',
        'queryTimeoutSeconds',
        'scanCount',
        'username'
      ].sort()
    );
    expect(validateRedisDraft(draft({ database: '65535' }))).toEqual({});
    expect(tabOfRedisErrors(errors)).toBe('general');
  });

  it('checks TLS files only in the modes that use them', () => {
    expect(validateRedisDraft(draft({ tlsMode: 'verify-ca' })).caPath).toBe(
      'The CA file is required.'
    );
    expect(
      validateRedisDraft(draft({ tlsMode: 'verify-system', clientCertPath: '/c.crt' }))
    ).toEqual({
      clientKeyPath: 'Choose the client key that goes with the certificate.'
    });
    // TLS off: a kept file is no error.
    expect(validateRedisDraft(draft({ caPath: '/ca.crt', clientCertPath: '/c.crt' }))).toEqual({});
  });

  it('writes only what the TLS mode uses', () => {
    const files = {
      caPath: '/ca.crt',
      clientCertPath: '/c.crt',
      clientKeyPath: '/c.key',
      skipHostCheck: true
    };
    expect(tlsOf(draft({ ...files, tlsMode: 'disable' }))).toEqual({ mode: 'disable' });
    expect(tlsOf(draft({ ...files, tlsMode: 'verify-system' }))).toEqual({
      mode: 'verify-system',
      clientCertPath: '/c.crt',
      clientKeyPath: '/c.key',
      skipHostCheck: true
    });
    expect(tlsOf(draft({ ...files, tlsMode: 'verify-ca', skipHostCheck: false }))).toEqual({
      mode: 'verify-ca',
      caPath: '/ca.crt',
      clientCertPath: '/c.crt',
      clientKeyPath: '/c.key'
    });
    expect(keepsUnusedTls(draft({ caPath: '/ca.crt' }))).toBe(true);
    expect(keepsUnusedTls(draft({ caPath: '/ca.crt', tlsMode: 'verify-ca' }))).toBe(false);
  });

  it('Stage edits is on by default, is stored only when off, and round-trips', () => {
    expect(draft().stageEdits).toBe(true);
    expect(redisProfileInputOf(draft(), NONE, 'C').config).not.toHaveProperty('stageEdits');
    const off = redisProfileInputOf(draft({ stageEdits: false }), NONE, 'C');
    expect(off.config.stageEdits).toBe(false);
    const view = {
      id: 'r1',
      providerId: 'redis',
      availability: 'available',
      configRevision: 1,
      name: 'C',
      color: null,
      config: off.config,
      settings: { storeResultDocs: 'on', writeProtection: false },
      secrets: { password: 'none', sshPassword: 'none' },
      passwordSaved: false,
      hasPassword: false,
      credentialsRequired: false
    } as unknown as Parameters<typeof seedRedisDraft>[0];
    expect(seedRedisDraft(view).stageEdits).toBe(false);
  });

  it('keeps the password out of the config: it is a secret intent', () => {
    const input = redisProfileInputOf(draft({ password: 'pw', database: '3' }), NONE, 'Cache');
    expect(input.config.database).toBe(3);
    expect(JSON.stringify(input.config)).not.toContain('pw');
    expect(input.secrets.password).toEqual({ action: 'set', value: 'pw', persist: true });
    expect(redisProfileInputOf(draft(), NONE, 'C').secrets.password).toEqual({ action: 'keep' });
    expect(redisProfileInputOf(draft(), new Set(['password']), 'C').secrets.password).toEqual({
      action: 'clear'
    });
  });

  it('merges a paste: rediss:// keeps a CA mode, redis:// turns TLS off and keeps the files', () => {
    const ca = draft({ tlsMode: 'verify-ca', caPath: '/ca.crt' });
    expect(applyRedisUrl(ca, { host: 'h', tlsMode: 'verify-system' }).draft.tlsMode).toBe(
      'verify-ca'
    );
    expect(applyRedisUrl(draft(), { host: 'h', tlsMode: 'verify-system' }).draft.tlsMode).toBe(
      'verify-system'
    );
    const off = applyRedisUrl(ca, { host: 'h', tlsMode: 'disable', password: '' });
    expect(off.draft).toMatchObject({
      tlsMode: 'disable',
      caPath: '/ca.crt',
      password: '',
      passwordSet: true
    });
    expect(off.notes).toEqual([
      'TLS is off. The files you chose are kept in the form and are not saved.'
    ]);
    // A field the URL does not name keeps the form's value.
    expect(
      applyRedisUrl(draft({ username: 'ann', database: '4' }), { host: 'h', tlsMode: 'disable' })
        .draft
    ).toMatchObject({
      username: 'ann',
      database: '4'
    });
  });

  it('a hidden TLS field does not change the fingerprint', () => {
    const base = draft();
    expect(redisFingerprintOf({ ...base, caPath: '/x.crt' }, NONE)).toBe(
      redisFingerprintOf(base, NONE)
    );
    expect(redisFingerprintOf({ ...base, tlsMode: 'verify-system' }, NONE)).not.toBe(
      redisFingerprintOf(base, NONE)
    );
  });

  it('names a profile from its endpoint, and tells loopback hosts apart', () => {
    expect(
      generateRedisName(draft({ host: 'cache', port: '6380', database: '2' }), new Set())
    ).toBe('cache:6380/2');
    expect(generateRedisName(draft({ host: 'cache' }), new Set(['cache']))).toBe('cache (2)');
    expect([
      isLoopbackHost('localhost'),
      isLoopbackHost('127.0.0.2'),
      isLoopbackHost('cache')
    ]).toEqual([true, true, false]);
  });

  it('a saved profile with no password keeps Save password on, in both forms', () => {
    const view = {
      id: 'rd-1',
      providerId: 'redis' as const,
      availability: 'available' as const,
      configRevision: 1,
      name: 'Local',
      color: null,
      config: {
        version: 1 as const,
        host: 'localhost',
        port: 6379,
        database: 0,
        username: '',
        tls: { mode: 'disable' as const },
        connectTimeoutMs: 10_000,
        queryTimeoutMs: 30_000,
        accessMode: 'read-write' as const,
        keySeparator: ':' as const,
        scanCount: 500,
        databaseFilter: 'with-keys' as const
      },
      settings: { storeResultDocs: 'on' as const, writeProtection: false },
      secrets: { password: 'none' as const, sshPassword: 'none' as const },
      passwordSaved: false,
      savePassword: true,
      hasPassword: false,
      credentialsRequired: false
    };
    expect(seedRedisDraft(view).savePassword).toBe(true);
    expect(seedRedisDraft({ ...view, savePassword: false }).savePassword).toBe(false);
    // A view with no field reads passwordSaved, as before.
    const { savePassword: _s, ...old } = view;
    expect(seedRedisDraft({ ...old, passwordSaved: true }).savePassword).toBe(true);
    const pg = {
      ...view,
      providerId: 'postgresql' as const,
      config: { ...view.config, port: 5432, database: 'postgres', username: 'u', resultCap: 1000 }
    };
    expect(seedDraft(POSTGRESQL_FORM, pg as never).savePassword).toBe(true);
  });

  it('the kept line names what the mode does not save', () => {
    expect(keptTlsText(draft({ caPath: '/ca.crt' }))).toContain('while TLS is off');
    expect(keptTlsText(draft({ tlsMode: 'verify-system', caPath: '/ca.crt' }))).toContain(
      'not saved with the system CAs'
    );
    expect(keptTlsText(draft({ tlsMode: 'verify-system' }))).toBeNull();
  });

  it('a mode change drops the errors of the fields it hides', () => {
    const errors = {
      caPath: 'x',
      clientKeyPath: 'y',
      sshHost: 'z',
      sshPrivateKeyPath: 'w',
      port: 'p'
    };
    expect(shownErrors(draft({ tlsMode: 'verify-system', sshEnabled: true }), errors)).toEqual({
      clientKeyPath: 'y',
      sshHost: 'z',
      port: 'p'
    });
    expect(shownErrors(draft(), errors)).toEqual({ port: 'p' });
  });
});
