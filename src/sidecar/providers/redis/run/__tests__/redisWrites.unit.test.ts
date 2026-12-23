import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { createServer, type Server, type Socket } from 'node:net';
import { RD_CONSOLE_REPLY } from '@shared/providers/redis/redisLimits';
import type { RedisResult } from '@shared/providers/redis/redisResult';
import type { WriteReceipt } from '@shared/providers/writeReceipts';
import type { SSHTunnel } from '@sidecar/platform/sshTunnelService';
import { RedisConnections } from '@sidecar/providers/redis/client/redisConnections';
import type { RedisTarget } from '@sidecar/providers/redis/client/redisEndpoint';
import { RespReader, replyText } from '@sidecar/providers/redis/client/redisReplies';
import type { RedisPlanCheck } from '@sidecar/providers/redis/inspector/redisApplyCheck';
import {
  BLOCK_FAILED_TEXT,
  BLOCK_REPLY_CUT_TEXT,
  LATE_CONFLICT_TEXT,
  type RedisRunInput
} from '@sidecar/providers/redis/run/redisConsoleRun';
import {
  REDIS_UNKNOWN_LIMIT_TEXT,
  REDIS_UNKNOWN_STOP_TEXT,
  REDIS_UNKNOWN_TEXT,
  REDIS_UNKNOWN_TIME_TEXT
} from '@sidecar/providers/redis/run/redisReceiptResult';
import { redisResultSchema } from '@sidecar/providers/redis/run/redisResultSchema';
import {
  REDIS_PROFILE_CHANGED_TEXT,
  REDIS_PROFILE_DELETED_TEXT,
  recordedRedisResult,
  redisWritePhase,
  runRedisWrite
} from '@sidecar/providers/redis/run/redisWrites';
import { QueryCancelledError, QueryTimeoutError } from '@sidecar/providers/run/abortReasons';
import type { ProviderRunContext } from '@sidecar/providers/run/queryRunTypes';
import type { ReceiptRegistration } from '@sidecar/providers/writes/providerWriteReceiptsModel';

/**
 * One Redis console write with its receipt against a fake RESP server through the real pool: the
 * receipt's order, the reply as the server's count, an error reply that changed nothing, a block
 * with a failed command, every end after the send as unknown with the command sent once, and every
 * end before it as not sent.
 */

const valid = (result: RedisResult) =>
  redisResultSchema.safeParse(JSON.parse(JSON.stringify(result))).error?.issues ?? [];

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
/** What happened, in order: the receipt's steps and each write the server read. */
let steps: string[] = [];
let execReply = '';

function answer(words: string[], socket: Socket, connection: Seen): string | null {
  const [name = '', sub = '', third = ''] = words;
  if (connection.name.startsWith('monghoul-run-') && !['SELECT', 'CLIENT'].includes(name)) {
    steps.push(`sent ${name}`);
  }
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
      }
      return ':1\r\n';
    case 'SELECT':
    case 'MULTI':
      return '+OK\r\n';
    case 'HSET':
      return ':0\r\n';
    case 'LPUSH':
      return '-WRONGTYPE Operation against a key holding the wrong kind of value\r\n';
    case 'DEL':
      // The server drops the connection after it read the write.
      if (sub === 'drop') socket.destroy();
      return null;
    case 'BLPOP':
      return null;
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
  steps = [];
  execReply = '*3\r\n+OK\r\n-ERR value is not an integer or out of range\r\n+OK\r\n';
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
  password: 'fake-pass',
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
    request: { version: 1, providerId: 'redis', kind: 'command', database: '13', text },
    origin: 'user',
    owner: { kind: 'user' },
    policy: { commandClass: 'write', command, logOrigin: 'user', requestRevision: 3 },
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
    committing: () => undefined,
    sent: () => steps.push('ctx.sent')
  } as unknown as ProviderRunContext & { stop: AbortController };
}

const REGISTRATION = { operationId: 'op-1', providerId: 'redis' } as ReceiptRegistration;

/** Receipts that record each step; `over` replaces one to fail it. */
function receiptsOf(over: Partial<Record<'register' | 'markExecuting' | 'settle', unknown>> = {}) {
  return {
    register: (registration: ReceiptRegistration) => {
      steps.push('register');
      return { registered: true as const, receipt: registration as unknown as WriteReceipt };
    },
    markExecuting: () => {
      steps.push('executing');
      return true;
    },
    settle: (_id: string, phase: string, facts?: { command?: string | null }) => {
      steps.push(`settle ${phase} ${facts?.command}`);
      return true;
    },
    get: () => null,
    ...over
  } as never;
}

const pools: RedisConnections[] = [];
function deps(receipts = receiptsOf(), currentRevision?: () => number | null) {
  const pool = new RedisConnections({} as SSHTunnel);
  pools.push(pool);
  return {
    pool,
    connections: pool,
    serverCommands: async () => null,
    writeReceipts: receipts,
    ...(currentRevision ? { currentRevision } : {})
  };
}
afterAll(async () => {
  for (const pool of pools) await pool.closeAll();
});

const notSent = (code: string, message: string) =>
  ({ status: 'error', writeOutcome: 'not-dispatched', error: { code, message } }) as RedisResult;
const write = (text: string, ctx = ctxOf(), d = deps(), command?: string) =>
  runRedisWrite(inputOf(text, command), ctx, 'd', d, REGISTRATION, notSent);
const runs = () => seen.filter((c) => c.name.startsWith('monghoul-run-'));
const sentOf = (name: string) =>
  runs()
    .flatMap((c) => c.commands)
    .filter((w) => w[0] === name).length;
const until = async (done: () => boolean) => {
  for (let i = 0; i < 200 && !done(); i++) await Bun.sleep(10);
  expect(done()).toBe(true);
};

describe('a committed write', () => {
  it('registers, marks executing before the send, and settles committed with the name', async () => {
    const result = await write('SET k v');
    expect(steps).toEqual([
      'register',
      'executing',
      'ctx.sent',
      'sent SET',
      'settle committed SET'
    ]);
    expect(result).toMatchObject({
      status: 'success',
      writeOutcome: 'committed',
      commandClass: 'write',
      reply: { kind: 'simple' }
    });
    expect(valid(result)).toEqual([]);
  });

  it("keeps a 0 reply as the server's count", async () => {
    const result = await write('HSET h f v');
    expect(result.reply).toEqual({ kind: 'integer', text: '0' });
    expect(result.writeOutcome).toBe('committed');
    expect(steps.at(-1)).toBe('settle committed HSET');
  });
});

describe('an error reply and a block', () => {
  it('an error reply changed nothing: rolled back, with the prefix, and no outcome', async () => {
    const result = await write('LPUSH k x');
    expect(result).toMatchObject({ status: 'error', error: { prefix: 'WRONGTYPE' } });
    expect(result.writeOutcome).toBeUndefined();
    expect(steps.at(-1)).toBe('settle rolled-back LPUSH');
  });

  it('a block with a failed command shows each reply and the notice, and is committed', async () => {
    const result = await write('MULTI\nSET a 1\nINCR s\nSET b 2\nEXEC', ctxOf(), deps(), 'MULTI');
    expect(result.status).toBe('success');
    expect(result.writeOutcome).toBe('committed');
    expect(result.reply).toMatchObject({
      kind: 'array',
      items: [{ kind: 'simple' }, { kind: 'error' }, { kind: 'simple' }]
    });
    expect(result.notices).toContainEqual({ code: 'block-failed', text: BLOCK_FAILED_TEXT });
    // The block is one socket write: MULTI, the commands and EXEC.
    expect(steps.filter((step) => step.startsWith('sent'))).toEqual([
      'sent MULTI',
      'sent SET',
      'sent INCR',
      'sent SET',
      'sent EXEC'
    ]);
    expect(steps.at(-1)).toBe('settle committed MULTI');
    expect(valid(result)).toEqual([]);
  });

  it('a block whose EXEC reply was cut says a failed command after the cut does not show', async () => {
    // More replies than the console keeps: the array is cut, and every reply before it is +OK.
    const many = RD_CONSOLE_REPLY.items + 5;
    execReply = `*${many}\r\n${'+OK\r\n'.repeat(many)}`;
    const result = await write('MULTI\nSET a 1\nINCR s\nEXEC', ctxOf(), deps(), 'MULTI');
    expect(result.writeOutcome).toBe('committed');
    expect(result.notices).toContainEqual({ code: 'block-reply-cut', text: BLOCK_REPLY_CUT_TEXT });
    expect(result.notices?.some((notice) => notice.code === 'block-failed') ?? false).toBe(false);
    expect(valid(result)).toEqual([]);
  });

  it('a block whose EXEC reply keeps every reply and cuts one value has no cut notice', async () => {
    // The second reply is longer than a cell: the value is cut, and no reply is lost.
    const big = 'x'.repeat(RD_CONSOLE_REPLY.cellBytes + 10);
    execReply = `*2\r\n+OK\r\n$${big.length}\r\n${big}\r\n`;
    const result = await write('MULTI\nSET a 1\nGET big\nEXEC', ctxOf(), deps(), 'MULTI');
    expect(result.writeOutcome).toBe('committed');
    expect(result.completeness).toMatchObject({ complete: false, reason: 'value-limit' });
    expect(result.notices?.some((notice) => notice.code === 'block-reply-cut') ?? false).toBe(
      false
    );
    expect(valid(result)).toEqual([]);
  });

  it("a write whose reply passes the reader's bounds is unknown with its own words", async () => {
    // A line longer than keep mode's line bound (the 8 MiB payload bound): the reader fails with
    // `limit`, so the reply's end cannot be read, and the write may have run.
    execReply = `+${'x'.repeat(RD_CONSOLE_REPLY.payloadBytes + 16)}\r\n`;
    const result = await write('MULTI\nSET a 1\nINCR s\nEXEC', ctxOf(), deps(), 'MULTI');
    expect(result.writeOutcome).toBe('unknown');
    expect(result.error?.message).toBe(REDIS_UNKNOWN_LIMIT_TEXT);
  });

  it('a block with no failed command has no notice', async () => {
    execReply = '*2\r\n+OK\r\n:3\r\n';
    const result = await write('MULTI\nSET a 1\nINCR s\nEXEC', ctxOf(), deps(), 'MULTI');
    expect(result.notices?.some((notice) => notice.code === 'block-failed') ?? false).toBe(false);
  });
});

describe('an end after the send is unknown, and nothing is sent again', () => {
  it('a lost connection', async () => {
    const d = deps();
    const input = inputOf('DEL hold');
    const result = runRedisWrite(input, ctxOf(), 'd', d, REGISTRATION, notSent);
    await until(() => steps.includes('sent DEL'));
    await d.pool.close(input.profile.id);
    expect(await result).toMatchObject({
      status: 'unknown',
      writeOutcome: 'unknown',
      error: { code: 'WRITE_OUTCOME_UNKNOWN', message: REDIS_UNKNOWN_TEXT, retryable: false }
    });
    expect(steps.at(-1)).toBe('settle unknown DEL');
    expect(sentOf('DEL')).toBe(1);
  });

  it('a socket the server closed after it read the write', async () => {
    const result = await write('DEL drop');
    expect(result).toMatchObject({
      status: 'unknown',
      writeOutcome: 'unknown',
      error: { code: 'WRITE_OUTCOME_UNKNOWN', message: REDIS_UNKNOWN_TEXT, retryable: false }
    });
    expect(steps.at(-1)).toBe('settle unknown DEL');
    expect(sentOf('DEL')).toBe(1);
  });

  it('the deadline', async () => {
    const ctx = ctxOf();
    const result = write('DEL hold', ctx);
    await until(() => steps.includes('sent DEL'));
    ctx.stop.abort(new QueryTimeoutError(1000));
    expect(await result).toMatchObject({
      status: 'unknown',
      error: { message: REDIS_UNKNOWN_TIME_TEXT }
    });
    expect(steps.at(-1)).toBe('settle unknown DEL');
    expect(sentOf('DEL')).toBe(1);
  });

  it('a Stop', async () => {
    const ctx = ctxOf();
    const result = write('DEL hold', ctx);
    await until(() => steps.includes('sent DEL'));
    ctx.stop.abort(new QueryCancelledError('user'));
    const stopped = await result;
    expect(stopped).toMatchObject({
      status: 'unknown',
      error: { message: REDIS_UNKNOWN_STOP_TEXT }
    });
    expect(valid(stopped)).toEqual([]);
    expect(sentOf('DEL')).toBe(1);
  });

  it('a Stop of a waiting pop the server unblocked: it never ran, so it is rolled back', async () => {
    const ctx = ctxOf();
    const result = write('BLPOP q 0', ctx);
    await until(() => steps.includes('sent BLPOP'));
    ctx.stop.abort(new QueryCancelledError('user'));
    expect(await result).toMatchObject({
      status: 'cancelled',
      cancellation: { reason: 'user', confirmation: 'server-confirmed' }
    });
    expect(steps.at(-1)).toBe('settle rolled-back BLPOP');
  });
});

describe('an end before the send is not sent', () => {
  it('a Stop before the send: no executing step, and nothing reaches the server', async () => {
    const ctx = ctxOf();
    ctx.stop.abort(new QueryCancelledError('user'));
    const result = await write('SET k v', ctx);
    expect(result).toMatchObject({
      status: 'cancelled',
      writeOutcome: 'not-dispatched',
      cancellation: { confirmation: 'not-dispatched' }
    });
    expect(steps).toEqual(['register', 'settle not-dispatched SET']);
  });

  it('a receipt that cannot register sends nothing and opens no connection', async () => {
    const throwing = receiptsOf({
      register: () => {
        throw new Error('disk full');
      }
    });
    const result = await write('SET k v', ctxOf(), deps(throwing));
    expect(result.error?.code).toBe('WRITE_NOT_RECORDED');
    expect(runs()).toEqual([]);
    const taken = receiptsOf({
      register: (r: ReceiptRegistration) => ({ registered: false, receipt: r })
    });
    expect((await write('SET k v', ctxOf(), deps(taken))).error?.code).toBe('REQUEST_CONFLICT');
    expect(runs()).toEqual([]);
  });

  it('an executing step that fails or throws sends nothing', async () => {
    for (const markExecuting of [
      () => false,
      () => {
        throw new Error('disk full');
      }
    ]) {
      steps = [];
      const result = await write('SET k v', ctxOf(), deps(receiptsOf({ markExecuting })));
      expect(result).toMatchObject({
        status: 'error',
        writeOutcome: 'not-dispatched',
        error: { code: 'WRITE_NOT_RECORDED' }
      });
      expect(steps).toEqual(['register', 'settle not-dispatched SET']);
    }
  });

  it('a profile changed or deleted before the send sends nothing, and says so', async () => {
    const result = await write(
      'SET k v',
      ctxOf(),
      deps(receiptsOf(), () => 2)
    );
    expect(result).toMatchObject({
      writeOutcome: 'not-dispatched',
      error: { code: 'WRITE_NOT_COMMITTED', message: REDIS_PROFILE_CHANGED_TEXT }
    });
    expect(steps).toEqual(['register', 'settle not-dispatched SET']);
    const gone = await write(
      'SET k v',
      ctxOf(),
      deps(receiptsOf(), () => null)
    );
    expect(gone.error?.message).toBe(REDIS_PROFILE_DELETED_TEXT);
  });

  it('a Stop that lands during the lease ends before the executing step', async () => {
    const stop = new AbortController();
    const ctx = ctxOf(stop);
    const d = deps();
    const lease = d.pool.lease.bind(d.pool);
    // The lease answers, then the Stop comes before the step runs.
    d.connections = {
      lease: async (...args: Parameters<typeof lease>) => {
        const held = await lease(...args);
        stop.abort(new QueryCancelledError('user'));
        return held;
      }
    } as never;
    const result = await write('SET k v', ctx, d);
    expect(result).toMatchObject({ status: 'cancelled', writeOutcome: 'not-dispatched' });
    expect(steps).toEqual(['register', 'settle not-dispatched SET']);
  });

  it('a receipt that cannot settle keeps the reply', async () => {
    const result = await write(
      'SET k v',
      ctxOf(),
      deps(
        receiptsOf({
          settle: () => {
            throw new Error('disk full');
          }
        })
      )
    );
    expect(result).toMatchObject({ status: 'success', writeOutcome: 'committed' });
  });
});

describe("an inspector plan's check", () => {
  const plan = (text: string, check: () => Promise<RedisPlanCheck>) =>
    runRedisWrite(inputOf(text, 'MULTI'), ctxOf(), 'd', deps(), REGISTRATION, notSent, async () => {
      steps.push('check');
      return check();
    });

  it('a check that stops the write sends no block and settles not-dispatched', async () => {
    const result = await plan('MULTI\nSET a 1\nEXEC', async () => ({
      code: 'WRITE_CONFLICT',
      message: 'Another client changed the value you edited. Nothing was written.'
    }));
    expect(result).toMatchObject({
      status: 'error',
      writeOutcome: 'not-dispatched',
      error: { code: 'WRITE_CONFLICT' }
    });
    expect(steps).toEqual(['register', 'check', 'settle not-dispatched MULTI']);
  });

  it('an EXEC that answers null after the check is a conflict, rolled back (the late conflict)', async () => {
    execReply = '_\r\n';
    const result = await plan('MULTI\nSET a 1\nEXEC', async () => null);
    expect(result).toMatchObject({
      status: 'error',
      writeOutcome: 'conflict',
      error: { code: 'WRITE_CONFLICT', message: LATE_CONFLICT_TEXT }
    });
    expect(steps).toEqual([
      'register',
      'check',
      'executing',
      'ctx.sent',
      'sent MULTI',
      'sent SET',
      'sent EXEC',
      'settle rolled-back MULTI'
    ]);
    expect(valid(result)).toEqual([]);
  });

  it("the check's own commands go into the block before EXEC", async () => {
    const result = await plan('MULTI\nHSET h a 2\nEXEC', async () => ({
      more: [['HPEXPIREAT', 'h', '1700000000000', 'FIELDS', '1', 'a']]
    }));
    expect(result.writeOutcome).toBe('committed');
    expect(steps.filter((step) => step.startsWith('sent '))).toEqual([
      'sent MULTI',
      'sent HSET',
      'sent HPEXPIREAT',
      'sent EXEC'
    ]);
  });

  it('a console block whose EXEC answers null is no conflict: it has no check', async () => {
    execReply = '_\r\n';
    const result = await write('MULTI\nSET a 1\nEXEC', ctxOf(), deps(), 'MULTI');
    expect(result.writeOutcome).toBe('committed');
  });
});

describe('the phase of a result, and a repeated operation ID', () => {
  it('maps each result to the phase its receipt keeps', () => {
    const of = (fields: Partial<RedisResult>) => fields as RedisResult;
    expect(redisWritePhase(of({ status: 'success', writeOutcome: 'committed' }), true)).toBe(
      'committed'
    );
    expect(redisWritePhase(of({ status: 'unknown' }), true)).toBe('unknown');
    expect(redisWritePhase(of({ status: 'error' }), true)).toBe('rolled-back');
    expect(redisWritePhase(of({ status: 'cancelled' }), true)).toBe('rolled-back');
    expect(redisWritePhase(of({ status: 'error' }), false)).toBe('not-dispatched');
    expect(redisWritePhase(of({ status: 'cancelled' }), false)).toBe('not-dispatched');
  });

  it('the same request answers its receipt; another request, requester or target is a conflict', () => {
    const receipt = {
      operationId: 'op-1',
      requestDigest: 'd',
      submittedDigest: 'd',
      requesterId: 'user',
      targetConnectionId: 'c1',
      targetDatabase: '13',
      phase: 'committed',
      command: 'SET',
      createdAt: 0
    } as WriteReceipt;
    const same = { digest: 'd', requesterId: 'user', connectionId: 'c1', database: '13' };
    expect(recordedRedisResult(null, same, 3)).toBeUndefined();
    expect(recordedRedisResult(receipt, same, 3)).toMatchObject({
      writeOutcome: 'committed',
      requestRevision: 3,
      command: 'SET'
    });
    for (const other of [
      { ...same, digest: 'e' },
      { ...same, requesterId: 'mcp' },
      { ...same, connectionId: 'c2' },
      { ...same, database: '12' }
    ]) {
      expect(recordedRedisResult(receipt, other, 3)).toBe('conflict');
    }
  });
});
