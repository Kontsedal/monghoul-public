import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { join } from 'node:path';
import type { PostgresqlProfileInput } from '@shared/providers/postgresql/postgresqlProfile';
import type { RedisProfileInput } from '@shared/providers/redis/redisProfile';
import { sessionSecret } from '@sidecar/providers/postgresql/contract/postgresqlSessionSecrets';
import { SQL_CONNECT_ONLY } from '@sidecar/providers/profile/providerProfiles';
import { rejection } from '@tests/helpers/rejection';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import {
  FIXTURE_CONNECT_TIMEOUT_MS,
  FIXTURE_DATABASE,
  FIXTURE_ROLES,
  FIXTURE_SERVERS,
  postgresFixtureUp
} from '@tests/helpers/servers/postgresFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * Connect for a SQL profile's root: `providerProfiles.connect` opens one client of the engine and
 * gives it back, so the root shows connected; a missing password asks for one; a typed password
 * the server refused is forgotten, so the next Connect asks again; a profile that is not a SQL
 * engine's is refused. PostgreSQL's fixture.
 */

const CA = join(REPO_ROOT, 'docker/postgresql/certs/ca.crt');
const up = await postgresFixtureUp();
const READER = FIXTURE_ROLES.reader;

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`sql-connect-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

type TrpcError = { code: string; message: string };

function profile(over: Partial<PostgresqlProfileInput> = {}): PostgresqlProfileInput {
  return {
    providerId: 'postgresql',
    name: `Fixture ${Math.random().toString(36).slice(2, 6)}`,
    color: null,
    storeResultDocs: null,
    writeProtection: null,
    savePassword: true,
    config: {
      version: 1,
      host: 'localhost',
      port: FIXTURE_SERVERS.pg18.port,
      database: FIXTURE_DATABASE,
      username: READER.user,
      tls: { mode: 'verify-full', caPath: CA },
      connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
      queryTimeoutMs: 30_000,
      resultCap: 1000,
      accessMode: 'read-write'
    },
    secrets: {
      password: { action: 'set', value: READER.password, persist: true },
      sshPassword: { action: 'keep' }
    },
    ...over
  };
}

const statusOf = async (id: string) =>
  (await app.caller.connectionTree.getConnectionStatuses())[id];

describe.skipIf(!up)('providerProfiles.connect for a SQL root', () => {
  it('opens the root, which shows connected, and Disconnect closes it', async () => {
    const { id } = await app.caller.providerProfiles.create({ profile: profile() });
    expect(await statusOf(id)).toBeUndefined();
    await app.caller.providerProfiles.connect({ connectionId: id });
    expect(await statusOf(id)).toBe('online');
    await app.caller.providerProfiles.disconnect({ connectionId: id });
    expect(await statusOf(id)).toBeUndefined();
  });

  it('asks for a password the profile does not save, then connects with the typed one', async () => {
    const { id } = await app.caller.providerProfiles.create({
      profile: profile({
        savePassword: false,
        secrets: { password: { action: 'clear' }, sshPassword: { action: 'keep' } }
      })
    });
    const asked = await rejection<TrpcError>(
      app.caller.providerProfiles.connect({ connectionId: id })
    );
    expect(asked.message).toContain('PASSWORD_REQUIRED');
    await app.caller.providerProfiles.setSessionPassword({
      connectionId: id,
      configRevision: 1,
      password: READER.password
    });
    await app.caller.providerProfiles.connect({ connectionId: id });
    expect(await statusOf(id)).toBe('online');
  });

  it('forgets a typed password the server refused, so the next Connect asks again', async () => {
    const { id } = await app.caller.providerProfiles.create({
      profile: profile({
        savePassword: false,
        secrets: { password: { action: 'clear' }, sshPassword: { action: 'keep' } }
      })
    });
    await app.caller.providerProfiles.setSessionPassword({
      connectionId: id,
      configRevision: 1,
      password: 'not-the-password'
    });
    const refused = await rejection<TrpcError>(
      app.caller.providerProfiles.connect({ connectionId: id })
    );
    // The contexts turn the refusal into the prompt's code.
    expect([refused.code, refused.message]).toEqual(['UNAUTHORIZED', 'PASSWORD_REQUIRED']);
    expect(sessionSecret(id, 1, 'database')).toBeUndefined();
    const again = await rejection<TrpcError>(
      app.caller.providerProfiles.connect({ connectionId: id })
    );
    expect(again.message).toContain('PASSWORD_REQUIRED');
  });

  it('takes a Redis profile: it answers its own connection error', async () => {
    const redis: RedisProfileInput = {
      providerId: 'redis',
      name: 'Cache',
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config: {
        version: 1,
        host: 'localhost',
        port: 1,
        database: 0,
        username: '',
        tls: { mode: 'disable' },
        connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
        queryTimeoutMs: 30_000,
        accessMode: 'read-write',
        keySeparator: ':',
        scanCount: 500,
        databaseFilter: 'with-keys'
      },
      secrets: { password: { action: 'clear' }, sshPassword: { action: 'clear' } }
    };
    const { id } = await app.caller.providerProfiles.create({ profile: redis });
    const refused = await rejection<TrpcError>(
      app.caller.providerProfiles.connect({ connectionId: id })
    );
    // No Redis server listens on this port: the route tried, so the error is the connect's.
    expect(refused.code).toBe('BAD_REQUEST');
    expect(refused.message).not.toBe(SQL_CONNECT_ONLY);
  });
});
