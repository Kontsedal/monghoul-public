import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { RedisConfig } from '@shared/providers/redis/redisConfig';
import type { RedisProfileInput } from '@shared/providers/redis/redisProfile';
import { connectionRows } from '@tests/helpers/app/connectionLogs';
import { rejection } from '@tests/helpers/rejection';
import { freePort } from '@tests/helpers/servers/privateContainers';
import {
  RD_CA_PATH,
  RD_FIXTURE_SSH,
  RD_FIXTURE_USERS,
  RD_SERVERS,
  rdFixtureHost,
  redisFixtureUp
} from '@tests/helpers/servers/redisFixture';
import { offeredHostKey } from '@tests/helpers/servers/sshHostKey';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * The log row of a Redis Test Connection on the fixture: one `connection.test` row per test, with
 * its connect and select-target steps, the stage of a refused login, a missing database and a
 * closed port, and no host, port, user or password in the row. Run with `bun run test:redis`.
 */

const up = await redisFixtureUp();
const host = up ? rdFixtureHost() : '127.0.0.1';
const WRITER = RD_FIXTURE_USERS.writer;

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`rd-test-log-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(async () => {
  await app.runtime.redisConnections.closeAll();
  app.cleanup();
});

function profile(
  over: Partial<RedisConfig> = {},
  password: string = WRITER.password,
  sshPassword?: string
): RedisProfileInput {
  return {
    providerId: 'redis',
    name: 'Fixture',
    color: null,
    storeResultDocs: null,
    writeProtection: null,
    savePassword: true,
    config: {
      version: 1,
      host,
      port: RD_SERVERS.valkey8.port,
      database: 0,
      username: WRITER.user ?? '',
      tls: { mode: 'disable' },
      connectTimeoutMs: 5000,
      queryTimeoutMs: 30_000,
      accessMode: 'read-write',
      keySeparator: ':',
      scanCount: 500,
      databaseFilter: 'with-keys',
      ...over
    },
    secrets: {
      password: { action: 'set', value: password, persist: true },
      sshPassword:
        sshPassword === undefined
          ? { action: 'keep' }
          : { action: 'set', value: sshPassword, persist: true }
    }
  };
}

const test = (input: RedisProfileInput, extra = {}) =>
  app.caller.providerProfiles.test({
    operationId: crypto.randomUUID(),
    profile: input,
    saved: null,
    ...extra
  });

function expectNoSecret(text: string, ...more: string[]): void {
  for (const secret of [
    WRITER.password,
    'not-the-password-xyz',
    RD_FIXTURE_SSH.password,
    host,
    String(RD_SERVERS.valkey8.port),
    ...more
  ]) {
    expect(text).not.toContain(secret);
  }
}

describe.skipIf(!up)('the log row of a Redis test', () => {
  it('a good test, plain and over TLS: success with the connect and select-target steps', async () => {
    await test(profile());
    await test(
      profile({
        host: '127.0.0.1',
        port: RD_SERVERS.redis74.tlsPort,
        tls: { mode: 'verify-ca', caPath: RD_CA_PATH }
      })
    );
    const [tls, plain] = await connectionRows(app.caller);
    for (const row of [plain, tls]) {
      expect(row).toMatchObject({ providerId: 'redis', action: 'test', state: 'success' });
      expect(row?.steps).toEqual([
        { phase: 'connect', outcome: 'success' },
        { phase: 'select-target', outcome: 'success' }
      ]);
      expectNoSecret(row?.text ?? '', String(RD_SERVERS.redis74.tlsPort));
    }
  });

  it('a wrong password is auth, a missing database select-target, a closed port tcp', async () => {
    await rejection(test(profile({}, 'not-the-password-xyz')));
    await rejection(test(profile({ database: 99 })));
    const port = await freePort();
    await rejection(test(profile({ port })));
    const [closed, missing, refused] = await connectionRows(app.caller);
    expect(refused?.error).toMatchObject({ phase: 'auth', code: 'AUTH_FAILED' });
    expect(refused?.steps).toEqual([{ phase: 'connect', outcome: 'error' }]);
    expect(missing?.error).toMatchObject({ phase: 'select-target', code: 'DATABASE_NOT_FOUND' });
    expect(missing?.steps.map((step) => step.outcome)).toEqual(['success', 'error']);
    expect(closed?.error).toMatchObject({ phase: 'tcp', code: 'CONNECTION_REFUSED' });
    for (const row of [refused, missing, closed]) expectNoSecret(row?.text ?? '', String(port));
  });

  it('SSH: an untrusted key is the tunnel stage; a trusted one has the tunnel step', async () => {
    const ssh = {
      host: '127.0.0.1',
      port: RD_FIXTURE_SSH.port,
      username: RD_FIXTURE_SSH.username,
      authMethod: 'password' as const
    };
    const tunnelled = profile(
      { host: RD_SERVERS.valkey8.serviceName, port: 6379, ssh },
      WRITER.password,
      RD_FIXTURE_SSH.password
    );
    await rejection(test(tunnelled));
    const key = await offeredHostKey(RD_FIXTURE_SSH.port);
    await test(tunnelled, { trustedHostKey: { host: ssh.host, port: ssh.port, ...key } });
    const [trusted, untrusted] = await connectionRows(app.caller);
    expect(untrusted?.error).toMatchObject({ phase: 'tunnel', code: 'SSH_HOST_KEY' });
    expect(trusted?.steps.map((step) => step.phase)).toEqual([
      'tunnel',
      'connect',
      'select-target'
    ]);
    expectNoSecret(untrusted?.text ?? '', String(RD_FIXTURE_SSH.port));
  });
});
