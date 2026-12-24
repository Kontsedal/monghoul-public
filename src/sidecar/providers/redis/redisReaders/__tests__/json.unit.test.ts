import { describe, expect, it } from 'bun:test';
import type { RedisInspectorRead } from '@shared/providers/redis/redisInspector';
import { RedisConnectionError } from '@sidecar/providers/redis/client/redisErrors';
import { readRedisKey } from '@sidecar/providers/redis/inspector/redisInspectorReads';
import { b64, err, inspectorServer, keysOf, NOPERM } from '@tests/helpers/servers/inspectorServer';

/**
 * The JSON reader: a document of 1 MiB or less is its exact text, a larger one its top-level keys,
 * and a path reads one part.
 */

type Ok = Extract<RedisInspectorRead, { state: 'ok' }>;
const DOC = '{"name":"doc","big":12345678901234567890,"tags":["a","b"]}';
const LARGE = JSON.stringify({ a: 1, list: 'z'.repeat(1_100_000), c: true });
const KEYS = () =>
  keysOf({
    'json:doc': { type: 'ReJSON-RL', json: DOC, memory: 300 },
    'json:large': { type: 'ReJSON-RL', json: LARGE, memory: 1_200_000 },
    'json:array': { type: 'ReJSON-RL', json: '[1,2,3]' }
  });
const read = async (
  key: string,
  server = inspectorServer(KEYS()),
  more: { path?: string; cursor?: string } = {}
) =>
  (await readRedisKey(server.read, {
    connectionId: 'rd1',
    database: 0,
    key: b64(key),
    cursor: more.cursor ?? '0',
    ...(more.cursor ? { expect: 'ReJSON-RL' } : {}),
    ...(more.path === undefined ? {} : { path: more.path })
  })) as Ok;
const textOf = (answer: Ok) => {
  if (answer.value.shape !== 'reply' || answer.value.reply.kind !== 'bulk') {
    throw new Error('not a bulk');
  }
  return Buffer.from(answer.value.reply.bytes.base64, 'base64').toString();
};

describe('the JSON reader', () => {
  it('reads a small document as its exact text: a 20-digit number keeps its digits', async () => {
    const server = inspectorServer(KEYS());
    const answer = await read('json:doc', server);
    expect(textOf(answer)).toBe(DOC);
    expect(textOf(answer)).toContain('12345678901234567890');
    expect(answer.value).toMatchObject({ extra: { jsonType: 'object', memory: '58' } });
    expect(answer.page).toEqual({
      cursor: '0',
      next: null,
      unit: 'bytes',
      kept: DOC.length,
      cut: null
    });
    expect(server.names()).toEqual([
      ['TYPE', 'PTTL', 'OBJECT'],
      ['TYPE', 'MEMORY', 'JSON.TYPE', 'JSON.DEBUG', 'TYPE'],
      ['JSON.GET', 'TYPE']
    ]);
  });

  it('a document over 1 MiB is its top-level keys, with no JSON.GET', async () => {
    const server = inspectorServer(KEYS());
    const answer = await read('json:large', server);
    expect(answer.value.shape).toBe('table');
    expect(answer.value.shape === 'table' && answer.value.table.rows).toEqual([
      ['a'],
      ['list'],
      ['c']
    ]);
    expect(answer.page).toMatchObject({ unit: 'items', kept: 3, next: null });
    expect(server.names().flat()).not.toContain('JSON.GET');
    expect(server.calls[2]).toEqual([
      ['JSON.OBJKEYS', 'json:large', '$'],
      ['TYPE', 'json:large']
    ]);
  });

  it('a refused JSON.DEBUG falls back to MEMORY USAGE', async () => {
    const refused = () =>
      inspectorServer(KEYS(), ([name]) => (name === 'JSON.DEBUG' ? NOPERM : undefined));
    const large = await read('json:large', refused());
    expect(large.value).toMatchObject({ shape: 'table', extra: { memory: null } });
    expect(textOf(await read('json:doc', refused()))).toBe(DOC);
  });

  it('a path goes to JSON.GET as one argument, whatever the size', async () => {
    const server = inspectorServer(KEYS(), ([name, , path]) =>
      name === 'JSON.GET' && path === '$.list'
        ? { kind: 'bulk', bytes: new TextEncoder().encode('["zz"]') }
        : undefined
    );
    const answer = await read('json:large', server, { path: '$.list' });
    expect(textOf(answer)).toBe('["zz"]');
    expect(server.calls[2]?.[0]).toEqual(['JSON.GET', 'json:large', '$.list']);
  });

  it('a path the server refuses answers error with its words', async () => {
    const server = inspectorServer(KEYS(), ([name]) =>
      name === 'JSON.GET' ? err('ERR invalid JSON path') : undefined
    );
    expect(await read('json:doc', server, { path: '$[' })).toMatchObject({
      state: 'error',
      error: 'ERR invalid JSON path',
      fact: { type: 'ReJSON-RL' }
    });
  });

  it('a refused JSON.GET or JSON.OBJKEYS answers denied', async () => {
    for (const [key, command] of [
      ['json:doc', 'JSON.GET'],
      ['json:large', 'JSON.OBJKEYS']
    ]) {
      const server = inspectorServer(KEYS(), ([name]) => (name === command ? NOPERM : undefined));
      expect((await read(key as string, server)).state as string).toBe('denied');
    }
  });

  it('a key deleted or retyped before JSON.GET answers gone or changed', async () => {
    const keys = KEYS();
    const deleted = inspectorServer(keys, ([name]) => {
      if (name === 'JSON.GET') keys.delete(b64('json:doc'));
      return undefined;
    });
    expect((await read('json:doc', deleted)).state as string).toBe('gone');
    // The closing TYPE of the third read alone says gone: no facts read follows.
    expect(deleted.names().length).toBe(3);
    const retyped = KEYS();
    const changed = inspectorServer(retyped, ([name]) => {
      if (name !== 'JSON.GET') return undefined;
      retyped.set(b64('json:doc'), { type: 'string', value: new TextEncoder().encode('x') });
      return err('WRONGTYPE Operation against a key holding the wrong kind of value');
    });
    expect(await read('json:doc', changed)).toMatchObject({
      state: 'changed',
      was: 'ReJSON-RL',
      fact: { type: 'string' }
    });
  });

  it('a large root that is not an object is too large, with no OBJKEYS', async () => {
    const keys = KEYS();
    keys.set(b64('json:bigarray'), {
      type: 'ReJSON-RL',
      json: JSON.stringify(Array.from({ length: 200_000 }, (_, i) => i))
    });
    const server = inspectorServer(keys);
    expect(await read('json:bigarray', server)).toMatchObject({
      state: 'too-large',
      fact: { type: 'ReJSON-RL' }
    });
    expect(server.names().flat()).not.toContain('JSON.OBJKEYS');
  });

  it('the keys of a large object are a page at most, with cut items', async () => {
    const keys = KEYS();
    const object = Object.fromEntries(
      Array.from({ length: 1_500 }, (_, i) => [`k${i}`, 'v'.repeat(800)])
    );
    keys.set(b64('json:wide'), { type: 'ReJSON-RL', json: JSON.stringify(object) });
    const answer = await read('json:wide', inspectorServer(keys));
    expect(answer.value.shape === 'table' && answer.value.table.rows.length).toBe(1_000);
    expect(answer.page).toMatchObject({ unit: 'items', kept: 1_000, cut: 'items', next: null });
  });

  it('a text over 1 MiB keeps its first 1 MiB and says cut values', async () => {
    const server = inspectorServer(KEYS(), ([name]) => (name === 'JSON.DEBUG' ? int0 : undefined));
    const answer = await read('json:large', server);
    expect(answer.page).toMatchObject({ kept: 1024 * 1024, cut: 'values' });
    expect(answer.value.shape === 'reply' && answer.value.reply).toMatchObject({
      kind: 'bulk',
      bytes: { size: LARGE.length }
    });
  });

  it('JSON.TYPE as a one-item array is read too; a root that is not an object has no keys', async () => {
    const server = inspectorServer(KEYS(), ([name]) =>
      name === 'JSON.TYPE'
        ? { kind: 'array', items: [{ kind: 'bulk', bytes: new TextEncoder().encode('array') }] }
        : undefined
    );
    expect((await read('json:array', server)).value).toMatchObject({
      extra: { jsonType: 'array' }
    });
  });

  it('a nil JSON.TYPE gives no type', async () => {
    const server = inspectorServer(KEYS(), ([name]) =>
      name === 'JSON.TYPE' ? { kind: 'array', items: [{ kind: 'null' }] } : undefined
    );
    expect((await read('json:doc', server)).value).toMatchObject({ extra: { jsonType: null } });
  });

  it('a later cursor does not fit', async () => {
    expect(
      await readRedisKey(inspectorServer(KEYS()).read, {
        connectionId: 'rd1',
        database: 0,
        key: b64('json:doc'),
        cursor: '5',
        expect: 'ReJSON-RL'
      })
    ).toMatchObject({ state: 'error' });
  });

  it('a JSON.GET past the reader bound answers the value is too large', async () => {
    const server = inspectorServer(KEYS());
    const answer = await readRedisKey(
      async (database, commands) => {
        if (commands[0]?.[0] === 'JSON.GET') {
          throw new RedisConnectionError('limit', 'The reply passed 64 MiB.');
        }
        return server.read(database, commands);
      },
      { connectionId: 'rd1', database: 0, key: b64('json:doc'), cursor: '0' }
    );
    expect(answer).toMatchObject({
      state: 'too-large',
      fact: { type: 'ReJSON-RL', memory: '300' }
    });
  });
});

/** A `JSON.DEBUG MEMORY` of 0, so the size guard lets a large document through to JSON.GET. */
const int0 = { kind: 'integer', text: '0' } as const;
