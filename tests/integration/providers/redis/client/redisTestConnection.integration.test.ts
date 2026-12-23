import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { join } from 'node:path';
import type { RedisConfig } from '@shared/providers/redis/redisConfig';
import type { RedisProfileInput } from '@shared/providers/redis/redisProfile';
import { RedisConnection } from '@sidecar/providers/redis/client/redisConnection';
import { GUARD_TEXT, type RedisTestResponse } from '@sidecar/providers/redis/client/redisTest';
import { rejection } from '@tests/helpers/rejection';
import { freePort } from '@tests/helpers/servers/privateContainers';
import {
  RD_CA_PATH,
  RD_FIXTURE_SSH,
  RD_FIXTURE_USERS,
  RD_OTHER_CA_PATH,
  RD_ROOT,
  RD_SERVER_NAMES,
  RD_SERVERS,
  type RdFixtureServer,
  type RdFixtureUser,
  rdEndpoint,
  rdFixtureHost,
  redisFixtureUp
} from '@tests/helpers/servers/redisFixture';
import { offeredHostKey } from '@tests/helpers/servers/sshHostKey';
import { spyTelemetry } from '@tests/helpers/telemetrySpy';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * Test Connection for a Redis profile on the fixture, through the real route: the server's kind and
 * version on the three servers, every fixture user, a wrong password and a TLS or reach failure in
 * the user's words with no password, TLS with the CA and mutual TLS from the profile's files, and
 * the SSH tunnel with its host key. Run with `bun run test:redis`.
 */

const up = await redisFixtureUp();
const host = up ? rdFixtureHost() : '127.0.0.1';
const certs = (file: string) => join(RD_ROOT, 'docker/redis/certs', file);

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`rd-test-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(async () => {
  await app.runtime.redisConnections.closeAll();
  app.cleanup();
});

type TrpcError = { code: string; message: string; cause?: { code?: string } };

function profile(
  server: RdFixtureServer,
  user: RdFixtureUser = 'admin',
  over: Partial<RedisConfig> = {},
  password: string = RD_FIXTURE_USERS[user].password
): RedisProfileInput {
  return {
    providerId: 'redis',
    name: `Fixture ${server} ${user}`,
    color: null,
    storeResultDocs: null,
    writeProtection: null,
    savePassword: true,
    config: {
      version: 1,
      host,
      port: RD_SERVERS[server].port,
      database: 0,
      username: RD_FIXTURE_USERS[user].user ?? '',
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
      sshPassword: { action: 'keep' }
    }
  };
}

async function test(
  input: RedisProfileInput,
  trustedHostKey?: { host: string; port: number; keyType: string; sha256: string }
): Promise<RedisTestResponse> {
  return (await app.caller.providerProfiles.test({
    operationId: crypto.randomUUID(),
    profile: input,
    saved: null,
    ...(trustedHostKey ? { trustedHostKey } : {})
  })) as RedisTestResponse;
}

describe.skipIf(!up)('providerProfiles.test for Redis', () => {
  it('answers the kind, the version, the role and the database on the three servers', async () => {
    for (const server of RD_SERVER_NAMES) {
      const spec = RD_SERVERS[server];
      expect(await test(profile(server, 'admin', { database: 4 }))).toMatchObject({
        providerId: 'redis',
        serverKind: spec.server,
        serverVersion: spec.version,
        role: 'primary',
        database: 4,
        notices: []
      });
    }
  });

  it("connection:tested names the server's kind and major version, and no host or user", async () => {
    const telemetry = spyTelemetry();
    try {
      const input = profile('valkey8', 'admin');
      await test(input);
      const sent = await telemetry.next('connection:tested');
      expect(sent).toMatchObject({
        provider: 'redis',
        success: true,
        server_kind: 'valkey',
        server_major: Number(RD_SERVERS.valkey8.version.split('.')[0])
      });
      const text = JSON.stringify(sent);
      for (const word of [host, input.name, RD_FIXTURE_USERS.admin.user ?? 'default']) {
        expect(text).not.toContain(word);
      }
    } finally {
      telemetry.restore();
    }
  });

  it('every fixture user tests, a password-only profile as the default user', async () => {
    for (const user of Object.keys(RD_FIXTURE_USERS) as RdFixtureUser[]) {
      const answer = await test(profile('redis74', user));
      expect({ user, version: answer.serverVersion }).toEqual({
        user,
        version: RD_SERVERS.redis74.version
      });
    }
    expect((await test(profile('redis74', 'default'))).user.name).toBe('default');
  });

  it('a wrong password, a missing database and a closed port in the user words, no password', async () => {
    const wrong = await rejection<TrpcError>(
      test(profile('valkey8', 'writer', {}, 'not-the-password-xyz'))
    );
    expect(wrong.code).toBe('BAD_REQUEST');
    expect(wrong.message).toStartWith('The server refused the user name or the password:');
    expect(wrong.message).not.toContain('not-the-password-xyz');
    const range = await rejection<TrpcError>(test(profile('redis74', 'admin', { database: 99 })));
    expect(range.message).toBe('Database 99 does not exist on this server.');
    // A port the system gives as free: 56399 is the demo server's once `demo:up` ran.
    const port = await freePort();
    const closed = await rejection<TrpcError>(test(profile('redis74', 'admin', { port })));
    expect(closed.message).toStartWith(`Cannot reach the Redis server at ${host}:${port}`);
  });

  it('TLS with the fixture CA and the saved address; mutual TLS on redis8; another CA is refused', async () => {
    const tls = (server: RdFixtureServer, over: Partial<RedisConfig['tls']>) =>
      profile(server, 'admin', {
        host: '127.0.0.1',
        port: RD_SERVERS[server].tlsPort,
        tls: { mode: 'verify-ca', caPath: RD_CA_PATH, ...over }
      });
    expect((await test(tls('redis74', {}))).serverVersion).toBe(RD_SERVERS.redis74.version);
    const files = { clientCertPath: certs('client.crt'), clientKeyPath: certs('client.key') };
    expect((await test(tls('redis8', files))).serverVersion).toBe(RD_SERVERS.redis8.version);
    const bare = await rejection<TrpcError>(test(tls('redis8', {})));
    expect(bare.code).toBe('BAD_REQUEST');
    const other = await rejection<TrpcError>(test(tls('redis74', { caPath: RD_OTHER_CA_PATH })));
    expect(other.message).toStartWith(
      `The TLS handshake with 127.0.0.1:${RD_SERVERS.redis74.tlsPort} failed:`
    );
  });

  it('SSH asks for the host key, then reaches the server by its service name', async () => {
    const key = await offeredHostKey(RD_FIXTURE_SSH.port);
    const ssh = {
      host: '127.0.0.1',
      port: RD_FIXTURE_SSH.port,
      username: RD_FIXTURE_SSH.username,
      authMethod: 'password' as const
    };
    const tunnelled = (over: Partial<RedisConfig> = {}): RedisProfileInput => ({
      ...profile('valkey8', 'admin', {
        host: RD_SERVERS.valkey8.serviceName,
        port: 6379,
        ssh,
        ...over
      }),
      secrets: {
        password: { action: 'set', value: RD_FIXTURE_USERS.admin.password, persist: true },
        sshPassword: { action: 'set', value: RD_FIXTURE_SSH.password, persist: true }
      }
    });
    const untrusted = await rejection<TrpcError>(test(tunnelled()));
    expect(untrusted.cause?.code).toBe('HOST_KEY_UNTRUSTED');
    const trusted = { host: ssh.host, port: ssh.port, ...key };
    expect((await test(tunnelled(), trusted)).serverKind).toBe('valkey');
    // TLS through the tunnel checks the certificate against the service name.
    const tls = await test(
      tunnelled({ port: 6380, tls: { mode: 'verify-ca', caPath: RD_CA_PATH } }),
      trusted
    );
    expect(tls.serverVersion).toBe(RD_SERVERS.valkey8.version);
    expect(app.runtime.sshTunnelManager.getActiveTunnelCount()).toBe(0);
  });
});

describe.skipIf(!up)('the user and the read-only guard on the fixture', () => {
  const readOnly = (user: RdFixtureUser, server: RdFixtureServer = 'redis74') =>
    profile(server, user, { accessMode: 'read-only' });

  it('ACL WHOAMI names the user; the reader, which may not run it, keeps the configured name', async () => {
    expect((await test(profile('redis74', 'admin'))).user).toEqual({
      name: RD_FIXTURE_USERS.admin.user,
      verified: true
    });
    expect((await test(profile('valkey8', 'reader'))).user).toEqual({
      name: RD_FIXTURE_USERS.reader.user,
      verified: false
    });
    expect((await test(profile('redis74', 'default'))).user).toEqual({
      name: 'default',
      verified: true
    });
  });

  it('admin and default are app-only; the users with no ACL DRYRUN are unchecked', async () => {
    for (const server of RD_SERVER_NAMES) {
      expect((await test(readOnly('admin', server))).guard).toEqual({
        kind: 'app-only',
        text: GUARD_TEXT.appOnly
      });
    }
    expect((await test(readOnly('default'))).guard?.kind).toBe('app-only');
    for (const user of ['writer', 'reader', 'readonly'] as const) {
      expect({ user, guard: (await test(readOnly(user))).guard }).toEqual({
        user,
        guard: { kind: 'unchecked', text: GUARD_TEXT.unchecked }
      });
    }
    // A read-write profile gets no guard line.
    expect((await test(profile('redis74', 'admin'))).guard).toBeNull();
  });

  it('a user with no @write that may run ACL DRYRUN gets the server guard; nothing is written', async () => {
    const name = `monghoul_tmp_guard_${crypto.randomUUID().slice(0, 8)}`;
    const password = `tmp-${crypto.randomUUID()}`;
    const admin = await RedisConnection.open(rdEndpoint('redis74', 'admin'), {
      connectTimeoutMs: 5000
    });
    try {
      await admin.call(['ACL', 'SETUSER', name, 'on', `>${password}`, '+@all', '-@write', '~*']);
      const input = profile(
        'redis74',
        'admin',
        { accessMode: 'read-only', username: name },
        password
      );
      expect((await test(input)).guard).toEqual({ kind: 'server', text: GUARD_TEXT.server });
      // DRYRUN ran no command: the probe key does not exist.
      expect((await admin.call(['EXISTS', 'monghoul-probe'])).kind).toBe('integer');
      expect(JSON.stringify(await admin.call(['EXISTS', 'monghoul-probe']))).toContain('"0"');
    } finally {
      await admin.call(['ACL', 'DELUSER', name]);
      admin.close();
    }
  });
});
