import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { connect, type Socket } from 'node:net';
import type {
  RedisOperations,
  RedisSlowLog,
  RedisSnapshot
} from '@shared/providers/monitor/monitorWireRedis';
import type { RedisConfig } from '@shared/providers/redis/redisConfig';
import type { RedisProfileInput } from '@shared/providers/redis/redisProfile';
import { rejection } from '@tests/helpers/rejection';
import {
  RD_FIXTURE_USERS,
  RD_SERVER_NAMES,
  RD_SERVERS,
  type RdFixtureServer,
  type RdFixtureUser,
  rdFixtureHost,
  redisFixtureUp
} from '@tests/helpers/servers/redisFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * The Redis Cluster Monitor through the real routes on the fixture: Redis 7.4, Redis 8 and Valkey
 * 8, as the admin, the reader (INFO only) and the writer (no INFO). A raw client that waits in
 * BLPOP is the Live list's blocked client and the Kill's target. Run with `bun run test:redis`.
 */

const up = await redisFixtureUp();
const host = up ? rdFixtureHost() : '127.0.0.1';

let app: TestApp;
const sockets: Socket[] = [];
beforeEach(async () => {
  app = await createTestApp(`rd-monitor-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.destroy();
  await app.runtime.redisConnections.closeAll();
  app.cleanup();
});

function profile(
  server: RdFixtureServer,
  user: RdFixtureUser = 'admin',
  over: Partial<RedisConfig> = {},
  writeProtection = false
): RedisProfileInput {
  return {
    providerId: 'redis',
    name: `Monitor ${server} ${user} ${Math.random().toString(36).slice(2, 6)}`,
    color: null,
    storeResultDocs: null,
    writeProtection: writeProtection ? { enabled: true } : null,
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
      password: { action: 'set', value: RD_FIXTURE_USERS[user].password, persist: true },
      sshPassword: { action: 'keep' }
    }
  };
}

async function create(input: RedisProfileInput): Promise<string> {
  return (await app.caller.providerProfiles.create({ profile: input })).id;
}

const snapshot = async (connectionId: string) =>
  (await app.caller.monitoring.snapshot({ connectionId })) as unknown as RedisSnapshot;
const operations = async (connectionId: string) =>
  (await app.caller.monitoring.operations({ connectionId })) as unknown as RedisOperations;
const slowLog = async (connectionId: string) =>
  (await app.caller.monitoring.statements({ connectionId })) as unknown as RedisSlowLog;

const resp = (...args: string[]) =>
  `*${args.length}\r\n${args.map((a) => `$${Buffer.byteLength(a)}\r\n${a}\r\n`).join('')}`;

/** A raw admin client that names itself and waits in BLPOP: the Live list's blocked client. */
async function blockedClient(server: RdFixtureServer, name: string): Promise<Socket> {
  const socket = connect({ host, port: RD_SERVERS[server].port });
  sockets.push(socket);
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('error', reject);
  });
  const { user, password } = RD_FIXTURE_USERS.admin;
  socket.write(resp('AUTH', user ?? 'default', password));
  socket.write(resp('CLIENT', 'SETNAME', name));
  socket.write(resp('BLPOP', `monitor:none:${name}`, '30'));
  return socket;
}

/** One admin command on a raw socket, for the test's own setup; its first reply line. */
async function admin(server: RdFixtureServer, ...args: string[]): Promise<string> {
  const socket = connect({ host, port: RD_SERVERS[server].port });
  sockets.push(socket);
  const { user, password } = RD_FIXTURE_USERS.admin;
  let text = '';
  const done = new Promise<string>((resolve) => {
    socket.on('data', (chunk) => {
      text += chunk.toString('utf8');
      const lines = text.split('\r\n');
      // AUTH's +OK, then the command's reply.
      if (lines.length > 2) resolve(text);
    });
  });
  socket.write(resp('AUTH', user ?? 'default', password) + resp(...args));
  const all = await done;
  socket.destroy();
  return all.split('\r\n').slice(1).join('\n');
}

const waitFor = async <T>(read: () => Promise<T>, ok: (value: T) => boolean): Promise<T> => {
  for (let i = 0; i < 40; i++) {
    const value = await read();
    if (ok(value)) return value;
    await Bun.sleep(100);
  }
  return read();
};

describe.skipIf(!up)('the Redis Cluster Monitor on the fixture', () => {
  for (const server of RD_SERVER_NAMES) {
    describe(server, () => {
      it('samples the server with one INFO on the monitor connection', async () => {
        const id = await create(profile(server));
        const sample = await snapshot(id);
        expect(sample.provider).toBe('redis');
        expect(sample.unavailable).toEqual([]);
        expect(sample.server?.role).toBe('master');
        expect(sample.server?.serverName).toBe(server === 'valkey8' ? 'valkey' : 'redis');
        expect(sample.info['used_memory']).toBeGreaterThan(0);
        expect(sample.maxClients).toBeGreaterThan(0);
        expect(sample.keyspace.find((db) => db.db === 0)?.keys).toBeGreaterThan(0);
      });

      it('lists a blocked client first, and never the monitor`s own connections', async () => {
        const id = await create(profile(server));
        await blockedClient(server, 'monitor-test-blocked');
        const list = await waitFor(
          () => operations(id),
          (l) => l.clients.some((c) => c.name === 'monitor-test-blocked')
        );
        const blocked = list.clients.find((c) => c.name === 'monitor-test-blocked');
        expect(blocked?.flags).toContain('b');
        expect(list.clients[0]?.flags).toContain('b');
        expect(list.clients.some((c) => c.name?.startsWith('monghoul-'))).toBe(false);
      });

      it('kills a client by its id and address, and calls a stale address ended', async () => {
        const id = await create(profile(server));
        await blockedClient(server, 'monitor-test-kill');
        const list = await waitFor(
          () => operations(id),
          (l) => l.clients.some((c) => c.name === 'monitor-test-kill')
        );
        const target = list.clients.find((c) => c.name === 'monitor-test-kill')!;
        const stale = await app.caller.monitoring.cancelOperation({
          connectionId: id,
          clientId: target.id,
          addr: '10.255.255.1:1',
          action: 'kill'
        });
        expect(stale).toEqual({ outcome: 'ended' });
        const killed = await app.caller.monitoring.cancelOperation({
          connectionId: id,
          clientId: target.id,
          addr: target.addr!,
          action: 'kill'
        });
        expect(killed).toEqual({ outcome: 'requested' });
        const after = await waitFor(
          () => operations(id),
          (l) => !l.clients.some((c) => c.id === target.id)
        );
        expect(after.clients.some((c) => c.id === target.id)).toBe(false);
      });

      it('reads the slow log, the arguments shown', async () => {
        const id = await create(profile(server));
        const before = (await admin(server, 'CONFIG', 'GET', 'slowlog-log-slower-than'))
          .split('\n')
          .find((line) => /^-?\d+$/.test(line));
        try {
          await admin(server, 'CONFIG', 'SET', 'slowlog-log-slower-than', '0');
          await admin(server, 'SET', 'monitor:slow:probe', 'value-seen');
          const log = await waitFor(
            () => slowLog(id),
            (l) => l.entries.some((e) => e.command.includes('monitor:slow:probe'))
          );
          expect(log.unavailable).toBeNull();
          expect(
            log.entries.find((e) => e.command.includes('monitor:slow:probe'))?.command
          ).toContain('value-seen');
        } finally {
          await admin(server, 'CONFIG', 'SET', 'slowlog-log-slower-than', before ?? '10000');
        }
      });
    });
  }

  it('the reader sees the sample, and is told which grants the lists need', async () => {
    const id = await create(profile('redis8', 'reader'));
    const sample = await snapshot(id);
    expect(sample.server).not.toBeNull();
    expect((await operations(id)).unavailable).toEqual({
      section: 'clients',
      reason: 'privilege',
      hint: expect.stringContaining('+client|list')
    });
    expect((await slowLog(id)).unavailable?.reason).toBe('privilege');
  });

  it('the writer may not run INFO: the sample says so, and does not fail', async () => {
    const id = await create(profile('redis8', 'writer'));
    const sample = await snapshot(id);
    expect(sample.server).toBeNull();
    expect(sample.unavailable[0]).toMatchObject({ section: 'info', reason: 'privilege' });
  });

  it('a read-only profile may not kill', async () => {
    const id = await create(profile('redis8', 'admin', { accessMode: 'read-only' }));
    const failure = await rejection(
      app.caller.monitoring.cancelOperation({
        connectionId: id,
        clientId: '1',
        addr: '127.0.0.1:1',
        action: 'kill'
      })
    );
    expect(String((failure as Error).message)).toContain('read-only');
  });

  it('a write-protected profile asks for the confirm before it kills', async () => {
    const id = await create(profile('redis8', 'admin', {}, true));
    await blockedClient('redis8', 'monitor-test-protected');
    const list = await waitFor(
      () => operations(id),
      (l) => l.clients.some((c) => c.name === 'monitor-test-protected')
    );
    const target = list.clients.find((c) => c.name === 'monitor-test-protected')!;
    const refused = await rejection(
      app.caller.monitoring.cancelOperation({
        connectionId: id,
        clientId: target.id,
        addr: target.addr!,
        action: 'kill'
      })
    );
    expect(String((refused as Error).message)).toContain('write-protected');
    const confirmed = await app.caller.monitoring.cancelOperation({
      connectionId: id,
      clientId: target.id,
      addr: target.addr!,
      action: 'kill',
      bypassWriteProtection: true
    });
    expect(confirmed).toEqual({ outcome: 'requested' });
  });
});
