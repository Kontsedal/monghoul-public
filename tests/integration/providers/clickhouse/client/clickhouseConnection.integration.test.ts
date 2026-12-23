import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { ClickhouseConfig } from '@shared/providers/clickhouse/clickhouseConfig';
import type { ClickhouseProfileInput } from '@shared/providers/clickhouse/clickhouseProfile';
import { readText, sendChecked } from '@sidecar/providers/clickhouse/client/clickhouseHttp';
import type { ClickhouseTestResponse } from '@sidecar/providers/clickhouse/client/clickhouseTest';
import { rejection } from '@tests/helpers/rejection';
import {
  CH_CA_PATH,
  CH_FIXTURE_DATABASE,
  CH_FIXTURE_SSH,
  CH_FIXTURE_USERS,
  CH_OTHER_CA_PATH,
  CH_SERVER_NAMES,
  CH_SERVERS,
  type ChFixtureServer,
  type ChFixtureUser,
  chFixtureHost,
  clickhouseFixtureUp
} from '@tests/helpers/servers/clickhouseFixture';
import { offeredHostKey } from '@tests/helpers/servers/sshHostKey';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * ClickHouse profiles, Test Connection, TLS, SSH and the generation's requests on the fixture.
 * The profile goes through the real routes on both servers. Run with `bun run test:clickhouse`.
 */

const up = await clickhouseFixtureUp();
const host = up ? chFixtureHost() : '127.0.0.1';

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`ch-connection-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(async () => {
  await app.runtime.clickhouseContexts.closeAll();
  app.cleanup();
});

type TrpcError = { code: string; message: string; cause?: { code?: string; message?: string } };

function config(
  server: ChFixtureServer,
  user: ChFixtureUser,
  over: Partial<ClickhouseConfig> = {}
): ClickhouseConfig {
  return {
    version: 1,
    host,
    port: CH_SERVERS[server].port,
    database: CH_FIXTURE_DATABASE,
    username: CH_FIXTURE_USERS[user].user,
    tls: { mode: 'disable' },
    connectTimeoutMs: 5000,
    queryTimeoutMs: 30_000,
    resultCap: 1000,
    accessMode: 'read-write',
    ...over
  };
}

function profile(
  server: ChFixtureServer,
  user: ChFixtureUser = 'reader',
  over: Partial<ClickhouseConfig> = {},
  password: string = CH_FIXTURE_USERS[user].password
): ClickhouseProfileInput {
  return {
    providerId: 'clickhouse',
    name: `Fixture ${server} ${user}`,
    color: null,
    storeResultDocs: null,
    writeProtection: null,
    savePassword: true,
    config: config(server, user, over),
    secrets: {
      password: { action: 'set', value: password, persist: true },
      sshPassword: { action: 'keep' }
    }
  };
}

function test(input: ClickhouseProfileInput, saved: string | null = null, trustedHostKey?: any) {
  return app.caller.providerProfiles.test({
    operationId: crypto.randomUUID(),
    profile: input,
    saved: saved ? { connectionId: saved } : null,
    ...(trustedHostKey ? { trustedHostKey } : {})
  });
}

describe.skipIf(!up)('providerProfiles.test for ClickHouse', () => {
  it('answers the version, the user, the database and the time zone on 26.3 and 26.8', async () => {
    for (const server of CH_SERVER_NAMES) {
      const answer = await test(profile(server));
      expect(answer).toMatchObject({
        providerId: 'clickhouse',
        database: CH_FIXTURE_DATABASE,
        username: CH_FIXTURE_USERS.reader.user
      });
      expect(answer?.serverVersion).toBe(CH_SERVERS[server].version);
      expect((answer as { timezone?: string })?.timezone?.length).toBeGreaterThan(0);
    }
  });

  it('checks the CA and the saved host over HTTPS, and names a refused certificate', async () => {
    for (const server of CH_SERVER_NAMES) {
      const tlsPort = CH_SERVERS[server].tlsPort;
      const verified = await test(
        profile(server, 'reader', {
          host: 'localhost',
          port: tlsPort,
          tls: { mode: 'verify-ca', caPath: CH_CA_PATH }
        })
      );
      expect(verified?.providerId).toBe('clickhouse');
      const wrongCa = await rejection<TrpcError>(
        test(
          profile(server, 'reader', {
            host: 'localhost',
            port: tlsPort,
            tls: { mode: 'verify-ca', caPath: CH_OTHER_CA_PATH }
          })
        )
      );
      expect(wrongCa.code).toBe('BAD_REQUEST');
      expect(wrongCa.message).toContain('certificate was refused');
      expect(wrongCa.message).not.toContain('BEGIN CERTIFICATE');
      // The fixture CA is not a system CA.
      const system = await rejection<TrpcError>(
        test(
          profile(server, 'reader', {
            host: 'localhost',
            port: tlsPort,
            tls: { mode: 'verify-system' }
          })
        )
      );
      expect(system.message).toContain('certificate was refused');
    }
  });

  it('names a refused password (code 516) and an unreachable server, never the password', async () => {
    const wrong = await rejection<TrpcError>(
      test(profile('ch268', 'reader', {}, 'not-the-password'))
    );
    expect(wrong.code).toBe('BAD_REQUEST');
    expect(wrong.message).toContain('refused the user name or the password (code 516)');
    expect(wrong.message).not.toContain('not-the-password');
    const closed = await rejection<TrpcError>(test(profile('ch268', 'reader', { port: 58299 })));
    expect(closed.message).toContain(`Cannot reach the ClickHouse server at ${host}:58299`);
  });

  it('a user with readonly = 1 connects and tests', async () => {
    for (const server of CH_SERVER_NAMES) {
      const answer = (await test(profile(server, 'readonly'))) as ClickhouseTestResponse;
      expect(answer.username).toBe(CH_FIXTURE_USERS.readonly.user);
    }
  });

  it('SSH asks for the host key, then dials 127.0.0.1 with the saved host as the TLS identity', async () => {
    const key = await offeredHostKey(CH_FIXTURE_SSH.port);
    const ssh = {
      host: 'localhost',
      port: CH_FIXTURE_SSH.port,
      username: CH_FIXTURE_SSH.username,
      authMethod: 'password' as const
    };
    const tunnelled = (over: Partial<ClickhouseConfig>): ClickhouseProfileInput => ({
      ...profile('ch263', 'reader', { host: 'clickhouse263', port: 8123, ssh, ...over }),
      secrets: {
        password: { action: 'set', value: CH_FIXTURE_USERS.reader.password, persist: true },
        sshPassword: { action: 'set', value: CH_FIXTURE_SSH.password, persist: true }
      }
    });
    const untrusted = await rejection<TrpcError>(test(tunnelled({})));
    expect(untrusted.cause?.code).toBe('HOST_KEY_UNTRUSTED');
    const trusted = { host: ssh.host, port: ssh.port, ...key };
    expect((await test(tunnelled({}), null, trusted))?.serverVersion).toBe(
      CH_SERVERS.ch263.version
    );
    // HTTPS through the tunnel: the certificate names `clickhouse263`, the saved host.
    const tls = await test(
      tunnelled({ port: 8443, tls: { mode: 'verify-ca', caPath: CH_CA_PATH } }),
      null,
      trusted
    );
    expect(tls?.serverVersion).toBe(CH_SERVERS.ch263.version);
    // A refused SSH password is the tunnel's own reason, with no password in it.
    const refused = await rejection<TrpcError>(
      test(
        {
          ...tunnelled({}),
          secrets: {
            password: { action: 'set', value: CH_FIXTURE_USERS.reader.password, persist: true },
            sshPassword: { action: 'set', value: 'not-the-ssh-password', persist: true }
          }
        },
        null,
        trusted
      )
    );
    expect(refused.code).toBe('BAD_REQUEST');
    expect(refused.message).toBe(
      'SSH connection failed: All configured authentication methods failed'
    );
    expect(refused.message).not.toContain('not-the-ssh-password');
    expect(app.runtime.sshTunnelManager.getActiveTunnelCount()).toBe(0);
  });
});

describe.skipIf(!up)('a saved ClickHouse profile', () => {
  async function create(input: ClickhouseProfileInput): Promise<string> {
    const summary = await app.caller.providerProfiles.create({ profile: input });
    return summary.id;
  }

  it('keeps no password in the view; a kept password tests the saved profile', async () => {
    const id = await create(profile('ch268'));
    const view = await app.caller.providerProfiles.get({ connectionId: id });
    expect(view).toMatchObject({
      providerId: 'clickhouse',
      availability: 'available',
      secrets: { password: 'stored', sshPassword: 'none' },
      hasPassword: true
    });
    expect(JSON.stringify(view)).not.toContain(CH_FIXTURE_USERS.reader.password);
    const kept = {
      ...profile('ch268'),
      secrets: { password: { action: 'keep' as const }, sshPassword: { action: 'keep' as const } }
    };
    expect(((await test(kept, id)) as ClickhouseTestResponse).username).toBe(
      CH_FIXTURE_USERS.reader.user
    );
    // A new server is a new identity: the kept password does not follow it.
    const moved = await rejection<TrpcError>(
      test({ ...kept, config: config('ch268', 'reader', { port: CH_SERVERS.ch263.port }) }, id)
    );
    expect(moved.message).toContain('code 516');
  });

  it('a read-only profile sends readonly = 2; the readonly = 1 user sends no setting', async () => {
    for (const server of CH_SERVER_NAMES) {
      const cases: Array<{
        user: 'reader' | 'readonly';
        accessMode: 'read-only' | 'read-write';
        settings: Record<string, number>;
        level: string;
      }> = [
        {
          user: 'reader' as const,
          accessMode: 'read-only' as const,
          settings: { readonly: 2 },
          level: '2'
        },
        { user: 'reader' as const, accessMode: 'read-write' as const, settings: {}, level: '0' },
        { user: 'readonly' as const, accessMode: 'read-only' as const, settings: {}, level: '1' }
      ];
      for (const { user, accessMode, settings, level } of cases) {
        const id = await create({
          ...profile(server, user, { accessMode }),
          name: `${server}-${user}-${accessMode}`
        });
        const target = await app.runtime.profileService.clickhouseTarget(id);
        const lease = await app.runtime.clickhouseContexts.lease(target);
        try {
          expect(lease.settings).toEqual(settings);
          const answer = await sendChecked(lease.endpoint, {
            query: "SELECT getSetting('readonly') FORMAT TSVRaw",
            settings: lease.settings,
            signal: lease.signal
          });
          expect((await readText(answer.body)).trim()).toBe(level);
        } finally {
          lease.release();
        }
        expect(app.runtime.clickhouseContexts.isOpen(id)).toBe(true);
        // The status snapshot a new window reads shows it online too.
        expect((await app.caller.connectionTree.getConnectionStatuses())[id]).toBe('online');
      }
    }
  });

  it('a disconnect and the shutdown end the requests in flight', async () => {
    const id = await create(profile('ch268'));
    const target = await app.runtime.profileService.clickhouseTarget(id);
    const contexts = app.runtime.clickhouseContexts;
    const slow = async () => {
      const lease = await contexts.lease(target);
      try {
        const answer = await sendChecked(lease.endpoint, {
          query: 'SELECT sleep(3) FORMAT TSVRaw',
          signal: lease.signal,
          headerTimeoutMs: 10_000
        });
        return await readText(answer.body);
      } finally {
        lease.release();
      }
    };
    const first = slow();
    await Bun.sleep(300);
    await app.caller.providerProfiles.disconnect({ connectionId: id });
    expect((await rejection(first)).message).toBe('The request was stopped.');
    expect(contexts.isOpen(id)).toBe(false);
    const second = slow();
    await Bun.sleep(300);
    await contexts.closeAll();
    expect((await rejection(second)).message).toBe('The request was stopped.');
    expect(contexts.inFlight(id)).toBe(0);
  });
});
