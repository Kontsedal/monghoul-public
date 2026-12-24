import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { RedisProfileInput } from '@shared/providers/redis/redisProfile';
import { sessionSecret } from '@sidecar/providers/postgresql/contract/postgresqlSessionSecrets';
import { rejection } from '@tests/helpers/rejection';
import {
  RD_FIXTURE_USERS,
  RD_SERVERS,
  rdFixtureHost,
  redisFixtureUp
} from '@tests/helpers/servers/redisFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * Connect and Disconnect for a Redis root on the fixture: the root shows connected after Connect
 * and not after Disconnect; a profile that saves no password asks for one; a typed password the
 * server refused is forgotten, so the next Connect asks again. Run with `bun run test:redis`.
 */

const up = await redisFixtureUp();
const host = up ? rdFixtureHost() : '127.0.0.1';
const READER = RD_FIXTURE_USERS.reader;

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`rd-connect-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(async () => {
  await app.runtime.redisConnections.closeAll();
  app.cleanup();
});

type TrpcError = { code: string; message: string };

function profile(saved: boolean): RedisProfileInput {
  return {
    providerId: 'redis',
    name: `Fixture ${Math.random().toString(36).slice(2, 6)}`,
    color: null,
    storeResultDocs: null,
    writeProtection: null,
    savePassword: saved,
    config: {
      version: 1,
      host,
      port: RD_SERVERS.redis74.port,
      database: 0,
      username: READER.user,
      tls: { mode: 'disable' },
      connectTimeoutMs: 5000,
      queryTimeoutMs: 30_000,
      accessMode: 'read-write',
      keySeparator: ':',
      scanCount: 500,
      databaseFilter: 'with-keys'
    },
    secrets: {
      password: saved
        ? { action: 'set', value: READER.password, persist: true }
        : { action: 'clear' },
      sshPassword: { action: 'keep' }
    }
  };
}

const statusOf = async (id: string) =>
  (await app.caller.connectionTree.getConnectionStatuses())[id];

describe.skipIf(!up)('Connect for a Redis root on the fixture', () => {
  it('Connect shows the root connected, and Disconnect clears it', async () => {
    const { id } = await app.caller.providerProfiles.create({ profile: profile(true) });
    expect(await statusOf(id)).toBeUndefined();
    await app.caller.providerProfiles.connect({ connectionId: id });
    expect(await statusOf(id)).toBe('online');
    await app.caller.providerProfiles.disconnect({ connectionId: id });
    expect(await statusOf(id)).toBeUndefined();
  });

  it('asks for a password the profile does not save, then connects with the typed one', async () => {
    const { id } = await app.caller.providerProfiles.create({ profile: profile(false) });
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

  it('forgets a typed password the server refused (WRONGPASS), so the next Connect asks again', async () => {
    const { id } = await app.caller.providerProfiles.create({ profile: profile(false) });
    await app.caller.providerProfiles.setSessionPassword({
      connectionId: id,
      configRevision: 1,
      password: 'not-the-fixture-password'
    });
    const refused = await rejection<TrpcError>(
      app.caller.providerProfiles.connect({ connectionId: id })
    );
    expect(refused.code).toBe('BAD_REQUEST');
    expect(refused.message).toContain('WRONGPASS');
    expect(refused.message).not.toContain('not-the-fixture-password');
    expect(sessionSecret(id, 1, 'database')).toBeUndefined();
    const again = await rejection<TrpcError>(
      app.caller.providerProfiles.connect({ connectionId: id })
    );
    expect(again.message).toContain('PASSWORD_REQUIRED');
  });
});
