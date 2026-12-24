import { describe, expect, it } from 'bun:test';
import type { RedisInspectorRequest } from '@shared/providers/redis/redisInspector';
import { readRedisKeyFacts } from '@sidecar/providers/redis/catalog/redisKeyFacts';
import { RedisConnectionError } from '@sidecar/providers/redis/client/redisErrors';
import {
  PAGE_NO_LONGER_FITS,
  readRedisKey
} from '@sidecar/providers/redis/inspector/redisInspectorReads';
import { rejection } from '@tests/helpers/rejection';
import {
  b64,
  bulk,
  err,
  inspectorServer,
  keysOf,
  NOPERM,
  NULL,
  simple,
  WRONGTYPE
} from '@tests/helpers/servers/inspectorServer';

/**
 * The key inspector's read frame: round 1 alone decides gone and denied, round 2 ends with a
 * closing `TYPE`, and the first value command's error reply decides the state. A fake server
 * answers from a table of keys.
 */

const enc = new TextEncoder();
const SEED = () =>
  keysOf({
    'str:plain': { type: 'string', encoding: 'embstr', value: enc.encode('hello'), memory: 56 },
    'hash:user': { type: 'hash', encoding: 'listpack', size: 3, memory: 104 },
    'ttl:gone': { type: 'string', pttl: -2 }
  });
const ask = (key: string, more: Partial<RedisInspectorRequest> = {}): RedisInspectorRequest => ({
  connectionId: 'rd1',
  database: 0,
  key: b64(key),
  cursor: '0',
  ...more
});
const now = () => 1_700_000_000_000;

describe('readRedisKey: the order of the reads', () => {
  it('sends TYPE, PTTL and OBJECT first, then the size, MEMORY, the value and a closing TYPE', async () => {
    const server = inspectorServer(SEED());
    const answer = await readRedisKey(server.read, ask('str:plain'), now);
    expect(server.names()).toEqual([
      ['TYPE', 'PTTL', 'OBJECT'],
      ['STRLEN', 'MEMORY', 'GETRANGE', 'TYPE']
    ]);
    expect(answer).toMatchObject({
      state: 'ok',
      fact: {
        key: b64('str:plain'),
        state: 'ok',
        type: 'string',
        pttl: '-1',
        encoding: 'embstr',
        size: { command: 'STRLEN', count: '5' },
        memory: '56'
      },
      observedAt: now()
    });
  });

  it('a gone key and a -2 TTL answer gone after round 1, with no value command', async () => {
    for (const key of ['nokey:none', 'ttl:gone']) {
      const server = inspectorServer(SEED());
      expect(await readRedisKey(server.read, ask(key), now)).toEqual({
        state: 'gone',
        fact: { key: b64(key), state: 'gone' },
        observedAt: now()
      });
      expect(server.names()).toEqual([['TYPE', 'PTTL', 'OBJECT']]);
    }
  });

  it('a refused TYPE answers denied with no value command', async () => {
    const server = inspectorServer(SEED(), ([name]) => (name === 'TYPE' ? NOPERM : undefined));
    expect(await readRedisKey(server.read, ask('str:plain'), now)).toMatchObject({
      state: 'denied',
      fact: { state: 'denied' }
    });
    expect(server.names()).toEqual([['TYPE', 'PTTL', 'OBJECT']]);
  });

  it('a refused round 1 of another kind answers error with the server words', async () => {
    const server = inspectorServer(SEED(), ([name]) =>
      name === 'PTTL' ? err('ERR something failed') : undefined
    );
    expect(await readRedisKey(server.read, ask('str:plain'), now)).toMatchObject({
      state: 'error',
      error: 'ERR something failed'
    });
  });

  it('the sized fact equals what the key facts read gives', async () => {
    const server = inspectorServer(SEED());
    const answer = await readRedisKey(server.read, ask('str:plain'), now);
    const [fact] = await readRedisKeyFacts(server.read, 0, [b64('str:plain')], true);
    expect(answer.fact).toEqual(fact as never);
  });
});

describe('readRedisKey: the value command decides the state', () => {
  it('a refused value command answers denied, with the sized fact and the server words', async () => {
    const server = inspectorServer(SEED(), ([name]) => (name === 'GETRANGE' ? NOPERM : undefined));
    expect(await readRedisKey(server.read, ask('str:plain'), now)).toEqual({
      state: 'denied',
      fact: expect.objectContaining({ state: 'ok', size: { command: 'STRLEN', count: '5' } }),
      error: 'NOPERM No permissions to access a key',
      observedAt: now()
    });
  });

  it('another error reply answers error with its words', async () => {
    const server = inspectorServer(SEED(), ([name]) =>
      name === 'GETRANGE' ? err('ERR value is out of range') : undefined
    );
    expect(await readRedisKey(server.read, ask('str:plain'), now)).toMatchObject({
      state: 'error',
      fact: { state: 'ok', type: 'string' },
      error: 'ERR value is out of range'
    });
  });

  it('a cursor that does not fit the type answers error and sends no value command', async () => {
    const server = inspectorServer(SEED());
    const answer = await readRedisKey(
      server.read,
      ask('str:plain', { cursor: '1-2', expect: 'string' }),
      now
    );
    expect(answer).toMatchObject({
      state: 'error',
      error: PAGE_NO_LONGER_FITS
    });
    expect(server.names()).toEqual([['TYPE', 'PTTL', 'OBJECT']]);
  });
});

describe('readRedisKey: a path on a key that is not JSON and a type that changes again', () => {
  it('a path on a key that is not JSON is refused before a value read', async () => {
    const server = inspectorServer(SEED());
    expect(await readRedisKey(server.read, ask('str:plain', { path: '$.a' }), now)).toMatchObject({
      state: 'error',
      error: 'A path reads a JSON key only.'
    });
    expect(server.names()).toEqual([['TYPE', 'PTTL', 'OBJECT']]);
  });

  it('a type that changes again during the facts read is read once more', async () => {
    const keys = SEED();
    let sizes = 0;
    const server = inspectorServer(keys, ([name]) => {
      // The first size command of the facts read meets a third type.
      if (name !== 'HLEN') return undefined;
      sizes++;
      if (sizes > 1) return undefined;
      keys.set(b64('hash:user'), { type: 'list', size: 4 });
      return WRONGTYPE;
    });
    expect(
      await readRedisKey(server.read, ask('hash:user', { cursor: '5', expect: 'string' }), now)
    ).toMatchObject({ state: 'changed', was: 'string', fact: { type: 'list' } });
  });
});

describe('readRedisKey: a type change', () => {
  it('an expect that differs answers changed with the new type sized, and reads no value', async () => {
    const server = inspectorServer(SEED());
    const answer = await readRedisKey(
      server.read,
      ask('hash:user', { cursor: '5', expect: 'string' }),
      now
    );
    expect(answer).toEqual({
      state: 'changed',
      was: 'string',
      fact: expect.objectContaining({ type: 'hash', size: { command: 'HLEN', count: '3' } }),
      observedAt: now()
    });
    expect(server.names().flat()).not.toContain('GETRANGE');
    expect(server.names().flat()).not.toContain('HSCAN');
  });

  it('a closing TYPE that differs answers changed with the new type', async () => {
    const keys = SEED();
    const server = inspectorServer(keys, ([name]) => {
      // The value is read, then the key becomes a hash before the closing TYPE.
      if (name !== 'GETRANGE') return undefined;
      keys.set(b64('str:plain'), { type: 'hash', size: 2 });
      return bulk('hello');
    });
    expect(await readRedisKey(server.read, ask('str:plain'), now)).toMatchObject({
      state: 'changed',
      was: 'string',
      fact: { state: 'ok', type: 'hash', size: { command: 'HLEN', count: '2' } }
    });
  });

  it('a WRONGTYPE value reply answers changed', async () => {
    const keys = SEED();
    const server = inspectorServer(keys, ([name]) => {
      if (name !== 'GETRANGE') return undefined;
      keys.set(b64('str:plain'), { type: 'list', size: 4 });
      return WRONGTYPE;
    });
    // The closing TYPE here still says string: the error reply alone decides.
    const hook = server.read;
    let reads = 0;
    const read: typeof hook = async (database, commands) => {
      const replies = await hook(database, commands);
      reads++;
      if (reads === 2) replies[replies.length - 1] = simple('string');
      return replies;
    };
    expect(await readRedisKey(read, ask('str:plain'), now)).toMatchObject({
      state: 'changed',
      was: 'string',
      fact: { type: 'list', size: { command: 'LLEN', count: '4' } }
    });
  });

  it('a WRONGTYPE size reply answers changed', async () => {
    const keys = SEED();
    const server = inspectorServer(keys, ([name]) => {
      if (name === 'GETRANGE') return bulk('hello');
      if (name !== 'STRLEN') return undefined;
      keys.set(b64('str:plain'), { type: 'set', size: 1 });
      return WRONGTYPE;
    });
    let reads = 0;
    const read: typeof server.read = async (database, commands) => {
      const replies = await server.read(database, commands);
      reads++;
      if (reads === 2) replies[replies.length - 1] = simple('string');
      return replies;
    };
    expect(await readRedisKey(read, ask('str:plain'), now)).toMatchObject({
      state: 'changed',
      fact: { type: 'set' }
    });
  });

  it('a closing TYPE of none, and a null MEMORY USAGE, answer gone', async () => {
    const keys = SEED();
    const deleted = inspectorServer(keys, ([name]) => {
      if (name === 'GETRANGE') keys.delete(b64('str:plain'));
      return undefined;
    });
    expect(await readRedisKey(deleted.read, ask('str:plain'), now)).toEqual({
      state: 'gone',
      fact: { key: b64('str:plain'), state: 'gone' },
      observedAt: now()
    });
    // The closing TYPE alone says gone: no facts read follows.
    expect(deleted.names().length).toBe(2);
    const expired = inspectorServer(SEED(), ([name]) => (name === 'MEMORY' ? NULL : undefined));
    expect(await readRedisKey(expired.read, ask('str:plain'), now)).toMatchObject({
      state: 'gone',
      fact: { state: 'gone' }
    });
  });

  it('a key gone before the new facts are read answers gone', async () => {
    const keys = SEED();
    const server = inspectorServer(keys, ([name]) => {
      if (name === 'GETRANGE') keys.set(b64('str:plain'), { type: 'hash', size: 2 });
      return undefined;
    });
    let reads = 0;
    const read: typeof server.read = async (database, commands) => {
      reads++;
      if (reads === 3) keys.delete(b64('str:plain'));
      return server.read(database, commands);
    };
    expect(await readRedisKey(read, ask('str:plain'), now)).toMatchObject({ state: 'gone' });
  });
});

describe('readRedisKey: a reply over the bound', () => {
  it('a reply past the reader bound answers too-large with the sized fact', async () => {
    const server = inspectorServer(SEED());
    let reads = 0;
    const read: typeof server.read = async (database, commands) => {
      reads++;
      if (reads === 2) throw new RedisConnectionError('limit', 'The reply passed 64 MiB.');
      return server.read(database, commands);
    };
    expect(await readRedisKey(read, ask('str:plain'), now)).toEqual({
      state: 'too-large',
      fact: expect.objectContaining({ size: { command: 'STRLEN', count: '5' }, memory: '56' }),
      observedAt: now()
    });
  });

  it('another failure of the connection is thrown', async () => {
    const server = inspectorServer(SEED());
    let reads = 0;
    const read: typeof server.read = async (database, commands) => {
      reads++;
      if (reads === 2) throw new RedisConnectionError('closed', 'The Redis connection closed.');
      return server.read(database, commands);
    };
    expect((await rejection(readRedisKey(read, ask('str:plain'), now))).message).toBe(
      'The Redis connection closed.'
    );
  });
});

describe('readRedisKey: the bounds of a read', () => {
  const BOUNDS = { items: 2, payloadBytes: 1024, cellBytes: 3, stringBytes: 4 };
  const items = ['alpha', 'b', 'c'].map((item) => enc.encode(item));
  const keys = () =>
    keysOf({
      'str:plain': { type: 'string', encoding: 'embstr', value: enc.encode('hello'), memory: 56 },
      'list:small': { type: 'list', encoding: 'listpack', items, memory: 80 }
    });

  it('a string page holds stringBytes, and the next page starts after them', async () => {
    const server = inspectorServer(keys());
    const answer = await readRedisKey(server.read, ask('str:plain'), now, BOUNDS);
    expect(answer).toMatchObject({ state: 'ok', page: { next: '4', unit: 'bytes', kept: 4 } });
    const words = server.calls.flat().find((command) => command[0] === 'GETRANGE');
    expect(words?.slice(2)).toEqual(['0', '3']);
  });

  it("a list page holds items rows, each cell cut at cellBytes; a request's pageSize wins", async () => {
    const server = inspectorServer(keys());
    const answer = await readRedisKey(server.read, ask('list:small'), now, BOUNDS);
    expect(answer).toMatchObject({ state: 'ok', page: { next: '2', kept: 2 } });
    const value = answer.state === 'ok' ? answer.value : null;
    const cells = value?.shape === 'table' ? value.table.rows.map((row) => row.at(-1)) : [];
    expect(cells).toEqual([{ kind: 'truncated', prefix: 'alp', originalBytes: 5 }, 'b']);
    const wider = await readRedisKey(server.read, ask('list:small', { pageSize: 10 }), now, BOUNDS);
    expect(wider).toMatchObject({ page: { next: null, kept: 3 } });
  });

  it("a stream's group and consumer names are cut at cellBytes too", async () => {
    const server = inspectorServer(
      keysOf({
        'stream:events': {
          type: 'stream',
          encoding: 'stream',
          entries: [['1-1', [['kind', 'paid']]]],
          groups: [
            {
              name: 'billing',
              pending: 0,
              lastId: '1-1',
              consumers: [{ name: 'worker-1', pending: 0, idle: 5 }]
            }
          ],
          memory: 300
        }
      })
    );
    const answer = await readRedisKey(server.read, ask('stream:events'), now, BOUNDS);
    const extra = answer.state === 'ok' && answer.value.shape === 'table' ? answer.value.extra : {};
    expect(extra?.groups?.rows[0]?.[0]).toEqual({
      kind: 'truncated',
      prefix: 'bil',
      originalBytes: 7
    });
    expect(extra?.consumers?.rows[0]?.[1]).toEqual({
      kind: 'truncated',
      prefix: 'wor',
      originalBytes: 8
    });
  });
});
