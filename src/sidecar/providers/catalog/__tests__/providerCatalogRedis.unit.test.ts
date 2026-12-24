import { describe, expect, it } from 'bun:test';
import type { RedisKeyFact } from '@shared/providers/redis/redisCatalog';
import { subscribe } from '@sidecar/platform/eventBus';
import {
  redisCatalogProcedures,
  redisRouteError
} from '@sidecar/providers/catalog/providerCatalogRedis';
import { StaleProfileRevisionError } from '@sidecar/providers/providerUnavailable';
import {
  RedisConnectionError,
  RedisServerError
} from '@sidecar/providers/redis/client/redisErrors';
import { QueryTimeoutError } from '@sidecar/providers/run/abortReasons';
import { createCallerFactory, router } from '@sidecar/trpc';
import type { TRPCError } from '@trpc/server';

/**
 * The Redis catalog routes' errors: a server's refusal and a lost connection keep their words as
 * BAD_REQUEST, a browse read's deadline is TIMEOUT, and a stale revision is CONFLICT, as every
 * catalog's.
 */

/** What `redisRouteError` throws for `error`; it always throws. */
const codeOf = (error: unknown): { code: string; message: string } => {
  let thrown: unknown;
  try {
    redisRouteError(error);
  } catch (caught) {
    thrown = caught;
  }
  return thrown as TRPCError;
};

describe('redisRouteError', () => {
  it('maps each Redis failure to its route code, with its message', () => {
    expect(codeOf(new RedisServerError('NOPERM', 'NOPERM no INFO'))).toMatchObject({
      code: 'BAD_REQUEST',
      message: 'NOPERM no INFO'
    });
    expect(codeOf(new RedisConnectionError('closed', 'The Redis connection closed.')).code).toBe(
      'BAD_REQUEST'
    );
    expect(codeOf(new QueryTimeoutError(15_000)).code).toBe('TIMEOUT');
    expect(codeOf(new StaleProfileRevisionError('rd-1')).code).toBe('CONFLICT');
  });

  it('throws another error as it is', () => {
    const other = new Error('something else');
    expect(codeOf(other)).toBe(other as never);
  });
});

describe('redisKeyFacts marks a pin', () => {
  const B64 = Buffer.from('user:1').toString('base64');
  function caller(fact: RedisKeyFact, changed = true) {
    const marks: unknown[] = [];
    const procedures = redisCatalogProcedures(
      {
        redisCatalog: { keyFacts: async () => [fact] } as never,
        pinsModel: {
          pinRedis: () => ({ pinId: 'pp:x', created: true }),
          markRedisKey: (...args: unknown[]) => {
            marks.push(args);
            return changed;
          }
        }
      },
      async () => 'redis'
    );
    const call = createCallerFactory(router(procedures))({}) as unknown as {
      redisKeyFacts: (input: unknown) => Promise<unknown>;
    };
    return { call, marks };
  }
  const read = (sizes: boolean) => ({ connectionId: 'rd1', database: 2, keys: [B64], sizes });

  it('a sized read of a gone key marks its pin unavailable and broadcasts once; ok marks available', async () => {
    const events: unknown[] = [];
    const stop = subscribe((event) => events.push(event));
    try {
      const gone = caller({ key: B64, state: 'gone' });
      await gone.call.redisKeyFacts(read(true));
      expect(gone.marks).toEqual([
        [
          'rd1',
          { version: 1, providerId: 'redis', kind: 'key', database: 2, key: { base64: B64 } },
          'unavailable'
        ]
      ]);
      expect(events).toEqual([{ type: 'providerPins:changed', payload: { connectionId: 'rd1' } }]);
      const found = caller({ key: B64, state: 'ok', type: 'hash' }, false);
      await found.call.redisKeyFacts(read(true));
      expect((found.marks[0] as unknown[])[2]).toBe('available');
      // No change, no broadcast.
      expect(events.length).toBe(1);
    } finally {
      stop();
    }
  });

  it('a refused key, and a read with no sizes, mark nothing', async () => {
    const denied = caller({ key: B64, state: 'denied' });
    await denied.call.redisKeyFacts(read(true));
    expect(denied.marks).toEqual([]);
    const rows = caller({ key: B64, state: 'gone' });
    await rows.call.redisKeyFacts(read(false));
    expect(rows.marks).toEqual([]);
  });
});
