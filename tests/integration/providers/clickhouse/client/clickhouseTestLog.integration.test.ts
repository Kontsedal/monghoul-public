import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { ClickhouseConfig } from '@shared/providers/clickhouse/clickhouseConfig';
import type { ClickhouseProfileInput } from '@shared/providers/clickhouse/clickhouseProfile';
import { connectionRows } from '@tests/helpers/app/connectionLogs';
import { rejection } from '@tests/helpers/rejection';
import {
  CH_CA_PATH,
  CH_FIXTURE_DATABASE,
  CH_FIXTURE_SSH,
  CH_FIXTURE_USERS,
  CH_SERVERS,
  chFixtureHost,
  clickhouseFixtureUp
} from '@tests/helpers/servers/clickhouseFixture';
import { offeredHostKey } from '@tests/helpers/servers/sshHostKey';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * The log row of a ClickHouse Test Connection on the fixture: one `connection.test` row per test,
 * with its connect step (the one HTTP request), the stage of a refused password and of an
 * unreachable port, and no host, port, user or password in the row. Run with `bun run
 * test:clickhouse`.
 */

const up = await clickhouseFixtureUp();
const host = up ? chFixtureHost() : '127.0.0.1';
const READER = CH_FIXTURE_USERS.reader;

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`ch-test-log-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(async () => {
  await app.runtime.clickhouseContexts.closeAll();
  app.cleanup();
});

function profile(
  over: Partial<ClickhouseConfig> = {},
  password: string = READER.password,
  sshPassword?: string
): ClickhouseProfileInput {
  return {
    providerId: 'clickhouse',
    name: 'Fixture',
    color: null,
    storeResultDocs: null,
    writeProtection: null,
    savePassword: true,
    config: {
      version: 1,
      host,
      port: CH_SERVERS.ch268.port,
      database: CH_FIXTURE_DATABASE,
      username: READER.user,
      tls: { mode: 'disable' },
      connectTimeoutMs: 5000,
      queryTimeoutMs: 30_000,
      resultCap: 1000,
      accessMode: 'read-write',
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

const test = (input: ClickhouseProfileInput, extra = {}) =>
  app.caller.providerProfiles.test({
    operationId: crypto.randomUUID(),
    profile: input,
    saved: null,
    ...extra
  });

function expectNoSecret(text: string): void {
  for (const secret of [
    READER.password,
    'not-the-fixture-pass',
    READER.user,
    CH_FIXTURE_SSH.password,
    host,
    String(CH_SERVERS.ch268.port),
    '58299'
  ]) {
    expect(text).not.toContain(secret);
  }
}

describe.skipIf(!up)('the log row of a ClickHouse test', () => {
  it('a good test over HTTP and over HTTPS: success, one connect step', async () => {
    await test(profile());
    await test(
      profile({
        host: 'localhost',
        port: CH_SERVERS.ch268.tlsPort,
        tls: { mode: 'verify-ca', caPath: CH_CA_PATH }
      })
    );
    const [https, http] = await connectionRows(app.caller);
    expect(http).toMatchObject({ providerId: 'clickhouse', action: 'test', state: 'success' });
    expect(http?.steps).toEqual([{ phase: 'connect', outcome: 'success' }]);
    expect(https?.state).toBe('success');
    expect(https?.text).not.toContain('localhost');
    expectNoSecret(http?.text ?? '');
  });

  it('a refused password is the auth stage; a closed port is tcp', async () => {
    await rejection(test(profile({}, 'not-the-fixture-pass')));
    await rejection(test(profile({ port: 58299 })));
    const [closed, refused] = await connectionRows(app.caller);
    expect(refused?.error).toMatchObject({ phase: 'auth', code: 'AUTH_FAILED' });
    expect(refused?.error?.message).toContain('refused the user name or the password');
    expect(closed?.error).toMatchObject({ phase: 'tcp', code: 'CONNECTION_REFUSED' });
    expectNoSecret(refused?.text ?? '');
    expectNoSecret(closed?.text ?? '');
  });

  it('SSH: an untrusted key and a refused SSH password are the tunnel stage', async () => {
    const ssh = {
      host: 'localhost',
      port: CH_FIXTURE_SSH.port,
      username: CH_FIXTURE_SSH.username,
      authMethod: 'password' as const
    };
    const tunnelled = (sshPassword: string) =>
      profile({ host: 'clickhouse263', port: 8123, ssh }, READER.password, sshPassword);
    await rejection(test(tunnelled(CH_FIXTURE_SSH.password)));
    const key = await offeredHostKey(CH_FIXTURE_SSH.port);
    const trusted = { trustedHostKey: { host: ssh.host, port: ssh.port, ...key } };
    await test(tunnelled(CH_FIXTURE_SSH.password), trusted);
    await rejection(test(tunnelled('not-the-ssh-password'), trusted));
    const [refused, good, untrusted] = await connectionRows(app.caller);
    expect(untrusted?.error).toMatchObject({ phase: 'tunnel', code: 'SSH_HOST_KEY' });
    expect(good?.steps.map((step) => step.phase)).toEqual(['tunnel', 'connect']);
    expect(refused?.error).toMatchObject({ phase: 'tunnel' });
    expect(refused?.steps).toEqual([{ phase: 'tunnel', outcome: 'error' }]);
    expect(refused?.text).not.toContain('not-the-ssh-password');
    expect(untrusted?.text).not.toContain(String(CH_FIXTURE_SSH.port));
  });
});
