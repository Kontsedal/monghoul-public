import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { PostgresqlConfig } from '@shared/providers/postgresql/postgresqlConfig';
import type { PostgresqlProfileInput } from '@shared/providers/postgresql/postgresqlProfile';
import { connectionRows } from '@tests/helpers/app/connectionLogs';
import { rejection } from '@tests/helpers/rejection';
import {
  FIXTURE_CONNECT_TIMEOUT_MS,
  FIXTURE_DATABASE,
  FIXTURE_ROLES,
  FIXTURE_SERVERS,
  FIXTURE_SSH,
  fixtureHost,
  postgresFixtureUp
} from '@tests/helpers/servers/postgresFixture';
import { offeredHostKey } from '@tests/helpers/servers/sshHostKey';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * The log row of a PostgreSQL Test Connection on the fixture: one `connection.test` row per test,
 * with the steps the test brackets, the stage the server's error names, and no host, port, user or
 * password in the row.
 */

const up = await postgresFixtureUp();
const READER = FIXTURE_ROLES.reader;

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`pg-test-log-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

function profile(
  over: Partial<PostgresqlConfig> = {},
  password: string = READER.password,
  sshPassword?: string
): PostgresqlProfileInput {
  return {
    providerId: 'postgresql',
    name: 'Fixture',
    color: null,
    storeResultDocs: null,
    writeProtection: null,
    savePassword: true,
    config: {
      version: 1,
      host: fixtureHost(),
      port: FIXTURE_SERVERS.pg18.port,
      database: FIXTURE_DATABASE,
      username: READER.user,
      tls: { mode: 'disable' },
      connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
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

const test = (input: PostgresqlProfileInput, saved: string | null = null, extra = {}) =>
  app.caller.providerProfiles.test({
    operationId: crypto.randomUUID(),
    profile: input,
    saved: saved ? { connectionId: saved } : null,
    ...extra
  });

/** No credential and no endpoint of the fixture in the row's stored text. */
function expectNoSecret(text: string): void {
  for (const secret of [
    READER.password,
    'wrong-fixture-pass-1',
    READER.user,
    FIXTURE_SSH.password,
    '127.0.0.1',
    String(FIXTURE_SERVERS.pg18.port),
    String(FIXTURE_SSH.port)
  ]) {
    expect(text).not.toContain(secret);
  }
}

describe.skipIf(!up)('the log row of a PostgreSQL test', () => {
  it('a good unsaved test: success, the connect and identity steps, no profile', async () => {
    await test(profile());
    const [row] = await connectionRows(app.caller);
    expect(row).toMatchObject({
      providerId: 'postgresql',
      action: 'test',
      state: 'success',
      connectionId: null,
      targetSnapshot: { kind: 'unsaved-test', providerId: 'postgresql', label: 'Fixture' }
    });
    expect(row?.steps).toEqual([
      { phase: 'connect', outcome: 'success' },
      { phase: 'identity', outcome: 'success' }
    ]);
    expectNoSecret(row?.text ?? '');
  });

  it('a wrong password is the auth stage with its SQLSTATE; a wrong database is select-target', async () => {
    await rejection(test(profile({}, 'wrong-fixture-pass-1')));
    await rejection(test(profile({ database: 'no_such_database' })));
    const [missing, refused] = await connectionRows(app.caller);
    expect(refused).toMatchObject({
      state: 'error',
      error: { phase: 'auth', code: 'AUTH_FAILED', sqlState: '28P01' }
    });
    expect(refused?.steps).toEqual([{ phase: 'connect', outcome: 'error' }]);
    expect(missing?.error).toMatchObject({
      phase: 'select-target',
      code: 'DATABASE_NOT_FOUND',
      sqlState: '3D000'
    });
    expectNoSecret(refused?.text ?? '');
    expectNoSecret(missing?.text ?? '');
  });

  it('a closed port is the tcp stage', async () => {
    await rejection(test(profile({ port: 1 })));
    const [row] = await connectionRows(app.caller);
    expect(row?.error).toMatchObject({ phase: 'tcp', code: 'CONNECTION_REFUSED' });
    expect(row?.text).not.toContain('127.0.0.1');
  });

  // The stage the error shows, and no step the code did not see. The fixture server accepts TLS,
  // so the TLS refusal case is MongoDB's (`tests/integration/connectionTestLog`).
  it('a name that does not resolve is the resolving stage, with no DNS step', async () => {
    await rejection(test(profile({ host: 'monghoul-rlq.invalid' })));
    const [row] = await connectionRows(app.caller);
    expect(row?.error).toMatchObject({ phase: 'resolving', code: 'HOST_NOT_FOUND' });
    expect(row?.steps.map((step) => step.phase)).not.toContain('resolving');
    expect(row?.text).not.toContain('monghoul-rlq.invalid');
  });

  it('a saved test names its profile', async () => {
    const { id } = await app.caller.providerProfiles.create({ profile: profile() });
    await test(profile(), id);
    const [row] = await connectionRows(app.caller);
    expect(row).toMatchObject({
      connectionId: id,
      state: 'success',
      targetSnapshot: { kind: 'saved', profileId: id, label: 'Fixture' }
    });
  });

  it('SSH: an untrusted host key is the tunnel stage; a trusted one has the tunnel step', async () => {
    const ssh = {
      host: fixtureHost(),
      port: FIXTURE_SSH.port,
      username: FIXTURE_SSH.username,
      authMethod: 'password' as const
    };
    const tunnelled = profile(
      { host: 'postgres18', port: 5432, ssh },
      READER.password,
      FIXTURE_SSH.password
    );
    await rejection(test(tunnelled));
    const key = await offeredHostKey(FIXTURE_SSH.port);
    await test(tunnelled, null, { trustedHostKey: { host: ssh.host, port: ssh.port, ...key } });
    const [trusted, untrusted] = await connectionRows(app.caller);
    expect(untrusted?.error).toMatchObject({ phase: 'tunnel', code: 'SSH_HOST_KEY' });
    expect(untrusted?.steps).toEqual([{ phase: 'tunnel', outcome: 'error' }]);
    expect(trusted?.steps.map((step) => step.phase)).toEqual(['tunnel', 'connect', 'identity']);
    expectNoSecret(untrusted?.text ?? '');
    expect(untrusted?.text).not.toContain('postgres18');
  });
});
