import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { join } from 'node:path';
import { TLSSocket } from 'node:tls';
import type { PostgresqlConfig } from '@shared/providers/postgresql/postgresqlConfig';
import type { PostgresqlProfileInput } from '@shared/providers/postgresql/postgresqlProfile';
import { CONNECT_TIMEOUT_TEXT } from '@sidecar/providers/postgresql/client/postgresqlConnect';
import type { PostgresqlTestResponse } from '@sidecar/providers/postgresql/client/postgresqlTest';
import { PasswordRequiredError } from '@sidecar/providers/profile/sessionPasswords';
import { rejection } from '@tests/helpers/rejection';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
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
 * Test Connection, TLS and SSH of a PostgreSQL profile on the fixture. The profile goes through the
 * real routes; each test is disposable and leaves the saved profile as it was.
 */

const ROOT = REPO_ROOT;
const CERTS = join(ROOT, 'docker/postgresql/certs');
const CA = join(CERTS, 'ca.crt');
const OTHER_CA = join(CERTS, 'other-ca.crt');
const up = await postgresFixtureUp();

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`pg-connection-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

type TrpcError = { code: string; message: string; cause?: { code?: string; message?: string } };
const READER = FIXTURE_ROLES.reader;

function config(over: Partial<PostgresqlConfig> = {}): PostgresqlConfig {
  return {
    version: 1,
    host: 'localhost',
    port: FIXTURE_SERVERS.pg18.port,
    database: FIXTURE_DATABASE,
    username: READER.user,
    tls: { mode: 'verify-full', caPath: CA },
    connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
    queryTimeoutMs: 30_000,
    resultCap: 1000,
    accessMode: 'read-write',
    ...over
  };
}

function profile(over: Partial<PostgresqlProfileInput> = {}): PostgresqlProfileInput {
  return {
    providerId: 'postgresql',
    name: 'Fixture',
    color: null,
    storeResultDocs: null,
    writeProtection: null,
    savePassword: true,
    config: config(),
    secrets: {
      password: { action: 'set', value: READER.password, persist: true },
      sshPassword: { action: 'keep' }
    },
    ...over
  };
}

function test(input: PostgresqlProfileInput, saved: string | null = null, operationId?: string) {
  return app.caller.providerProfiles.test({
    operationId: operationId ?? crypto.randomUUID(),
    profile: input,
    saved: saved ? { connectionId: saved } : null
  });
}

describe.skipIf(!up)('providerProfiles.test for PostgreSQL', () => {
  it('answers the server version, the database, the user and the time, on 15, 18 and the pooler', async () => {
    for (const [server, major] of [
      ['pg15', '15'],
      ['pg18', '18']
    ] as const) {
      const answer = await test(
        profile({ config: config({ port: FIXTURE_SERVERS[server].port }) })
      );
      expect(answer).toMatchObject({
        providerId: 'postgresql',
        database: FIXTURE_DATABASE,
        username: READER.user
      });
      expect(answer?.serverVersion.startsWith(major)).toBe(true);
      expect(answer?.connectionTimeMs).toBeGreaterThanOrEqual(0);
    }
    const pooled = await test(
      profile({
        config: config({ port: FIXTURE_SERVERS.pgbouncer.port, tls: { mode: 'disable' } })
      })
    );
    expect(pooled?.database).toBe(FIXTURE_DATABASE);
  });

  it('verify-full checks the chain and the host; require checks nothing; disable is plain', async () => {
    expect((await test(profile()))?.providerId).toBe('postgresql');
    const wrongCa = await rejection<TrpcError>(
      test(profile({ config: config({ tls: { mode: 'verify-full', caPath: OTHER_CA } }) }))
    );
    expect(wrongCa.code).toBe('BAD_REQUEST');
    expect(wrongCa.message).not.toContain('BEGIN CERTIFICATE');
    expect(
      (await test(profile({ config: config({ tls: { mode: 'require' } }) })))?.providerId
    ).toBe('postgresql');
    expect(
      (await test(profile({ config: config({ tls: { mode: 'disable' } }) })))?.providerId
    ).toBe('postgresql');
    const unreadable = await rejection<TrpcError>(
      test(
        profile({
          config: config({ tls: { mode: 'verify-full', caPath: join(CERTS, 'none.crt') } })
        })
      )
    );
    expect(unreadable.message).toContain('Cannot read the CA file');
  });

  it('an expired certificate is refused, with no fall back to a weaker mode', async () => {
    const server = expiredTlsServer();
    const port = await listen(server);
    try {
      const error = await rejection<TrpcError>(
        test(
          profile({
            config: config({
              port,
              tls: { mode: 'verify-full', caPath: join(CERTS, 'expired-ca.crt') }
            })
          })
        )
      );
      expect(error.message.toLowerCase()).toContain('expired');
    } finally {
      server.close();
    }
  });

  it('SSH with verify-full keeps the saved host as the TLS identity; the host key is checked', async () => {
    const key = await offeredHostKey(FIXTURE_SSH.port);
    const ssh = {
      host: fixtureHost(),
      port: FIXTURE_SSH.port,
      username: FIXTURE_SSH.username,
      authMethod: 'password' as const
    };
    const tunnelled = profile({
      config: config({ host: 'postgres18', port: 5432, ssh }),
      secrets: {
        password: { action: 'set', value: READER.password, persist: true },
        sshPassword: { action: 'set', value: FIXTURE_SSH.password, persist: true }
      }
    });
    // No recorded key: the test refuses and offers the key.
    const untrusted = await rejection<TrpcError>(test(tunnelled));
    expect(untrusted.cause?.code).toBe('HOST_KEY_UNTRUSTED');
    const trusted = await app.caller.providerProfiles.test({
      operationId: crypto.randomUUID(),
      profile: tunnelled,
      saved: null,
      trustedHostKey: { host: ssh.host, port: ssh.port, ...key }
    });
    expect(trusted?.database).toBe(FIXTURE_DATABASE);
    // A saved profile with another recorded key: changed.
    const saved = await app.caller.providerProfiles.create({
      profile: tunnelled,
      trustedHostKey: {
        host: ssh.host,
        port: ssh.port,
        keyType: key.keyType,
        sha256: `SHA256:${'Z'.repeat(43)}`
      }
    });
    const changed = await rejection<TrpcError>(
      test(
        {
          ...tunnelled,
          secrets: { password: { action: 'keep' }, sshPassword: { action: 'keep' } }
        },
        saved.id
      )
    );
    expect(changed.cause?.code).toBe('HOST_KEY_CHANGED');
    // The tunnel and the client of each test closed.
    expect(app.runtime.sshTunnelManager.getActiveTunnelCount()).toBe(0);
  });

  it('a kept password goes only with its identity; a test of a MongoDB row is refused', async () => {
    const saved = await app.caller.providerProfiles.create({ profile: profile() });
    const keep = {
      password: { action: 'keep' as const },
      sshPassword: { action: 'keep' as const }
    };
    // Another port is another server: the kept password stays behind, and the role needs one.
    const moved = await rejection<TrpcError>(
      test(
        profile({ config: config({ port: FIXTURE_SERVERS.pg15.port }), secrets: keep }),
        saved.id
      )
    );
    expect(moved.code).toBe('BAD_REQUEST');
    const { toMongoProfileInput } = await import('@shared/providers/mongodb/mongoProfileInput');
    const mongo = await app.caller.providerProfiles.create({
      profile: toMongoProfileInput({ name: 'Mongo', uri: 'mongodb://localhost:1' })
    });
    const other = await rejection<TrpcError>(test(profile(), mongo.id));
    expect(other.message).toContain('keeps its database type');
  });

  it('a kept SSH password does not follow a new SSH host name', async () => {
    const key = await offeredHostKey(FIXTURE_SSH.port);
    const ssh = {
      host: fixtureHost(),
      port: FIXTURE_SSH.port,
      username: FIXTURE_SSH.username,
      authMethod: 'password' as const
    };
    const tunnelled = (host: string) =>
      profile({
        config: config({ host: 'postgres18', port: 5432, ssh: { ...ssh, host } }),
        secrets: {
          password: { action: 'set', value: READER.password, persist: true },
          sshPassword: { action: 'keep' }
        }
      });
    const saved = await app.caller.providerProfiles.create({
      profile: {
        ...tunnelled(ssh.host),
        secrets: {
          password: { action: 'set', value: READER.password, persist: true },
          sshPassword: { action: 'set', value: FIXTURE_SSH.password, persist: true }
        }
      },
      trustedHostKey: { host: ssh.host, port: ssh.port, ...key }
    });
    // The same SSH server by another name: a new identity, so the kept password stays behind.
    const other = ssh.host === 'localhost' ? '127.0.0.1' : 'localhost';
    const error = await rejection<TrpcError>(
      app.caller.providerProfiles.test({
        operationId: crypto.randomUUID(),
        profile: tunnelled(other),
        saved: { connectionId: saved.id },
        trustedHostKey: { host: other, port: ssh.port, ...key }
      })
    );
    expect(error.code).toBe('BAD_REQUEST');
    // The kept password with the saved name still connects.
    expect((await test(tunnelled(ssh.host), saved.id))?.database).toBe(FIXTURE_DATABASE);
  });

  it('a Cancel during the SSH handshake ends the test at once', async () => {
    const silent = createServer(() => {});
    const port = await listen(silent);
    try {
      const operationId = crypto.randomUUID();
      const pending = rejection<TrpcError>(
        app.caller.providerProfiles.test({
          operationId,
          profile: profile({
            config: config({
              host: 'postgres18',
              port: 5432,
              ssh: { host: '127.0.0.1', port, username: 'u', authMethod: 'password' }
            }),
            secrets: {
              password: { action: 'set', value: READER.password, persist: true },
              sshPassword: { action: 'set', value: 'x', persist: true }
            }
          }),
          saved: null
        })
      );
      await Bun.sleep(200);
      const asked = Date.now();
      await app.caller.operations.cancelTask({ operationId });
      expect((await pending).code).toBe('BAD_REQUEST');
      expect(Date.now() - asked).toBeLessThan(3000);
    } finally {
      silent.close();
    }
  });

  it('a test writes no row and opens no context; a failed and a cancelled test leave the saved profile as it was', async () => {
    const saved = await app.caller.providerProfiles.create({ profile: profile() });
    const before = app.sqlite.query('SELECT * FROM connections').all();
    // A kept password is read from the saved profile.
    const kept = (await test(
      profile({ secrets: { password: { action: 'keep' }, sshPassword: { action: 'keep' } } }),
      saved.id
    )) as PostgresqlTestResponse;
    expect(kept.username).toBe(READER.user);
    const failed = await rejection<TrpcError>(
      test(
        profile({
          secrets: {
            password: { action: 'set', value: 'wrong', persist: true },
            sshPassword: { action: 'keep' }
          }
        }),
        saved.id
      )
    );
    expect(failed.code).toBe('BAD_REQUEST');
    expect(failed.message).not.toContain('wrong');

    // A server that accepts and never answers: the Cancel ends the connect.
    const silent = createServer(() => {});
    const port = await listen(silent);
    try {
      const operationId = crypto.randomUUID();
      const pending = rejection<TrpcError>(
        test(
          profile({ config: config({ port, tls: { mode: 'disable' }, connectTimeoutMs: 60_000 }) }),
          saved.id,
          operationId
        )
      );
      await Bun.sleep(200);
      const asked = Date.now();
      await app.caller.operations.cancelTask({ operationId });
      const cancelled = await pending;
      expect(cancelled.code).toBe('BAD_REQUEST');
      // The Cancel ends the connect, not the 60 s connect timeout.
      expect(Date.now() - asked).toBeLessThan(5000);
    } finally {
      silent.close();
    }
    expect(app.sqlite.query('SELECT * FROM connections').all()).toEqual(before);
    expect(app.runtime.postgresqlContexts.openIds()).toEqual([]);
  });
});

describe('the connect timeout', () => {
  it('a server that accepts and never answers fails at the connect timeout', async () => {
    const silent = createServer(() => {});
    const port = await listen(silent);
    try {
      const started = Date.now();
      const error = await rejection<TrpcError>(
        test(
          profile({ config: config({ port, tls: { mode: 'disable' }, connectTimeoutMs: 1000 }) })
        )
      );
      // Whichever timer ends it first: `pg`'s ("timeout expired") or the race's own.
      expect([CONNECT_TIMEOUT_TEXT, 'timeout expired']).toContain(error.message);
      expect(Date.now() - started).toBeLessThan(5000);
    } finally {
      silent.close();
    }
  });
});

describe.skipIf(!up)('the generation of a saved profile', () => {
  it('opens on a read, shows online, and closes on Disconnect', async () => {
    const saved = await app.caller.providerProfiles.create({ profile: profile() });
    const target = await app.runtime.profileService.postgresqlTarget(saved.id);
    const one = await app.runtime.postgresqlContexts.withMetadataClient(
      target,
      FIXTURE_DATABASE,
      undefined,
      async (client) => (await client.query('SELECT 1 AS one')).rows[0]
    );
    expect(one).toEqual({ one: '1' });
    expect((await app.caller.connectionTree.getConnectionStatuses())[saved.id]).toBe('online');
    await app.caller.providerProfiles.disconnect({ connectionId: saved.id });
    expect(app.runtime.postgresqlContexts.isOpen(saved.id)).toBe(false);
    expect((await app.caller.connectionTree.getConnectionStatuses())[saved.id]).toBeUndefined();
  });

  it('an edit of the client key refuses a reader of the old revision', async () => {
    const saved = await app.caller.providerProfiles.create({ profile: profile() });
    const old = await app.runtime.profileService.postgresqlTarget(saved.id);
    await app.caller.providerProfiles.update({
      connectionId: saved.id,
      expectedConfigRevision: 1,
      profile: profile({
        config: config({ port: FIXTURE_SERVERS.pg15.port }),
        secrets: {
          password: { action: 'set', value: READER.password, persist: true },
          sshPassword: { action: 'keep' }
        }
      })
    });
    const stale = await rejection<Error>(
      app.runtime.postgresqlContexts.withMetadataClient(
        old,
        FIXTURE_DATABASE,
        undefined,
        async () => 1
      )
    );
    expect(stale.name).toBe('StaleProfileRevisionError');
  });

  it('a delete refuses a reader of the deleted profile; the shutdown closes every generation', async () => {
    const gone = await app.caller.providerProfiles.create({ profile: profile({ name: 'Gone' }) });
    const before = await app.runtime.profileService.postgresqlTarget(gone.id);
    await app.caller.providerProfiles.delete({ connectionId: gone.id, favorites: 'keep' });
    const refused = await rejection<Error>(
      app.runtime.postgresqlContexts.withMetadataClient(
        before,
        FIXTURE_DATABASE,
        undefined,
        async () => 1
      )
    );
    expect(refused.name).toBe('StaleProfileRevisionError');

    const kept = await app.caller.providerProfiles.create({ profile: profile({ name: 'Kept' }) });
    const target = await app.runtime.profileService.postgresqlTarget(kept.id);
    await app.runtime.postgresqlContexts.withMetadataClient(
      target,
      FIXTURE_DATABASE,
      undefined,
      async () => 1
    );
    expect(app.runtime.postgresqlContexts.isOpen(kept.id)).toBe(true);
    await app.runtime.dispose();
    expect(app.runtime.postgresqlContexts.openIds()).toEqual([]);
  });

  it('no saved password and none typed answers PASSWORD_REQUIRED; a typed one connects', async () => {
    const saved = await app.caller.providerProfiles.create({
      profile: profile({
        savePassword: false,
        secrets: { password: { action: 'keep' }, sshPassword: { action: 'keep' } }
      })
    });
    const missing = await rejection(app.runtime.profileService.postgresqlTarget(saved.id));
    expect(missing).toBeInstanceOf(PasswordRequiredError);
    await app.caller.providerProfiles.update({
      connectionId: saved.id,
      expectedConfigRevision: 1,
      profile: profile({
        savePassword: false,
        secrets: {
          password: { action: 'set', value: READER.password, persist: false },
          sshPassword: { action: 'keep' }
        }
      })
    });
    const target = await app.runtime.profileService.postgresqlTarget(saved.id);
    expect(target.password).toBe(READER.password);
  });
});

/** A server that answers PostgreSQL's TLS request with the expired certificate. */
function expiredTlsServer(): Server {
  const cert = readFileSync(join(CERTS, 'expired.crt'), 'utf8');
  const key = readFileSync(join(CERTS, 'expired.key'), 'utf8');
  return createServer((socket: Socket) => {
    socket.once('data', () => {
      // The 8-byte SSLRequest: answer S, then speak TLS with the expired certificate.
      socket.write('S');
      const tls = new TLSSocket(socket, { isServer: true, cert, key });
      tls.on('error', () => {});
    });
    socket.on('error', () => {});
  });
}

function listen(server: Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve(typeof address === 'object' && address ? address.port : 0);
    });
  });
}
