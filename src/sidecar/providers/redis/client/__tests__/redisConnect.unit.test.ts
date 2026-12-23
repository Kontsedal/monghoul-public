import { describe, expect, it } from 'bun:test';
import {
  createRedisConnect,
  isRedisAuthenticationFailure
} from '@sidecar/providers/redis/client/redisConnect';
import type { RedisTarget } from '@sidecar/providers/redis/client/redisEndpoint';
import {
  RedisConnectionError,
  RedisServerError
} from '@sidecar/providers/redis/client/redisErrors';
import { rejection } from '@tests/helpers/rejection';

/**
 * Connect for a Redis root: a PING on the browse connection, on the profile's own database, with
 * the request's signal; WRONGPASS and NOAUTH are login refusals, another error is not.
 */

const target = {
  connectionId: 'rd-1',
  revision: 1,
  config: { host: 'cache.internal', port: 6380, database: 7 },
  password: 'typed-secret'
} as RedisTarget;

describe('createRedisConnect', () => {
  it('reads the target and sends PING on its own database with the signal', async () => {
    const reads: unknown[] = [];
    const signal = new AbortController().signal;
    const connect = createRedisConnect({
      profileService: { redisTarget: async () => target },
      redisConnections: {
        read: async (at, request, seen) => {
          reads.push([at, request, seen]);
          return [];
        }
      }
    });
    await connect('rd-1', signal);
    expect(reads).toEqual([[target, { database: 7, commands: [['PING']] }, signal]]);
  });

  it("throws the target's refusal, such as PASSWORD_REQUIRED, before any read", async () => {
    let reads = 0;
    const connect = createRedisConnect({
      profileService: {
        redisTarget: async () => {
          throw new Error('PASSWORD_REQUIRED');
        }
      },
      redisConnections: {
        read: async () => {
          reads++;
          return [];
        }
      }
    });
    expect((await rejection(connect('rd-1', new AbortController().signal))).message).toBe(
      'PASSWORD_REQUIRED'
    );
    expect(reads).toBe(0);
  });
});

describe('Connect says what Test Connection says', () => {
  const failing = (error: Error) =>
    createRedisConnect({
      profileService: { redisTarget: async () => target },
      redisConnections: {
        read: async () => {
          throw error;
        }
      }
    });

  it('a refused login reads as a refused login, keeps the server error as its cause, and counts as one', async () => {
    const server = new RedisServerError('WRONGPASS', 'WRONGPASS invalid username-password pair');
    const error = await rejection(failing(server)('rd-1', new AbortController().signal));
    expect(error.message).toContain('refused the user name or the password');
    expect(error.message).not.toContain('typed-secret');
    expect(error.cause).toBe(server);
    expect(isRedisAuthenticationFailure(error)).toBe(true);
  });

  it('another refusal keeps the server words, as Test Connection does; a cancel throws as it came', async () => {
    const refused = new RedisServerError('ERR', 'ERR DB index is out of range');
    const error = await rejection(failing(refused)('rd-1', new AbortController().signal));
    expect(error.message).toBe('ERR DB index is out of range');
    expect(isRedisAuthenticationFailure(error)).toBe(false);
    const stop = new AbortController();
    stop.abort(new Error('stopped'));
    const cancel = new Error('stopped');
    const thrown: unknown = await rejection(failing(cancel)('rd-1', stop.signal));
    expect(thrown === cancel).toBe(true);
  });
});

describe('isRedisAuthenticationFailure', () => {
  it('is true for WRONGPASS and NOAUTH only', () => {
    expect(
      isRedisAuthenticationFailure(new RedisServerError('WRONGPASS', 'WRONGPASS invalid pair'))
    ).toBe(true);
    expect(isRedisAuthenticationFailure(new RedisServerError('NOAUTH', 'NOAUTH required'))).toBe(
      true
    );
    expect(isRedisAuthenticationFailure(new RedisServerError('NOPERM', 'NOPERM ping'))).toBe(false);
    expect(isRedisAuthenticationFailure(new RedisConnectionError('connect', 'refused'))).toBe(
      false
    );
    expect(isRedisAuthenticationFailure(new Error('WRONGPASS'))).toBe(false);
  });
});
