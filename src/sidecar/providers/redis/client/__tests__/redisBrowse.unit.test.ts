import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { createServer, type Server, type Socket } from 'node:net';
import { CONNECTION_CANCELLED } from '@sidecar/providers/mongodb/client/connectionPool';
import { RedisBrowse } from '@sidecar/providers/redis/client/redisBrowse';
import type { RedisEndpoint } from '@sidecar/providers/redis/client/redisConnection';
import {
  type RedisConnectionError,
  RedisServerError
} from '@sidecar/providers/redis/client/redisErrors';
import { RespReader, replyText } from '@sidecar/providers/redis/client/redisReplies';
import { QueryTimeoutError } from '@sidecar/providers/run/abortReasons';
import { rejection } from '@tests/helpers/rejection';

/**
 * The browse connection: a read selects its database in the same write, so two reads of two
 * databases at once each see their own; a refused `SELECT` fails the read; a read past its
 * deadline closes the stuck connection; a stopped caller's replies are dropped in order; a kill
 * with a read in flight takes its own connection. A fake RESP server keeps each connection's
 * database: `DBSIZE` answers the index times 100.
 */

interface Seen {
  commands: string[][];
  closed: boolean;
}

let server: Server;
let port: number;
let seen: Seen[] = [];
/** The `GATED` reply waits for this; a case calls `releaseGated` to send it. */
let gated: Promise<void> = Promise.resolve();
let releaseGated: () => void = () => undefined;

beforeAll(async () => {
  server = createServer((socket: Socket) => {
    const connection: Seen = { commands: [], closed: false };
    seen.push(connection);
    const reader = new RespReader();
    let database = 0;
    // The replies go out in order, also behind a slow one.
    let queue = Promise.resolve();
    socket.on('close', () => {
      connection.closed = true;
    });
    socket.on('error', () => undefined);
    socket.on('data', (chunk: Buffer) => {
      reader.push(chunk);
      for (let command = reader.next(); command; command = reader.next()) {
        const words = command.kind === 'array' ? command.items.map(replyText) : [];
        connection.commands.push(words);
        const [name, arg] = words;
        if (name === 'BLPOP') {
          // Held: no reply, so every later reply waits behind it, as on a server.
          queue = queue.then(() => new Promise(() => undefined));
          continue;
        }
        if (name === 'GATED') {
          // Its reply waits for the case, so the case controls when the read's replies came.
          queue = queue.then(() => gated).then(() => void socket.write('+OK\r\n'));
          continue;
        }
        if (name === 'SELECT') {
          if (Number(arg) > 15) {
            queue = queue.then(() => void socket.write('-ERR DB index is out of range\r\n'));
            continue;
          }
          database = Number(arg);
        }
        const at = database;
        const reply =
          name === 'HELLO'
            ? '%2\r\n+server\r\n+redis\r\n+version\r\n+7.4.0\r\n'
            : name === 'DBSIZE'
              ? `:${at * 100}\r\n`
              : name === 'CLIENT' && (words[1] === 'KILL' || words[1] === 'UNBLOCK')
                ? ':1\r\n'
                : name === 'HUGE'
                  ? '$70000000\r\n'
                  : name === 'MANY'
                    ? `*20\r\n${':1\r\n'.repeat(20)}`
                    : '+OK\r\n';
        // An unblock of the client `held` gets no answer in time.
        const delay = name === 'SLOW' ? 100 : words[2] === 'held' ? 5000 : 0;
        queue = queue.then(async () => {
          if (delay) await Bun.sleep(delay);
          socket.write(reply);
        });
      }
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  port = (server.address() as { port: number }).port;
});
afterAll(() => server.close());
beforeEach(() => {
  seen = [];
  gated = new Promise<void>((done) => {
    releaseGated = done;
  });
});

const endpoint = (): RedisEndpoint => ({
  dialHost: '127.0.0.1',
  port,
  serverName: '127.0.0.1',
  tls: null,
  username: 'app',
  password: 'fake-secret-pass-2'
});

function browse(stop = new AbortController()) {
  return new RedisBrowse({ endpoint, connectTimeoutMs: () => 2000, signal: stop.signal });
}

const nameOf = (connection: Seen) => connection.commands[0]?.at(-1);
const browses = () => seen.filter((c) => nameOf(c) === 'monghoul-browse');

/** Waits until `ready` is true, polling; throws after five seconds. */
async function until(ready: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!ready()) {
    if (Date.now() > deadline) throw new Error(`${what} did not happen in 5 s`);
    await Bun.sleep(5);
  }
}

/**
 * Waits until the browse connection's server has `command`: the read is on the wire. A fixed sleep
 * would let a slow connect under load put the stop before the send.
 */
const sent = (command: string) =>
  until(() => browses()[0]?.commands.some((words) => words[0] === command) === true, command);

describe('a browse read', () => {
  it('two reads of two databases at once each get their own database, in one connection', async () => {
    const lane = browse();
    const [first, second] = await Promise.all([
      lane.read({ database: 0, commands: [['DBSIZE']], deadlineMs: 2000 }),
      lane.read({ database: 3, commands: [['DBSIZE'], ['DBSIZE']], deadlineMs: 2000 })
    ]);
    expect(first?.map(replyText)).toEqual(['0']);
    expect(second?.map(replyText)).toEqual(['300', '300']);
    expect(browses().length).toBe(1);
    // Each SELECT is followed by its own commands, with no other read's between them.
    const words = browses()[0]
      ?.commands.slice(2)
      .map((w) => w.join(' '));
    expect(words).toEqual(['SELECT 0', 'DBSIZE', 'SELECT 3', 'DBSIZE', 'DBSIZE']);
    lane.end();
  });

  it('a read beside one whose reply passed the bound is sent again', async () => {
    const lane = browse();
    const [huge, small] = await Promise.all([
      rejection<RedisConnectionError>(
        lane.read({ database: 0, commands: [['HUGE']], deadlineMs: 2000 })
      ),
      lane.read({ database: 2, commands: [['DBSIZE']], deadlineMs: 2000 })
    ]);
    expect(huge.failure).toBe('limit');
    expect(small.map(replyText)).toEqual(['200']);
    expect(browses().length).toBe(2);
    lane.end();
  });

  it('a read whose own reply passed the bound fails as a limit and is not sent again', async () => {
    const lane = browse();
    const own = await rejection<RedisConnectionError>(
      lane.read({ database: 0, commands: [['HUGE'], ['DBSIZE']], deadlineMs: 2000 })
    );
    expect([own.failure, own.bystander]).toEqual(['limit', false]);
    expect(browses().length).toBe(1);
    lane.end();
  });

  it('a read in a keep mode ends at a reply cut past the bound, with no error', async () => {
    const lane = browse();
    const keep = { items: 10, payloadBytes: 1024, cellBytes: 16, depth: 4 };
    const replies = await lane.read({
      database: 0,
      commands: [['MANY'], ['DBSIZE']],
      deadlineMs: 2000,
      keep
    });
    // The cut reply is the answer's last: the reply after it is not read.
    expect(replies).toHaveLength(1);
    expect(replies[0]?.cutBy).toBeDefined();
    // The next read opens a new connection and is right.
    const next = await lane.read({ database: 1, commands: [['DBSIZE']], deadlineMs: 2000, keep });
    expect(next.map(replyText)).toEqual(['100']);
    lane.end();
  });

  it('a SELECT the server refuses fails the read; the next read is right', async () => {
    const lane = browse();
    const error = await rejection(
      lane.read({ database: 20, commands: [['DBSIZE']], deadlineMs: 2000 })
    );
    expect(error).toBeInstanceOf(RedisServerError);
    expect(error.message).toContain('DB index is out of range');
    const next = await lane.read({ database: 2, commands: [['DBSIZE']], deadlineMs: 2000 });
    expect(next.map(replyText)).toEqual(['200']);
    lane.end();
  });

  it('a read past its deadline throws QueryTimeoutError and closes the stuck connection', async () => {
    const lane = browse();
    const error = await rejection(
      lane.read({ database: 0, commands: [['BLPOP', 'queue', '0']], deadlineMs: 150 })
    );
    expect(error).toBeInstanceOf(QueryTimeoutError);
    await Bun.sleep(30);
    expect(browses()[0]?.closed).toBe(true);
    // The next read opens another connection.
    const next = await lane.read({ database: 1, commands: [['DBSIZE']], deadlineMs: 2000 });
    expect(next.map(replyText)).toEqual(['100']);
    expect(browses().length).toBe(2);
    lane.end();
  });

  it("a stopped caller gets its reason; its replies are dropped and the next read's stay in step", async () => {
    const lane = browse();
    const caller = new AbortController();
    const slow = lane.read({
      database: 0,
      commands: [['SLOW']],
      deadlineMs: 2000,
      signal: caller.signal
    });
    await sent('SLOW');
    const next = lane.read({ database: 2, commands: [['DBSIZE']], deadlineMs: 2000 });
    caller.abort(new Error('the tab closed'));
    expect((await rejection(slow)).message).toBe('the tab closed');
    expect((await next).map(replyText)).toEqual(['200']);
    expect(browses()[0]?.closed).toBe(false);
    lane.end();
  });

  it('a command that does not encode is refused, and the next read stays in step', async () => {
    const lane = browse();
    const bad = await rejection(
      lane.read({ database: 0, commands: [['DBSIZE', undefined as never]], deadlineMs: 2000 })
    );
    expect(bad).toBeInstanceOf(Error);
    const next = await lane.read({ database: 3, commands: [['DBSIZE']], deadlineMs: 2000 });
    expect(next.map(replyText)).toEqual(['300']);
    lane.end();
  });

  it('a stopped read stays busy until its replies came', async () => {
    const lane = browse();
    const caller = new AbortController();
    const slow = lane.read({
      database: 0,
      commands: [['GATED']],
      deadlineMs: 2000,
      signal: caller.signal
    });
    await sent('GATED');
    caller.abort(new Error('stop'));
    await rejection(slow);
    // The reply has not come, so the connection is still the stopped read's.
    expect(lane.busy).toBe(true);
    await Bun.sleep(50);
    expect(lane.busy).toBe(true);
    releaseGated();
    await until(() => !lane.busy, 'the lane free after the reply');
    lane.end();
  });

  it('after the end a read is refused and the connection closes', async () => {
    const lane = browse();
    await lane.read({ database: 0, commands: [], deadlineMs: 2000 });
    lane.end();
    const error = await rejection(lane.read({ database: 0, commands: [], deadlineMs: 2000 }));
    expect(error.message).toBe(CONNECTION_CANCELLED);
    await Bun.sleep(30);
    expect(browses()[0]?.closed).toBe(true);
  });
});

describe('a kill', () => {
  const client = { id: '42', addr: '127.0.0.1:5000' };

  it('goes through the browse connection when no read is in flight', async () => {
    const lane = browse();
    lane.start();
    await Bun.sleep(30);
    expect(await lane.kill(client, 1000)).toBe(true);
    expect(seen.length).toBe(1);
    expect(browses()[0]?.commands.at(-1)).toEqual([
      'CLIENT',
      'KILL',
      'ID',
      '42',
      'ADDR',
      client.addr
    ]);
    lane.end();
  });

  it('takes a short connection of its own while a read is in flight, and leaves the read alone', async () => {
    const lane = browse();
    const held = lane.read({ database: 0, commands: [['BLPOP', 'q', '0']], deadlineMs: 5000 });
    held.catch(() => undefined);
    await Bun.sleep(30);
    expect(lane.busy).toBe(true);
    expect(await lane.kill(client, 1000)).toBe(true);
    const own = seen.filter((c) => nameOf(c) === 'monghoul-kill');
    expect(own.length).toBe(1);
    expect(own[0]?.commands.at(-1)?.slice(0, 3)).toEqual(['CLIENT', 'KILL', 'ID']);
    expect(browses()[0]?.closed).toBe(false);
    lane.end();
  });
});

describe('an unblock', () => {
  const client = { id: '42', addr: '127.0.0.1:5000' };

  it('goes through the browse connection, or its own one while a read is in flight', async () => {
    const lane = browse();
    lane.start();
    await Bun.sleep(30);
    expect(await lane.unblock(client, 1000)).toBe(true);
    expect(browses()[0]?.commands.at(-1)).toEqual(['CLIENT', 'UNBLOCK', '42', 'ERROR']);
    const held = lane.read({ database: 0, commands: [['BLPOP', 'q', '0']], deadlineMs: 5000 });
    held.catch(() => undefined);
    await Bun.sleep(30);
    expect(await lane.unblock(client, 1000)).toBe(true);
    const own = seen.filter((c) => nameOf(c) === 'monghoul-kill');
    expect(own[0]?.commands.at(-1)).toEqual(['CLIENT', 'UNBLOCK', '42', 'ERROR']);
    lane.end();
  });

  it('answers false when the server does not answer in time', async () => {
    const lane = browse();
    lane.start();
    await Bun.sleep(30);
    expect(await lane.unblock({ id: 'held', addr: '127.0.0.1:5000' }, 50)).toBe(false);
    lane.end();
  });
});

describe('the monitor connection', () => {
  const monitor = () =>
    new RedisBrowse({
      endpoint,
      connectTimeoutMs: () => 2000,
      signal: new AbortController().signal,
      clientName: 'monghoul-monitor',
      closeOnAbort: true
    });
  const monitors = () => seen.filter((c) => nameOf(c) === 'monghoul-monitor');

  it('a read with no database sends no SELECT', async () => {
    const lane = monitor();
    const replies = await lane.read({ database: null, commands: [['DBSIZE']], deadlineMs: 2000 });
    expect(replies.map(replyText)).toEqual(['0']);
    expect(monitors()[0]?.commands.some((words) => words[0] === 'SELECT')).toBe(false);
    lane.end();
  });

  it('a stopped read closes the connection, and the next read opens another', async () => {
    const lane = monitor();
    const stop = new AbortController();
    const held = rejection(
      lane.read({ database: null, commands: [['BLPOP']], deadlineMs: 10_000, signal: stop.signal })
    );
    await until(
      () => monitors()[0]?.commands.some((words) => words[0] === 'BLPOP') === true,
      'BLPOP'
    );
    stop.abort(new Error('the monitor deadline'));
    await held;
    await until(() => monitors()[0]?.closed === true, 'the close');
    const replies = await lane.read({ database: null, commands: [['DBSIZE']], deadlineMs: 2000 });
    expect(replies.map(replyText)).toEqual(['0']);
    expect(monitors()).toHaveLength(2);
    lane.end();
  });
});
