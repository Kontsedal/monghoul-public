import { afterAll, afterEach, describe, expect, it } from 'bun:test';
import { createServer, type Server } from 'node:net';
import { type AttemptScope, withAttemptScope } from '@sidecar/operations/attemptScope';
import type { SSHTunnel, TunnelInfo } from '@sidecar/platform/sshTunnelService';
import {
  PostgresqlContexts,
  type PostgresqlTarget
} from '@sidecar/providers/postgresql/client/postgresqlContexts';
import { createAttemptLog } from '@tests/helpers/app/attemptLog';
import { rejection } from '@tests/helpers/rejection';

/**
 * The open rows of a PostgreSQL generation with no server: the shared tunnel's failure is one row,
 * the first caller's, under that caller's scope; a refused port names its stage; a Cancel during
 * the tunnel ends the row `cancelled`. The live file `postgresql/client/connectionOpenLog.integration.test.ts` covers
 * an open that works, a reuse and a reconnect.
 */

const log = createAttemptLog('postgresql-open-log');
afterAll(() => log.close());
const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

const PASSWORD = 'fake-pg-pass-9';
const SECRETS = ['db.internal.example', 'app_user', PASSWORD, 'bastion.example', 'jumper'];
let profiles = 0;

/** A port that nothing listens on. */
async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as { port: number };
  await new Promise<void>((done) => server.close(() => done()));
  return port;
}

function target(options: { port?: number; ssh?: boolean; host?: string } = {}): PostgresqlTarget {
  return {
    connectionId: `pg-${++profiles}`,
    revision: 2,
    name: 'Shop',
    config: {
      version: 1,
      host: options.host ?? 'db.internal.example',
      port: options.port ?? 5432,
      database: 'shop',
      username: 'app_user',
      tls: { mode: 'disable' },
      connectTimeoutMs: 5000,
      queryTimeoutMs: 30_000,
      resultCap: 1000,
      accessMode: 'read-write',
      ...(options.ssh
        ? { ssh: { host: 'bastion.example', port: 22, username: 'jumper', authMethod: 'password' } }
        : {})
    },
    password: PASSWORD,
    sshPassword: 'fake-ssh-pass-9'
  };
}

/** A tunnel that settles when the case says, and counts its opens. */
function gatedTunnel() {
  let settle: (result: TunnelInfo | Error) => void = () => {};
  let opens = 0;
  const tunnels = {
    createTunnel(
      _config: unknown,
      _host: string,
      _port: number,
      signal?: AbortSignal
    ): Promise<TunnelInfo> {
      opens++;
      return new Promise((resolve, reject) => {
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
        settle = (result) => (result instanceof Error ? reject(result) : resolve(result));
      });
    }
  } as unknown as SSHTunnel;
  return { tunnels, settle: (result: TunnelInfo | Error) => settle(result), opens: () => opens };
}

const scope = (parentOperationId: string): AttemptScope => ({
  parentOperationId,
  origin: 'user',
  source: 'editor'
});

/** The connection rows of `connectionId`, with their steps. */
function rowsOf(connectionId: string) {
  return log
    .rowsOf('connection')
    .filter((operationId) => operationId.startsWith(`connect:${connectionId}:`))
    .map((operationId) => ({ ...log.activity(operationId), steps: log.steps(operationId) }));
}

describe('PostgreSQL open rows', () => {
  it('two concurrent leases on a failing shared tunnel: one row, the first caller its owner', async () => {
    const gate = gatedTunnel();
    const contexts = new PostgresqlContexts(gate.tunnels, () => {}, 60_000, log.attempts);
    const at = target({ ssh: true });
    const first = rejection(
      withAttemptScope(scope('q1'), () => contexts.openDataClient(at, 'shop', undefined))
    );
    const second = rejection(
      withAttemptScope(scope('q2'), () => contexts.openDataClient(at, 'shop', undefined))
    );
    await Bun.sleep(10);
    gate.settle(new Error('getaddrinfo ENOTFOUND bastion.example'));
    await first;
    await second;
    expect(gate.opens()).toBe(1);
    const [row, ...more] = rowsOf(at.connectionId);
    expect(more).toEqual([]);
    expect(row).toMatchObject({
      providerId: 'postgresql',
      action: 'open',
      state: 'error',
      origin: 'user',
      source: 'editor',
      parentOperationId: 'q1',
      targetSnapshot: {
        kind: 'saved',
        profileId: at.connectionId,
        configRevision: 2,
        label: 'Shop'
      },
      error: { phase: 'tunnel', code: 'HOST_NOT_FOUND' }
    });
    expect(row?.steps.map((step) => [step.phase, step.outcome])).toEqual([['tunnel', 'error']]);
    expect(log.text(row?.operationId ?? '')).not.toContain('bastion.example');
  });

  it('after a failed open, the next caller begins a new open row', async () => {
    const gate = gatedTunnel();
    const contexts = new PostgresqlContexts(gate.tunnels, () => {}, 60_000, log.attempts);
    const at = target({ ssh: true });
    const first = rejection(
      withAttemptScope(scope('q1'), () => contexts.openDataClient(at, 'shop', undefined))
    );
    await Bun.sleep(5);
    gate.settle(new Error('connect ECONNREFUSED'));
    await first;
    const again = rejection(
      withAttemptScope(scope('q2'), () => contexts.openDataClient(at, 'shop', undefined))
    );
    await Bun.sleep(5);
    gate.settle(new Error('connect ECONNREFUSED'));
    await again;
    expect(rowsOf(at.connectionId).map((row) => [row.action, row.parentOperationId])).toEqual([
      ['open', 'q1'],
      ['open', 'q2']
    ]);
  });

  it('a refused port with no SSH: one connect step, the tcp stage, no endpoint', async () => {
    const port = await closedPort();
    const contexts = new PostgresqlContexts(gatedTunnel().tunnels, () => {}, 60_000, log.attempts);
    const at = target({ port, host: '127.0.0.1' });
    await rejection(
      withAttemptScope(scope('q1'), () => contexts.openDataClient(at, 'shop', undefined))
    );
    const [row] = rowsOf(at.connectionId);
    expect(row?.error).toMatchObject({ phase: 'tcp', code: 'CONNECTION_REFUSED' });
    expect(row?.steps).toEqual([
      {
        phase: 'connect',
        outcome: 'error',
        metadata: { code: 'CONNECTION_REFUSED', transport: 'direct' }
      }
    ]);
    for (const secret of [...SECRETS, '127.0.0.1', `:${port}`]) {
      expect(log.text(row?.operationId ?? '')).not.toContain(secret);
    }
  });

  it('a Cancel during the tunnel ends the row cancelled', async () => {
    const gate = gatedTunnel();
    const contexts = new PostgresqlContexts(gate.tunnels, () => {}, 60_000, log.attempts);
    const at = target({ ssh: true });
    const stop = new AbortController();
    const running = rejection(
      withAttemptScope(scope('q1'), () => contexts.openDataClient(at, 'shop', stop.signal))
    );
    await Bun.sleep(5);
    stop.abort(new Error('stopped by the user'));
    await running;
    const [row] = rowsOf(at.connectionId);
    expect(row).toMatchObject({ action: 'open', state: 'cancelled' });
    expect(row?.error).toBeUndefined();
    expect(row?.steps.map((step) => [step.phase, step.outcome])).toEqual([['tunnel', 'cancelled']]);
  });

  it('with no recorder, an open writes nothing', async () => {
    const contexts = new PostgresqlContexts(gatedTunnel().tunnels);
    const at = target({ port: await closedPort(), host: '127.0.0.1' });
    await rejection(contexts.openDataClient(at, 'shop', undefined));
    expect(rowsOf(at.connectionId)).toEqual([]);
  });
});
