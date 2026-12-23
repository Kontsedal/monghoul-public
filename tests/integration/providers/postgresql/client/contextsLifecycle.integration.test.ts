import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PostgresqlConfig } from '@shared/providers/postgresql/postgresqlConfig';
import type { PostgresqlProfileInput } from '@shared/providers/postgresql/postgresqlProfile';
import { authAAD, sshPasswordAAD } from '@sidecar/connections/profileSecretAAD';
import { logger } from '@sidecar/platform/logger';
import { SSHTunnelService } from '@sidecar/platform/sshTunnelService';
import {
  clearLibpqEnvironment,
  PostgresqlContexts,
  type PostgresqlTarget
} from '@sidecar/providers/postgresql/client/postgresqlContexts';
import { createProviderProfilesRouter } from '@sidecar/providers/profile/providerProfiles';
import { UNREADABLE_SSH_PASSWORD } from '@sidecar/providers/profile/providerProfilesService';
import { PasswordRequiredError } from '@sidecar/providers/profile/sessionPasswords';
import { createProviderRegistry, MONGODB_PROVIDER } from '@sidecar/providers/providerRegistry';
import { createCallerFactory, providerErrorCode } from '@sidecar/trpc';
import { rejection } from '@tests/helpers/rejection';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import {
  FIXTURE_CONNECT_TIMEOUT_MS,
  FIXTURE_DATABASE,
  FIXTURE_ROLES,
  FIXTURE_SERVERS,
  FIXTURE_SSH,
  fixtureConfig,
  fixtureHost,
  postgresFixtureUp
} from '@tests/helpers/servers/postgresFixture';
import { offeredHostKey } from '@tests/helpers/servers/sshHostKey';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';
import pg from 'pg';

/**
 * The connection contexts' edge cases: the environment and the password, the tunnel and the
 * status through a generation's life, a policy edit, a release build's test, and the slot counts
 * under failure and idle closes.
 */

const up = await postgresFixtureUp();
const READER = FIXTURE_ROLES.reader;
const CA = join(REPO_ROOT, 'docker/postgresql/certs/ca.crt');
const tunnels = new SSHTunnelService();
const made: PostgresqlContexts[] = [];
afterEach(async () => {
  for (const contexts of made.splice(0)) await contexts.closeAll();
  await Bun.sleep(50);
  await tunnels.closeAllTunnels();
});

function contexts(statuses: Array<[string, boolean]> = [], idleMs?: number): PostgresqlContexts {
  const created = new PostgresqlContexts(tunnels, (id, open) => statuses.push([id, open]), idleMs);
  made.push(created);
  return created;
}

function target(
  over: Partial<PostgresqlConfig> = {},
  revision = 1,
  password: string = READER.password
): PostgresqlTarget {
  return {
    connectionId: 'pg-l',
    revision,
    config: {
      version: 1,
      host: fixtureHost(),
      port: FIXTURE_SERVERS.pg18.port,
      database: FIXTURE_DATABASE,
      username: READER.user,
      tls: { mode: 'disable' },
      connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
      queryTimeoutMs: 60_000,
      resultCap: 1000,
      accessMode: 'read-write',
      ...over
    },
    password,
    sshPassword: undefined
  };
}

async function sshTarget(
  password: string = READER.password,
  over: Partial<PostgresqlConfig> = {}
): Promise<PostgresqlTarget> {
  const base = target(
    {
      host: 'postgres18',
      port: 5432,
      ssh: {
        host: fixtureHost(),
        port: FIXTURE_SSH.port,
        username: FIXTURE_SSH.username,
        authMethod: 'password',
        hostKey: await offeredHostKey(FIXTURE_SSH.port)
      },
      ...over
    },
    1,
    password
  );
  return { ...base, sshPassword: FIXTURE_SSH.password };
}

const ONE = async (client: pg.Client) => (await client.query('SELECT 1 AS one')).rows[0];
const PID = async (client: pg.Client) =>
  (await client.query('SELECT pg_backend_pid() AS pid')).rows[0]?.pid as string;

/** The Monghoul sessions of the reader role on pg18. */
async function sessions(): Promise<number> {
  const admin = new pg.Client(fixtureConfig('pg18', 'admin'));
  await admin.connect();
  try {
    const { rows } = await admin.query(
      "SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name = 'Monghoul' AND usename = $1",
      [READER.user]
    );
    return rows[0].n as number;
  } finally {
    await admin.end();
  }
}

/**
 * Waits until the Monghoul session count is at most `expected`: a client ends in the background,
 * and a session another case left may end meanwhile.
 */
async function sessionsReach(expected: number): Promise<number> {
  const deadline = Date.now() + 5000;
  let count = await sessions();
  while (count > expected && Date.now() < deadline) {
    await Bun.sleep(100);
    count = await sessions();
  }
  return count;
}

/** Waits until `expected` of these backends are on the server: a client ends in the background. */
async function backendsReach(pids: string[], expected: number): Promise<number> {
  const admin = new pg.Client(fixtureConfig('pg18', 'admin'));
  await admin.connect();
  try {
    const count = async () =>
      (
        await admin.query(
          'SELECT count(*)::int AS n FROM pg_stat_activity WHERE pid = ANY($1::int[])',
          [pids.map(Number)]
        )
      ).rows[0].n as number;
    const deadline = Date.now() + 5000;
    let found = await count();
    while (found !== expected && Date.now() < deadline) {
      await Bun.sleep(100);
      found = await count();
    }
    return found;
  } finally {
    await admin.end();
  }
}

/** A server that accepts and never answers, and reports its sockets. */
async function silentServer() {
  const sockets = new Set<import('node:net').Socket>();
  let accepted = 0;
  const server = createServer((socket) => {
    accepted++;
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
  });
  const port = await listen(server);
  return {
    port,
    accepted: () => accepted,
    open: () => sockets.size,
    close: () => {
      for (const socket of sockets) socket.destroy();
      server.close();
    }
  };
}

/** Waits until `read()` answers `expected`, at most `ms`. */
async function settles(read: () => number, expected: number, ms = 2000): Promise<number> {
  const deadline = Date.now() + ms;
  while (read() !== expected && Date.now() < deadline) await Bun.sleep(50);
  return read();
}

function listen(server: Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port));
  });
}

describe('the libpq environment', () => {
  it('the runtime clears it when it starts', async () => {
    process.env['PGOPTIONS'] = '-c search_path=elsewhere';
    const started = await createTestApp(`pg-env-${Math.random().toString(36).slice(2, 8)}`);
    try {
      expect(process.env['PGOPTIONS']).toBeUndefined();
    } finally {
      delete process.env['PGOPTIONS'];
      await started.cleanup();
    }
  });

  it('the runtime removes every libpq value pg reads', () => {
    const env: Record<string, string | undefined> = {
      PGPASSWORD: 'x',
      PGPASSFILE: 'x',
      PGOPTIONS: '-c x=y',
      PGCLIENTENCODING: 'LATIN1',
      PGREPLICATION: 'database',
      PGSSLMODE: 'require',
      PGSSLNEGOTIATION: 'direct',
      PGUSER: 'u',
      KEEP: 'yes'
    };
    clearLibpqEnvironment(env);
    expect(env).toEqual({ KEEP: 'yes' });
  });
});

describe.skipIf(!up)('the generation through its life', () => {
  it('a failed connect shows no status and leaves no tunnel', async () => {
    const statuses: Array<[string, boolean]> = [];
    const generations = contexts(statuses);
    await rejection(
      generations.withMetadataClient(await sshTarget('wrong'), FIXTURE_DATABASE, undefined, ONE)
    );
    await Bun.sleep(150);
    expect([statuses, generations.isOpen('pg-l'), tunnels.getActiveTunnelCount()]).toEqual([
      [],
      false,
      0
    ]);
  });

  it('an aborted signal dials no SSH server', async () => {
    const silent = await silentServer();
    try {
      const generations = contexts();
      const controller = new AbortController();
      controller.abort(new Error('stopped'));
      const base = target({
        host: 'postgres18',
        port: 5432,
        ssh: { host: '127.0.0.1', port: silent.port, username: 'u', authMethod: 'password' }
      });
      await rejection(
        generations.withMetadataClient(
          { ...base, sshPassword: 'x' },
          FIXTURE_DATABASE,
          controller.signal,
          ONE
        )
      );
      await Bun.sleep(200);
      expect(silent.accepted()).toBe(0);
    } finally {
      silent.close();
    }
  });

  it('an aborted signal opens nothing', async () => {
    const statuses: Array<[string, boolean]> = [];
    const generations = contexts(statuses);
    const controller = new AbortController();
    controller.abort(new Error('stopped'));
    expect(
      (
        await rejection<Error>(
          generations.withMetadataClient(
            await sshTarget(),
            FIXTURE_DATABASE,
            controller.signal,
            ONE
          )
        )
      ).message
    ).toBe('stopped');
    await Bun.sleep(150);
    expect([statuses, tunnels.getActiveTunnelCount()]).toEqual([[], 0]);
  });

  it('the last idle close ends the tunnel and shows disconnected; the next read opens again', async () => {
    const statuses: Array<[string, boolean]> = [];
    const generations = contexts(statuses, 100);
    await generations.withMetadataClient(await sshTarget(), FIXTURE_DATABASE, undefined, ONE);
    expect([generations.isOpen('pg-l'), tunnels.getActiveTunnelCount()]).toEqual([true, 1]);
    await Bun.sleep(500);
    expect([generations.isOpen('pg-l'), tunnels.getActiveTunnelCount()]).toEqual([false, 0]);
    expect(
      await generations.withMetadataClient(await sshTarget(), FIXTURE_DATABASE, undefined, ONE)
    ).toEqual({ one: '1' });
    expect(statuses).toEqual([
      ['pg-l', true],
      ['pg-l', false],
      ['pg-l', true]
    ]);
  });

  it('a Cancel during the generation SSH handshake ends at once', async () => {
    const silent = createServer(() => {});
    const port = await listen(silent);
    try {
      const generations = contexts();
      const base = target({
        host: 'postgres18',
        port: 5432,
        ssh: { host: '127.0.0.1', port, username: 'u', authMethod: 'password' }
      });
      const controller = new AbortController();
      const pending = rejection<Error>(
        generations.withMetadataClient(
          { ...base, sshPassword: 'x' },
          FIXTURE_DATABASE,
          controller.signal,
          ONE
        )
      );
      await Bun.sleep(200);
      const asked = Date.now();
      controller.abort(new Error('stopped'));
      expect((await pending).message).toBe('stopped');
      expect(Date.now() - asked).toBeLessThan(2000);
    } finally {
      silent.close();
    }
  });

  it('the handshake itself stops with its last caller', async () => {
    const silent = await silentServer();
    try {
      const generations = contexts();
      const base = target({
        host: 'postgres18',
        port: 5432,
        ssh: { host: '127.0.0.1', port: silent.port, username: 'u', authMethod: 'password' }
      });
      const controller = new AbortController();
      const pending = rejection(
        generations.withMetadataClient(
          { ...base, sshPassword: 'x' },
          FIXTURE_DATABASE,
          controller.signal,
          ONE
        )
      );
      expect(await settles(silent.open, 1)).toBe(1);
      controller.abort(new Error('stopped'));
      await pending;
      expect(await settles(silent.open, 0)).toBe(0);
    } finally {
      silent.close();
    }
  });

  it('a connect that is stopped closes its socket', async () => {
    const silent = await silentServer();
    try {
      const generations = contexts();
      const controller = new AbortController();
      const pending = rejection(
        generations.withMetadataClient(
          target({ port: silent.port }),
          FIXTURE_DATABASE,
          controller.signal,
          ONE
        )
      );
      expect(await settles(silent.open, 1)).toBe(1);
      controller.abort(new Error('stopped'));
      await pending;
      expect(await settles(silent.open, 0)).toBe(0);
    } finally {
      silent.close();
    }
  });

  it('a close ends the idle clients on the server', async () => {
    const generations = contexts();
    const pids = await Promise.all(
      [1, 2].map(() =>
        generations.withMetadataClient(target(), FIXTURE_DATABASE, undefined, async (c) => {
          await c.query('SELECT pg_sleep(0.1)');
          return PID(c);
        })
      )
    );
    expect(await backendsReach(pids, 2)).toBe(2);
    await generations.close('pg-l');
    expect(await backendsReach(pids, 0)).toBe(0);
  });

  it('through a tunnel the TLS identity is the saved host: a name the certificate lacks is refused', async () => {
    const generations = contexts();
    const named = await sshTarget(READER.password, {
      host: 'monghoul-pgtest-18',
      tls: { mode: 'verify-full', caPath: CA }
    });
    const error = await rejection<Error>(
      generations.withMetadataClient(named, FIXTURE_DATABASE, undefined, ONE)
    );
    expect(error.message).toContain('monghoul-pgtest-18');
  });
});

describe.skipIf(!up)('the slot counts', () => {
  it('failed connects with waiters hang no caller', async () => {
    const generations = contexts();
    const results = await Promise.race([
      Promise.allSettled(
        Array.from({ length: 4 }, () =>
          generations.withMetadataClient(target({}, 1, 'wrong'), FIXTURE_DATABASE, undefined, ONE)
        )
      ),
      Bun.sleep(8000).then(() => 'hung' as const)
    ]);
    expect(results).not.toBe('hung');
    // A new password is a new revision in the app.
    expect(
      await generations.withMetadataClient(target({}, 2), FIXTURE_DATABASE, undefined, ONE)
    ).toEqual({ one: '1' });
  });

  it('a cancelled waiter takes no slot: two reads still run at once', async () => {
    const generations = contexts();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const hold = (client: pg.Client) => gate.then(() => ONE(client));
    const a = generations.withMetadataClient(target(), FIXTURE_DATABASE, undefined, hold);
    const b = generations.withMetadataClient(target(), FIXTURE_DATABASE, undefined, hold);
    await Bun.sleep(300);
    const controller = new AbortController();
    const waiting = rejection(
      generations.withMetadataClient(target(), FIXTURE_DATABASE, controller.signal, ONE)
    );
    controller.abort(new Error('stopped'));
    await waiting;
    release();
    await Promise.all([a, b]);
    let running = 0;
    let most = 0;
    await Promise.all(
      [1, 2, 3, 4].map(() =>
        generations.withMetadataClient(target(), FIXTURE_DATABASE, undefined, async (client) => {
          running++;
          most = Math.max(most, running);
          await client.query('SELECT pg_sleep(0.2)');
          running--;
        })
      )
    );
    expect(most).toBe(2);
  });

  it('after two idle closes, four reads still run', async () => {
    const generations = contexts([], 100);
    await Promise.all(
      [1, 2].map(() =>
        generations.withMetadataClient(target(), FIXTURE_DATABASE, undefined, async (c) =>
          c.query('SELECT pg_sleep(0.1)')
        )
      )
    );
    await Bun.sleep(400);
    const four = await Promise.race([
      Promise.all(
        [1, 2, 3, 4].map(() =>
          generations.withMetadataClient(target(), FIXTURE_DATABASE, undefined, ONE)
        )
      ),
      Bun.sleep(5000).then(() => 'hung' as const)
    ]);
    expect(four).toHaveLength(4);
  });

  it('an older caller of the same floor reuses the newer generation', async () => {
    const generations = contexts();
    const first = await generations.withMetadataClient(
      target({}, 2),
      FIXTURE_DATABASE,
      undefined,
      PID
    );
    expect(
      await generations.withMetadataClient(target({}, 1), FIXTURE_DATABASE, undefined, PID)
    ).toBe(first);
  });
});

describe.skipIf(!up)('the routes and the service', () => {
  let app: TestApp;
  beforeEach(async () => {
    app = await createTestApp(`pg-lifecycle-${Math.random().toString(36).slice(2, 8)}`);
  });
  afterEach(() => app.cleanup());

  function input(over: Partial<PostgresqlProfileInput> = {}): PostgresqlProfileInput {
    return {
      providerId: 'postgresql',
      name: 'Fixture',
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config: target().config,
      secrets: {
        password: { action: 'set', value: READER.password, persist: true },
        sshPassword: { action: 'keep' }
      },
      ...over
    };
  }
  const run = (profile: PostgresqlProfileInput) =>
    app.caller.providerProfiles.test({ operationId: crypto.randomUUID(), profile, saved: null });

  it('no password sends neither PGPASSWORD nor a pgpass entry', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pgpass-'));
    const file = join(dir, 'pgpass.conf');
    writeFileSync(file, `*:*:*:${READER.user}:${READER.password}\n`, { mode: 0o600 });
    const saved = { PGPASSWORD: process.env['PGPASSWORD'], PGPASSFILE: process.env['PGPASSFILE'] };
    process.env['PGPASSWORD'] = READER.password;
    process.env['PGPASSFILE'] = file;
    try {
      for (const password of [
        { action: 'clear' as const },
        { action: 'set' as const, value: '', persist: true }
      ]) {
        const error = await rejection<{ code: string }>(
          run(input({ secrets: { password, sshPassword: { action: 'keep' } } }))
        );
        expect(error.code).toBe('BAD_REQUEST');
      }
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it('a build without PostgreSQL tests no PostgreSQL profile', async () => {
    const router = createProviderProfilesRouter({
      profileService: app.runtime.profileService,
      connectionService: {} as never,
      operationsModel: app.mcpModels.operationsModel,
      tunnels: app.runtime.sshTunnelManager,
      registry: createProviderRegistry([MONGODB_PROVIDER]),
      attempts: app.runtime.connectionAttempts
    });
    const caller = createCallerFactory(router)({});
    const error = await rejection<{ cause?: unknown }>(
      caller.test({ operationId: crypto.randomUUID(), profile: input(), saved: null })
    );
    expect(providerErrorCode(error.cause)).toBe('PROVIDER_UNAVAILABLE');
  });

  it('a policy edit keeps the clients and lets a caller of the old revision read', async () => {
    const saved = await app.caller.providerProfiles.create({ profile: input() });
    const old = await app.runtime.profileService.postgresqlTarget(saved.id);
    const first = await app.runtime.postgresqlContexts.withMetadataClient(
      old,
      FIXTURE_DATABASE,
      undefined,
      PID
    );
    await app.caller.providerProfiles.update({
      connectionId: saved.id,
      expectedConfigRevision: 1,
      profile: input({
        config: { ...target().config, resultCap: 500 },
        secrets: { password: { action: 'keep' }, sshPassword: { action: 'keep' } }
      })
    });
    const next = await app.runtime.profileService.postgresqlTarget(saved.id);
    expect(next.revision).toBe(2);
    expect(
      await app.runtime.postgresqlContexts.withMetadataClient(
        next,
        FIXTURE_DATABASE,
        undefined,
        PID
      )
    ).toBe(first);
    expect(
      await app.runtime.postgresqlContexts.withMetadataClient(old, FIXTURE_DATABASE, undefined, PID)
    ).toBe(first);
  });

  it('a test closes its client, and no secret reaches a log line', async () => {
    const warn = spyOn(logger, 'warn');
    const debug = spyOn(logger, 'debug');
    try {
      const before = await sessions();
      for (let i = 0; i < 3; i++) await run(input());
      await rejection(
        run(
          input({
            secrets: {
              password: { action: 'set', value: 'wrong-secret-x', persist: true },
              sshPassword: { action: 'keep' }
            }
          })
        )
      );
      expect(await sessionsReach(before)).toBeLessThanOrEqual(before);
      const logged = JSON.stringify([...warn.mock.calls, ...debug.mock.calls]);
      for (const secret of [READER.password, 'wrong-secret-x'])
        expect(logged).not.toContain(secret);
    } finally {
      warn.mockRestore();
      debug.mockRestore();
    }
  });

  it('the test sends its telemetry event with no endpoint', async () => {
    const { getTelemetry } = await import('@sidecar/telemetry');
    const track = spyOn(getTelemetry(), 'track');
    try {
      await run(input());
      const call = track.mock.calls.find(([event]) => event === 'connection:tested');
      expect(call?.[1]).toEqual({
        success: true,
        // One word for the engine on every event.
        provider: 'postgresql',
        has_ssh: false,
        has_ssl: false
      });
    } finally {
      track.mockRestore();
    }
  });

  it('PASSWORD_REQUIRED for an unreadable stored password; a named error for an unreadable SSH one', async () => {
    const saved = await app.caller.providerProfiles.create({ profile: input() });
    const secrets = await app.getSecrets();
    app.sqlite.query('UPDATE connections SET auth_config = ? WHERE id = ?').run(
      JSON.stringify({
        savePassword: true,
        password: secrets.encrypt('x', authAAD('password', 'elsewhere'))
      }),
      saved.id
    );
    expect(await rejection(app.runtime.profileService.postgresqlTarget(saved.id))).toBeInstanceOf(
      PasswordRequiredError
    );

    // The input takes no recorded host key: the trust adds it.
    const { hostKey: _key, ...sshConfig } = (await sshTarget()).config.ssh ?? {
      hostKey: undefined
    };
    const ssh = await app.caller.providerProfiles.create({
      profile: input({
        name: 'Ssh',
        config: { ...(await sshTarget()).config, ssh: sshConfig as PostgresqlConfig['ssh'] },
        secrets: {
          password: { action: 'set', value: READER.password, persist: true },
          sshPassword: { action: 'set', value: 'p', persist: true }
        }
      })
    });
    app.sqlite
      .query('UPDATE connections SET ssh_config = ? WHERE id = ?')
      .run(JSON.stringify({ password: secrets.encrypt('p', sshPasswordAAD('elsewhere')) }), ssh.id);
    expect(
      (await rejection<Error>(app.runtime.profileService.postgresqlTarget(ssh.id))).message
    ).toBe(UNREADABLE_SSH_PASSWORD);
  });
});
