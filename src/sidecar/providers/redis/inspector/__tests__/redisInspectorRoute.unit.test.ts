import { describe, expect, it } from 'bun:test';
import type { RedisInspectorRead } from '@shared/providers/redis/redisInspector';
import { subscribe } from '@sidecar/platform/eventBus';
import { createProviderRegistry, MONGODB_PROVIDER } from '@sidecar/providers/providerRegistry';
import { RedisServerError } from '@sidecar/providers/redis/client/redisErrors';
import { createRedisInspectorRouter } from '@sidecar/providers/redis/inspector/redisInspector';
import { createCallerFactory } from '@sidecar/trpc';

/**
 * The key inspector's route: a strict input, a Redis profile in a build with the Redis catalog, and
 * the pin mark of a found or gone key. The catalog is a fake that answers what the test gives it.
 */

const KEY = Buffer.from('user:1').toString('base64');
const at = 1_700_000_000_000;

function callerOf(
  answer: RedisInspectorRead | Error,
  options: {
    providerOf?: (id: string) => Promise<string | undefined>;
    catalog?: boolean;
    registry?: ReturnType<typeof createProviderRegistry>;
    writeOf?: (id: string) => Promise<'allowed' | 'read-only' | 'unknown'>;
  } = {}
) {
  const asked: unknown[] = [];
  const marks: unknown[][] = [];
  const caller = createCallerFactory(
    createRedisInspectorRouter({
      providerOf: options.providerOf ?? (async () => 'redis'),
      pinsModel: {
        markRedisKey: (...args: unknown[]) => {
          marks.push(args);
          return true;
        }
      },
      ...(options.catalog === false
        ? {}
        : {
            redisCatalog: {
              inspect: async (request: unknown) => {
                asked.push(request);
                if (answer instanceof Error) throw answer;
                return answer;
              }
            }
          }),
      ...(options.registry ? { registry: options.registry } : {}),
      ...(options.writeOf ? { writeOf: options.writeOf } : {})
    })
  )({});
  return { caller, asked, marks };
}

const OK: RedisInspectorRead = {
  state: 'ok',
  fact: { key: KEY, state: 'ok', type: 'string', pttl: '-1' },
  value: { shape: 'none', infoCommand: null },
  page: { cursor: '0', next: null, unit: 'items', kept: 0, cut: null },
  observedAt: at
};
const input = (more: Record<string, unknown> = {}) => ({
  connectionId: 'rd1',
  database: 3,
  key: KEY,
  ...more
});
const rejection = (promise: Promise<unknown>) =>
  promise.then(
    () => {
      throw new Error('expected a rejection');
    },
    (error: { code?: string; message: string }) => error
  );

describe('the write field of an ok answer', () => {
  it('says what the profile and the build allow, and only on an ok answer', async () => {
    for (const write of ['allowed', 'read-only', 'unknown'] as const) {
      const { caller } = callerOf(OK, { writeOf: async () => write });
      expect((await caller.read(input())) as unknown).toMatchObject({ write });
    }
    const failing = callerOf(OK, {
      writeOf: async () => {
        throw new Error('no profile');
      }
    });
    expect((await failing.caller.read(input())) as unknown).toMatchObject({
      write: 'unknown'
    });
    const gone = callerOf({ ...OK, state: 'gone' } as never, { writeOf: async () => 'allowed' });
    expect('write' in ((await gone.caller.read(input())) as object)).toBe(false);
  });
});

describe('redisInspector.read input', () => {
  it('sends the catalog cursor 0 and no optional field it was not given', async () => {
    const { caller, asked } = callerOf(OK);
    // With no write facts the inspector stages nothing.
    expect(await caller.read(input())).toEqual({ ...OK, write: 'unknown' });
    expect(asked).toEqual([{ connectionId: 'rd1', database: 3, key: KEY, cursor: '0' }]);
    await caller.read(input({ cursor: '1-2', expect: 'stream', pageSize: 10, path: '$.a' }));
    expect(asked[1]).toEqual({
      connectionId: 'rd1',
      database: 3,
      key: KEY,
      cursor: '1-2',
      expect: 'stream',
      pageSize: 10,
      path: '$.a'
    });
  });

  it('refuses an unknown field, a number cursor, a bad stream ID and a page out of range', async () => {
    const { caller, asked } = callerOf(OK);
    for (const bad of [
      { other: 1 },
      { cursor: 5, expect: 'list' },
      { cursor: '1-a', expect: 'stream' },
      { cursor: '01', expect: 'list' },
      { pageSize: 9 },
      { pageSize: 1001 },
      { key: 'not base64!' },
      { expect: 'two words' }
    ]) {
      expect((await rejection(caller.read(input(bad) as never))).code).toBe('BAD_REQUEST');
    }
    expect(asked).toEqual([]);
  });

  it('refuses a cursor other than 0 with no expect', async () => {
    const { caller } = callerOf(OK);
    expect((await rejection(caller.read(input({ cursor: '5' })))).message).toContain('expect');
  });
});

describe('redisInspector.read profile checks', () => {
  it('refuses a profile of another engine, a missing one, and a build with no Redis catalog', async () => {
    const other = callerOf(OK, { providerOf: async () => 'postgresql' });
    expect((await rejection(other.caller.read(input()))).message).toContain(
      'is not a Redis connection'
    );
    const missing = callerOf(OK, { providerOf: async () => undefined });
    expect((await rejection(missing.caller.read(input()))).code).toBe('NOT_FOUND');
    const noCatalog = callerOf(OK, { catalog: false });
    await rejection(noCatalog.caller.read(input()));
    const mongoOnly = callerOf(OK, { registry: createProviderRegistry([MONGODB_PROVIDER]) });
    await rejection(mongoOnly.caller.read(input()));
    expect(mongoOnly.asked).toEqual([]);
  });

  it('a server refusal keeps its words as BAD_REQUEST', async () => {
    const { caller } = callerOf(new RedisServerError('ERR', 'ERR DB index is out of range'));
    expect(await rejection(caller.read(input()))).toMatchObject({
      code: 'BAD_REQUEST',
      message: 'ERR DB index is out of range'
    });
  });
});

describe('redisInspector.read marks the pin', () => {
  it('a gone key marks its pin unavailable and broadcasts once; ok marks available', async () => {
    const events: unknown[] = [];
    const stop = subscribe((event) => events.push(event));
    try {
      const gone = callerOf({ state: 'gone', fact: { key: KEY, state: 'gone' }, observedAt: at });
      await gone.caller.read(input());
      expect(gone.marks).toEqual([
        [
          'rd1',
          { version: 1, providerId: 'redis', kind: 'key', database: 3, key: { base64: KEY } },
          'unavailable'
        ]
      ]);
      expect(events).toEqual([{ type: 'providerPins:changed', payload: { connectionId: 'rd1' } }]);
      const found = callerOf(OK);
      await found.caller.read(input());
      expect(found.marks[0]?.[2]).toBe('available');
    } finally {
      stop();
    }
  });

  it('denied and error answers leave the pin', async () => {
    const fact = { key: KEY, state: 'ok' as const, type: 'hash' };
    for (const answer of [
      { state: 'denied', fact, error: 'NOPERM', observedAt: at },
      { state: 'error', fact, error: 'ERR', observedAt: at }
    ] as RedisInspectorRead[]) {
      const { caller, marks } = callerOf(answer);
      await caller.read(input());
      expect(marks).toEqual([]);
    }
  });

  it('changed and too-large answers mark the pin available: the key is there', async () => {
    const fact = { key: KEY, state: 'ok' as const, type: 'hash' };
    for (const answer of [
      { state: 'changed', was: 'string', fact, observedAt: at },
      { state: 'too-large', fact, observedAt: at }
    ] as RedisInspectorRead[]) {
      const { caller, marks } = callerOf(answer);
      await caller.read(input());
      expect(marks.map((mark) => mark[2])).toEqual(['available']);
    }
  });
});

describe('redisInspector.write', () => {
  it("answers the profile's write field with no key read; another provider or a failure is unknown", async () => {
    for (const write of ['allowed', 'read-only', 'unknown'] as const) {
      const { caller, asked } = callerOf(OK, { writeOf: async () => write });
      expect(await caller.write({ connectionId: 'c1' })).toBe(write);
      expect(asked).toEqual([]);
    }
    const mongo = callerOf(OK, {
      providerOf: async () => 'mongodb',
      writeOf: async () => 'allowed'
    });
    expect(await mongo.caller.write({ connectionId: 'c1' })).toBe('unknown');
    const failing = callerOf(OK, {
      writeOf: async () => {
        throw new Error('gone');
      }
    });
    expect(await failing.caller.write({ connectionId: 'c1' })).toBe('unknown');
    expect(await callerOf(OK).caller.write({ connectionId: 'c1' })).toBe('unknown');
  });
});

describe('checkParts', () => {
  const plan = {
    type: 'hash',
    key: KEY,
    expect: 'hash',
    fields: [{ field: btoa('f'), before: btoa('v'), after: btoa('w') }]
  } as const;

  it("passes a change plan to the catalog's check, and refuses another provider and a key plan", async () => {
    const asked: unknown[] = [];
    const caller = createCallerFactory(
      createRedisInspectorRouter({
        providerOf: async (id) => (id === 'pg' ? 'postgresql' : 'redis'),
        pinsModel: { markRedisKey: () => true },
        redisCatalog: {
          inspect: async () => OK,
          checkParts: async (request) => {
            asked.push(request);
            return { state: 'same' };
          }
        }
      })
    )({});
    expect(await caller.checkParts({ connectionId: 'r1', database: 2, plan })).toEqual({
      state: 'same'
    });
    expect(asked).toEqual([{ connectionId: 'r1', database: 2, plan }]);
    expect(
      (await rejection(caller.checkParts({ connectionId: 'pg', database: 2, plan }))).message
    ).toContain('is not a Redis connection');
    const keyPlan = { type: 'delete', key: KEY, expect: 'hash' };
    expect(
      await rejection(
        caller.checkParts({ connectionId: 'r1', database: 2, plan: keyPlan as never })
      )
    ).toBeInstanceOf(Error);
    expect(asked).toHaveLength(1);
  });
});
