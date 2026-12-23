import { afterEach, describe, expect, it } from 'bun:test';
import type { PostgresqlProfileInput } from '@shared/providers/postgresql/postgresqlProfile';
import { authAAD } from '@sidecar/connections/profileSecretAAD';
import { sessionSecret } from '@sidecar/providers/postgresql/contract/postgresqlSessionSecrets';
import { FALLBACK_KEY } from '@sidecar/providers/profile/secretsFallback';
import { rejection } from '@tests/helpers/rejection';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * Passwords on a device with no credential store, through the routes the renderer calls. Until
 * the user chooses, and after "for this session", a typed password is held for the session and
 * nothing is written. An install that already stores secrets keeps storing them, with no question.
 */

let app: TestApp | null = null;
afterEach(() => {
  app?.cleanup();
  app = null;
});

async function legacyApp(): Promise<TestApp> {
  app = await createTestApp(`fallback-${Math.random().toString(36).slice(2, 8)}`, { noKey: true });
  return app;
}

function profile(name: string): PostgresqlProfileInput {
  return {
    providerId: 'postgresql',
    name,
    color: null,
    storeResultDocs: null,
    writeProtection: null,
    savePassword: true,
    config: {
      version: 1,
      host: 'db.example',
      port: 5432,
      database: 'shop',
      username: 'reader',
      tls: { mode: 'disable' },
      connectTimeoutMs: 10_000,
      queryTimeoutMs: 30_000,
      resultCap: 1000,
      accessMode: 'read-write'
    },
    secrets: {
      password: { action: 'set', value: 'db-secret', persist: true },
      sshPassword: { action: 'keep' }
    }
  };
}

/** The password held for this run, at the row's current revision. */
function held(test: TestApp, id: string): string | undefined {
  const row = test.sqlite.query('SELECT config_revision FROM connections WHERE id = ?').get(id) as {
    config_revision: number;
  };
  return sessionSecret(id, row.config_revision, 'database');
}

function authOf(test: TestApp, id: string): Record<string, unknown> {
  const row = test.sqlite.query('SELECT auth_config FROM connections WHERE id = ?').get(id) as {
    auth_config: string | null;
  };
  return JSON.parse(row.auth_config ?? '{}');
}

const kvRow = (test: TestApp) =>
  test.sqlite.query('SELECT value FROM kv WHERE key = ?').get(FALLBACK_KEY) as {
    value: string;
  } | null;

describe('a new install with no credential store', () => {
  it('asks, and keeps a password for the session until the user chooses', async () => {
    const test = await legacyApp();
    expect(await test.caller.system.getSecretsStatus()).toMatchObject({
      state: 'legacy',
      fallback: 'ask',
      storedPasswords: 0
    });

    const { id } = await test.caller.providerProfiles.create({ profile: profile('first') });

    expect(authOf(test, id)).toEqual({ savePassword: false });
    expect(held(test, id)).toBe('db-secret');
    expect(kvRow(test)).toBeNull();
    expect((await test.caller.system.getSecretsStatus()).fallback).toBe('ask');
  });

  it('stores a password once the user chooses reduced protection', async () => {
    const test = await legacyApp();
    expect(
      await test.caller.system.setSecretsFallback({ mode: 'stored', deleteStoredPasswords: false })
    ).toEqual({ deleted: 0 });

    const { id } = await test.caller.providerProfiles.create({ profile: profile('kept') });

    const auth = authOf(test, id);
    expect(auth['savePassword']).toBe(true);
    const secrets = await test.getSecrets();
    expect(secrets.tryDecrypt(String(auth['password']), authAAD('password', id))).toBe('db-secret');
    expect(kvRow(test)).toEqual({ value: 'stored' });
  });

  it('on a switch to the session, deletes the stored passwords only when asked, and keeps the MCP token', async () => {
    const test = await legacyApp();
    await test.caller.system.setSecretsFallback({ mode: 'stored', deleteStoredPasswords: false });
    const { id } = await test.caller.providerProfiles.create({ profile: profile('kept') });
    const token = (await test.caller.mcp.getSettings()).token;
    expect(token.length).toBeGreaterThan(0);

    await test.caller.system.setSecretsFallback({ mode: 'session', deleteStoredPasswords: false });
    expect((await test.caller.system.getSecretsStatus()).storedPasswords).toBe(1);

    expect(
      await test.caller.system.setSecretsFallback({ mode: 'session', deleteStoredPasswords: true })
    ).toEqual({ deleted: 1 });
    expect(authOf(test, id)).toEqual({ savePassword: false });
    expect(held(test, id)).toBe('db-secret');
    expect((await test.caller.mcp.getSettings()).token).toBe(token);
  });
});

describe('the question', () => {
  it('goes to one window at a time, and comes back after Not now', async () => {
    const test = await legacyApp();
    const claim = async () => (await test.caller.system.claimSecretsQuestion()).ask;

    expect([await claim(), await claim()]).toEqual([true, false]);
    await test.caller.system.releaseSecretsQuestion();
    expect(await claim()).toBe(true);
    await test.caller.system.setSecretsFallback({ mode: 'session', deleteStoredPasswords: false });
    expect(await claim()).toBe(false);
  });
});

describe('an install that already stores secrets', () => {
  it('keeps storing them with no question and no write of the choice', async () => {
    const test = await legacyApp();
    // A row as an earlier build left it: a password under the key from the database.
    const secrets = await test.getSecrets();
    test.sqlite
      .query(
        `INSERT INTO connections (id, provider_id, name, uri, auth_config, created_at, updated_at)
         VALUES ('old', 'postgresql', 'old', NULL, ?, 0, 0)`
      )
      .run(
        JSON.stringify({
          savePassword: true,
          password: secrets.encrypt('old-pw', authAAD('password', 'old'))
        })
      );

    expect((await test.caller.system.getSecretsStatus()).fallback).toBe('stored');
    const { id } = await test.caller.providerProfiles.create({ profile: profile('next') });
    expect(authOf(test, id)['savePassword']).toBe(true);
    expect(kvRow(test)).toBeNull();
  });
});

describe('a device with a credential store', () => {
  it('offers no choice and refuses one', async () => {
    app = await createTestApp(`fallback-key-${Math.random().toString(36).slice(2, 8)}`);
    expect((await app.caller.system.getSecretsStatus()).fallback).toBeUndefined();
    const refused = await rejection(
      app.caller.system.setSecretsFallback({ mode: 'session', deleteStoredPasswords: false })
    );
    expect(refused.message).toContain('no credential store');
  });
});
