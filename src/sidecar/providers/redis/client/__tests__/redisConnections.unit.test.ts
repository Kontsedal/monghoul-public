import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { createServer, type Server, type Socket } from 'node:net';
import type { RedisConfig } from '@shared/providers/redis/redisConfig';
import type { SSHTunnel, TunnelInfo } from '@sidecar/platform/sshTunnelService';
import { CONNECTION_CANCELLED } from '@sidecar/providers/mongodb/client/connectionPool';
import { StaleProfileRevisionError } from '@sidecar/providers/providerUnavailable';
import {
  REDIS_IDLE_MS,
  REDIS_KILL_TIMEOUT_MS,
  REDIS_LEASES_PER_PROFILE,
  RedisConnections,
  type RedisLease
} from '@sidecar/providers/redis/client/redisConnections';
import type { RedisTarget } from '@sidecar/providers/redis/client/redisEndpoint';
import {
  RedisConnectionError,
  RedisServerError
} from '@sidecar/providers/redis/client/redisErrors';
import { RespReader, replyText } from '@sidecar/providers/redis/client/redisReplies';
import { QueryTimeoutError } from '@sidecar/providers/run/abortReasons';
import { watchAdmission } from '@sidecar/providers/run/admissionWait';
import { rejection } from '@tests/helpers/rejection';

/**
 * The Redis pool: a new connection a lease, named for its operation, with its `CLIENT ID` and its
 * database; four leases a profile and a queue; the floor, the refusal and the closes of a
 * generation; the idle end and the tunnel. Also the browse connection, Stop by `CLIENT KILL ID`
 * with its two answers, the lease's deadline, and a disconnect that sends no kill. A fake RESP
 * server records each connection's commands and a fake tunnel counts its opens and closes.
 */

/** One connection the fake server took: its commands and whether it closed. */
interface Seen {
  commands: string[][];
  closed: boolean;
  socket: Socket;
}

let server: Server;
let port: number;
let seen: Seen[] = [];
/** `CLIENT INFO` answers NOPERM while this is set. */
let refuseClientId = false;
/** The answer to `CLIENT KILL ID`; empty is none, as a server that holds it. */
let killAnswer = ':1\r\n';
/** The answer to `CLIENT UNBLOCK`; `:1` also answers the blocked client `-UNBLOCKED`. */
let unblockAnswer = ':1\r\n';
/** Each client's socket by its `CLIENT ID`. */
const sockets = new Map<string, Socket>();
/** The version HELLO reports. */
let helloVersion = '7.4.0';
let nextId = 0;

beforeAll(async () => {
  server = createServer((socket: Socket) => {
    const connection: Seen = { commands: [], closed: false, socket };
    seen.push(connection);
    const reader = new RespReader();
    socket.on('close', () => {
      connection.closed = true;
    });
    socket.on('error', () => undefined);
    socket.on('data', (chunk: Buffer) => {
      reader.push(chunk);
      for (let command = reader.next(); command; command = reader.next()) {
        const words = command.kind === 'array' ? command.items.map(replyText) : [];
        connection.commands.push(words);
        socket.write(answer(words, socket));
      }
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  port = (server.address() as { port: number }).port;
});
afterAll(() => server.close());

/** The fake server's reply; `BLPOP` gets none, so it waits as a held command does. */
function answer(words: string[], socket: Socket): string {
  const [name, sub] = words;
  if (name === 'HELLO') {
    return `%2\r\n+server\r\n+redis\r\n+version\r\n+${helloVersion}\r\n`;
  }
  if (name === 'CLIENT' && sub === 'KILL') return killAnswer;
  if (name === 'CLIENT' && sub === 'UNBLOCK') {
    if (unblockAnswer === ':1\r\n') {
      sockets.get(words[2] ?? '')?.write('-UNBLOCKED client unblocked via CLIENT UNBLOCK\r\n');
    }
    return unblockAnswer;
  }
  if (name === 'CLIENT' && sub === 'INFO') {
    if (refuseClientId) {
      return "-NOPERM User has no permissions to run the 'client|info' command\r\n";
    }
    sockets.set(String(++nextId), socket);
    const info = `id=${nextId} addr=127.0.0.1:${socket.remotePort} laddr=127.0.0.1:${port} fd=8\n`;
    return `$${Buffer.byteLength(info)}\r\n${info}\r\n`;
  }
  if (name === 'SELECT') {
    return Number(sub) > 15 ? '-ERR DB index is out of range\r\n' : '+OK\r\n';
  }
  if (name === 'BLPOP') return '';
  if (name === 'DBSIZE') return ':7\r\n';
  return '+OK\r\n';
}

beforeEach(() => {
  seen = [];
  refuseClientId = false;
  killAnswer = ':1\r\n';
  unblockAnswer = ':1\r\n';
  helloVersion = '7.4.0';
  fakeTunnel.reset();
});

/** A tunnel service that dials the fake server and counts what happens to it. */
const fakeTunnel = {
  opens: 0,
  closes: 0,
  reset() {
    this.opens = 0;
    this.closes = 0;
  },
  service: {
    async createTunnel(): Promise<TunnelInfo> {
      fakeTunnel.opens++;
      return {
        id: `t${fakeTunnel.opens}`,
        localPort: port,
        close: async () => {
          fakeTunnel.closes++;
        }
      };
    }
  } as unknown as SSHTunnel
};

let counter = 0;
/** A target of a profile no other case uses, unless `connectionId` is given. */
function target(over: Partial<RedisTarget> = {}, config: Partial<RedisConfig> = {}): RedisTarget {
  return {
    connectionId: `p${++counter}`,
    revision: 1,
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
    password: 'fake-secret-pass-1',
    sshPassword: undefined,
    ...over
  };
}

/** Waits until `done` holds, for at most one second. */
async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !done(); i++) await Bun.sleep(10);
  expect(done()).toBe(true);
}

const nameOf = (connection: Seen) => connection.commands[0]?.at(-1);
/** The leases' connections, in the order they opened; the browse connection is apart. */
const runs = () =>
  seen.filter(
    (c) =>
      c.commands[0] !== undefined &&
      nameOf(c) !== 'monghoul-browse' &&
      nameOf(c) !== 'monghoul-kill'
  );
/** The browse connections. */
const browses = () => seen.filter((c) => nameOf(c) === 'monghoul-browse');

describe('a lease', () => {
  it('opens a new connection named for its operation, reads CLIENT INFO and selects its database', async () => {
    const pool = new RedisConnections(fakeTunnel.service);
    const first = await pool.lease(target(), { operationId: 'op-1', database: 3 });
    const second = await pool.lease(target());
    expect(runs().length).toBe(2);
    expect(runs()[0]?.commands).toEqual([
      ['HELLO', '3', 'AUTH', 'app', 'fake-secret-pass-1', 'SETNAME', 'monghoul-run-op-1'],
      ['CLIENT', 'INFO'],
      ['SELECT', '3']
    ]);
    expect(runs()[1]?.commands.map((words) => words.at(-1))).toEqual(['monghoul-lease', 'INFO']);
    expect(first.clientId).toMatch(/^\d+$/);
    expect(first.connection).not.toBe(second.connection);
    first.release();
    second.release();
    await until(() => runs().every((connection) => connection.closed));
  });

  it('a CLIENT ID the server refuses leaves the client ID unknown', async () => {
    refuseClientId = true;
    const pool = new RedisConnections(fakeTunnel.service);
    const lease = await pool.lease(target());
    expect(lease.clientId).toBeUndefined();
    lease.release();
  });

  it('a database the server refuses throws its error and gives the permit back', async () => {
    const pool = new RedisConnections(fakeTunnel.service);
    const at = target();
    const error = await rejection(pool.lease(at, { database: 99 }));
    expect(error).toBeInstanceOf(RedisServerError);
    expect(error.message).toContain('DB index is out of range');
    expect(pool.inFlight(at.connectionId)).toBe(0);
    await until(() => runs()[0]?.closed === true);
  });

  it("the caller's abort closes the connection, so a held command ends", async () => {
    const pool = new RedisConnections(fakeTunnel.service);
    const stop = new AbortController();
    const lease = await pool.lease(target(), { signal: stop.signal });
    const held = lease.connection.send(['BLPOP', 'queue', '0']);
    stop.abort(new Error('stopped by the user'));
    const error = await rejection(held);
    expect(error).toBeInstanceOf(RedisConnectionError);
    expect(lease.connection.open).toBe(false);
    await until(() => runs()[0]?.closed === true);
    lease.release();
  });

  it('a caller abort before the permit throws its reason and opens nothing', async () => {
    const pool = new RedisConnections(fakeTunnel.service);
    const stop = new AbortController();
    stop.abort(new Error('early'));
    const error = await rejection(pool.lease(target(), { signal: stop.signal }));
    expect(error.message).toBe('early');
    expect(seen).toEqual([]);
  });
});

describe('the permits', () => {
  it('holds four leases; the fifth waits, reports its wait, leaves on abort, and takes a released permit', async () => {
    const pool = new RedisConnections(fakeTunnel.service);
    const at = target();
    const leases: RedisLease[] = [];
    for (let i = 0; i < REDIS_LEASES_PER_PROFILE; i++) leases.push(await pool.lease(at));
    expect(pool.inFlight(at.connectionId)).toBe(4);

    const marks: string[] = [];
    const quitter = new AbortController();
    watchAdmission(quitter.signal, {
      start: () => marks.push('start'),
      end: () => marks.push('end')
    });
    const leaving = pool.lease(at, { signal: quitter.signal });
    let fifth: RedisLease | undefined;
    const waiting = pool.lease(at).then((lease) => {
      fifth = lease;
    });
    await Bun.sleep(20);
    quitter.abort(new Error('gone'));
    expect((await rejection(leaving)).message).toBe('gone');
    expect(marks).toEqual(['start', 'end']);
    expect(fifth).toBeUndefined();

    leases[0]?.release();
    await waiting;
    expect(fifth).toBeDefined();
    expect(pool.inFlight(at.connectionId)).toBe(4);
    for (const lease of [...leases.slice(1), fifth as RedisLease]) lease.release();
    expect(pool.inFlight(at.connectionId)).toBe(0);
  });
});

describe('the generation', () => {
  it('shows online with the first lease, and ends after the idle time with its tunnel', async () => {
    const status: [string, boolean][] = [];
    const pool = new RedisConnections(
      fakeTunnel.service,
      (id, open) => status.push([id, open]),
      30
    );
    const at = target(
      {},
      { ssh: { host: 'jump', port: 22, username: 'u', authMethod: 'password' } }
    );
    const lease = await pool.lease(at);
    expect(pool.isOpen(at.connectionId)).toBe(true);
    expect(pool.openIds()).toEqual([at.connectionId]);
    expect(fakeTunnel.opens).toBe(1);
    lease.release();
    await until(() => !pool.isOpen(at.connectionId));
    expect(status).toEqual([
      [at.connectionId, true],
      [at.connectionId, false]
    ]);
    await until(() => fakeTunnel.closes === 1);
  });

  it('two leases share one tunnel, and each dials its local port', async () => {
    const pool = new RedisConnections(fakeTunnel.service);
    const at = target(
      {},
      { port: 1, ssh: { host: 'jump', port: 22, username: 'u', authMethod: 'password' } }
    );
    // The saved port 1 answers nothing: each connection reaches the fake server through the tunnel.
    const a = await pool.lease(at);
    const b = await pool.lease(at);
    expect(fakeTunnel.opens).toBe(1);
    expect(runs().length).toBe(2);
    a.release();
    b.release();
  });

  it('refuses a revision below the floor and a refused profile, and allows it again', async () => {
    const pool = new RedisConnections(fakeTunnel.service);
    const at = target();
    pool.raiseFloor(at.connectionId, 2);
    expect(await rejection(pool.lease(at))).toBeInstanceOf(StaleProfileRevisionError);
    const current = { ...at, revision: 2 };
    pool.refuse(at.connectionId);
    expect(await rejection(pool.lease(current))).toBeInstanceOf(StaleProfileRevisionError);
    pool.allow(at.connectionId);
    const lease = await pool.lease(current);
    lease.release();
    expect(runs().length).toBe(1);
  });

  it('an edit lets the old lease finish; a disconnect closes the connection and rejects a waiter', async () => {
    const pool = new RedisConnections(fakeTunnel.service);
    const at = target();
    const old = await pool.lease(at);
    // An edit closes only a generation older than revision 2.
    await pool.close(at.connectionId, 2);
    expect(old.lifecycle.aborted).toBe(false);
    expect(old.connection.open).toBe(true);
    old.release();

    const edited = { ...at, revision: 2 };
    const leases: RedisLease[] = [];
    for (let i = 0; i < REDIS_LEASES_PER_PROFILE; i++) leases.push(await pool.lease(edited));
    // An edit close below the generation's own revision keeps it.
    await pool.close(at.connectionId, 2);
    expect(leases[0]?.lifecycle.aborted).toBe(false);
    const waiter = pool.lease(edited);
    await pool.close(at.connectionId);
    expect(leases.every((lease) => lease.lifecycle.aborted && !lease.connection.open)).toBe(true);
    expect((await rejection(waiter)).message).toBe(CONNECTION_CANCELLED);
    for (const lease of leases) lease.release();
  });

  it('an older target of another client key is stale while the newer generation runs', async () => {
    const pool = new RedisConnections(fakeTunnel.service);
    const at = target({ revision: 2 });
    const lease = await pool.lease(at);
    const other = { ...at, revision: 1, config: { ...at.config, username: 'other' } };
    expect(await rejection(pool.lease(other))).toBeInstanceOf(StaleProfileRevisionError);
    lease.release();
  });

  it('the shutdown closes every connection, refuses a new lease and waits for no lease past its limit', async () => {
    const pool = new RedisConnections(fakeTunnel.service);
    const at = target();
    const lease = await pool.lease(at);
    const started = Date.now();
    await pool.closeAll(50);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(lease.connection.open).toBe(false);
    expect((await rejection(pool.lease(target()))).message).toBe(CONNECTION_CANCELLED);
    lease.release();
    await until(() => runs()[0]?.closed === true);
  });
});

describe('Stop and the deadline', () => {
  it('opens one browse connection a generation, with NO-TOUCH from Redis 7.2, and closes it with the generation', async () => {
    const pool = new RedisConnections(fakeTunnel.service);
    const at = target();
    const a = await pool.lease(at);
    const b = await pool.lease(at);
    await until(() => browses()[0]?.commands.length === 2);
    expect(browses().length).toBe(1);
    expect(browses()[0]?.commands[1]).toEqual(['CLIENT', 'NO-TOUCH', 'ON']);
    a.release();
    b.release();
    await pool.close(at.connectionId);
    await until(() => browses()[0]?.closed === true);

    // An older server gets no NO-TOUCH.
    helloVersion = '7.0.15';
    const older = await pool.lease(target());
    await until(() => browses().length === 2);
    await Bun.sleep(30);
    expect(browses()[1]?.commands.length).toBe(1);
    older.release();
  });

  it('a Stop kills the client from the browse connection, then closes it: server-confirmed', async () => {
    const pool = new RedisConnections(fakeTunnel.service);
    const stop = new AbortController();
    const lease = await pool.lease(target(), { signal: stop.signal, operationId: 'op-s' });
    await until(() => browses()[0]?.commands.length === 2);
    const held = lease.connection.send(['BLPOP', 'queue', '0']);
    stop.abort(new Error('stopped by the user'));
    expect(await lease.stopped()).toEqual({ cause: 'stop', confirmation: 'server-confirmed' });
    expect(lease.clientId).toMatch(/^\d+$/);
    const killed = browses()[0]?.commands.at(-1) ?? [];
    // The kill names the ID and the address the server gave this connection.
    expect(killed.slice(0, 4)).toEqual(['CLIENT', 'KILL', 'ID', `${lease.clientId}`]);
    expect(killed[4]).toBe('ADDR');
    expect(killed[5]).toMatch(/^127\.0\.0\.1:\d+$/);
    expect(await rejection(held)).toBeInstanceOf(RedisConnectionError);
    lease.release();
    await until(() => runs()[0]?.closed === true);
  });

  it('a refused kill, a kill with no answer, or no client ID is client-disconnected, and the socket still closes', async () => {
    const stopOnce = async (pool: RedisConnections) => {
      const stop = new AbortController();
      const lease = await pool.lease(target(), { signal: stop.signal });
      await until(() => browses().at(-1)?.commands.length === 2);
      stop.abort(new Error('stop'));
      const stopped = await lease.stopped();
      expect(lease.connection.open).toBe(false);
      lease.release();
      return stopped;
    };
    killAnswer = "-NOPERM User has no permissions to run the 'client|kill' command\r\n";
    expect(await stopOnce(new RedisConnections(fakeTunnel.service))).toEqual({
      cause: 'stop',
      confirmation: 'client-disconnected'
    });
    // A browse connection that does not answer in time closes, as a stuck one.
    killAnswer = '';
    const slow = new RedisConnections(fakeTunnel.service, undefined, REDIS_IDLE_MS, 50);
    expect((await stopOnce(slow))?.confirmation).toBe('client-disconnected');
    await until(() => browses().at(-1)?.closed === true);
    // No client ID: no kill goes.
    killAnswer = ':1\r\n';
    refuseClientId = true;
    const kills = () =>
      browses()
        .flatMap((c) => c.commands)
        .filter((w) => w[1] === 'KILL');
    const before = kills().length;
    expect((await stopOnce(new RedisConnections(fakeTunnel.service)))?.confirmation).toBe(
      'client-disconnected'
    );
    expect(kills().length).toBe(before);
  });

  it("the release of a stopped lease gives the permit back after the kill's answer", async () => {
    killAnswer = '';
    const pool = new RedisConnections(fakeTunnel.service, undefined, REDIS_IDLE_MS, 150);
    const at = target();
    const stop = new AbortController();
    const lease = await pool.lease(at, { signal: stop.signal });
    await until(() => browses()[0]?.commands.length === 2);
    stop.abort(new Error('stop'));
    lease.release();
    expect(pool.inFlight(at.connectionId)).toBe(1);
    await lease.stopped();
    await until(() => pool.inFlight(at.connectionId) === 0);
  });

  it("the lease's own deadline stops a held command as a deadline, and ends a wait for a permit", async () => {
    const pool = new RedisConnections(fakeTunnel.service);
    const at = target();
    const lease = await pool.lease(at, { deadlineAt: Date.now() + 150 });
    const held = lease.connection.send(['BLPOP', 'queue', '0']);
    expect(await rejection(held)).toBeInstanceOf(RedisConnectionError);
    expect((await lease.stopped())?.cause).toBe('deadline');
    lease.release();

    const leases: RedisLease[] = [];
    for (let i = 0; i < REDIS_LEASES_PER_PROFILE; i++) leases.push(await pool.lease(at));
    const late = await rejection(pool.lease(at, { deadlineAt: Date.now() + 50 }));
    expect(late).toBeInstanceOf(QueryTimeoutError);
    for (const each of leases) each.release();
    expect(pool.inFlight(at.connectionId)).toBe(0);
  });

  it('a disconnect closes the connection at once and sends no kill', async () => {
    const pool = new RedisConnections(fakeTunnel.service);
    const at = target();
    const lease = await pool.lease(at, { signal: new AbortController().signal });
    await until(() => browses()[0]?.commands.length === 2);
    await pool.close(at.connectionId);
    expect(await lease.stopped()).toEqual({ cause: 'closed', confirmation: 'client-disconnected' });
    expect(lease.connection.open).toBe(false);
    expect(browses()[0]?.commands.some((words) => words[1] === 'KILL')).toBe(false);
    lease.release();
  });

  it('a lease that nothing stopped answers no stop', async () => {
    const pool = new RedisConnections(fakeTunnel.service);
    const lease = await pool.lease(target());
    expect(await lease.stopped()).toBeUndefined();
    lease.release();
  });
});

describe('killing a run on a disconnect, a delete or a closed lease', () => {
  it('a disconnect that stops the run first, in the same turn, sends no kill and is closed', async () => {
    const pool = new RedisConnections(fakeTunnel.service);
    const at = target();
    const run = new AbortController();
    const lease = await pool.lease(at, { signal: run.signal });
    await until(() => browses()[0]?.commands.length === 2);
    // The service's order: stopWork aborts the run, then dispose closes the pool.
    run.abort(new Error('user'));
    void pool.close(at.connectionId);
    expect(await lease.stopped()).toEqual({ cause: 'closed', confirmation: 'client-disconnected' });
    expect(browses()[0]?.commands.some((words) => words[1] === 'KILL')).toBe(false);
    lease.release();
  });

  it('a delete refuses the profile before it stops the run: no kill', async () => {
    const pool = new RedisConnections(fakeTunnel.service);
    const at = target();
    const run = new AbortController();
    const lease = await pool.lease(at, { signal: run.signal });
    await until(() => browses()[0]?.commands.length === 2);
    pool.refuse(at.connectionId);
    run.abort(new Error('deleted'));
    expect((await lease.stopped())?.cause).toBe('closed');
    expect(browses()[0]?.commands.some((words) => words[1] === 'KILL')).toBe(false);
    lease.release();
  });

  it('a lease whose socket the server closed gets no kill', async () => {
    const pool = new RedisConnections(fakeTunnel.service);
    const stop = new AbortController();
    const lease = await pool.lease(target(), { signal: stop.signal });
    await until(() => browses()[0]?.commands.length === 2);
    runs()[0]?.socket.destroy();
    await until(() => !lease.connection.open);
    stop.abort(new Error('stop'));
    expect((await lease.stopped())?.confirmation).toBe('client-disconnected');
    expect(browses()[0]?.commands.some((words) => words[1] === 'KILL')).toBe(false);
    lease.release();
  });

  it('the lease names its generation by an object with no field', async () => {
    const pool = new RedisConnections(fakeTunnel.service);
    const at = target();
    const a = await pool.lease(at);
    const b = await pool.lease(at);
    expect(Object.keys(a.generation)).toEqual([]);
    expect(Object.isFrozen(a.generation)).toBe(true);
    expect(a.generation).toBe(b.generation);
    expect(JSON.stringify(a.generation)).not.toContain('fake-secret-pass-1');
    a.release();
    b.release();
  });

  it('a disconnect and the shutdown close the leases of a generation an edit closed', async () => {
    const pool = new RedisConnections(fakeTunnel.service);
    const at = target();
    const old = await pool.lease(at);
    // A client-key edit: a new revision with another port joins a new generation.
    pool.raiseFloor(at.connectionId, 2);
    const edited = await pool.lease({
      ...at,
      revision: 2,
      config: { ...at.config, connectTimeoutMs: 3000 }
    });
    expect(old.lifecycle.aborted).toBe(false);
    await pool.close(at.connectionId);
    expect(old.lifecycle.aborted).toBe(true);
    expect(old.connection.open).toBe(false);
    expect((await old.stopped())?.cause).toBe('closed');
    old.release();
    edited.release();

    const other = new RedisConnections(fakeTunnel.service);
    const next = target();
    const kept = await other.lease(next);
    other.raiseFloor(next.connectionId, 2);
    const newer = await other.lease({
      ...next,
      revision: 2,
      config: { ...next.config, connectTimeoutMs: 3000 }
    });
    newer.release();
    const shutdown = other.closeAll(1000);
    expect((await kept.stopped())?.cause).toBe('closed');
    expect(kept.connection.open).toBe(false);
    kept.release();
    await shutdown;
  });

  it('a browse connection the server closed gives way to a short connection for the kill', async () => {
    const pool = new RedisConnections(fakeTunnel.service);
    const stop = new AbortController();
    const lease = await pool.lease(target(), { signal: stop.signal });
    await until(() => browses()[0]?.commands.length === 2);
    browses()[0]?.socket.destroy();
    await until(() => browses()[0]?.closed === true);
    await Bun.sleep(20);
    stop.abort(new Error('stop'));
    expect(await lease.stopped()).toEqual({ cause: 'stop', confirmation: 'server-confirmed' });
    const own = seen.filter((c) => nameOf(c) === 'monghoul-kill');
    expect(own.length).toBe(1);
    expect(own[0]?.commands.at(-1)?.slice(0, 3)).toEqual(['CLIENT', 'KILL', 'ID']);
    await until(() => own[0]?.closed === true);
    lease.release();
  });
});

describe('a catalog read on the browse connection', () => {
  it('opens the generation and the browse connection with no lease, shows online, and ends idle', async () => {
    const status: [string, boolean][] = [];
    const pool = new RedisConnections(
      fakeTunnel.service,
      (id, open) => status.push([id, open]),
      30
    );
    const at = target(
      {},
      { ssh: { host: 'jump', port: 22, username: 'u', authMethod: 'password' } }
    );
    const replies = await pool.read(at, { database: 2, commands: [['DBSIZE']] });
    expect(replies.map(replyText)).toEqual(['7']);
    expect(runs()).toEqual([]);
    expect(browses().length).toBe(1);
    expect(browses()[0]?.commands.slice(-2)).toEqual([['SELECT', '2'], ['DBSIZE']]);
    expect(pool.isOpen(at.connectionId)).toBe(true);
    expect(fakeTunnel.opens).toBe(1);
    await until(() => !pool.isOpen(at.connectionId));
    expect(status).toEqual([
      [at.connectionId, true],
      [at.connectionId, false]
    ]);
    await until(() => fakeTunnel.closes === 1 && browses()[0]?.closed === true);
  });

  it('a read in flight holds the idle end when the last lease returns', async () => {
    const pool = new RedisConnections(fakeTunnel.service, () => {}, 30);
    const at = target();
    const lease = await pool.lease(at);
    const held = pool.read(at, { database: 0, commands: [['BLPOP', 'queue', '0']] });
    await until(() => browses()[0]?.commands.at(-1)?.[0] === 'BLPOP');
    lease.release();
    await Bun.sleep(80);
    expect(pool.isOpen(at.connectionId)).toBe(true);
    expect(browses()[0]?.closed).toBe(false);
    await pool.close(at.connectionId);
    expect((await rejection(held)).message).toBe(CONNECTION_CANCELLED);
  });

  it("a Stop's kill takes its own connection while a read is in flight, and leaves the read alone", async () => {
    const pool = new RedisConnections(fakeTunnel.service);
    const at = target();
    const stop = new AbortController();
    const lease = await pool.lease(at, { signal: stop.signal });
    await until(() => browses()[0]?.commands.length === 2);
    const held = pool.read(at, { database: 0, commands: [['BLPOP', 'queue', '0']] });
    await until(() => browses()[0]?.commands.at(-1)?.[0] === 'BLPOP');
    stop.abort(new Error('stop'));
    expect(await lease.stopped()).toEqual({ cause: 'stop', confirmation: 'server-confirmed' });
    const own = seen.filter((c) => nameOf(c) === 'monghoul-kill');
    expect(own.length).toBe(1);
    expect(browses()[0]?.commands.some((words) => words[1] === 'KILL')).toBe(false);
    expect(browses()[0]?.closed).toBe(false);
    lease.release();
    await pool.close(at.connectionId);
    await rejection(held);
  });

  it('a read an edit closed starts again, and a target below the new floor is refused', async () => {
    const pool = new RedisConnections(fakeTunnel.service);
    const at = target();
    const held = pool.read(at, { database: 0, commands: [['BLPOP', 'queue', '0']] });
    await until(() => browses()[0]?.commands.at(-1)?.[0] === 'BLPOP');
    pool.raiseFloor(at.connectionId, 2);
    await pool.close(at.connectionId, 2);
    expect(await rejection(held)).toBeInstanceOf(StaleProfileRevisionError);
  });

  it('a read that never brought the generation online leaves nothing open', async () => {
    const status: [string, boolean][] = [];
    const pool = new RedisConnections(fakeTunnel.service, (id, open) => status.push([id, open]));
    const at = target(
      {},
      { ssh: { host: 'jump', port: 22, username: 'u', authMethod: 'password' } }
    );
    const error = await rejection(pool.read(at, { database: 99, commands: [['DBSIZE']] }));
    expect(error.message).toContain('DB index is out of range');
    // No 60 s idle wait: the browse connection and the tunnel close now, and the root never
    // showed online.
    await until(() => browses()[0]?.closed === true && fakeTunnel.closes === 1);
    expect(pool.isOpen(at.connectionId)).toBe(false);
    expect(status).toEqual([]);
  });

  it('a stale revision and a closed pool refuse a read', async () => {
    const pool = new RedisConnections(fakeTunnel.service);
    const at = target();
    pool.raiseFloor(at.connectionId, 2);
    expect(await rejection(pool.read(at, { database: 0, commands: [] }))).toBeInstanceOf(
      StaleProfileRevisionError
    );
    await pool.closeAll();
    const error = await rejection(pool.read(target(), { database: 0, commands: [] }));
    expect(error.message).toBe(CONNECTION_CANCELLED);
  });
});

describe('the defaults', () => {
  it('four leases a profile, 60 seconds of idle time and 2 seconds for a kill', () => {
    expect([REDIS_LEASES_PER_PROFILE, REDIS_IDLE_MS, REDIS_KILL_TIMEOUT_MS]).toEqual([
      4, 60_000, 2_000
    ]);
  });
});

describe('CLIENT UNBLOCK before the kill', () => {
  const stopBlocking = async (pool: RedisConnections, blocking = true) => {
    const stop = new AbortController();
    const lease = await pool.lease(target(), { signal: stop.signal, blocking });
    await until(() => browses().at(-1)?.commands.length === 2);
    const held = lease.connection.send(['BLPOP', 'queue', '0']);
    held.catch(() => undefined);
    await until(() => runs().at(-1)?.commands.at(-1)?.[0] === 'BLPOP');
    stop.abort(new Error('stopped by the user'));
    const stopped = await lease.stopped();
    expect(lease.connection.open).toBe(false);
    lease.release();
    return { stopped, held, clientId: lease.clientId };
  };
  const stops = () =>
    seen
      .flatMap((c) => c.commands)
      .filter((w) => w[0] === 'CLIENT' && (w[1] === 'UNBLOCK' || w[1] === 'KILL'))
      .map((w) => w.slice(0, 4).join(' '));

  it('a Stop of a blocking run unblocks the client first, which answers UNBLOCKED, then kills it', async () => {
    const { stopped, held, clientId } = await stopBlocking(
      new RedisConnections(fakeTunnel.service)
    );
    expect(stopped).toEqual({ cause: 'stop', confirmation: 'server-confirmed' });
    expect(stops()).toEqual([`CLIENT UNBLOCK ${clientId} ERROR`, `CLIENT KILL ID ${clientId}`]);
    expect(replyText(await held)).toMatch(/^UNBLOCKED /);
  });

  it('an unblock that answers 0, NOPERM or nothing still ends in the kill and the close', async () => {
    unblockAnswer = ':0\r\n';
    killAnswer = "-NOPERM User has no permissions to run the 'client|kill' command\r\n";
    const refused = await stopBlocking(new RedisConnections(fakeTunnel.service));
    expect(refused.stopped).toEqual({ cause: 'stop', confirmation: 'client-disconnected' });
    expect(stops()).toEqual([
      `CLIENT UNBLOCK ${refused.clientId} ERROR`,
      `CLIENT KILL ID ${refused.clientId}`
    ]);
    seen = [];
    unblockAnswer = "-NOPERM User has no permissions to run the 'client|unblock' command\r\n";
    killAnswer = ':1\r\n';
    const killed = await stopBlocking(new RedisConnections(fakeTunnel.service));
    expect(killed.stopped?.confirmation).toBe('server-confirmed');
    // A stuck browse connection closes, and the kill takes a short connection of its own.
    seen = [];
    unblockAnswer = '';
    const slow = new RedisConnections(fakeTunnel.service, undefined, REDIS_IDLE_MS, 100);
    const late = await stopBlocking(slow);
    expect(late.stopped?.confirmation).toBe('server-confirmed');
    expect(seen.filter((c) => nameOf(c) === 'monghoul-kill')).toHaveLength(1);
    // An unblock the server confirmed is enough when the kill is refused.
    seen = [];
    unblockAnswer = ':1\r\n';
    killAnswer = "-NOPERM User has no permissions to run the 'client|kill' command\r\n";
    const unblocked = await stopBlocking(new RedisConnections(fakeTunnel.service));
    expect(unblocked.stopped).toEqual({ cause: 'stop', confirmation: 'server-confirmed' });
  });

  it('a Stop of a run that does not block sends no unblock, and a disconnect sends neither', async () => {
    const plain = await stopBlocking(new RedisConnections(fakeTunnel.service), false);
    expect(plain.stopped?.confirmation).toBe('server-confirmed');
    expect(stops()).toEqual([`CLIENT KILL ID ${plain.clientId}`]);
    seen = [];
    const pool = new RedisConnections(fakeTunnel.service);
    const at = target();
    const lease = await pool.lease(at, { signal: new AbortController().signal, blocking: true });
    await until(() => browses()[0]?.commands.length === 2);
    await pool.close(at.connectionId);
    expect(await lease.stopped()).toEqual({ cause: 'closed', confirmation: 'client-disconnected' });
    expect(stops()).toEqual([]);
    lease.release();
  });
});

/** The monitor's connections, in the order they opened. */
const monitors = () => seen.filter((c) => nameOf(c) === 'monghoul-monitor');
const SSH = { host: 'jump', port: 22, username: 'u', authMethod: 'password' } as const;
/** The Cluster Monitor's read: no database, on its own connection. */
const monitorRead = { database: null, commands: [['DBSIZE']], on: 'monitor' } as const;
/** A client-key edit: another connect time gives a new generation. */
const editedOf = (at: RedisTarget): RedisTarget => ({
  ...at,
  revision: 2,
  config: { ...at.config, connectTimeoutMs: 3000 }
});

describe("the monitor's own connection", () => {
  it('reads on a connection named monghoul-monitor, apart from the browse connection and the leases', async () => {
    const pool = new RedisConnections(fakeTunnel.service, () => {}, 30);
    const at = target();
    const first = await pool.read(at, monitorRead);
    const second = await pool.read(at, monitorRead);
    expect(first.map(replyText)).toEqual(['7']);
    expect(second.map(replyText)).toEqual(['7']);
    expect(monitors()).toHaveLength(1);
    expect(browses()).toHaveLength(0);
    expect(monitors()[0]?.commands.filter((words) => words[0] === 'DBSIZE')).toHaveLength(2);
    // A lease takes a connection of its own, and the browse connection is a third one.
    const lease = await pool.lease(at);
    await pool.read(at, { database: 0, commands: [['DBSIZE']] });
    expect(monitors()).toHaveLength(1);
    expect(browses()).toHaveLength(1);
    expect(seen.filter((c) => nameOf(c) === 'monghoul-lease')).toHaveLength(1);
    lease.release();
    // The idle end closes it with the generation.
    await until(() => monitors()[0]?.closed === true);
    expect(pool.isOpen(at.connectionId)).toBe(false);
  });

  it('an edit with no lease closes it at once, and the next read opens another on the new generation', async () => {
    const pool = new RedisConnections(fakeTunnel.service);
    const at = target();
    await pool.read(at, monitorRead);
    pool.raiseFloor(at.connectionId, 2);
    await pool.read(editedOf(at), monitorRead);
    expect(monitors()).toHaveLength(2);
    await until(() => monitors()[0]?.closed === true);
    expect(monitors()[1]?.closed).toBe(false);
    await pool.close(at.connectionId);
    await until(() => monitors()[1]?.closed === true);
  });

  it('an edit lets the old lease finish, and the old monitor connection closes with its last lease', async () => {
    const pool = new RedisConnections(fakeTunnel.service);
    const at = target();
    const old = await pool.lease(at);
    await pool.read(at, monitorRead);
    pool.raiseFloor(at.connectionId, 2);
    await pool.read(editedOf(at), monitorRead);
    expect(monitors()).toHaveLength(2);
    // The old generation still holds a lease, so its monitor connection stays.
    expect(monitors()[0]?.closed).toBe(false);
    expect(old.lifecycle.aborted).toBe(false);
    old.release();
    await until(() => monitors()[0]?.closed === true);
    expect(monitors()[1]?.closed).toBe(false);
    await pool.close(at.connectionId);
    await until(() => monitors()[1]?.closed === true);
  });

  it('a disconnect rejects a monitor read in flight and closes the connection, and a later read opens a new one', async () => {
    const pool = new RedisConnections(fakeTunnel.service);
    const at = target();
    const held = pool.read(at, {
      database: null,
      commands: [['BLPOP', 'queue', '0']],
      on: 'monitor'
    });
    await until(() => monitors()[0]?.commands.at(-1)?.[0] === 'BLPOP');
    await pool.close(at.connectionId);
    expect((await rejection(held)).message).toBe(CONNECTION_CANCELLED);
    await until(() => monitors()[0]?.closed === true);
    const again = await pool.read(at, monitorRead);
    expect(again.map(replyText)).toEqual(['7']);
    expect(monitors()).toHaveLength(2);
    expect(monitors()[1]?.closed).toBe(false);
    await pool.close(at.connectionId);
  });

  it('the shutdown closes the monitor connection and refuses a new monitor read', async () => {
    const pool = new RedisConnections(fakeTunnel.service);
    const at = target();
    await pool.read(at, monitorRead);
    await pool.closeAll(1000);
    await until(() => monitors()[0]?.closed === true);
    expect((await rejection(pool.read(at, monitorRead))).message).toBe(CONNECTION_CANCELLED);
    expect(monitors()).toHaveLength(1);
  });

  it('shares the tunnel with the leases, and the tunnel closes with the last connection of its generation', async () => {
    const pool = new RedisConnections(fakeTunnel.service);
    const at = target({}, { port: 1, ssh: SSH });
    const old = await pool.lease(at);
    // The saved port 1 answers nothing: the monitor reaches the fake server through the tunnel.
    await pool.read(at, monitorRead);
    expect(fakeTunnel.opens).toBe(1);
    expect(monitors()).toHaveLength(1);
    // An edit opens the new generation's tunnel. The old one stays for the old lease.
    pool.raiseFloor(at.connectionId, 2);
    await pool.read(editedOf(at), monitorRead);
    expect(fakeTunnel.opens).toBe(2);
    expect(fakeTunnel.closes).toBe(0);
    expect(monitors()[0]?.closed).toBe(false);
    old.release();
    await until(() => fakeTunnel.closes === 1 && monitors()[0]?.closed === true);
    // A disconnect closes the new monitor connection and the new tunnel.
    await pool.close(at.connectionId);
    await until(() => fakeTunnel.closes === 2 && monitors()[1]?.closed === true);
  });
});
