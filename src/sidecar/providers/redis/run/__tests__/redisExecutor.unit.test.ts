import { describe, expect, it, spyOn } from 'bun:test';
import type { RedisResult } from '@shared/providers/redis/redisResult';
import type { RedisRunInput } from '@sidecar/providers/redis/run/redisConsoleRun';
import {
  createRedisExecutor,
  REDIS_UNREVIEWED_WRITE_TEXT,
  REFUSED_BEFORE_SEND_TEXT,
  type RedisOutcome
} from '@sidecar/providers/redis/run/redisExecutor';
import { redisExecutionDigest } from '@sidecar/providers/run/requestDigest';
import { WRITES_UNAVAILABLE_TEXT } from '@sidecar/providers/sql/writes/sqlWriteRules';
import { getTelemetry } from '@sidecar/telemetry';

/**
 * The Redis console's executor: its digest, its refusal, the log row and telemetry, none of which
 * holds a value or a password.
 */

const executor = createRedisExecutor({
  connections: { lease: async () => Promise.reject(new Error('no lease in this test')) },
  serverCommands: async () => null,
  tabResults: { setExecuting: async () => {}, setResult: async () => true, sweep: async () => 0 }
} as never);

function inputOf(text: string, over: Partial<RedisRunInput['profile']> = {}): RedisRunInput {
  return {
    operationId: 'op-1',
    profile: {
      id: 'c1',
      providerId: 'redis',
      name: 'Cache',
      target: { connectionId: 'c1', revision: 4, config: { accessMode: 'read-write' } },
      writeProtection: false,
      storeResultDocs: 'on',
      ...over
    },
    configRevision: 4,
    request: { version: 1, providerId: 'redis', kind: 'command', database: '0', text },
    origin: 'user',
    owner: { kind: 'user' },
    policy: { commandClass: 'read', command: 'GET', logOrigin: 'user' },
    authorization: { kind: 'user' },
    executionOptions: { resultLimit: 1000, timeoutMs: 30_000 },
    publication: 'query-result'
  } as unknown as RedisRunInput;
}

const result = (patch: Partial<RedisResult>): RedisResult => ({
  version: 1,
  providerId: 'redis',
  operationId: 'op-1',
  requestDigest: 'd',
  status: 'success',
  executedAt: '2026-11-01T12:00:00.000Z',
  executionTimeMs: 1,
  connectionTimeMs: 1,
  database: '0',
  commandClass: 'read',
  completeness: { complete: true, reason: 'complete' },
  ...patch
});

describe('the Redis executor', () => {
  it('the digest follows the text, the revision and the origin, and nothing else', () => {
    const one = executor.digest(inputOf('GET a'));
    expect(executor.digest(inputOf('GET a'))).toBe(one);
    expect(executor.digest(inputOf('GET b'))).not.toBe(one);
    expect(executor.digest({ ...inputOf('GET a'), configRevision: 5 })).not.toBe(one);
    const mcp = inputOf('GET a');
    expect(executor.digest({ ...mcp, policy: { ...mcp.policy, logOrigin: 'mcp' } })).not.toBe(one);
    expect(executor.digest({ ...inputOf('GET a'), operationId: 'op-2', tabId: 't9' })).toBe(one);
    expect(one).toBe(
      redisExecutionDigest({
        connectionId: 'c1',
        configRevision: 4,
        request: inputOf('GET a').request,
        accessMode: 'read-write',
        commandClass: 'read',
        origin: 'user'
      })
    );
    expect(one).toMatch(/^[0-9a-f]{64}$/);
  });

  it("refuses a command the table refuses with the table's words and no argument, and a write with no receipts", () => {
    expect(executor.refuse(inputOf('GET a'))).toBeUndefined();
    const keys = executor.refuse(inputOf('KEYS secret*'));
    expect(keys?.result).toMatchObject({
      status: 'error',
      error: { code: 'STATEMENT_NOT_SUPPORTED', retryable: false }
    });
    expect(keys?.message).not.toContain('secret');
    expect(executor.refuse(inputOf('SET k secret-value'))?.message).toBe(WRITES_UNAVAILABLE_TEXT);
  });

  it("refuses a route's refused policy even for a text its own plan takes", () => {
    const input = inputOf('GET a');
    const refused = executor.refuse({ ...input, policy: { ...input.policy, refused: true } });
    expect(refused?.message).toBe(REFUSED_BEFORE_SEND_TEXT);
    expect(refused?.result).toMatchObject({
      status: 'error',
      error: { code: 'STATEMENT_NOT_SUPPORTED', retryable: false }
    });
  });

  it('with no receipts, a write is refused before any run', () => {
    expect(executor.refuse(inputOf('DEL a b'))).toMatchObject({
      message: WRITES_UNAVAILABLE_TEXT,
      result: { status: 'error', error: { code: 'CAPABILITY_UNAVAILABLE' } }
    });
  });

  it('runs no write, and stores documents as the profile says', () => {
    expect(executor.isWrite?.(inputOf('GET a'))).toBe(false);
    expect(executor.storesDocuments(inputOf('GET a'))).toBe(true);
    expect(executor.storesDocuments(inputOf('GET a', { storeResultDocs: 'off' }))).toBe(false);
  });

  it('logs the saved profile by name and the request as typed, for the service to redact', () => {
    expect(executor.logStart(inputOf('GET a'))).toEqual({
      providerId: 'redis',
      origin: 'user',
      target: { kind: 'saved', version: 1, profileId: 'c1', configRevision: 4, label: 'Cache' },
      request: inputOf('GET a').request
    });
  });

  it('logs the count of a success, the scrubbed message of an error, and the code only when results stay off disk', async () => {
    const meta = { durationMs: 7, superseded: false };
    const success: RedisOutcome = {
      status: 'success',
      result: result({
        reply: { kind: 'array', items: [{ kind: 'null' }], cut: { kept: 1, total: 12 } } as never
      })
    };
    expect(await executor.logFinish(inputOf('GET a'), success, meta)).toEqual({
      state: 'success',
      durationMs: 7,
      // The kept items, not the server's total.
      counts: { returned: '1' },
      responseCapture: 'suppressed'
    });
    const failed: RedisOutcome = {
      status: 'error',
      result: result({
        status: 'error',
        error: { code: 'QUERY_FAILED', message: 'WRONGTYPE value-text', retryable: false }
      }),
      message: 'WRONGTYPE value-text'
    };
    expect(await executor.logFinish(inputOf('GET a'), failed, meta)).toMatchObject({
      state: 'error',
      error: { code: 'QUERY_FAILED', message: 'WRONGTYPE value-text' }
    });
    const off = await executor.logFinish(
      inputOf('GET a', { storeResultDocs: 'off' }),
      failed,
      meta
    );
    expect(off).toMatchObject({
      error: { code: 'QUERY_FAILED', message: 'The query failed (QUERY_FAILED).' }
    });
    const cancelled: RedisOutcome = {
      status: 'cancelled',
      result: result({ status: 'cancelled' }),
      message: 'Operation cancelled'
    };
    expect(
      await executor.logFinish(inputOf('GET a'), cancelled, { durationMs: 1, superseded: true })
    ).toMatchObject({
      state: 'cancelled',
      error: { code: 'QUERY_CANCELLED' },
      reason: 'superseded'
    });
  });

  it('telemetry sends the engine and the code, never the message', () => {
    const sent: [string, Record<string, unknown> | undefined][] = [];
    const spy = spyOn(getTelemetry(), 'track').mockImplementation((event, properties) => {
      sent.push([event, properties]);
    });
    try {
      executor.track(
        inputOf('GET a'),
        {
          status: 'error',
          result: result({
            status: 'error',
            error: { code: 'QUERY_FAILED', message: 'secret-text', retryable: false }
          })
        },
        5
      );
      executor.track(inputOf('GET a'), { status: 'success', result: result({}) }, 5);
    } finally {
      spy.mockRestore();
    }
    expect(sent.map(([event, properties]) => [event, properties?.['provider']])).toEqual([
      ['query:failed', 'redis'],
      ['query:executed', 'redis']
    ]);
    expect(JSON.stringify(sent)).not.toContain('secret-text');
  });
});

describe('a write', () => {
  const receipts: Record<string, unknown> = {};
  const writing = () =>
    createRedisExecutor({
      connections: { lease: async () => Promise.reject(new Error('no lease in this test')) },
      serverCommands: async () => null,
      tabResults: {
        setExecuting: async () => {},
        setResult: async () => true,
        sweep: async () => 0
      },
      writeReceipts: { get: (id: string) => receipts[id] ?? null }
    } as never);
  const writeOf = (
    text: string,
    policy: Record<string, unknown> = {},
    profile: Partial<RedisRunInput['profile']> = {}
  ): RedisRunInput => {
    const input = inputOf(text, profile);
    return {
      ...input,
      policy: { commandClass: 'write', command: 'SET', logOrigin: 'user', ...policy }
    } as RedisRunInput;
  };
  const readOnly = {
    target: { connectionId: 'c1', revision: 4, config: { accessMode: 'read-only' } }
  } as never;

  it('runs a plain write', () => {
    expect(writing().refuse(writeOf('SET k v'))).toBeUndefined();
    expect(writing().isWrite?.(writeOf('SET k v'))).toBe(true);
  });

  it('refuses a read-only profile, and an unreviewed protected or destructive write', () => {
    expect(writing().refuse(writeOf('SET k v', {}, readOnly))?.result?.error).toMatchObject({
      code: 'WRITE_DISABLED',
      message: 'This connection is read-only. Change its access mode to run a write.'
    });
    expect(
      writing().refuse(writeOf('SET k v', {}, { writeProtection: true }))?.result?.error?.message
    ).toBe('This connection is write-protected. Confirm the write first.');
    const destructive = writing().refuse(writeOf('DEL a b', { destructive: true }));
    expect(destructive?.result?.error).toMatchObject({
      code: 'STATEMENT_NOT_SUPPORTED',
      message: 'This command can delete or overwrite data. Confirm it first.'
    });
    // The route consumed the review: the write runs.
    expect(
      writing().refuse(
        writeOf('DEL a b', { destructive: true, reviewed: true }, { writeProtection: true })
      )
    ).toBeUndefined();
    // A read-only profile refuses a reviewed write too.
    expect(writing().refuse(writeOf('DEL a b', { reviewed: true }, readOnly))?.message).toBe(
      'This connection is read-only. Change its access mode to run a write.'
    );
  });

  describe("an assistant's write", () => {
    /** A write an assistant sent: an MCP owner, or the user's approval of its review. */
    const mcpOf = (
      text: string,
      policy: Record<string, unknown> = {},
      profile: Partial<RedisRunInput['profile']> = {},
      approved = false
    ) =>
      ({
        ...writeOf(text, { logOrigin: 'mcp', ...policy }, profile),
        ...(approved ? { authorization: { kind: 'mcp' } } : { owner: { kind: 'mcp' } })
      }) as unknown as RedisRunInput;

    it('plans it with writes and runs a plain one; a reviewed destructive one runs too', () => {
      expect(writing().refuse(mcpOf('SET k v'))).toBeUndefined();
      expect(writing().refuse(mcpOf('SET k v', {}, {}, true))).toBeUndefined();
      expect(
        writing().refuse(mcpOf('DEL a b', { destructive: true, reviewed: true }, {}, true))
      ).toBeUndefined();
    });

    it('refuses an unreviewed destructive or protected one, and one on a read-only profile', () => {
      expect(writing().refuse(mcpOf('DEL a b'))?.result?.error).toMatchObject({
        code: 'STATEMENT_NOT_SUPPORTED',
        message: REDIS_UNREVIEWED_WRITE_TEXT
      });
      expect(
        writing().refuse(mcpOf('SET k v', {}, { writeProtection: true }))?.result?.error?.message
      ).toBe('This connection is write-protected. Confirm the write first.');
      expect(
        writing().refuse(mcpOf('SET k v', { reviewed: true }, readOnly, true))?.result?.error
      ).toMatchObject({ code: 'WRITE_DISABLED' });
    });

    it("registers its receipt with the caller's digest and the edit, and the run's own digest", async () => {
      const registered: Record<string, unknown>[] = [];
      const executor = createRedisExecutor({
        connections: { lease: async () => Promise.reject(new Error('no lease in this test')) },
        serverCommands: async () => null,
        tabResults: {
          setExecuting: async () => {},
          setResult: async () => true,
          sweep: async () => 0
        },
        // A receipt that is not registered sends nothing: the test stops at the registration.
        writeReceipts: {
          get: () => null,
          register: (registration: Record<string, unknown>) => {
            registered.push(registration);
            return { registered: false };
          }
        }
      } as never);
      const input = mcpOf('SET k v', { submittedDigest: 'assistant', modifiedByUser: true });
      const outcome = await executor.execute(input, { operationId: 'op-1' } as never);
      expect(outcome.result).toMatchObject({ writeOutcome: 'not-dispatched' });
      expect(registered).toEqual([
        expect.objectContaining({
          requestDigest: executor.digest(input),
          submittedDigest: 'assistant',
          modifiedByUser: true,
          requesterId: 'mcp',
          origin: 'mcp'
        })
      ]);
      // With neither, the receipt keeps the run's own digest and no edit.
      registered.length = 0;
      const own = mcpOf('SET k v');
      await executor.execute(own, { operationId: 'op-1' } as never);
      expect(registered[0]).toMatchObject({
        submittedDigest: executor.digest(own),
        modifiedByUser: false
      });
    });

    it("answers a repeated ID from the receipt of the caller's digest; another digest conflicts", () => {
      const input = mcpOf('SET k v', { submittedDigest: 'assistant' });
      receipts['op-1'] = {
        operationId: 'op-1',
        requestDigest: writing().digest(input),
        submittedDigest: 'assistant',
        requesterId: 'mcp',
        targetConnectionId: 'c1',
        targetDatabase: '0',
        phase: 'committed',
        command: 'SET',
        createdAt: 0
      };
      try {
        expect(writing().recorded?.(input)).toMatchObject({
          status: 'success',
          result: { writeOutcome: 'committed' }
        });
        expect(writing().recorded?.(mcpOf('SET k v', { submittedDigest: 'other' }))).toBe(
          'conflict'
        );
        // The run's own digest is not the caller's: it conflicts too.
        expect(writing().recorded?.(mcpOf('SET k v'))).toBe('conflict');
        // The user's own write under the ID is never the assistant's.
        expect(writing().recorded?.(writeOf('SET k v', { submittedDigest: 'assistant' }))).toBe(
          'conflict'
        );
      } finally {
        delete receipts['op-1'];
      }
    });
  });

  it('a second write on the tab waits; a repeated operation ID answers its receipt', () => {
    expect(writing().writeBusy?.(writeOf('SET k v'))?.result?.error).toMatchObject({
      code: 'WRITE_IN_PROGRESS'
    });
    expect(writing().recorded?.(writeOf('SET k v'))).toBeUndefined();
    const input = writeOf('SET k v', { requestRevision: 2 });
    receipts['op-1'] = {
      operationId: 'op-1',
      requestDigest: writing().digest(input),
      submittedDigest: writing().digest(input),
      requesterId: 'user',
      targetConnectionId: 'c1',
      targetDatabase: '0',
      phase: 'unknown',
      command: 'SET',
      createdAt: 0
    };
    expect(writing().recorded?.(input)).toMatchObject({
      status: 'unknown',
      result: { writeOutcome: 'unknown', requestRevision: 2 }
    });
    expect(writing().recorded?.(writeOf('SET k other'))).toBe('conflict');
    delete receipts['op-1'];
  });

  it('logs the command of a write, never an argument', () => {
    expect(writing().logStart(writeOf('SET k secret'))).toMatchObject({ command: 'SET' });
    expect('command' in writing().logStart(inputOf('GET a'))).toBe(false);
  });

  it('refuses a write its own plan calls destructive when the policy leaves it out', () => {
    const refused = writing().refuse(writeOf('DEL a b', { command: 'DEL' }));
    expect(refused?.result?.error?.message).toBe(
      'This command can delete or overwrite data. Confirm it first.'
    );
    expect(writing().refuse(writeOf('DEL a', { command: 'DEL' }))).toBeUndefined();
  });

  it("logs no returned count for a write: its reply is the server's count", async () => {
    const finish = await writing().logFinish(
      writeOf('DEL a b', { command: 'DEL', destructive: true, reviewed: true }),
      {
        status: 'success',
        result: result({ commandClass: 'write', reply: { kind: 'integer', text: '0' } })
      },
      { durationMs: 3, superseded: false }
    );
    expect(finish).toEqual({ state: 'success', durationMs: 3, responseCapture: 'suppressed' });
  });
});
