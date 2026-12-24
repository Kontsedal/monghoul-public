import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createServer, type Server, Socket } from 'node:net';
import { join } from 'node:path';
import { createServer as createTlsServer } from 'node:tls';
import {
  REDIS_KEEPALIVE_MS,
  RedisConnection,
  type RedisEndpoint
} from '@sidecar/providers/redis/client/redisConnection';
import { redisEndpointOf } from '@sidecar/providers/redis/client/redisEndpoint';
import {
  RedisConnectionError,
  RedisRefusedCommandError,
  RedisServerError
} from '@sidecar/providers/redis/client/redisErrors';
import { RespReader, replyText } from '@sidecar/providers/redis/client/redisReplies';
import { REPO_ROOT } from '@tests/helpers/repoRoot';

/**
 * The handshake of our own Redis client against a fake server, for the fallbacks no fixture server
 * shows: a proxy with no HELLO gets AUTH and speaks RESP2, a server that answers NOPROTO gets
 * HELLO 2, an echoed password is hidden, a server that never answers ends the open at its time
 * limit, and bytes that are not RESP end the connection.
 */

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

/** A fake server: each command as text words, answered by `answer` with raw RESP. */
async function fake(answer: (words: string[], socket: Socket) => string | null): Promise<number> {
  const server = createServer((socket) => {
    const reader = new RespReader();
    socket.on('data', (chunk: Buffer) => {
      reader.push(chunk);
      for (let command = reader.next(); command; command = reader.next()) {
        const words = command.kind === 'array' ? command.items.map(replyText) : [];
        const reply = answer(words, socket);
        if (reply !== null) socket.write(reply);
      }
    });
    socket.on('error', () => undefined);
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return (server.address() as { port: number }).port;
}

const endpoint = (port: number, extra: Partial<RedisEndpoint> = {}): RedisEndpoint => ({
  dialHost: '127.0.0.1',
  port,
  serverName: 'localhost',
  tls: null,
  username: 'app',
  password: 'fake-secret-pass-1',
  ...extra
});

const rejection = async (promise: Promise<unknown>): Promise<Error> => {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  throw new Error('no rejection');
};

describe('the handshake', () => {
  it('a proxy with no HELLO gets AUTH with the user, then SETNAME, and speaks RESP2', async () => {
    const seen: string[][] = [];
    const port = await fake((words) => {
      seen.push(words);
      if (words[0] === 'HELLO')
        return "-ERR unknown command 'HELLO', with args beginning with: \r\n";
      return '+OK\r\n';
    });
    const connection = await RedisConnection.open(endpoint(port), {
      connectTimeoutMs: 2000,
      clientName: 'monghoul-browse'
    });
    expect(connection.protocol).toBe(2);
    expect(connection.hello).toEqual({});
    expect(seen.slice(1)).toEqual([
      ['AUTH', 'app', 'fake-secret-pass-1'],
      ['CLIENT', 'SETNAME', 'monghoul-browse']
    ]);
    connection.close();
    // A password with no user is AUTH with the password only.
    seen.length = 0;
    const second = await RedisConnection.open(endpoint(port, { username: null }), {
      connectTimeoutMs: 2000
    });
    expect(seen).toEqual([
      ['HELLO', '3', 'AUTH', 'default', 'fake-secret-pass-1'],
      ['AUTH', 'fake-secret-pass-1']
    ]);
    second.close();
  });

  it('a server that answers NOPROTO gets HELLO 2, and reads its flat answer', async () => {
    const port = await fake((words) => {
      if (words[0] === 'HELLO' && words[1] === '3')
        return '-NOPROTO unsupported protocol version\r\n';
      if (words[0] === 'HELLO') {
        return '*4\r\n$6\r\nserver\r\n$5\r\nredis\r\n$7\r\nversion\r\n$5\r\n6.2.0\r\n';
      }
      return '+OK\r\n';
    });
    const connection = await RedisConnection.open(endpoint(port), { connectTimeoutMs: 2000 });
    expect(connection.protocol).toBe(2);
    expect(connection.hello).toEqual({ server: 'redis', version: '6.2.0' });
    connection.close();
  });

  it('a refused login keeps the prefix and hides the echoed password', async () => {
    const port = await fake(() => '-WRONGPASS invalid password fake-secret-pass-1 for app\r\n');
    const error = await rejection(RedisConnection.open(endpoint(port), { connectTimeoutMs: 2000 }));
    expect(error).toBeInstanceOf(RedisServerError);
    expect((error as RedisServerError).prefix).toBe('WRONGPASS');
    expect(error.message).not.toContain('fake-secret-pass-1');
  });

  it('a server that never answers HELLO ends the open at its time limit', async () => {
    const port = await fake(() => null);
    const started = Date.now();
    const error = await rejection(RedisConnection.open(endpoint(port), { connectTimeoutMs: 300 }));
    expect(error).toBeInstanceOf(RedisConnectionError);
    expect((error as RedisConnectionError).failure).toBe('timeout');
    // One limit for the socket and HELLO together, not one each.
    expect(Date.now() - started).toBeLessThan(550);
  });

  it('a stop ends the open at once', async () => {
    const port = await fake(() => null);
    const stop = new AbortController();
    const opening = RedisConnection.open(endpoint(port), {
      connectTimeoutMs: 10_000,
      signal: stop.signal
    });
    setTimeout(() => stop.abort(), 50);
    const error = await rejection(opening);
    expect((error as RedisConnectionError).failure).toBe('closed');
  });

  it('bytes that are not RESP end the connection and fail the waiting command', async () => {
    const port = await fake((words) =>
      words[0] === 'HELLO' ? '%1\r\n+server\r\n+redis\r\n' : '?garbage\r\n'
    );
    const connection = await RedisConnection.open(endpoint(port), { connectTimeoutMs: 2000 });
    const error = await rejection(connection.send(['PING']));
    expect((error as RedisConnectionError).failure).toBe('protocol');
    expect(connection.open).toBe(false);
  });
});

describe('the connection: login user, reply order and stop signal', () => {
  it('a user with no password logs in as that user, never as default', async () => {
    const seen: string[][] = [];
    const port = await fake((words) => {
      seen.push(words);
      return words[0] === 'HELLO' ? '%1\r\n+server\r\n+redis\r\n' : '+OK\r\n';
    });
    const connection = await RedisConnection.open(endpoint(port, { password: null }), {
      connectTimeoutMs: 2000
    });
    expect(seen[0]).toEqual(['HELLO', '3', 'AUTH', 'app', '']);
    connection.close();
    // The AUTH fallback of a proxy with no HELLO does the same.
    seen.length = 0;
    const proxy = await fake((words) => {
      seen.push(words);
      return words[0] === 'HELLO' ? "-ERR unknown command 'HELLO'\r\n" : '+OK\r\n';
    });
    const second = await RedisConnection.open(endpoint(proxy, { password: null }), {
      connectTimeoutMs: 2000
    });
    expect(seen[1]).toEqual(['AUTH', 'app', '']);
    second.close();
    // With neither a user nor a password, HELLO has no AUTH.
    seen.length = 0;
    const third = await RedisConnection.open(endpoint(port, { username: null, password: null }), {
      connectTimeoutMs: 2000
    });
    expect(seen.at(-1)).toEqual(['HELLO', '3']);
    third.close();
  });

  it('refuses the commands that would break the reply order, and sends nothing', async () => {
    const seen: string[][] = [];
    const port = await fake((words) => {
      seen.push(words);
      return words[0] === 'HELLO' ? '%1\r\n+server\r\n+redis\r\n' : '+PONG\r\n';
    });
    const connection = await RedisConnection.open(endpoint(port), { connectTimeoutMs: 2000 });
    try {
      for (const command of [
        ['SUBSCRIBE', 'news'],
        ['psubscribe', 'n*'],
        ['SSUBSCRIBE', 'a'],
        ['UNSUBSCRIBE'],
        ['PUNSUBSCRIBE'],
        ['SUNSUBSCRIBE'],
        ['MONITOR'],
        ['RESET'],
        ['client', 'reply', 'off']
      ]) {
        expect(await rejection(connection.send(command))).toBeInstanceOf(RedisRefusedCommandError);
      }
      expect(replyText(await connection.call(['PING']))).toBe('PONG');
      expect(seen.map((words) => words[0])).toEqual(['HELLO', 'PING']);
    } finally {
      connection.close();
    }
  });

  it('a signal stopped before the open sends nothing and fails', async () => {
    const seen: string[][] = [];
    const port = await fake((words) => {
      seen.push(words);
      return '+OK\r\n';
    });
    const stop = new AbortController();
    stop.abort();
    const error = await rejection(
      RedisConnection.open(endpoint(port), { connectTimeoutMs: 2000, signal: stop.signal })
    );
    expect((error as RedisConnectionError).failure).toBe('closed');
    await Bun.sleep(50);
    expect(seen).toEqual([]);
  });

  it('a reply past the bounds ends the connection as a limit, and the sidecar stays', async () => {
    const port = await fake((words) =>
      words[0] === 'HELLO' ? '%1\r\n+server\r\n+redis\r\n' : '$70000000\r\n'
    );
    const connection = await RedisConnection.open(endpoint(port), { connectTimeoutMs: 2000 });
    const error = await rejection(connection.send(['GET', 'big']));
    expect((error as RedisConnectionError).failure).toBe('limit');
    expect(connection.open).toBe(false);
  });

  it('only the command whose reply passed the bound fails as a limit', async () => {
    const port = await fake((words) =>
      words[0] === 'HELLO'
        ? '%1\r\n+server\r\n+redis\r\n'
        : words[1] === 'big'
          ? '$70000000\r\n'
          : '+OK\r\n'
    );
    const connection = await RedisConnection.open(endpoint(port), { connectTimeoutMs: 2000 });
    const big = rejection(connection.send(['GET', 'big']));
    const small = rejection(connection.send(['GET', 'small']));
    const [own, other] = (await Promise.all([big, small])) as RedisConnectionError[];
    expect([own?.failure, own?.bystander]).toEqual(['limit', false]);
    expect([other?.failure, other?.bystander]).toEqual(['closed', true]);
    // A pipeline whose large reply has a command after it fails as a limit.
    const again = await RedisConnection.open(endpoint(port), { connectTimeoutMs: 2000 });
    const piped = (await rejection(
      again.pipeline([
        ['GET', 'small'],
        ['GET', 'big'],
        ['TYPE', 'big']
      ])
    )) as RedisConnectionError;
    expect([piped.failure, piped.bystander]).toEqual(['limit', false]);
  });
});

describe('the endpoint of a saved profile', () => {
  it('a saved empty user logs in as default, never as an empty user', async () => {
    const seen: string[][] = [];
    const port = await fake((words) => {
      seen.push(words);
      return '%1\r\n+server\r\n+redis\r\n';
    });
    const saved = redisEndpointOf(
      {
        connectionId: 'c1',
        revision: 1,
        config: {
          version: 1,
          host: '127.0.0.1',
          port,
          database: 0,
          username: '',
          tls: { mode: 'disable' },
          connectTimeoutMs: 2000,
          queryTimeoutMs: 30_000,
          accessMode: 'read-write',
          keySeparator: ':',
          scanCount: 500,
          databaseFilter: 'with-keys'
        },
        password: 'fake-secret-pass-1',
        sshPassword: undefined
      },
      null,
      null
    );
    const connection = await RedisConnection.open(saved, { connectTimeoutMs: 2000 });
    expect(seen).toEqual([['HELLO', '3', 'AUTH', 'default', 'fake-secret-pass-1']]);
    connection.close();
  });
});

const certs = (file: string) => readFileSync(join(REPO_ROOT, 'docker/redis/certs', file), 'utf8');

describe('TLS and keepalive', () => {
  it('turns TCP keepalive on for every connection', async () => {
    const keepAlive = spyOn(Socket.prototype, 'setKeepAlive');
    try {
      const port = await fake(() => '%1\r\n+server\r\n+redis\r\n');
      const connection = await RedisConnection.open(endpoint(port), { connectTimeoutMs: 2000 });
      expect(keepAlive).toHaveBeenCalledWith(true, REDIS_KEEPALIVE_MS);
      connection.close();
    } finally {
      keepAlive.mockRestore();
    }
  });

  it('skipHostCheck skips the host name only; the chain is still verified', async () => {
    const server = createTlsServer(
      { cert: certs('server.crt'), key: certs('server.key') },
      (socket) => {
        socket.on('data', () => socket.write('%1\r\n+server\r\n+redis\r\n'));
        socket.on('error', () => undefined);
      }
    );
    servers.push(server as unknown as Server);
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const port = (server.address() as { port: number }).port;
    // The certificate names localhost and 127.0.0.1, never wrong.example.
    const at = (caPem: string, skipHostCheck: boolean) =>
      endpoint(port, {
        serverName: 'wrong.example',
        tls: { caPem, certPem: null, keyPem: null, skipHostCheck }
      });
    const named = await rejection(
      RedisConnection.open(at(certs('ca.crt'), false), { connectTimeoutMs: 2000 })
    );
    expect((named as RedisConnectionError).failure).toBe('tls');
    const skipped = await RedisConnection.open(at(certs('ca.crt'), true), {
      connectTimeoutMs: 2000
    });
    expect(skipped.open).toBe(true);
    skipped.close();
    const otherCa = await rejection(
      RedisConnection.open(at(certs('other-ca.crt'), true), { connectTimeoutMs: 2000 })
    );
    expect((otherCa as RedisConnectionError).failure).toBe('tls');
  });
});

describe('the keep mode of a console reply', () => {
  const keep = { items: 2, payloadBytes: 1_000_000, cellBytes: 4, depth: 8 };

  it('a reply the reader cut ends the connection, and the next command fails as closed', async () => {
    const port = await fake((words) =>
      words[0] === 'HELLO' ? '%1\r\n+server\r\n+redis\r\n' : '*5\r\n:1\r\n:2\r\n:3\r\n:4\r\n:5\r\n'
    );
    const connection = await RedisConnection.open(endpoint(port), { connectTimeoutMs: 2000 });
    const cut = connection.send(['LRANGE', 'k', '0', '-1'], { keep });
    const after = rejection(connection.send(['PING']));
    expect(await cut).toEqual({
      kind: 'array',
      items: [
        { kind: 'integer', text: '1' },
        { kind: 'integer', text: '2' }
      ],
      cut: { kept: 2, total: 5 },
      cutBy: 'item-limit'
    });
    expect(((await after) as RedisConnectionError).failure).toBe('closed');
    expect(connection.open).toBe(false);
  });

  it('a value cut keeps the connection, and the same reply with no keep is read whole', async () => {
    const port = await fake((words) =>
      words[0] === 'HELLO' ? '%1\r\n+server\r\n+redis\r\n' : '$10\r\n0123456789\r\n'
    );
    const connection = await RedisConnection.open(endpoint(port), { connectTimeoutMs: 2000 });
    const [first, second] = await connection.pipeline(
      [
        ['GET', 'a'],
        ['GET', 'b']
      ],
      { keep }
    );
    expect(first).toMatchObject({ kind: 'bulk', size: 10, cutBy: 'value-limit' });
    expect(second).toMatchObject({ kind: 'bulk', size: 10 });
    expect(connection.open).toBe(true);
    expect(replyText(await connection.send(['GET', 'c']))).toBe('0123456789');
  });
});
