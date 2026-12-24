import { afterAll, afterEach, describe, expect, it } from 'bun:test';
import { createServer, type Server, type Socket } from 'node:net';
import type { RedisConfig } from '@shared/providers/redis/redisConfig';
import type { SSHTunnel, TunnelInfo } from '@sidecar/platform/sshTunnelService';
import type { RedisTarget } from '@sidecar/providers/redis/client/redisEndpoint';
import { RedisConnectionError } from '@sidecar/providers/redis/client/redisErrors';
import { RespReader, replyText } from '@sidecar/providers/redis/client/redisReplies';
import {
  CLUSTER_TEXT,
  GUARD_PROBE_KEY,
  GUARD_TEXT,
  NOT_TESTED_TEXT,
  redisConnectError,
  SENTINEL_TEXT,
  testRedis
} from '@sidecar/providers/redis/client/redisTest';
import { createAttemptLog } from '@tests/helpers/app/attemptLog';
import { rejection } from '@tests/helpers/rejection';

/**
 * Test Connection for a Redis profile against a fake server: the server's facts from HELLO, else
 * from `INFO server`; a cluster node, a Sentinel and a server older than 6.2 refused; the notice of
 * a version Monghoul does not test; the database index; and no password or SSH password in any
 * error, also when the server echoes them.
 */

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

const PASSWORD = 'fake-secret-pass-1';
const SSH_PASSWORD = 'fake-ssh-pass-1';

/** A RESP3 map of HELLO's fields. */
function hello(fields: Record<string, string>): string {
  const entries = Object.entries(fields);
  return `%${entries.length}\r\n${entries.map(([k, v]) => `+${k}\r\n+${v}\r\n`).join('')}`;
}

const REDIS_74 = { server: 'redis', version: '7.4.12', mode: 'standalone', role: 'master' };

/** A fake server: each command as text words, answered by `answer` with raw RESP. */
async function fake(answer: (words: string[]) => string): Promise<number> {
  const server = createServer((socket: Socket) => {
    const reader = new RespReader();
    socket.on('data', (chunk: Buffer) => {
      reader.push(chunk);
      for (let command = reader.next(); command; command = reader.next()) {
        const words = command.kind === 'array' ? command.items.map(replyText) : [];
        socket.write(answer(words));
      }
    });
    socket.on('error', () => undefined);
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return (server.address() as { port: number }).port;
}

function target(port: number, config: Partial<RedisConfig> = {}): RedisTarget {
  return {
    connectionId: 'unsaved',
    revision: 0,
    config: {
      version: 1,
      host: '127.0.0.1',
      port,
      database: 0,
      username: 'app',
      tls: { mode: 'disable' },
      connectTimeoutMs: 2000,
      queryTimeoutMs: 30_000,
      accessMode: 'read-write',
      keySeparator: ':',
      scanCount: 500,
      databaseFilter: 'with-keys',
      ...config
    },
    password: PASSWORD,
    sshPassword: SSH_PASSWORD
  };
}

/** A tunnel service that dials the fake server and counts its closes. */
function fakeTunnels(port: number) {
  const counts = { opens: 0, closes: 0 };
  const service = {
    async createTunnel(): Promise<TunnelInfo> {
      counts.opens++;
      return {
        id: 't',
        localPort: port,
        close: async () => {
          counts.closes++;
        }
      };
    }
  } as unknown as SSHTunnel;
  return { counts, service };
}

const NO_TUNNEL = fakeTunnels(0).service;
const run = (at: RedisTarget, tunnels = NO_TUNNEL) =>
  testRedis(at, tunnels, new AbortController().signal);

/** The NOPERM reply of a command the user may not run. */
const noperm = (command: string) =>
  `-NOPERM User has no permissions to run the '${command}' command\r\n`;

/**
 * A server whose HELLO says `fields`, whose INFO and ACL commands answer NOPERM unless `answers`
 * names them, and whose other commands answer `rest` (OK by default).
 */
const serverWith = (
  fields: Record<string, string>,
  answers: Record<string, string> = {},
  rest: (words: string[]) => string = () => '+OK\r\n'
) =>
  fake((words) => {
    if (words[0] === 'HELLO') return hello(fields);
    const name = words.slice(0, 2).join(' ');
    if (answers[name] !== undefined) return answers[name];
    if (words[0] === 'INFO' || words[0] === 'ACL') return noperm(name.toLowerCase());
    return rest(words);
  });
const server = (fields: Record<string, string>) => serverWith(fields);

describe('testRedis', () => {
  it('answers the server facts from HELLO, the user as configured and the database', async () => {
    const port = await server(REDIS_74);
    expect(await run(target(port, { database: 3 }))).toMatchObject({
      providerId: 'redis',
      serverKind: 'redis',
      serverVersion: '7.4.12',
      role: 'primary',
      user: { name: 'app', verified: false },
      database: 3,
      notices: [],
      guard: null
    });
  });

  it('names Valkey by its own version and a replica by its role; an empty user is default', async () => {
    const port = await server({
      server: 'valkey',
      version: '8.1.11',
      mode: 'standalone',
      role: 'replica'
    });
    expect(await run(target(port, { username: '' }))).toMatchObject({
      serverKind: 'valkey',
      serverVersion: '8.1.11',
      role: 'replica',
      user: { name: 'default', verified: false }
    });
  });

  it('refuses a cluster node, a Sentinel and a server older than 6.2', async () => {
    for (const [fields, text] of [
      [{ ...REDIS_74, mode: 'cluster' }, CLUSTER_TEXT],
      [{ ...REDIS_74, mode: 'sentinel' }, SENTINEL_TEXT],
      [
        { ...REDIS_74, version: '6.0.9' },
        'Redis 6.0.9 is older than 6.2, the oldest version Monghoul supports.'
      ]
    ] as const) {
      const port = await server(fields);
      expect((await rejection(run(target(port)))).message).toBe(text);
    }
  });

  it('gives the not-tested notice to 6.2 up to 7.1 and above 8, and none to 7.2 to 8', async () => {
    const noticeOf = async (version: string) =>
      (await run(target(await server({ ...REDIS_74, version })))).notices;
    expect(await noticeOf('6.2.6')).toEqual([NOT_TESTED_TEXT]);
    expect(await noticeOf('7.0.15')).toEqual([NOT_TESTED_TEXT]);
    expect(await noticeOf('7.2.0')).toEqual([]);
    expect(await noticeOf('8.10.3')).toEqual([]);
    expect(await noticeOf('9.0.0')).toEqual([NOT_TESTED_TEXT]);
  });

  it('reads INFO server when HELLO says nothing, as a proxy, and takes NOPERM on it as an answer', async () => {
    const proxied = await fake((words) => {
      if (words[0] === 'HELLO') return "-ERR unknown command 'HELLO'\r\n";
      if (words[0] === 'INFO') {
        const text =
          '# Server\r\nredis_version:7.2.4\r\nserver_name:valkey\r\nvalkey_version:8.0.1\r\nredis_mode:standalone\r\n';
        return `$${Buffer.byteLength(text)}\r\n${text}\r\n`;
      }
      return '+OK\r\n';
    });
    expect(await run(target(proxied))).toMatchObject({
      serverKind: 'valkey',
      serverVersion: '8.0.1'
    });
    const refused = await fake((words) => {
      if (words[0] === 'HELLO') return "-ERR unknown command 'HELLO'\r\n";
      if (words[0] === 'INFO')
        return "-NOPERM User has no permissions to run the 'info' command\r\n";
      return '+OK\r\n';
    });
    const answer = await run(target(refused));
    expect(answer.serverVersion).toBe('');
    expect(answer.notices).toEqual([`The server did not say its version. ${NOT_TESTED_TEXT}`]);
  });

  it("answers a missing database and a cluster's SELECT in the user's words", async () => {
    const range = await serverWith(REDIS_74, {}, () => '-ERR DB index is out of range\r\n');
    expect((await rejection(run(target(range, { database: 40 })))).message).toBe(
      'Database 40 does not exist on this server.'
    );
    // A user who could not read the mode still gets the cluster text.
    const cluster = await serverWith(
      { server: 'redis', version: '7.4.12' },
      {},
      () => '-ERR SELECT is not allowed in cluster mode\r\n'
    );
    expect((await rejection(run(target(cluster, { database: 1 })))).message).toBe(CLUSTER_TEXT);
  });

  it('a refused login keeps no password, also when the server echoes it', async () => {
    const port = await fake(
      () => `-WRONGPASS invalid password '${PASSWORD}' for user app, ssh ${SSH_PASSWORD}\r\n`
    );
    const error = await rejection(run(target(port)));
    expect(error.message).toStartWith(
      'The server refused the user name or the password: WRONGPASS'
    );
    expect(error.message).not.toContain(PASSWORD);
    expect(error.message).not.toContain(SSH_PASSWORD);
    // A SELECT error that echoes the password keeps none of it either.
    const select = await fake((words) =>
      words[0] === 'HELLO' ? hello(REDIS_74) : `-ERR bad ${PASSWORD} and ${SSH_PASSWORD}\r\n`
    );
    const selected = await rejection(run(target(select, { database: 2 })));
    expect(selected.message).not.toContain(PASSWORD);
    expect(selected.message).not.toContain(SSH_PASSWORD);
  });

  it('an unreachable host, a late answer and bytes that are not RESP get their own words', async () => {
    const closed = await fake(() => '');
    // The server closes, so its port answers nothing.
    for (const closing of servers.splice(0)) closing.close();
    expect((await rejection(run(target(closed)))).message).toStartWith(
      `Cannot reach the Redis server at 127.0.0.1:${closed}`
    );
    const silent = await fake(() => '');
    expect((await rejection(run(target(silent, { connectTimeoutMs: 1000 })))).message).toBe(
      `The Redis server at 127.0.0.1:${silent} did not answer in time.`
    );
    const http = await fake(() => 'HTTP/1.1 400 Bad Request\r\n\r\n');
    expect((await rejection(run(target(http)))).message).toBe(
      `The server at 127.0.0.1:${http} did not answer like Redis.`
    );
  });

  it('a TLS name failure says the certificate does not name the host', () => {
    const error = redisConnectError(
      new RedisConnectionError(
        'tls',
        "The Redis connection failed: Hostname/IP does not match certificate's altnames"
      ),
      target(6379, { host: 'cache.example' })
    );
    expect(error.message).toEndWith('The certificate does not name cache.example.');
  });

  it('closes the tunnel after a success and after a failure, and throws the reason of an abort', async () => {
    const ok = await server(REDIS_74);
    const good = fakeTunnels(ok);
    const through = target(1, {
      ssh: { host: 'jump', port: 22, username: 'u', authMethod: 'password' }
    });
    await run(through, good.service);
    expect(good.counts).toEqual({ opens: 1, closes: 1 });
    const bad = await fake(() => '-WRONGPASS no\r\n');
    const failing = fakeTunnels(bad);
    await rejection(run(through, failing.service));
    expect(failing.counts).toEqual({ opens: 1, closes: 1 });
    const stop = new AbortController();
    stop.abort(new Error('cancelled by the user'));
    const stopped = await rejection(testRedis(target(ok), NO_TUNNEL, stop.signal));
    expect(stopped.message).toBe('cancelled by the user');
  });
});

/** A bulk string reply. */
const bulk = (text: string) => `$${Buffer.byteLength(text)}\r\n${text}\r\n`;

describe('the user and the read-only guard', () => {
  const readOnly = (port: number, config: Partial<RedisConfig> = {}) =>
    target(port, { accessMode: 'read-only', ...config });

  it('names the user from ACL WHOAMI, verified; NOPERM leaves the configured one', async () => {
    const whoami = await serverWith(REDIS_74, { 'ACL WHOAMI': bulk('monghoul_admin') });
    expect((await run(target(whoami))).user).toEqual({ name: 'monghoul_admin', verified: true });
    const refused = await server(REDIS_74);
    expect((await run(target(refused, { username: '' }))).user).toEqual({
      name: 'default',
      verified: false
    });
  });

  it('a read-write profile gets no guard and sends no DRYRUN', async () => {
    const sent: string[] = [];
    const port = await fake((words) => {
      sent.push(words.join(' '));
      if (words[0] === 'HELLO') return hello(REDIS_74);
      return words[0] === 'SELECT' ? '+OK\r\n' : noperm('x');
    });
    expect((await run(target(port))).guard).toBeNull();
    expect(sent.some((line) => line.startsWith('ACL DRYRUN'))).toBe(false);
  });

  it('DRYRUN OK is app-only, a denial is server, NOPERM is unchecked; the probe names the user', async () => {
    const guardFor = async (answer: string) =>
      (await run(readOnly(await serverWith(REDIS_74, { 'ACL DRYRUN': answer })))).guard;
    expect(await guardFor('+OK\r\n')).toEqual({ kind: 'app-only', text: GUARD_TEXT.appOnly });
    expect(await guardFor(bulk("User app has no permissions to run the 'set' command"))).toEqual({
      kind: 'server',
      text: GUARD_TEXT.server
    });
    expect(await guardFor(noperm('acl|dryrun'))).toEqual({
      kind: 'unchecked',
      text: GUARD_TEXT.unchecked
    });
    const sent: string[][] = [];
    const port = await fake((words) => {
      sent.push(words);
      if (words[0] === 'HELLO') return hello(REDIS_74);
      if (words[1] === 'WHOAMI') return bulk('monghoul_readonly');
      return words[0] === 'INFO' ? noperm('info') : '+OK\r\n';
    });
    await run(readOnly(port));
    expect(sent.find((words) => words[1] === 'DRYRUN')).toEqual([
      'ACL',
      'DRYRUN',
      'monghoul_readonly',
      'SET',
      GUARD_PROBE_KEY,
      '1'
    ]);
  });

  it('a read-only replica is a server guard; a server older than 7.0 is unchecked with no DRYRUN', async () => {
    const replica = await serverWith(
      { ...REDIS_74, role: 'replica' },
      { 'INFO replication': bulk('# Replication\r\nrole:slave\r\nslave_read_only:1\r\n') }
    );
    expect((await run(readOnly(replica))).guard).toEqual({
      kind: 'server',
      text: GUARD_TEXT.replica
    });
    const old = await serverWith({ ...REDIS_74, version: '6.2.6' }, { 'ACL DRYRUN': '+OK\r\n' });
    expect((await run(readOnly(old))).guard).toEqual({
      kind: 'unchecked',
      text: GUARD_TEXT.noDryrun
    });
  });

  it("names Valkey from INFO server when a Valkey 7.2's HELLO says redis", async () => {
    const port = await serverWith(
      { server: 'redis', version: '7.2.4', mode: 'standalone', role: 'master' },
      {
        'INFO server': bulk(
          'redis_version:7.2.4\r\nserver_name:valkey\r\nvalkey_version:7.2.11\r\n'
        )
      }
    );
    expect(await run(target(port))).toMatchObject({
      serverKind: 'valkey',
      serverVersion: '7.2.11'
    });
  });
});

describe('the log row of a Redis test', () => {
  const log = createAttemptLog('redis-test-log');
  afterAll(() => log.close());
  const SECRETS = ['127.0.0.1', 'app', PASSWORD, SSH_PASSWORD];
  const record = (at: RedisTarget, signal = new AbortController().signal, tunnels = NO_TUNNEL) =>
    log.test('redis', SECRETS, (steps) => testRedis(at, tunnels, signal, steps), signal);

  it('a good test has the connect and select-target steps; SSH adds the tunnel step', async () => {
    const port = await server(REDIS_74);
    const direct = await record(target(port));
    expect(log.activity(direct)).toMatchObject({ category: 'connection', state: 'success' });
    expect(log.steps(direct)).toEqual([
      { phase: 'connect', outcome: 'success', metadata: { transport: 'direct' } },
      { phase: 'select-target', outcome: 'success' }
    ]);
    const ssh = target(port, {
      ssh: { host: 'jump', port: 22, username: 'jumper', authMethod: 'password' }
    });
    const tunneled = await record(ssh, undefined, fakeTunnels(port).service);
    expect(log.steps(tunneled).map((step) => step.phase)).toEqual([
      'tunnel',
      'connect',
      'select-target'
    ]);
  });

  it('a refused login is the auth stage, and the row keeps no password', async () => {
    const port = await fake(
      () => `-WRONGPASS invalid password '${PASSWORD}' for user app, ssh ${SSH_PASSWORD}\r\n`
    );
    const id = await record(target(port));
    expect(log.activity(id).error).toMatchObject({ phase: 'auth', code: 'AUTH_FAILED' });
    expect(log.steps(id).map((step) => [step.phase, step.outcome])).toEqual([['connect', 'error']]);
    expect(log.text(id)).not.toContain(PASSWORD);
    expect(log.text(id)).not.toContain(SSH_PASSWORD);
  });

  it('a database out of range is the select-target stage', async () => {
    const port = await serverWith(REDIS_74, {}, () => '-ERR DB index is out of range\r\n');
    const id = await record(target(port, { database: 9 }));
    expect(log.activity(id).error).toMatchObject({
      phase: 'select-target',
      code: 'DATABASE_NOT_FOUND'
    });
    expect(log.steps(id).map((step) => [step.phase, step.outcome])).toEqual([
      ['connect', 'success'],
      ['select-target', 'error']
    ]);
  });

  it('a closed port is the tcp stage, with no host or port in the row', async () => {
    const port = await fake(() => '');
    for (const open of servers.splice(0)) open.close();
    await Bun.sleep(20);
    const id = await record(target(port));
    expect(log.activity(id).error).toMatchObject({ phase: 'tcp', code: 'CONNECTION_REFUSED' });
    expect(log.text(id)).not.toContain('127.0.0.1');
    expect(log.text(id)).not.toContain(`:${port}`);
  });

  it('a Cancel while the server says nothing ends the row cancelled', async () => {
    const port = await fake(() => '');
    const stop = new AbortController();
    setTimeout(() => stop.abort(new Error('stopped by the user')), 50);
    const id = await record(target(port), stop.signal);
    expect(log.activity(id).state).toBe('cancelled');
    expect(log.activity(id).error).toBeUndefined();
    expect(log.steps(id)).toEqual([
      { phase: 'connect', outcome: 'cancelled', metadata: { transport: 'direct' } }
    ]);
  });
});
