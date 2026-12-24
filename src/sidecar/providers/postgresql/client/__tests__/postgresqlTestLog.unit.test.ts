import { afterAll, afterEach, describe, expect, it } from 'bun:test';
import { createServer, type Server } from 'node:net';
import type { SSHTunnel, TunnelInfo } from '@sidecar/platform/sshTunnelService';
import type { PostgresqlTarget } from '@sidecar/providers/postgresql/client/postgresqlContexts';
import { testPostgresql } from '@sidecar/providers/postgresql/client/postgresqlTest';
import { createAttemptLog } from '@tests/helpers/app/attemptLog';

/**
 * The log row of a PostgreSQL test with no server: the tunnel and connect steps, the stage of a
 * refused port and of a failed tunnel, a Cancel, and no host, port or password in the row. The live
 * file `postgresql/client/connectionTestLog.integration.test.ts` covers a good test, a refused password and a missing
 * database on the fixture.
 */

const log = createAttemptLog('postgresql-test-log');
afterAll(() => log.close());
const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

const PASSWORD = 'fake-pg-pass-7';

/** A port that accepts and never answers, or one that nothing listens on. */
async function port(listen: boolean): Promise<number> {
  const server = createServer((socket) => socket.on('error', () => undefined));
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port: open } = server.address() as { port: number };
  if (listen) servers.push(server);
  else await new Promise<void>((done) => server.close(() => done()));
  return open;
}

function target(at: number, ssh = false): PostgresqlTarget {
  return {
    connectionId: 'unsaved',
    revision: 0,
    config: {
      version: 1,
      host: 'db.internal.example',
      port: at,
      database: 'shop',
      username: 'app_user',
      tls: { mode: 'disable' },
      connectTimeoutMs: 5000,
      queryTimeoutMs: 30_000,
      resultCap: 1000,
      accessMode: 'read-write',
      ...(ssh
        ? { ssh: { host: 'bastion.example', port: 22, username: 'jumper', authMethod: 'password' } }
        : {})
    },
    password: PASSWORD,
    sshPassword: undefined
  };
}

/** A tunnel to `localPort`, or one that fails as the SSH client does. */
function tunnels(localPort: number | Error): SSHTunnel {
  return {
    async createTunnel(): Promise<TunnelInfo> {
      if (localPort instanceof Error) throw localPort;
      return { id: 't', localPort, close: async () => {} };
    }
  } as unknown as SSHTunnel;
}

const SECRETS = ['db.internal.example', 'app_user', PASSWORD, 'bastion.example', 'jumper'];
const record = (at: PostgresqlTarget, through: SSHTunnel, signal = new AbortController().signal) =>
  log.test('postgresql', SECRETS, (steps) => testPostgresql(at, through, signal, steps), signal);

describe('the log row of a PostgreSQL test', () => {
  it('a refused port through the tunnel: the tunnel step ends, the connect is tcp', async () => {
    const closed = await port(false);
    const id = await record(target(5432, true), tunnels(closed));
    expect(log.activity(id)).toMatchObject({
      category: 'connection',
      action: 'test',
      state: 'error',
      error: { phase: 'tcp', code: 'CONNECTION_REFUSED' }
    });
    expect(log.steps(id)).toEqual([
      { phase: 'tunnel', outcome: 'success', metadata: { transport: 'ssh' } },
      {
        phase: 'connect',
        outcome: 'error',
        metadata: { code: 'CONNECTION_REFUSED', transport: 'direct' }
      }
    ]);
    for (const secret of [...SECRETS, '127.0.0.1', `:${closed}`]) {
      expect(log.text(id)).not.toContain(secret);
    }
  });

  it('a tunnel that fails is the tunnel stage, with no connect step', async () => {
    const id = await record(
      target(5432, true),
      tunnels(new Error('getaddrinfo ENOTFOUND bastion.example'))
    );
    expect(log.activity(id).error).toMatchObject({ phase: 'tunnel', code: 'HOST_NOT_FOUND' });
    expect(log.steps(id).map((step) => [step.phase, step.outcome])).toEqual([['tunnel', 'error']]);
    expect(log.text(id)).not.toContain('bastion.example');
  });

  it('a profile with no SSH has no tunnel step', async () => {
    const direct = target(await port(false));
    direct.config.host = '127.0.0.1';
    const id = await record(direct, tunnels(new Error('not used')));
    expect(log.steps(id).map((step) => step.phase)).toEqual(['connect']);
    expect(log.activity(id).error).toMatchObject({ phase: 'tcp' });
    expect(log.text(id)).not.toContain('127.0.0.1');
  });

  it('a Cancel while the server says nothing ends the row cancelled', async () => {
    const silent = await port(true);
    const stop = new AbortController();
    setTimeout(() => stop.abort(new Error('stopped by the user')), 50);
    const id = await record(target(5432, true), tunnels(silent), stop.signal);
    expect(log.activity(id).state).toBe('cancelled');
    expect(log.activity(id).error).toBeUndefined();
    expect(log.steps(id).map((step) => [step.phase, step.outcome])).toEqual([
      ['tunnel', 'success'],
      ['connect', 'cancelled']
    ]);
  });
});
