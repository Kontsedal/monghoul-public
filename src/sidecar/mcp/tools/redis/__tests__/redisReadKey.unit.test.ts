import { describe, expect, it } from 'bun:test';
import type {
  RedisInspectorRead,
  RedisInspectorRequest
} from '@shared/providers/redis/redisInspector';
import type { RedisReaderBounds } from '@shared/providers/redis/redisLimits';
import { KEY_TOO_LONG_TEXT } from '@sidecar/mcp/tools/redis/redisKeys';
import {
  CURSOR_GONE_TEXT,
  changedNoteOf,
  EXPECT_NEEDED_TEXT,
  type McpRedisReadCatalog,
  READ_A_PART_TEXT,
  readKeyShape,
  readRedisKeyTool,
  scrubKey
} from '@sidecar/mcp/tools/redis/redisReadKey';
import { PAGE_NO_LONGER_FITS } from '@sidecar/providers/redis/inspector/redisInspectorReads';
import { z } from 'zod';

/**
 * `redis_read_key`: the input rules, the request and bounds it hands the inspector's read, each
 * state, the key scrubbed from the server's words, and the fit loop that reads again with half the
 * byte bounds before it answers too-large.
 */

const schema = z.strictObject(readKeyShape);
const KEY = Buffer.from('session:42').toString('base64');

function catalogOf(answer: (bounds: RedisReaderBounds) => RedisInspectorRead) {
  const calls: { request: RedisInspectorRequest; bounds?: RedisReaderBounds }[] = [];
  const catalog: McpRedisReadCatalog = {
    inspect: async (request, _signal, bounds) => {
      calls.push({ request, ...(bounds ? { bounds } : {}) });
      return answer(bounds as RedisReaderBounds);
    }
  };
  return { catalog, calls };
}

const fact = { key: KEY, state: 'ok' as const, type: 'string', pttl: '-1', encoding: 'raw' };
const okRead = (text: string): RedisInspectorRead => ({
  state: 'ok',
  fact,
  value: {
    shape: 'reply',
    reply: {
      kind: 'bulk',
      bytes: { base64: Buffer.from(text).toString('base64'), size: Buffer.byteLength(text) }
    }
  },
  page: { cursor: '0', next: null, unit: 'bytes', kept: Buffer.byteLength(text), cut: null },
  observedAt: 7
});

const json = (result: { content: unknown[] }) =>
  JSON.parse((result.content[0] as { text: string }).text);
const textOf = (result: { content: unknown[] }) => (result.content[0] as { text: string }).text;

describe('redis_read_key', () => {
  it('takes a key form, a cursor of an offset, an index, a scan cursor or an entry ID', () => {
    const ok = { connectionId: 'r1', dbName: '0', key: 'a' };
    expect(schema.safeParse(ok).success).toBe(true);
    for (const cursor of ['0', '1048576', '1700000000000-0']) {
      expect(schema.safeParse({ ...ok, cursor }).success).toBe(true);
    }
    for (const cursor of ['-1', '01', '1-', 'abc']) {
      expect(schema.safeParse({ ...ok, cursor }).success).toBe(false);
    }
    for (const pageSize of [9, 1001])
      expect(schema.safeParse({ ...ok, pageSize }).success).toBe(false);
    expect(schema.safeParse({ ...ok, path: 'x'.repeat(1025) }).success).toBe(false);
    expect(schema.safeParse({ ...ok, dbName: '007' }).success).toBe(false);
  });

  it('refuses both key forms or none, and a cursor with no expect, before any read', async () => {
    const { catalog, calls } = catalogOf(() => okRead('x'));
    const both = await readRedisKeyTool(catalog, {
      connectionId: 'r1',
      dbName: '0',
      key: 'a',
      keyBase64: 'YQ=='
    });
    expect(textOf(both)).toBe('Give the key as key (UTF-8 text) or keyBase64, not both.');
    const none = await readRedisKeyTool(catalog, { connectionId: 'r1', dbName: '0' });
    expect(textOf(none)).toBe('Give the key as key (UTF-8 text) or keyBase64.');
    const cursor = await readRedisKeyTool(catalog, {
      connectionId: 'r1',
      dbName: '0',
      key: 'a',
      cursor: '5'
    });
    expect(textOf(cursor)).toBe(EXPECT_NEEDED_TEXT);
    // A key over 2 KiB is refused before any read, so no answer echoes a huge key.
    const long = await readRedisKeyTool(catalog, {
      connectionId: 'r1',
      dbName: '0',
      key: 'k'.repeat(3 * 1024)
    });
    expect(textOf(long)).toBe(KEY_TOO_LONG_TEXT);
    expect(calls).toEqual([]);
  });

  it('reads with the tool bounds and the page size, and answers the facts and the value', async () => {
    const { catalog, calls } = catalogOf(() => okRead('hello'));
    const answer = json(
      (await readRedisKeyTool(catalog, {
        connectionId: 'r1',
        dbName: '2',
        keyBase64: KEY,
        cursor: '7',
        expect: 'string',
        pageSize: 50
      })) as never
    );
    expect(calls[0]?.request).toEqual({
      connectionId: 'r1',
      database: 2,
      key: KEY,
      cursor: '7',
      pageSize: 50,
      expect: 'string'
    });
    expect(calls[0]?.bounds).toEqual({
      items: 50,
      payloadBytes: 512 * 1024,
      cellBytes: 32 * 1024,
      stringBytes: 128 * 1024
    });
    expect(answer).toEqual({
      providerId: 'redis',
      connectionId: 'r1',
      dbName: '2',
      keyBase64: KEY,
      state: 'ok',
      type: 'string',
      encoding: 'raw',
      ttl: { pttl: '-1' },
      observedAt: 7,
      value: { shape: 'string', text: 'hello' },
      page: { cursor: '0', next: null, unit: 'bytes', kept: 5, cut: null },
      projection: { complete: true, rereads: 0 }
    });
    // A page whose values were cut at the cell bound is not complete.
    const read = okRead('hello');
    if (read.state !== 'ok') throw new Error('unreachable');
    const { catalog: cutCatalog } = catalogOf(() => ({
      ...read,
      page: { ...read.page, cut: 'values' }
    }));
    const cut = json(
      (await readRedisKeyTool(cutCatalog, { connectionId: 'r1', dbName: '0', key: 'k' })) as never
    );
    expect(cut.projection).toEqual({ complete: false, rereads: 0 });
  });

  it('answers gone, denied, changed and error, with the key out of the server words', async () => {
    const states: RedisInspectorRead[] = [
      { state: 'gone', fact: { key: KEY, state: 'gone' }, observedAt: 1 },
      {
        state: 'denied',
        fact: { key: KEY, state: 'denied', error: "NOPERM no access to 'session:42'" },
        error: 'NOPERM no permissions to access the session:42 key',
        observedAt: 1
      },
      { state: 'changed', was: 'hash', fact, observedAt: 1 },
      { state: 'error', fact, error: 'ERR bad key c2Vzc2lvbjo0Mg==', observedAt: 1 }
    ];
    const answers = [];
    for (const state of states) {
      const { catalog } = catalogOf(() => state);
      answers.push(
        json(
          (await readRedisKeyTool(catalog, {
            connectionId: 'r1',
            dbName: '0',
            key: 'session:42'
          })) as never
        )
      );
    }
    expect(answers.map((answer) => answer.state)).toEqual(['gone', 'denied', 'changed', 'error']);
    expect(answers[1]).toMatchObject({
      error: 'NOPERM no permissions to access the <key> key',
      factError: "NOPERM no access to '<key>'"
    });
    // Changed says to start again: the old cursor reads the new type wrongly.
    expect(answers[2]).toMatchObject({ was: 'hash', note: changedNoteOf('string') });
    expect(changedNoteOf('string')).toBe(
      'The key is now a string. Read it again from cursor "0": the earlier cursor does not apply.'
    );
    expect(changedNoteOf(undefined)).toContain('now another type');
    expect(answers[3]).toMatchObject({ error: 'ERR bad key <key>' });
    // The inspector's "Refresh" is a button; the tool says what the assistant can do.
    const { catalog: fits } = catalogOf(() => ({
      state: 'error',
      fact,
      error: PAGE_NO_LONGER_FITS,
      observedAt: 1
    }));
    const gone = json(
      (await readRedisKeyTool(fits, { connectionId: 'r1', dbName: '0', key: 'k' })) as never
    );
    expect(gone.error).toBe(CURSOR_GONE_TEXT);
    // The key stays where the caller named it, and only there.
    const words = answers.flatMap((answer) => [answer.error, answer.factError]).join(' ');
    expect(words).not.toContain('session:42');
    expect(answers.every((answer) => answer.key === 'session:42')).toBe(true);
  });

  it('reads again with half the byte bounds while the answer passes 1 MiB, then says too-large', async () => {
    // A control character is 6 bytes of JSON: 300,000 of them pass 1 MiB until the page shrinks.
    const big = (bounds: RedisReaderBounds) =>
      okRead('\u0001'.repeat(Math.min(300_000, bounds.stringBytes * 2.3)));
    const { catalog, calls } = catalogOf(big);
    const answer = json(
      (await readRedisKeyTool(catalog, { connectionId: 'r1', dbName: '0', key: 'k' })) as never
    );
    expect(answer.projection).toEqual({ complete: true, rereads: 1 });
    expect(calls.map((call) => call.bounds?.stringBytes)).toEqual([128 * 1024, 64 * 1024]);
    expect(calls[1]?.bounds).toMatchObject({
      payloadBytes: 256 * 1024,
      cellBytes: 16 * 1024,
      items: 100
    });

    const { catalog: never, calls: tries } = catalogOf(() => okRead('\u0001'.repeat(300_000)));
    const refused = json(
      (await readRedisKeyTool(never, { connectionId: 'r1', dbName: '0', key: 'k' })) as never
    );
    expect(tries).toHaveLength(4);
    expect(refused).toMatchObject({ state: 'too-large', note: READ_A_PART_TEXT, type: 'string' });
    expect(refused).not.toHaveProperty('value');
  });

  it("a thrown error keeps the server's words without the key", async () => {
    const catalog: McpRedisReadCatalog = {
      inspect: async () => {
        throw Object.assign(new Error('ERR session:42 is busy'), { code: 'REDIS_ERROR' });
      }
    };
    expect(
      json(
        (await readRedisKeyTool(catalog, {
          connectionId: 'r1',
          dbName: '0',
          key: 'session:42'
        })) as never
      )
    ).toEqual({
      status: 'error',
      code: 'REDIS_ERROR',
      message: 'Failed to read the key: ERR <key> is busy'
    });
    // A key shorter than 3 bytes is not replaced: it would erase common words.
    expect(scrubKey('ERR ab is busy', new TextEncoder().encode('ab'))).toBe('ERR ab is busy');
  });
});
