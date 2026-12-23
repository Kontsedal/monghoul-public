import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { createServer, type Server, type Socket } from 'node:net';
import type { RedisResult } from '@shared/providers/redis/redisResult';
import type { SSHTunnel } from '@sidecar/platform/sshTunnelService';
import { RedisConnections } from '@sidecar/providers/redis/client/redisConnections';
import type { RedisTarget } from '@sidecar/providers/redis/client/redisEndpoint';
import { RedisConnectionError } from '@sidecar/providers/redis/client/redisErrors';
import { RespReader, replyText } from '@sidecar/providers/redis/client/redisReplies';
import {
  MAY_FINISH_TEXT,
  NOT_CHECKED_TEXT,
  type RedisRunInput,
  runRedisConsole,
  timeoutText
} from '@sidecar/providers/redis/run/redisConsoleRun';
import { redisResultSchema } from '@sidecar/providers/redis/run/redisResultSchema';
import { SLOW_READ_TEXT } from '@sidecar/providers/redis/run/redisRunAdjust';
import type { RedisServerCommands } from '@sidecar/providers/redis/run/redisServerCommands';
import { QueryCancelledError, QueryTimeoutError } from '@sidecar/providers/run/abortReasons';
import type { ProviderRunContext } from '@sidecar/providers/run/queryRunTypes';

/** The stored schema's issues with a result: none for a result the tab can store. */
const valid = (result: RedisResult) =>
  redisResultSchema.safeParse(JSON.parse(JSON.stringify(result))).error?.issues ?? [];

/**
 * One console run against a fake RESP server through the real pool: the server check before any
 * lease, the typed reply and its table, an error scrubbed, the deadline, a Stop with its unblock, a
 * disconnect, a cut reply, a block, and a run that never throws.
 */

const PASSWORD = 'fake-secret-pass-9';

interface Seen {
  name: string;
  commands: string[][];
  closed: boolean;
}

let server: Server;
let port: number;
let seen: Seen[] = [];
const sockets = new Map<string, Socket>();
let nextId = 0;
/** The EXEC reply of a block. */
let execReply = '*1\r\n$1\r\nv\r\n';

function answer(words: string[], socket: Socket, connection: Seen): string | null {
  const [name = '', sub = '', third = ''] = words;
  switch (name) {
    case 'HELLO':
      connection.name = words.at(-1) ?? '';
      return '%2\r\n+server\r\n+redis\r\n+version\r\n+7.4.0\r\n';
    case 'CLIENT':
      if (sub === 'INFO') {
        sockets.set(String(++nextId), socket);
        const info = `id=${nextId} addr=127.0.0.1:${socket.remotePort} laddr=x fd=8\n`;
        return `$${info.length}\r\n${info}\r\n`;
      }
      if (sub === 'UNBLOCK') {
        sockets.get(third)?.write('-UNBLOCKED client unblocked via CLIENT UNBLOCK\r\n');
        return ':1\r\n';
      }
      return ':1\r\n';
    case 'SELECT':
    case 'MULTI':
      return '+OK\r\n';
    case 'GET':
      if (words.length > 2) return "-ERR wrong number of arguments for 'get' command\r\n";
      if (sub === 'long') return `-${'A'.repeat(70)} ${'x'.repeat(10_000)}\r\n`;
      if (sub === 'echo') {
        return `-ERR bad ${PASSWORD}, with args beginning with: 'echo' 'x'\r\n`;
      }
      return '$1\r\nv\r\n';
    case 'HGETALL':
      return sub === 'hold' ? null : '%1\r\n$4\r\nname\r\n$3\r\nAda\r\n';
    case 'XREAD':
      return null;
    case 'LRANGE':
      return `*20000\r\n${':1\r\n'.repeat(20_000)}`;
    case 'EXEC':
      return execReply;
    default:
      return connection.commands.some((w) => w[0] === 'MULTI') ? '+QUEUED\r\n' : '+OK\r\n';
  }
}

beforeAll(async () => {
  server = createServer((socket: Socket) => {
    const connection: Seen = { name: '', commands: [], closed: false };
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
        const reply = answer(words, socket, connection);
        if (reply !== null) socket.write(reply);
      }
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  port = (server.address() as { port: number }).port;
});
afterAll(() => server.close());
beforeEach(() => {
  seen = [];
  execReply = '*1\r\n$1\r\nv\r\n';
});

let counter = 0;
const target = (): RedisTarget => ({
  connectionId: `c${++counter}`,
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
    databaseFilter: 'with-keys'
  },
  password: PASSWORD,
  sshPassword: undefined
});

function inputOf(text: string, command = text.split(/\s/)[0] ?? ''): RedisRunInput {
  const at = target();
  return {
    operationId: 'op-1',
    profile: {
      id: at.connectionId,
      providerId: 'redis',
      name: 'Cache',
      target: at,
      writeProtection: false,
      storeResultDocs: 'on'
    },
    configRevision: 1,
    request: { version: 1, providerId: 'redis', kind: 'command', database: '2', text },
    origin: 'user',
    owner: { kind: 'user' },
    policy: { commandClass: 'read', command, logOrigin: 'user', requestRevision: 3 },
    authorization: { kind: 'user' },
    executionOptions: { resultLimit: 1000, timeoutMs: 30_000 },
    publication: 'query-result'
  } as RedisRunInput;
}

function ctxOf(stop = new AbortController()): ProviderRunContext & { stop: AbortController } {
  return {
    stop,
    operationId: 'op-1',
    signal: stop.signal,
    deadlineAt: Date.now() + 30_000,
    startedAt: Date.now(),
    owner: { kind: 'user' },
    committing: () => undefined
  } as ProviderRunContext & { stop: AbortController };
}

const serverOf = (entries: Record<string, string[]>): RedisServerCommands =>
  new Map(
    Object.entries(entries).map(([name, flags]) => [
      name,
      { flags: new Set(flags), categories: new Set<string>() }
    ])
  );
const ALL = serverOf({
  get: ['readonly'],
  hgetall: ['readonly'],
  xread: ['readonly', 'blocking'],
  lrange: ['readonly'],
  scan: ['readonly'],
  multi: ['fast'],
  exec: ['slow']
});

const pools: RedisConnections[] = [];
function deps(list: RedisServerCommands | null | Promise<never> = ALL) {
  const pool = new RedisConnections({} as SSHTunnel);
  pools.push(pool);
  return {
    pool,
    connections: pool,
    serverCommands: () => (list instanceof Promise ? list : Promise.resolve(list))
  };
}
afterAll(async () => {
  for (const pool of pools) await pool.closeAll();
});

const runs = () => seen.filter((c) => c.name.startsWith('monghoul-run-'));
const until = async (done: () => boolean) => {
  for (let i = 0; i < 200 && !done(); i++) await Bun.sleep(10);
  expect(done()).toBe(true);
};

describe('a console read', () => {
  it('stores the typed reply, its table and the run facts, on the database asked for', async () => {
    const run = deps();
    const input = inputOf('HGETALL h');
    const result = await runRedisConsole(input, ctxOf(), 'digest-1', run);
    expect(result).toMatchObject({
      status: 'success',
      providerId: 'redis',
      operationId: 'op-1',
      requestDigest: 'digest-1',
      database: '2',
      requestRevision: 3,
      command: 'HGETALL',
      commandClass: 'read',
      completeness: { complete: true, reason: 'complete' },
      notices: [{ code: 'slow-read', text: SLOW_READ_TEXT }]
    });
    expect(result.table?.rows).toEqual([['name', 'Ada']]);
    expect(runs()[0]?.commands.map((w) => w[0])).toEqual(['HELLO', 'CLIENT', 'SELECT', 'HGETALL']);
    expect(runs()[0]?.commands[2]).toEqual(['SELECT', '2']);
    await until(() => runs()[0]?.closed === true);
    expect(run.pool.inFlight(input.profile.id)).toBe(0);
  });

  it('a reply the reader cut is stored cut, and its connection closes', async () => {
    const result = await runRedisConsole(inputOf('LRANGE l 0 -1'), ctxOf(), 'd', deps());
    expect(result.completeness).toEqual({ complete: false, reason: 'item-limit' });
    expect(result.table?.completeness).toMatchObject({ reason: 'row-limit' });
    await until(() => runs()[0]?.closed === true);
  });

  it('a block of reads stores the EXEC reply; a queue-time error is EXECABORT', async () => {
    const block = await runRedisConsole(
      inputOf('MULTI\nGET a\nEXEC', 'MULTI'),
      ctxOf(),
      'd',
      deps()
    );
    expect(block).toMatchObject({ status: 'success', reply: { kind: 'array' } });
    expect(
      runs()[0]
        ?.commands.slice(-3)
        .map((w) => w[0])
    ).toEqual(['MULTI', 'GET', 'EXEC']);
    execReply = '-EXECABORT Transaction discarded because of previous errors.\r\n';
    const aborted = await runRedisConsole(
      inputOf('MULTI\nGET a\nEXEC', 'MULTI'),
      ctxOf(),
      'd',
      deps()
    );
    expect(aborted).toMatchObject({
      status: 'error',
      error: { code: 'QUERY_FAILED', prefix: 'EXECABORT', retryable: false }
    });
  });
});

describe('the server check', () => {
  it('a read the server flags write, or a command it lacks, is refused with no lease', async () => {
    const flagged = await runRedisConsole(
      inputOf('GET k'),
      ctxOf(),
      'd',
      deps(serverOf({ get: ['write'] }))
    );
    expect(flagged).toMatchObject({ status: 'error', error: { code: 'STATEMENT_NOT_SUPPORTED' } });
    const lacking = await runRedisConsole(
      inputOf('HGETALL h'),
      ctxOf(),
      'd',
      deps(serverOf({ get: [] }))
    );
    expect(lacking).toMatchObject({ status: 'error', error: { code: 'STATEMENT_NOT_SUPPORTED' } });
    expect(runs()).toEqual([]);
  });

  it('no list runs the read with a notice; a list that never comes ends at the deadline', async () => {
    const unchecked = await runRedisConsole(inputOf('GET k'), ctxOf(), 'd', deps(null));
    expect(unchecked.status).toBe('success');
    expect(unchecked.notices).toEqual([{ code: 'not-checked', text: NOT_CHECKED_TEXT }]);
    const ctx = ctxOf();
    setTimeout(() => ctx.stop.abort(new QueryTimeoutError(30_000)), 30);
    const stuck = await runRedisConsole(
      inputOf('GET k'),
      ctx,
      'd',
      deps(new Promise<never>(() => {}))
    );
    expect(stuck).toMatchObject({
      status: 'error',
      error: { code: 'QUERY_TIMEOUT', retryable: true }
    });
    expect(runs()).toHaveLength(1);
  });
});

describe('errors and secrets', () => {
  it("an error reply keeps its prefix, with the password and the server's echo of the arguments gone", async () => {
    const result = await runRedisConsole(inputOf('GET echo'), ctxOf(), 'd', deps());
    expect(result).toMatchObject({
      status: 'error',
      error: { code: 'QUERY_FAILED', prefix: 'ERR' }
    });
    expect(result.error?.message).not.toContain(PASSWORD);
    expect(result.error?.message).toContain('with args beginning with: (not kept)');
    expect(result.reply).toBeUndefined();
  });

  it('an error node in an EXEC reply is scrubbed too', async () => {
    execReply = `*1\r\n-ERR bad ${PASSWORD}\r\n`;
    const result = await runRedisConsole(
      inputOf('MULTI\nGET a\nEXEC', 'MULTI'),
      ctxOf(),
      'd',
      deps()
    );
    expect(result.status).toBe('success');
    expect(JSON.stringify(result)).not.toContain(
      Buffer.from(`ERR bad ${PASSWORD}`).toString('base64')
    );
  });
});

describe('the deadline and Stop', () => {
  it('the deadline is QUERY_TIMEOUT, and the run socket closes', async () => {
    const ctx = ctxOf();
    const result = runRedisConsole(inputOf('XREAD BLOCK 0 STREAMS s $'), ctx, 'd', deps());
    await until(() => runs()[0]?.commands.at(-1)?.[0] === 'XREAD');
    // The timer's limit names the words, not the profile's.
    ctx.stop.abort(new QueryTimeoutError(1500));
    const timedOut = await result;
    expect(timedOut).toMatchObject({
      status: 'error',
      error: { code: 'QUERY_TIMEOUT', message: timeoutText(1500) }
    });
    expect(timeoutText(1500)).toBe(
      "The command passed its time limit of 1.5 seconds. Raise Command time limit in the connection's settings to allow a longer command."
    );
    expect(valid(timedOut)).toEqual([]);
    await until(() => runs()[0]?.closed === true);
    // BLOCK 0 was sent as the time left of the limit.
    const sent = Number(runs()[0]?.commands.at(-1)?.[2]);
    expect(sent > 29_000 && sent <= 29_500).toBe(true);
  });

  it('a Stop of a blocked read unblocks it first and is cancelled, server-confirmed', async () => {
    const ctx = ctxOf();
    const result = runRedisConsole(inputOf('XREAD BLOCK 0 STREAMS s $'), ctx, 'd', deps());
    await until(() => runs()[0]?.commands.at(-1)?.[0] === 'XREAD');
    ctx.stop.abort(new QueryCancelledError('user'));
    const stopped = await result;
    expect(stopped).toMatchObject({
      status: 'cancelled',
      cancellation: { reason: 'user', confirmation: 'server-confirmed' }
    });
    // A read that is not slow says nothing of what the server may finish.
    expect(stopped.notices?.map((notice) => notice.code)).toEqual(['block-cut']);
    const stops = seen
      .flatMap((c) => c.commands)
      .filter((w) => w[0] === 'CLIENT' && (w[1] === 'UNBLOCK' || w[1] === 'KILL'));
    expect(stops.map((w) => w[1])).toEqual(['UNBLOCK', 'KILL']);
  });

  it('a Stop of a slow read says the server may have finished it; a disconnect is closed', async () => {
    const ctx = ctxOf();
    const result = runRedisConsole(inputOf('HGETALL hold'), ctx, 'd', deps());
    await until(() => runs()[0]?.commands.at(-1)?.[0] === 'HGETALL');
    ctx.stop.abort(new QueryCancelledError('superseded'));
    const stopped = await result;
    expect(stopped).toMatchObject({ status: 'cancelled', cancellation: { reason: 'superseded' } });
    // The run's own notice goes first, so the cap of 8 never drops it.
    expect(stopped.notices?.map((n) => n.code)).toEqual(['may-finish', 'slow-read']);
    expect(stopped.notices?.[0]?.text).toBe(MAY_FINISH_TEXT);
    const run = deps();
    const input = inputOf('HGETALL hold');
    const closed = runRedisConsole(input, ctxOf(), 'd', run);
    await until(() => runs()[1]?.commands.at(-1)?.[0] === 'HGETALL');
    await run.pool.close(input.profile.id);
    expect(await closed).toMatchObject({
      status: 'cancelled',
      cancellation: { reason: 'closed', confirmation: 'client-disconnected' }
    });
  });

  it('a Stop before the send says not-dispatched', async () => {
    const ctx = ctxOf();
    ctx.stop.abort(new QueryCancelledError('user'));
    expect(await runRedisConsole(inputOf('GET k'), ctx, 'd', deps())).toMatchObject({
      status: 'cancelled',
      cancellation: { reason: 'user', confirmation: 'not-dispatched' }
    });
  });
});

describe('a run never throws', () => {
  it('a lost connection is CONNECTION_LOST, a refused one CONNECTION_REFUSED; else QUERY_FAILED', async () => {
    const lost = {
      connections: {
        lease: async () => {
          throw new RedisConnectionError('connect', 'Could not connect to the server.');
        }
      },
      serverCommands: async () => ALL
    };
    expect(await runRedisConsole(inputOf('GET k'), ctxOf(), 'd', lost as never)).toMatchObject({
      status: 'error',
      error: { code: 'CONNECTION_LOST', retryable: true }
    });
    // A refused connect never opened the connection.
    const refused = {
      connections: {
        lease: async () => {
          throw new RedisConnectionError(
            'connect',
            'Could not connect to the Redis server at 127.0.0.1:1: connect ECONNREFUSED 127.0.0.1:1'
          );
        }
      },
      serverCommands: async () => ALL
    };
    expect(await runRedisConsole(inputOf('GET k'), ctxOf(), 'd', refused as never)).toMatchObject({
      status: 'error',
      error: { code: 'CONNECTION_REFUSED', retryable: true }
    });
    const broken = {
      connections: {
        lease: async () => {
          throw new Error('broken near s3cret-arg');
        }
      },
      serverCommands: async () => ALL
    };
    const result = await runRedisConsole(inputOf('GET s3cret-arg'), ctxOf(), 'd', broken as never);
    expect(result).toMatchObject({ status: 'error', error: { code: 'QUERY_FAILED' } });
    expect(result.error?.message).not.toContain('s3cret-arg');
  });
});

describe('the run times', () => {
  it('the total holds the connection time, so the command time is never negative', async () => {
    const run = deps();
    const lease = run.pool.lease.bind(run.pool);
    // A slow connect and a fast command: the command's time must not come out negative.
    const slow = {
      ...run,
      connections: {
        lease: async (...args: Parameters<typeof lease>) => {
          await Bun.sleep(60);
          return lease(...args);
        }
      }
    };
    const result = await runRedisConsole(inputOf('HGETALL h'), ctxOf(), 'd', slow as never);
    expect(result.status).toBe('success');
    expect(result.connectionTimeMs).toBeGreaterThanOrEqual(50);
    // The result header shows the total less the connection time as the command's time.
    expect(result.executionTimeMs).toBeGreaterThanOrEqual(result.connectionTimeMs);
  });
});

describe('the console run: notices, blocks and reader bounds', () => {
  it('a run keeps at most 8 notices, its own first, and the result stays valid', async () => {
    const scans = Array.from({ length: 9 }, (_, i) => `SCAN 0 COUNT ${100_001 + i}`).join('\n');
    execReply = '*0\r\n';
    const result = await runRedisConsole(
      inputOf(`MULTI\n${scans}\nHGETALL h\nEXEC`, 'MULTI'),
      ctxOf(),
      'd',
      deps(null)
    );
    expect(result.notices).toHaveLength(8);
    expect(result.notices?.[0]?.code).toBe('not-checked');
    expect(valid(result)).toEqual([]);
    // The same notice is said once.
    const twice = await runRedisConsole(
      inputOf('MULTI\nSCAN 0 COUNT 100000\nSCAN 1 COUNT 100000\nEXEC', 'MULTI'),
      ctxOf(),
      'd',
      deps()
    );
    expect(twice.notices?.map((notice) => notice.code)).toEqual(['count-cut']);
  });

  it("a block a queued command broke says which command and the server's words", async () => {
    execReply = '-EXECABORT Transaction discarded because of previous errors.\r\n';
    const result = await runRedisConsole(
      inputOf('MULTI\nGET a\nGET a b\nEXEC', 'MULTI'),
      ctxOf(),
      'd',
      deps()
    );
    expect(result.error).toEqual({
      code: 'QUERY_FAILED',
      message:
        "The block did not run. Command 2 of the block failed: ERR wrong number of arguments for 'get' command",
      retryable: false,
      prefix: 'ERR'
    });
  });

  it('a server whose list read failed to connect ends the run at once, with no lease', async () => {
    const failed = {
      connections: {
        lease: async () => {
          throw new Error('no lease');
        }
      },
      serverCommands: async () => {
        throw new RedisConnectionError('connect', 'Could not connect to the server.');
      }
    };
    expect(await runRedisConsole(inputOf('GET k'), ctxOf(), 'd', failed as never)).toMatchObject({
      status: 'error',
      error: { code: 'CONNECTION_LOST', message: 'Could not connect to the server.' }
    });
  });

  it('a prefix past 64 characters is dropped and a long message is cut', async () => {
    const result = await runRedisConsole(inputOf('GET long'), ctxOf(), 'd', deps());
    expect(result.error?.prefix).toBeUndefined();
    expect(result.error?.message.length).toBeLessThanOrEqual(4097);
    expect(valid(result)).toEqual([]);
  });

  it('a reply past the reader bounds is a failure that a retry does not mend', async () => {
    const limit = {
      connections: {
        lease: async () => {
          throw new RedisConnectionError('limit', 'The server sent a line too long.');
        }
      },
      serverCommands: async () => ALL
    };
    expect(await runRedisConsole(inputOf('GET k'), ctxOf(), 'd', limit as never)).toMatchObject({
      status: 'error',
      error: { code: 'QUERY_FAILED', retryable: false }
    });
  });

  it('a read, a cut reply and a stop each store a result the schema takes', async () => {
    expect(valid(await runRedisConsole(inputOf('HGETALL h'), ctxOf(), 'd', deps()))).toEqual([]);
    expect(valid(await runRedisConsole(inputOf('LRANGE l 0 -1'), ctxOf(), 'd', deps()))).toEqual(
      []
    );
    const ctx = ctxOf();
    ctx.stop.abort(new QueryCancelledError('user'));
    expect(valid(await runRedisConsole(inputOf('GET k'), ctx, 'd', deps()))).toEqual([]);
  });
});
