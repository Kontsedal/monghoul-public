import { Database } from 'bun:sqlite';
import { describe, expect, it } from 'bun:test';
import { authAAD } from '@sidecar/connections/profileSecretAAD';
import {
  countStoredPasswords,
  deleteStoredPasswords,
  hasStoredSecrets
} from '@sidecar/connections/storedPasswords';
import { createSecretsContext, type SecretsState } from '@sidecar/platform/secrets/secrets';
import { createTables } from '@sidecar/platform/storage/schemaSql';
import {
  createSecretsFallback,
  FALLBACK_KEY,
  resolveFallbackMode,
  sessionOnly
} from '@sidecar/providers/profile/secretsFallback';
import { rejection } from '@tests/helpers/rejection';
import { TEST_DEVICE_ID, testKeyInfo } from '@tests/helpers/secrets';

/**
 * The choice a machine with no credential store makes: keep a typed password for the session, or
 * store it under the key derived from the database. An install that already stores secrets keeps
 * doing so with no question.
 */

const NO_KEY = { key: null, source: 'none', fingerprint: null } as const;
const legacy = createSecretsContext(NO_KEY, TEST_DEVICE_ID, null);

function store(): Database {
  const sqlite = new Database(':memory:');
  createTables(sqlite);
  return sqlite;
}

/** A connection row whose `auth_config` holds `auth`, as both engines' writers leave it. */
function addConnection(sqlite: Database, id: string, auth: Record<string, unknown> | null) {
  sqlite
    .query(
      `INSERT INTO connections
         (id, provider_id, name, uri, auth_config, config_revision, created_at, updated_at)
       VALUES (?, 'postgresql', ?, NULL, ?, 1, 0, 0)`
    )
    .run(id, `conn ${id}`, auth === null ? null : JSON.stringify(auth));
}

const sealed = (id: string, value: string) => legacy.encrypt(value, authAAD('password', id));

describe('resolveFallbackMode', () => {
  it('asks only on a legacy store that never stored a secret and has no choice', () => {
    const rows: Array<[SecretsState, string | null, boolean]> = [
      ['legacy', null, false],
      ['legacy', null, true],
      ['legacy', 'session', true],
      ['legacy', 'stored', false],
      ['legacy', 'bogus', false],
      ['keychain', null, false],
      ['degraded', null, false],
      ['mismatch', 'session', false]
    ];
    expect(
      rows.map(([state, choice, stored]) => resolveFallbackMode(state, choice, stored))
    ).toEqual(['ask', 'stored', 'session', 'stored', 'ask', null, null, null]);
  });
});

describe('the stored secrets', () => {
  it('counts the saved passwords and finds any envelope, but not the MCP token', () => {
    const sqlite = store();
    expect([countStoredPasswords(sqlite), hasStoredSecrets(sqlite)]).toEqual([0, false]);

    sqlite
      .query(
        'INSERT INTO mcp_settings (id, token) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET token = excluded.token'
      )
      .run(sealed('mcp', 'token'));
    addConnection(sqlite, 'a', { savePassword: false });
    expect([countStoredPasswords(sqlite), hasStoredSecrets(sqlite)]).toEqual([0, false]);

    addConnection(sqlite, 'b', { savePassword: true, password: sealed('b', 'pw-b') });
    expect([countStoredPasswords(sqlite), hasStoredSecrets(sqlite)]).toEqual([1, true]);
  });

  it('deletes each saved password, hands back the readable ones to hold, and turns Save password off', () => {
    const sqlite = store();
    addConnection(sqlite, 'b', { savePassword: true, password: sealed('b', 'pw-b'), method: 'x' });
    addConnection(sqlite, 'c', { savePassword: true, password: sealed('c', 'pw-c') });
    addConnection(sqlite, 'd', { savePassword: false });
    const deleted = deleteStoredPasswords(sqlite, legacy);

    expect(deleted.map((d) => [d.connectionId, d.password, d.revision])).toEqual([
      ['b', 'pw-b', 2],
      ['c', 'pw-c', 2]
    ]);
    const rows = sqlite
      .query('SELECT id, auth_config, config_revision FROM connections ORDER BY id')
      .all() as Array<{ id: string; auth_config: string; config_revision: number }>;
    expect(rows.map((r) => [r.id, JSON.parse(r.auth_config), r.config_revision])).toEqual([
      ['b', { savePassword: false, method: 'x' }, 2],
      ['c', { savePassword: false }, 2],
      ['d', { savePassword: false }, 1]
    ]);
    expect(countStoredPasswords(sqlite)).toBe(0);
  });
});

describe('sessionOnly', () => {
  const set = { action: 'set', value: 'pw', persist: true };

  it('makes a typed password a session one, for MongoDB and for a SQL engine', () => {
    expect(
      sessionOnly({
        providerId: 'mongodb',
        native: { auth: { savePassword: true as boolean } },
        secrets: { password: set, sshPassword: set }
      })
    ).toEqual({
      providerId: 'mongodb',
      native: { auth: { savePassword: false } },
      secrets: { password: { ...set, persist: false }, sshPassword: set }
    });
    expect(
      sessionOnly({
        providerId: 'postgresql',
        savePassword: true as boolean,
        secrets: { password: set }
      })
    ).toEqual({
      providerId: 'postgresql',
      savePassword: false,
      secrets: { password: { ...set, persist: false } }
    });
  });

  it('leaves a profile with no typed password as it is', () => {
    const keep = {
      providerId: 'redis',
      savePassword: true,
      secrets: { password: { action: 'keep' } }
    };
    expect(sessionOnly(keep)).toBe(keep);
    const sqlite = { providerId: 'sqlite', file: {} };
    expect(sessionOnly(sqlite)).toBe(sqlite);
  });

  it('leaves a typed password already kept for the session as it is', () => {
    const session = {
      providerId: 'postgresql',
      savePassword: true,
      secrets: { password: { action: 'set', value: 'pw', persist: false } }
    };
    expect(sessionOnly(session)).toBe(session);
  });
});

describe('createSecretsFallback', () => {
  function fallback(sqlite: Database, keyed = false) {
    const kv = new Map<string, string>();
    const context = keyed ? createSecretsContext(testKeyInfo(1), TEST_DEVICE_ID, null) : legacy;
    return {
      kv,
      service: createSecretsFallback({
        getSecrets: async () => context,
        kv: { get: (key) => kv.get(key) ?? null, set: (key, value) => void kv.set(key, value) },
        sqlite: () => sqlite,
        hold: () => {}
      })
    };
  }

  it('keeps a typed password for the session until the user chooses to store it', async () => {
    const sqlite = store();
    const { kv, service } = fallback(sqlite);
    expect([await service.mode(), await service.storesPasswords()]).toEqual(['ask', false]);

    await service.choose('stored', false);
    expect([kv.get(FALLBACK_KEY), await service.mode(), await service.storesPasswords()]).toEqual([
      'stored',
      'stored',
      true
    ]);
  });

  it('treats an install that already stores secrets as stored, with no question and no write', async () => {
    const sqlite = store();
    addConnection(sqlite, 'b', { savePassword: true, password: sealed('b', 'pw-b') });
    const { kv, service } = fallback(sqlite);
    expect([await service.mode(), await service.storesPasswords(), kv.size]).toEqual([
      'stored',
      true,
      0
    ]);
  });

  it('deletes the saved passwords on a switch to the session only when asked to', async () => {
    const sqlite = store();
    addConnection(sqlite, 'b', { savePassword: true, password: sealed('b', 'pw-b') });
    const { service } = fallback(sqlite);

    expect(await service.choose('session', false)).toEqual({ deleted: 0 });
    expect(countStoredPasswords(sqlite)).toBe(1);
    expect(await service.choose('session', true)).toEqual({ deleted: 1 });
    expect(countStoredPasswords(sqlite)).toBe(0);
  });

  it('never deletes the saved passwords on a choice to store them', async () => {
    const sqlite = store();
    addConnection(sqlite, 'b', { savePassword: true, password: sealed('b', 'pw-b') });
    const { service } = fallback(sqlite);
    expect(await service.choose('stored', true)).toEqual({ deleted: 0 });
    expect(countStoredPasswords(sqlite)).toBe(1);
  });

  it('stores passwords as before when a keychain holds the key', async () => {
    const { service } = fallback(store(), true);
    expect([await service.mode(), await service.storesPasswords()]).toEqual([null, true]);
    expect((await rejection(service.choose('session', true))).message).toContain(
      'no credential store'
    );
  });
});
