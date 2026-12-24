import { describe, expect, it } from 'bun:test';
import type { RedisKeyPlan } from '@shared/providers/redis/redisKeyPlans';
import type { RedisConnection } from '@sidecar/providers/redis/client/redisConnection';
import { RedisServerError } from '@sidecar/providers/redis/client/redisErrors';
import type { RedisArgument, RedisReply } from '@sidecar/providers/redis/client/redisReplies';
import { KEY_CHANGED, KEY_GONE } from '@sidecar/providers/redis/inspector/redisApplyCheck';
import {
  checkRedisKeyPlan,
  KEY_EXISTS,
  TARGET_EXISTS
} from '@sidecar/providers/redis/inspector/redisKeyCheck';
import { rejection } from '@tests/helpers/rejection';

/**
 * The check of a key plan on a fake connection: the TYPE reads, WATCH only for New key, and each
 * stop.
 */

const b64 = (value: string) => Buffer.from(value).toString('base64');
const simple = (text: string): RedisReply => ({
  kind: 'simple',
  bytes: new TextEncoder().encode(text)
});
const text = (arg: RedisArgument) =>
  typeof arg === 'string' ? arg : new TextDecoder().decode(arg);

/** A connection whose TYPE reads answer `types` by key name, and which records each command. */
function fake(types: Record<string, string | RedisReply>) {
  const sent: string[][] = [];
  const answer = (args: readonly RedisArgument[]): RedisReply => {
    const words = args.map(text);
    sent.push(words);
    if (words[0] !== 'TYPE') return simple('OK');
    const type = types[words[1] ?? ''] ?? 'none';
    return typeof type === 'string' ? simple(type) : type;
  };
  const connection = {
    send: async (args: readonly RedisArgument[]) => answer(args),
    pipeline: async (commands: readonly (readonly RedisArgument[])[]) => commands.map(answer),
    serverError: (reply: RedisReply) =>
      new RedisServerError(
        'NOPERM',
        reply.kind === 'error' ? new TextDecoder().decode(reply.bytes) : ''
      )
  } as unknown as RedisConnection;
  return { connection, sent };
}

const KEY = { key: b64('k'), expect: 'hash' };

describe('a key action reads TYPE and needs no WATCH', () => {
  it('expire, persist and delete: gone, changed, or go on', async () => {
    for (const plan of [
      { ...KEY, type: 'expire', seconds: '60' },
      { ...KEY, type: 'persist' },
      { ...KEY, type: 'delete' }
    ] as RedisKeyPlan[]) {
      const ok = fake({ k: 'hash' });
      expect(await checkRedisKeyPlan(ok.connection, plan)).toBeNull();
      expect(ok.sent).toEqual([['TYPE', 'k']]);
      expect((await checkRedisKeyPlan(fake({}).connection, plan))?.valueOf()).toMatchObject({
        code: KEY_GONE
      });
      expect(await checkRedisKeyPlan(fake({ k: 'string' }).connection, plan)).toEqual({
        code: KEY_CHANGED,
        message: 'This key is now of type string. Nothing was written.'
      });
    }
  });

  it('rename reads the new name too: RENAMENX stops on a name that exists, RENAME goes on', async () => {
    const nx = { ...KEY, type: 'rename', to: b64('n'), replace: false } as RedisKeyPlan;
    const free = fake({ k: 'hash' });
    expect(await checkRedisKeyPlan(free.connection, nx)).toBeNull();
    expect(free.sent).toEqual([
      ['TYPE', 'k'],
      ['TYPE', 'n']
    ]);
    expect(await checkRedisKeyPlan(fake({ k: 'hash', n: 'list' }).connection, nx)).toMatchObject({
      code: TARGET_EXISTS
    });
    const replace = { ...nx, replace: true } as RedisKeyPlan;
    expect(await checkRedisKeyPlan(fake({ k: 'hash', n: 'list' }).connection, replace)).toBeNull();
  });

  it('a TYPE read the server refused is its error, never a stop', async () => {
    const refused: RedisReply = { kind: 'error', bytes: new TextEncoder().encode('NOPERM no') };
    expect(
      await rejection(
        checkRedisKeyPlan(fake({ k: refused }).connection, { ...KEY, type: 'delete' })
      )
    ).toBeInstanceOf(RedisServerError);
  });
});

describe('New key watches the name, then needs no key there', () => {
  const create = {
    key: b64('k'),
    expect: 'hash',
    type: 'create',
    content: { kind: 'hash', field: b64('f'), value: b64('v') }
  } as RedisKeyPlan;

  it('WATCH first, then TYPE: none goes on, any type stops with KEY_EXISTS', async () => {
    const free = fake({});
    expect(await checkRedisKeyPlan(free.connection, create)).toBeNull();
    expect(free.sent).toEqual([
      ['WATCH', 'k'],
      ['TYPE', 'k']
    ]);
    expect(await checkRedisKeyPlan(fake({ k: 'string' }).connection, create)).toEqual({
      code: KEY_EXISTS,
      message: 'A key with this name exists. Nothing was written.'
    });
  });
});
