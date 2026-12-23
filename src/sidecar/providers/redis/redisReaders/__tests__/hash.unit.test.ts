import { describe, expect, it } from 'bun:test';
import type { RedisInspectorRead } from '@shared/providers/redis/redisInspector';
import { RedisConnectionError } from '@sidecar/providers/redis/client/redisErrors';
import { readRedisKey } from '@sidecar/providers/redis/inspector/redisInspectorReads';
import { REDIS_COLUMN_FORMAT } from '@sidecar/providers/redis/run/redisResultSchema';
import { neutralColumnSchemaOf, tabularSchemaOf } from '@sidecar/providers/sql/run/sqlResultSchema';
import {
  b64,
  bulk,
  err,
  inspectorServer,
  int,
  keysOf,
  NOPERM
} from '@tests/helpers/servers/inspectorServer';

/**
 * The hash reader: a page is one HSCAN batch, a batch over the budget is asked again with a
 * smaller COUNT, the field TTLs come from HPTTL in milliseconds, and no full-hash command is ever
 * sent.
 */

const enc = new TextEncoder();
const pair = (field: string, value: string | Uint8Array): [Uint8Array, Uint8Array] => [
  enc.encode(field),
  typeof value === 'string' ? enc.encode(value) : value
];
const schema = tabularSchemaOf(neutralColumnSchemaOf(REDIS_COLUMN_FORMAT), true);
type Ok = Extract<RedisInspectorRead, { state: 'ok' }>;

const KEYS = () =>
  keysOf({
    'hash:user': {
      type: 'hash',
      fields: [pair('name', 'Ada'), pair('email', 'ada@example.com'), pair('visits', '42')]
    },
    'hash:fieldttl': {
      type: 'hash',
      fields: [pair('a', '1'), pair('b', '2')],
      ttls: { a: 86_399_000 }
    },
    'hash:big': {
      type: 'hash',
      fields: Array.from({ length: 2_500 }, (_, i) => pair(`f${i + 1}`, `v${i + 1}`))
    },
    'hash:bin': { type: 'hash', fields: [pair('raw', Uint8Array.from([0xff, 0x00]))] }
  });

async function page(
  key: string,
  cursor = '0',
  server = inspectorServer(KEYS()),
  pageSize?: number
): Promise<Ok> {
  return (await readRedisKey(server.read, {
    connectionId: 'rd1',
    database: 0,
    key: b64(key),
    cursor,
    ...(cursor === '0' ? {} : { expect: 'hash' }),
    ...(pageSize === undefined ? {} : { pageSize })
  })) as Ok;
}
const tableOf = (answer: Ok) => {
  if (answer.value.shape !== 'table') throw new Error('not a table');
  return answer.value.table;
};

describe('the hash reader', () => {
  it('reads a small hash as field, value and ttl, with HLEN and no HGETALL', async () => {
    const server = inspectorServer(KEYS());
    const answer = await page('hash:user', '0', server);
    const table = tableOf(answer);
    expect(table.columns.map((column) => column.name)).toEqual(['field', 'value', 'ttl']);
    expect(table.rows).toEqual([
      ['name', 'Ada', null],
      ['email', 'ada@example.com', null],
      ['visits', '42', null]
    ]);
    expect(answer.fact.size).toEqual({ command: 'HLEN', count: '3' });
    expect(answer.value).toMatchObject({ extra: { fieldTtls: 'read' } });
    expect(answer.page).toEqual({ cursor: '0', next: null, unit: 'fields', kept: 3, cut: null });
    expect(server.names()).toEqual([
      ['TYPE', 'PTTL', 'OBJECT'],
      ['HLEN', 'MEMORY', 'HSCAN', 'TYPE'],
      ['HPTTL', 'TYPE']
    ]);
    expect(schema.safeParse(table).success).toBe(true);
  });

  it('a field TTL is its ms text and a field with none is null', async () => {
    const server = inspectorServer(KEYS());
    expect(tableOf(await page('hash:fieldttl', '0', server)).rows).toEqual([
      ['a', '1', '86399000'],
      ['b', '2', null]
    ]);
    expect(server.calls[2]?.[0]).toEqual(['HPTTL', 'hash:fieldttl', 'FIELDS', '2', 'a', 'b']);
  });

  it('an unknown HPTTL is unavailable and a refused one denied; neither has a ttl column', async () => {
    for (const [reply, state] of [
      [err("ERR unknown command 'HPTTL', with args beginning with: "), 'unavailable'],
      [NOPERM, 'denied']
    ] as const) {
      const server = inspectorServer(KEYS(), ([name]) => (name === 'HPTTL' ? reply : undefined));
      const answer = await page('hash:user', '0', server);
      expect(answer.value).toMatchObject({ extra: { fieldTtls: state } });
      expect(tableOf(answer).columns.map((column) => column.name)).toEqual(['field', 'value']);
      expect(tableOf(answer).rows[0]).toEqual(['name', 'Ada']);
    }
  });

  it('an empty batch with a live cursor asks on, up to 8 more calls', async () => {
    const empty = inspectorServer(KEYS(), ([name]) =>
      name === 'HSCAN'
        ? { kind: 'array', items: [bulk('17'), { kind: 'array', items: [] }] }
        : undefined
    );
    const answer = await page('hash:user', '0', empty);
    expect(answer.value).toMatchObject({ extra: { fieldTtls: 'none' } });
    expect(answer.page).toMatchObject({ kept: 0, next: '17' });
    expect(
      empty
        .names()
        .flat()
        .filter((name) => name === 'HSCAN').length
    ).toBe(9);
    expect(empty.names().flat()).not.toContain('HPTTL');
    let first = true;
    const later = inspectorServer(KEYS(), ([name]) => {
      if (name !== 'HSCAN' || !first) return undefined;
      first = false;
      return { kind: 'array', items: [bulk('4'), { kind: 'array', items: [] }] };
    });
    const found = await page('hash:big', '0', later);
    expect(tableOf(found).rows[0]?.[0]).toBe('f3');
    expect(later.calls[2]?.[0]).toEqual(['HSCAN', 'hash:big', '4', 'COUNT', '1000']);
  });

  it('a field HPTTL says is gone leaves the page', async () => {
    const server = inspectorServer(KEYS(), ([name]) =>
      name === 'HPTTL' ? { kind: 'array', items: [int(-1), int(-2), int(5000)] } : undefined
    );
    const answer = await page('hash:user', '0', server);
    expect(tableOf(answer).rows).toEqual([
      ['name', 'Ada', null],
      ['visits', '42', '5000']
    ]);
    expect(answer.page.kept).toBe(2);
  });

  it('a hash deleted or retyped before HPTTL answers gone or changed', async () => {
    const keys = KEYS();
    const deleted = inspectorServer(keys, ([name]) => {
      if (name === 'HPTTL') keys.delete(b64('hash:user'));
      return undefined;
    });
    expect((await page('hash:user', '0', deleted)).state as string).toBe('gone');
    const retyped = KEYS();
    const changed = inspectorServer(retyped, ([name]) => {
      if (name !== 'HPTTL') return undefined;
      retyped.set(b64('hash:user'), { type: 'set', members: [] });
      return err('WRONGTYPE Operation against a key holding the wrong kind of value');
    });
    expect(await page('hash:user', '0', changed)).toMatchObject({
      state: 'changed',
      fact: { type: 'set' }
    });
  });

  it('field names over 1 MiB skip HPTTL', async () => {
    const keys = KEYS();
    keys.set(b64('hash:longnames'), {
      type: 'hash',
      fields: [pair('x'.repeat(600_000), '1'), pair('y'.repeat(600_000), '2')]
    });
    const server = inspectorServer(keys);
    const answer = await page('hash:longnames', '0', server);
    expect(answer.value).toMatchObject({ extra: { fieldTtls: 'skipped' } });
    expect(server.names().flat()).not.toContain('HPTTL');
  });

  it('walks a large hash by cursor with HSCAN only, each field once', async () => {
    const server = inspectorServer(KEYS());
    const seen = new Set<string>();
    let cursor: string | null = '0';
    // A bound on the walk, so a cursor that never ends fails the case instead of hanging it.
    for (let calls = 0; cursor !== null && calls < 50; calls++) {
      const answer: Ok = await page('hash:big', cursor, server);
      for (const row of tableOf(answer).rows) seen.add(row[0] as string);
      cursor = answer.page.next;
    }
    expect(seen.size).toBe(2_500);
    const names = new Set(server.names().flat());
    for (const never of ['HGETALL', 'HVALS', 'HKEYS', 'HGET']) expect(names.has(never)).toBe(false);
    expect(server.calls.flat().filter((words) => words[0] === 'HSCAN')[0]).toEqual([
      'HSCAN',
      'hash:big',
      '0',
      'COUNT',
      '1000'
    ]);
  });

  it('a batch over the budget is asked again from the same cursor with 100, 10, then 1', async () => {
    const huge = new Uint8Array(3 * 1024 * 1024).fill(0x61);
    const keys = keysOf({
      'hash:huge': {
        type: 'hash',
        fields: Array.from({ length: 12 }, (_, i) => pair(`h${i}`, huge))
      }
    });
    const server = inspectorServer(keys);
    const answer = await page('hash:huge', '0', server);
    const counts = server.calls.flat().filter((words) => words[0] === 'HSCAN');
    expect(counts.map((words) => [words[2], words[4]])).toEqual([
      ['0', '1000'],
      ['0', '100'],
      ['0', '10'],
      ['0', '1']
    ]);
    // One field is kept, its value cut at 1 MiB, and the cursor is the kept batch's.
    expect(tableOf(answer).rows.length).toBe(1);
    expect(tableOf(answer).rows[0]?.[1]).toMatchObject({
      kind: 'truncated',
      originalBytes: huge.length
    });
    expect(answer.page).toMatchObject({ next: '2', kept: 1, cut: 'values' });
  });

  it('a reply over the reader bound is asked again with the next COUNT', async () => {
    const server = inspectorServer(KEYS());
    let failed = false;
    const read: typeof server.read = async (database, commands) => {
      const first = commands[2]?.[0];
      if (first === 'HSCAN' && !failed) {
        failed = true;
        throw new RedisConnectionError('limit', 'The reply passed 64 MiB.');
      }
      return server.read(database, commands);
    };
    const answer = (await readRedisKey(read, {
      connectionId: 'rd1',
      database: 0,
      key: b64('hash:user'),
      cursor: '0'
    })) as Ok;
    expect(answer.state).toBe('ok');
    expect(server.calls.flat().find((words) => words[0] === 'HSCAN')?.[4]).toBe('100');
  });

  it('a field HSCAN gives twice shows once; a binary value is a bytes cell', async () => {
    const twice = inspectorServer(KEYS(), ([name]) =>
      name === 'HPTTL'
        ? { kind: 'array', items: [int(-1), int(-1)] }
        : name === 'HSCAN'
          ? {
              kind: 'array',
              items: [
                bulk('0'),
                {
                  kind: 'array',
                  items: [bulk('a'), bulk('1'), bulk('a'), bulk('1'), bulk('b'), bulk('2')]
                }
              ]
            }
          : undefined
    );
    expect(tableOf(await page('hash:user', '0', twice)).rows.map((row) => row[0])).toEqual([
      'a',
      'b'
    ]);
    expect(tableOf(await page('hash:bin')).rows[0]?.[1]).toEqual({
      kind: 'bytes',
      hex: 'ff00',
      originalBytes: 2
    });
  });

  it('a page smaller than 1,000 starts its COUNT at the page size', async () => {
    const server = inspectorServer(KEYS());
    await page('hash:big', '0', server, 50);
    expect(server.calls.flat().find((words) => words[0] === 'HSCAN')?.[4]).toBe('50');
  });

  it('a scan cursor that is a stream ID does not fit', async () => {
    expect(
      await readRedisKey(inspectorServer(KEYS()).read, {
        connectionId: 'rd1',
        database: 0,
        key: b64('hash:user'),
        cursor: '1-2',
        expect: 'hash'
      })
    ).toMatchObject({ state: 'error' });
  });
});
