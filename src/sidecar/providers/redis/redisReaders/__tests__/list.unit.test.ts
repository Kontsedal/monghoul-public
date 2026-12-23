import { describe, expect, it } from 'bun:test';
import type { RedisInspectorRead } from '@shared/providers/redis/redisInspector';
import { RedisConnectionError } from '@sidecar/providers/redis/client/redisErrors';
import { readRedisKey } from '@sidecar/providers/redis/inspector/redisInspectorReads';
import { b64, inspectorServer, keysOf, NOPERM } from '@tests/helpers/servers/inspectorServer';

/**
 * The list reader: LRANGE pages by index from the cursor, the next index after the last kept item,
 * and a page cut at the budget with `cut: 'bytes'`.
 */

const enc = new TextEncoder();
type Ok = Extract<RedisInspectorRead, { state: 'ok' }>;
const KEYS = () =>
  keysOf({
    'list:small': { type: 'list', items: ['a', 'b', 'c'].map((item) => enc.encode(item)) },
    'list:big': {
      type: 'list',
      items: Array.from({ length: 2_500 }, (_, i) => enc.encode(`item${i + 1}`))
    },
    'list:fat': {
      type: 'list',
      items: Array.from({ length: 12 }, () => new Uint8Array(1024 * 1024).fill(0x62))
    }
  });
const page = async (
  key: string,
  cursor = '0',
  server = inspectorServer(KEYS()),
  pageSize?: number
) =>
  (await readRedisKey(server.read, {
    connectionId: 'rd1',
    database: 0,
    key: b64(key),
    cursor,
    ...(cursor === '0' ? {} : { expect: 'list' }),
    ...(pageSize === undefined ? {} : { pageSize })
  })) as Ok;
const rowsOf = (answer: Ok) => (answer.value.shape === 'table' ? answer.value.table.rows : []);

describe('the list reader', () => {
  it('reads index and value with LLEN and LRANGE', async () => {
    const server = inspectorServer(KEYS());
    const answer = await page('list:small', '0', server);
    expect(rowsOf(answer)).toEqual([
      ['0', 'a'],
      ['1', 'b'],
      ['2', 'c']
    ]);
    expect(answer.fact.size).toEqual({ command: 'LLEN', count: '3' });
    expect(answer.page).toEqual({ cursor: '0', next: null, unit: 'items', kept: 3, cut: null });
    expect(server.calls[1]?.[2]).toEqual(['LRANGE', 'list:small', '0', '999']);
  });

  it('walks a large list in pages of 1,000 by index; the last page has no next', async () => {
    const server = inspectorServer(KEYS());
    const first = await page('list:big', '0', server);
    expect(first.page).toMatchObject({ next: '1000', kept: 1_000 });
    const third = await page('list:big', '2000', server);
    expect(third.page).toMatchObject({ next: null, kept: 500 });
    expect(rowsOf(third)[0]).toEqual(['2000', 'item2001']);
  });

  it('a page over the budget keeps the items that fit and starts the next after them', async () => {
    const answer = await page('list:fat');
    // Each item is 1 MiB of text: seven fit in 8 MiB.
    expect(answer.page).toMatchObject({ kept: 7, next: '7', cut: 'bytes' });
    expect(rowsOf(answer).length).toBe(7);
  });

  it('with LLEN refused, a full page may have more and a short one is the last', async () => {
    const refused = () =>
      inspectorServer(KEYS(), ([name]) => (name === 'LLEN' ? NOPERM : undefined));
    expect((await page('list:big', '0', refused(), 100)).page.next).toBe('100');
    expect((await page('list:small', '0', refused())).page.next).toBeNull();
  });

  it('with LLEN refused, a page cut at the budget still has a next', async () => {
    const refused = inspectorServer(KEYS(), ([name]) => (name === 'LLEN' ? NOPERM : undefined));
    expect((await page('list:fat', '0', refused)).page).toMatchObject({ kept: 7, next: '7' });
  });

  it('an empty page is the last, also when LLEN says more', async () => {
    const empty = inspectorServer(KEYS(), ([name]) =>
      name === 'LRANGE' ? { kind: 'array', items: [] } : undefined
    );
    expect((await page('list:small', '0', empty)).page).toMatchObject({ kept: 0, next: null });
  });

  it('an empty page past the end has no next', async () => {
    expect((await page('list:small', '10')).page).toMatchObject({ kept: 0, next: null });
  });

  it('a reply over the reader bound is asked again with a smaller range', async () => {
    const server = inspectorServer(KEYS());
    let failed = false;
    const read: typeof server.read = async (database, commands) => {
      if (commands[2]?.[0] === 'LRANGE' && !failed) {
        failed = true;
        throw new RedisConnectionError('limit', 'The reply passed 64 MiB.');
      }
      return server.read(database, commands);
    };
    const answer = (await readRedisKey(read, {
      connectionId: 'rd1',
      database: 0,
      key: b64('list:big'),
      cursor: '0'
    })) as Ok;
    expect(server.calls[1]?.[2]).toEqual(['LRANGE', 'list:big', '0', '99']);
    expect(answer.page).toMatchObject({ kept: 100, next: '100' });
  });
});
