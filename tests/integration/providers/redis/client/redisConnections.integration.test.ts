import { afterAll, describe, expect, it } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { RedisConfig } from '@shared/providers/redis/redisConfig';
import { SSHTunnelService } from '@sidecar/platform/sshTunnelService';
import { RedisConnection } from '@sidecar/providers/redis/client/redisConnection';
import {
  REDIS_LEASES_PER_PROFILE,
  RedisConnections,
  type RedisLease
} from '@sidecar/providers/redis/client/redisConnections';
import type { RedisTarget } from '@sidecar/providers/redis/client/redisEndpoint';
import { replyText } from '@sidecar/providers/redis/client/redisReplies';
import { rejection } from '@tests/helpers/rejection';
import {
  RD_CA_PATH,
  RD_FIXTURE_SSH,
  RD_FIXTURE_USERS,
  RD_ROOT,
  RD_SERVERS,
  type RdFixtureServer,
  type RdFixtureUser,
  rdEndpoint,
  rdFixtureHost,
  redisFixtureUp
} from '@tests/helpers/servers/redisFixture';
import { offeredHostKey } from '@tests/helpers/servers/sshHostKey';

/**
 * The Redis pool on the fixture: each lease's name in `CLIENT LIST` and gone after its release,
 * the fifth lease's wait, a Stop of a held `BLPOP` that the server confirms for the admin and that
 * only closes the socket for a user with no `CLIENT KILL`, the lease's own deadline, a disconnect
 * that leaves none of the profile's clients, mutual TLS from the profile's files, and the
 * generation's SSH tunnel. Nothing writes a key: `BLPOP` on a key that does not exist only waits.
 */

const up = await redisFixtureUp();
const tunnels = new SSHTunnelService();
const pools: RedisConnections[] = [];
afterAll(async () => {
  for (const pool of pools) await pool.closeAll();
  await tunnels.closeAllTunnels();
});

function pool(): RedisConnections {
  const made = new RedisConnections(tunnels);
  pools.push(made);
  return made;
}

/** A target of a fixture server for a user, as a saved profile gives it. */
function target(
  server: RdFixtureServer = 'redis74',
  user: RdFixtureUser = 'admin',
  config: Partial<RedisConfig> = {}
): RedisTarget {
  const credentials = RD_FIXTURE_USERS[user];
  return {
    connectionId: `rd-${randomUUID()}`,
    revision: 1,
    config: {
      version: 1,
      host: rdFixtureHost(),
      port: RD_SERVERS[server].port,
      database: 0,
      username: credentials.user ?? '',
      tls: { mode: 'disable' },
      connectTimeoutMs: 5000,
      queryTimeoutMs: 30_000,
      accessMode: 'read-write',
      keySeparator: ':',
      scanCount: 500,
      databaseFilter: 'with-keys',
      ...config
    },
    password: credentials.password,
    sshPassword: undefined
  };
}

/** The client names the server lists now, read by an admin connection of its own. */
async function clientNames(server: RdFixtureServer = 'redis74'): Promise<string[]> {
  const admin = await RedisConnection.open(rdEndpoint(server, 'admin'), {
    connectTimeoutMs: 5000
  });
  try {
    const list = replyText(await admin.call(['CLIENT', 'LIST']));
    return list
      .split('\n')
      .map((line) => /(?:^| )name=(\S*)/.exec(line)?.[1] ?? '')
      .filter((name) => name !== '');
  } finally {
    admin.close();
  }
}

/** Waits until `done` holds, for at most three seconds. */
async function until(done: () => Promise<boolean>): Promise<void> {
  for (let i = 0; i < 60; i++) {
    if (await done()) return;
    await Bun.sleep(50);
  }
  expect(await done()).toBe(true);
}

/** A key no seed holds, so `BLPOP` on it waits. */
const nowhere = () => `monghoul:test:nowhere:${randomUUID()}`;

describe.skipIf(!up)('the Redis pool on the fixture', () => {
  it('names each lease in CLIENT LIST, holds four, and lists none of them after the release', async () => {
    const connections = pool();
    const at = target();
    const op = randomUUID();
    const leases: RedisLease[] = [];
    for (let i = 0; i < REDIS_LEASES_PER_PROFILE; i++) {
      leases.push(await connections.lease(at, { operationId: `${op}-${i}`, database: 2 }));
    }
    const names = await clientNames();
    for (let i = 0; i < REDIS_LEASES_PER_PROFILE; i++) {
      expect(names).toContain(`monghoul-run-${op}-${i}`);
    }
    expect(
      replyText(await (leases[0] as RedisLease).connection.call(['CLIENT', 'INFO']))
    ).toContain(' db=2 ');
    let fifth: RedisLease | undefined;
    const waiting = connections.lease(at, { operationId: `${op}-5` }).then((lease) => {
      fifth = lease;
    });
    await Bun.sleep(100);
    expect(fifth).toBeUndefined();
    leases[0]?.release();
    await waiting;
    for (const lease of [...leases.slice(1), fifth as RedisLease]) lease.release();
    await until(
      async () => !(await clientNames()).some((name) => name.startsWith(`monghoul-run-${op}`))
    );
  });

  it('a Stop of a held BLPOP is server-confirmed for the admin, and the client is gone', async () => {
    const connections = pool();
    const op = randomUUID();
    const stop = new AbortController();
    const lease = await connections.lease(target(), { signal: stop.signal, operationId: op });
    // The kill goes through the browse connection, which opens in the background.
    await until(async () => (await clientNames()).includes('monghoul-browse'));
    const held = lease.connection.send(['BLPOP', nowhere(), '0']);
    stop.abort(new Error('stopped by the user'));
    expect(await lease.stopped()).toEqual({ cause: 'stop', confirmation: 'server-confirmed' });
    await rejection(held);
    lease.release();
    await until(async () => !(await clientNames()).includes(`monghoul-run-${op}`));
  });

  it('a user with no CLIENT KILL gets client-disconnected, and the closed socket still ends the BLPOP', async () => {
    const connections = pool();
    const op = randomUUID();
    const stop = new AbortController();
    const lease = await connections.lease(target('redis74', 'writer'), {
      signal: stop.signal,
      operationId: op
    });
    const held = lease.connection.send(['BLPOP', nowhere(), '0']);
    await until(async () => (await clientNames()).includes(`monghoul-run-${op}`));
    stop.abort(new Error('stopped by the user'));
    expect(await lease.stopped()).toEqual({ cause: 'stop', confirmation: 'client-disconnected' });
    await rejection(held);
    lease.release();
    await until(async () => !(await clientNames()).includes(`monghoul-run-${op}`));
  });

  it("the lease's own deadline ends a held BLPOP with no signal", async () => {
    const connections = pool();
    const op = randomUUID();
    const lease = await connections.lease(target(), {
      operationId: op,
      deadlineAt: Date.now() + 500
    });
    await rejection(lease.connection.send(['BLPOP', nowhere(), '0']));
    expect((await lease.stopped())?.cause).toBe('deadline');
    lease.release();
    await until(async () => !(await clientNames()).includes(`monghoul-run-${op}`));
  });

  it('two catalog reads of two databases at once each count their own database', async () => {
    const connections = pool();
    const at = target();
    const [zero, one] = await Promise.all([
      connections.read(at, { database: 0, commands: [['DBSIZE']] }),
      connections.read(at, { database: 1, commands: [['DBSIZE']] })
    ]);
    // The seed: the small keys in database 0, 200,000 strings in database 1.
    expect(Number(replyText(one?.[0] as never))).toBe(200_000);
    expect(Number(replyText(zero?.[0] as never))).toBeLessThan(1000);
    expect(connections.isOpen(at.connectionId)).toBe(true);
  });

  it("a Stop's kill does not wait behind a blocked catalog read", async () => {
    const connections = pool();
    const at = target();
    const stop = new AbortController();
    const op = randomUUID();
    const lease = await connections.lease(at, { signal: stop.signal, operationId: op });
    await until(async () => (await clientNames()).includes('monghoul-browse'));
    const blocked = connections.read(at, {
      database: 0,
      commands: [['XREAD', 'BLOCK', '1500', 'STREAMS', nowhere(), '$']]
    });
    const held = lease.connection.send(['BLPOP', nowhere(), '0']);
    await until(async () => (await clientNames()).includes(`monghoul-run-${op}`));
    const startedAt = Date.now();
    stop.abort(new Error('stopped by the user'));
    expect(await lease.stopped()).toEqual({ cause: 'stop', confirmation: 'server-confirmed' });
    // Behind the XREAD the kill would wait its 1.5 s.
    expect(Date.now() - startedAt).toBeLessThan(1000);
    await rejection(held);
    lease.release();
    expect((await blocked)[0]?.kind).toBe('null');
  });

  it('the service order of a disconnect, the run first, closes with no kill', async () => {
    const connections = pool();
    const at = target();
    const op = randomUUID();
    const run = new AbortController();
    const lease = await connections.lease(at, { signal: run.signal, operationId: op });
    await until(async () => (await clientNames()).includes('monghoul-browse'));
    const held = lease.connection.send(['BLPOP', nowhere(), '0']);
    await until(async () => (await clientNames()).includes(`monghoul-run-${op}`));
    // providerProfilesService.disconnect: stopWork aborts the run, then dispose closes the pool.
    run.abort(new Error('user'));
    void connections.close(at.connectionId);
    expect(await lease.stopped()).toEqual({ cause: 'closed', confirmation: 'client-disconnected' });
    await rejection(held);
    lease.release();
    await until(async () => !(await clientNames()).includes(`monghoul-run-${op}`));
  });

  it("a disconnect closes the profile's leases and its browse connection at once", async () => {
    const connections = pool();
    const at = target();
    const op = randomUUID();
    const lease = await connections.lease(at, { operationId: op });
    await until(async () => (await clientNames()).includes('monghoul-browse'));
    const before = (await clientNames()).filter((name) => name === 'monghoul-browse').length;
    await connections.close(at.connectionId);
    expect((await lease.stopped())?.cause).toBe('closed');
    lease.release();
    await until(async () => {
      const names = await clientNames();
      return (
        !names.includes(`monghoul-run-${op}`) &&
        names.filter((name) => name === 'monghoul-browse').length < before
      );
    });
  });

  it('redis8: mutual TLS from the profile files, checked against 127.0.0.1', async () => {
    const certs = (file: string) => join(RD_ROOT, 'docker/redis/certs', file);
    const at = target('redis8', 'admin', {
      host: '127.0.0.1',
      port: RD_SERVERS.redis8.tlsPort,
      tls: {
        mode: 'verify-ca',
        caPath: RD_CA_PATH,
        clientCertPath: certs('client.crt'),
        clientKeyPath: certs('client.key')
      }
    });
    const connections = pool();
    const lease = await connections.lease(at);
    expect(replyText(await lease.connection.call(['PING']))).toBe('PONG');
    expect(lease.connection.hello['version']).toBe(RD_SERVERS.redis8.version);
    lease.release();
    // Without the client certificate the server refuses the handshake.
    const { clientCertPath: _c, clientKeyPath: _k, ...noClient } = at.config.tls;
    const bare = {
      ...at,
      connectionId: `rd-${randomUUID()}`,
      config: { ...at.config, tls: noClient }
    };
    expect(await rejection(connections.lease(bare))).toBeInstanceOf(Error);
  });

  it('valkey8: a profile through SSH dials the tunnel, one tunnel a generation', async () => {
    const at = target('valkey8', 'admin', {
      host: RD_SERVERS.valkey8.serviceName,
      port: 6379,
      ssh: {
        host: '127.0.0.1',
        port: RD_FIXTURE_SSH.port,
        username: RD_FIXTURE_SSH.username,
        authMethod: 'password',
        hostKey: await offeredHostKey(RD_FIXTURE_SSH.port)
      }
    });
    const connections = pool();
    const through = { ...at, sshPassword: RD_FIXTURE_SSH.password };
    const a = await connections.lease(through);
    const b = await connections.lease(through);
    expect(a.connection.hello['server']).toBe('valkey');
    expect(replyText(await b.connection.call(['PING']))).toBe('PONG');
    a.release();
    b.release();
    await connections.close(through.connectionId);
  });
});
