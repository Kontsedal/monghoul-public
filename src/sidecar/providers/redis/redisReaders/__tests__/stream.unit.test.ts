import { describe, expect, it } from 'bun:test';
import type { RedisInspectorRead } from '@shared/providers/redis/redisInspector';
import { RedisConnectionError } from '@sidecar/providers/redis/client/redisErrors';
import type { RedisReply } from '@sidecar/providers/redis/client/redisReplies';
import { readRedisKey } from '@sidecar/providers/redis/inspector/redisInspectorReads';
import {
  b64,
  bulk,
  type FakeGroup,
  type FakeKey,
  inspectorServer,
  int,
  keysOf,
  NOPERM
} from '@tests/helpers/servers/inspectorServer';

/**
 * The stream reader: XRANGE pages by entry ID with the field columns in the order first seen, the
 * reply shape past 128 columns, and the groups and their consumers from XINFO.
 */

type Ok = Extract<RedisInspectorRead, { state: 'ok' }>;
const GROUPS: FakeGroup[] = [
  {
    name: 'billing',
    pending: 2,
    lastId: '1-2',
    entriesRead: 2,
    lag: 1,
    consumers: [{ name: 'worker-1', pending: 2, idle: 1500 }]
  },
  { name: 'shipping', pending: 0, lastId: '0-0', entriesRead: 0, lag: null, consumers: [] }
];
const EVENTS: FakeKey = {
  type: 'stream',
  entries: [
    [
      '1-1',
      [
        ['kind', 'created'],
        ['order', '7']
      ]
    ],
    ['1-2', [['kind', 'paid']]],
    [
      '1-3',
      [
        ['kind', 'sent'],
        ['order', '7'],
        ['kind', 'again']
      ]
    ]
  ],
  groups: GROUPS
};
const KEYS = () =>
  keysOf({
    'stream:events': EVENTS,
    'stream:long': {
      type: 'stream',
      entries: Array.from({ length: 2_500 }, (_, i) => [`${i + 1}-0`, [['n', String(i)]]])
    },
    'stream:wide': {
      type: 'stream',
      entries: [['5-0', Array.from({ length: 129 }, (_, i) => [`f${i}`, 'v'] as [string, string])]]
    },
    'stream:fat': {
      type: 'stream',
      entries: Array.from({ length: 3 }, (_, i) => [
        `${i + 1}-0`,
        Array.from({ length: 10 }, (_, f) => [`f${f}`, 'x'.repeat(1024 * 1024)] as [string, string])
      ])
    }
  });
const page = async (key: string, cursor = '0', server = inspectorServer(KEYS())) =>
  (await readRedisKey(server.read, {
    connectionId: 'rd1',
    database: 0,
    key: b64(key),
    cursor,
    ...(cursor === '0' ? {} : { expect: 'stream' })
  })) as Ok;
const tableOf = (answer: Ok) => {
  if (answer.value.shape !== 'table') throw new Error('not a table');
  return answer.value.table;
};
const names = (table: { columns: { name: string }[] }) =>
  table.columns.map((column) => column.name);

describe('the stream reader', () => {
  it('reads id and the fields in the order first seen; a repeat is one more column', async () => {
    const server = inspectorServer(KEYS());
    const answer = await page('stream:events', '0', server);
    const table = tableOf(answer);
    expect(names(table)).toEqual(['id', 'kind', 'order', 'kind']);
    expect(table.rows).toEqual([
      ['1-1', 'created', '7', null],
      ['1-2', 'paid', null, null],
      ['1-3', 'sent', '7', 'again']
    ]);
    expect(answer.fact.size).toEqual({ command: 'XLEN', count: '3' });
    expect(answer.page).toEqual({ cursor: '0', next: null, unit: 'entries', kept: 3, cut: null });
    expect(server.calls[1]?.slice(2, 5)).toEqual([
      ['XRANGE', 'stream:events', '-', '+', 'COUNT', '1000'],
      ['XINFO', 'STREAM', 'stream:events'],
      ['XINFO', 'GROUPS', 'stream:events']
    ]);
  });

  it('reads the groups and their consumers', async () => {
    const server = inspectorServer(KEYS());
    const answer = await page('stream:events', '0', server);
    if (answer.value.shape !== 'table') throw new Error('not a table');
    const extra = answer.value.extra;
    expect(extra?.groupsState).toBe('read');
    expect(extra?.groupsCut).toBe(false);
    expect(names(extra?.groups as never)).toEqual([
      'group',
      'consumers',
      'pending',
      'last-delivered-id',
      'entries-read',
      'lag'
    ]);
    expect(extra?.groups?.rows).toEqual([
      ['billing', '1', '2', '1-2', '2', '1'],
      ['shipping', '0', '0', '0-0', '0', null]
    ]);
    expect(names(extra?.consumers as never)).toEqual(['group', 'consumer', 'pending', 'idle (ms)']);
    expect(extra?.consumers?.rows).toEqual([['billing', 'worker-1', '2', '1500']]);
    expect(extra?.info).toMatchObject({ kind: 'map' });
    expect(server.calls[2]).toEqual([
      ['XINFO', 'CONSUMERS', 'stream:events', 'billing'],
      ['XINFO', 'CONSUMERS', 'stream:events', 'shipping'],
      ['TYPE', 'stream:events']
    ]);
    expect(extra?.consumersState).toBe('read');
  });

  it('a server with no entries-read and lag gives null cells', async () => {
    const keys = KEYS();
    keys.set(b64('stream:old'), {
      ...EVENTS,
      groups: [{ name: 'g', pending: 0, lastId: '0-0', consumers: [] }]
    });
    const answer = await page('stream:old', '0', inspectorServer(keys));
    expect(answer.value.shape === 'table' && answer.value.extra?.groups?.rows).toEqual([
      ['g', '0', '0', '0-0', null, null]
    ]);
  });

  it('a refused XINFO GROUPS says denied and keeps the entries; another error unavailable', async () => {
    for (const [reply, state] of [
      [NOPERM, 'denied'],
      [{ kind: 'error', bytes: new TextEncoder().encode('ERR odd') }, 'unavailable']
    ] as [RedisReply, string][]) {
      const server = inspectorServer(KEYS(), ([name, sub]) =>
        name === 'XINFO' && sub === 'GROUPS' ? reply : undefined
      );
      const answer = await page('stream:events', '0', server);
      expect(answer.value).toMatchObject({
        extra: { groups: null, consumers: null, groupsState: state }
      });
      expect(tableOf(answer).rows.length).toBe(3);
      expect(server.calls.length).toBe(2);
    }
  });

  it('a refused XINFO CONSUMERS leaves the consumers out and keeps the groups', async () => {
    const server = inspectorServer(KEYS(), ([name, sub]) =>
      name === 'XINFO' && sub === 'CONSUMERS' ? NOPERM : undefined
    );
    const answer = await page('stream:events', '0', server);
    expect(answer.value).toMatchObject({
      extra: { consumers: null, groupsState: 'read', consumersState: 'denied' }
    });
    expect(answer.value.shape === 'table' && answer.value.extra?.groups?.rows.length).toBe(2);
  });

  it('a group deleted after XINFO GROUPS is skipped; the other consumers show', async () => {
    const server = inspectorServer(KEYS(), ([name, sub, , group]) =>
      name === 'XINFO' && sub === 'CONSUMERS' && group === 'shipping'
        ? { kind: 'error', bytes: new TextEncoder().encode('NOGROUP No such consumer group') }
        : undefined
    );
    const answer = await page('stream:events', '0', server);
    expect(answer.value).toMatchObject({ extra: { groupsState: 'read', consumersState: 'read' } });
    expect(answer.value.shape === 'table' && answer.value.extra?.consumers?.rows).toEqual([
      ['billing', 'worker-1', '2', '1500']
    ]);
  });

  it('XINFO STREAM goes out on the first attempt only', async () => {
    const server = inspectorServer(KEYS());
    let failed = false;
    const read: typeof server.read = async (database, commands) => {
      if (commands[2]?.[0] === 'XRANGE' && !failed) {
        failed = true;
        throw new RedisConnectionError('limit', 'The reply passed 64 MiB.');
      }
      return server.read(database, commands);
    };
    const answer = (await readRedisKey(read, {
      connectionId: 'rd1',
      database: 0,
      key: b64('stream:events'),
      cursor: '0'
    })) as Ok;
    expect(server.calls[1]?.map((words) => words.slice(0, 2).join(' '))).toEqual([
      'XLEN stream:events',
      'MEMORY USAGE',
      'XRANGE stream:events',
      'XINFO GROUPS',
      'TYPE stream:events'
    ]);
    expect(tableOf(answer).rows.length).toBe(3);
    expect(answer.value.shape === 'table' && answer.value.extra?.info).toBeUndefined();
  });

  it('a RESP2 flat XINFO STREAM reads as the map RESP3 sends', async () => {
    const server = inspectorServer(KEYS(), ([name, sub]) =>
      name === 'XINFO' && sub === 'STREAM'
        ? { kind: 'array', items: [bulk('length'), int(3), bulk('groups'), int(2)] }
        : undefined
    );
    const answer = await page('stream:events', '0', server);
    expect(answer.value.shape === 'table' && answer.value.extra?.info).toEqual({
      kind: 'map',
      entries: [
        [
          { kind: 'bulk', bytes: { base64: 'bGVuZ3Ro', size: 6 } },
          { kind: 'integer', text: '3' }
        ],
        [
          { kind: 'bulk', bytes: { base64: 'Z3JvdXBz', size: 6 } },
          { kind: 'integer', text: '2' }
        ]
      ]
    });
  });

  it('a field name over 256 characters is cut with an ellipsis', async () => {
    const keys = KEYS();
    keys.set(b64('stream:longname'), {
      type: 'stream',
      entries: [['1-0', [['n'.repeat(1000), 'v']]]]
    });
    const answer = await page('stream:longname', '0', inspectorServer(keys));
    const name = names(tableOf(answer))[1] as string;
    expect(name.length).toBe(256);
    expect(name.endsWith('\u2026')).toBe(true);
  });

  it('past 128 columns, a value over 1 MiB makes the page cut values', async () => {
    const keys = KEYS();
    keys.set(b64('stream:widecut'), {
      type: 'stream',
      entries: [
        [
          '1-0',
          Array.from(
            { length: 130 },
            (_, f) => [`f${f}`, f === 0 ? 'z'.repeat(1_100_000) : 'v'] as [string, string]
          )
        ]
      ]
    });
    const answer = await page('stream:widecut', '0', inspectorServer(keys));
    expect(answer.value.shape).toBe('reply');
    expect(answer.page).toMatchObject({ kept: 1, cut: 'values' });
  });

  it('cuts the groups at 100 and the consumers at 100 a group, and says so', async () => {
    const many = (n: number, prefix: string) =>
      Array.from({ length: n }, (_, i) => ({ name: `${prefix}${i}`, pending: 0, idle: 0 }));
    const keys = KEYS();
    keys.set(b64('stream:groups'), {
      ...EVENTS,
      groups: Array.from({ length: 101 }, (_, i) => ({
        name: `g${i}`,
        pending: 0,
        lastId: '0-0',
        consumers: i === 0 ? many(101, 'c') : []
      }))
    });
    const answer = await page('stream:groups', '0', inspectorServer(keys));
    if (answer.value.shape !== 'table') throw new Error('not a table');
    expect(answer.value.extra?.groups?.rows.length).toBe(100);
    expect(answer.value.extra?.consumers?.rows.length).toBe(100);
    expect(answer.value.extra?.groupsCut).toBe(true);
  });

  it('the group bound and the consumer bound each set groupsCut', async () => {
    const keys = KEYS();
    keys.set(b64('stream:g101'), {
      ...EVENTS,
      groups: Array.from({ length: 101 }, (_, i) => ({
        name: `g${i}`,
        pending: 0,
        lastId: '0-0',
        consumers: []
      }))
    });
    keys.set(b64('stream:c101'), {
      ...EVENTS,
      groups: [
        {
          name: 'g',
          pending: 0,
          lastId: '0-0',
          consumers: Array.from({ length: 101 }, (_, i) => ({ name: `c${i}`, pending: 0, idle: 0 }))
        }
      ]
    });
    for (const key of ['stream:g101', 'stream:c101']) {
      const answer = await page(key, '0', inspectorServer(keys));
      expect(answer.value.shape === 'table' && answer.value.extra?.groupsCut).toBe(true);
    }
  });

  it('a group name that is not UTF-8 stays exact bytes, and its consumers are read by them', async () => {
    const name: RedisReply = { kind: 'bulk', bytes: Uint8Array.from([0xff, 0x41]) };
    const server = inspectorServer(KEYS(), ([command, sub]) =>
      command === 'XINFO' && sub === 'GROUPS'
        ? { kind: 'array', items: [{ kind: 'map', entries: [[bulk('name'), name]] }] }
        : undefined
    );
    const answer = await page('stream:events', '0', server);
    expect(answer.value.shape === 'table' && answer.value.extra?.groups?.rows[0]?.[0]).toEqual({
      kind: 'bytes',
      hex: 'ff41',
      originalBytes: 2
    });
    expect(server.calls[2]?.[0]?.[3]).toBe(Buffer.from([0xff, 0x41]).toString());
  });

  it('a wide page past the budget keeps the entries that fit as a reply', async () => {
    const keys = KEYS();
    keys.set(b64('stream:widefat'), {
      type: 'stream',
      entries: Array.from({ length: 3 }, (_, i) => [
        `${i + 1}-0`,
        Array.from({ length: 129 }, (_, f) => [`f${f}`, 'y'.repeat(30 * 1024)] as [string, string])
      ])
    });
    const answer = await page('stream:widefat', '0', inspectorServer(keys));
    expect(answer.value.shape).toBe('reply');
    expect(answer.page).toMatchObject({ kept: 1, next: '1-0', cut: 'bytes' });
  });

  it('pages by the last entry ID kept, with the exclusive start', async () => {
    const server = inspectorServer(KEYS());
    const first = await page('stream:long', '0', server);
    expect(first.page).toMatchObject({ kept: 1_000, next: '1000-0' });
    const third = await page('stream:long', '2000-0', server);
    expect(third.page).toMatchObject({ kept: 500, next: null });
    expect(tableOf(third).rows[0]).toEqual(['2001-0', '2000']);
    expect(server.calls.flat().filter((words) => words[0] === 'XRANGE')[1]?.[2]).toBe('(2000-0');
  });

  it('a page over the budget keeps the entries that fit, at least one', async () => {
    const answer = await page('stream:fat');
    // Each entry is ten values of 1 MiB: the first alone passes 8 MiB and is kept.
    expect(answer.page).toMatchObject({ kept: 1, next: '1-0', cut: 'bytes' });
    expect(tableOf(answer).rows.length).toBe(1);
  });

  it('more than 128 field columns answer the XRANGE reply, not a table', async () => {
    const answer = await page('stream:wide');
    expect(answer.value.shape).toBe('reply');
    expect(answer.value.shape === 'reply' && answer.value.reply).toMatchObject({
      kind: 'array',
      items: [{ kind: 'array' }]
    });
    expect(answer.page).toMatchObject({ kept: 1, next: null, unit: 'entries' });
  });

  it('a decimal cursor does not fit a stream', async () => {
    expect(
      await readRedisKey(inspectorServer(KEYS()).read, {
        connectionId: 'rd1',
        database: 0,
        key: b64('stream:events'),
        cursor: '5',
        expect: 'stream'
      })
    ).toMatchObject({ state: 'error' });
  });

  it('RESP2 flat XINFO replies give the same tables', async () => {
    const flat = (pairs: [string, RedisReply][]): RedisReply => ({
      kind: 'array',
      items: pairs.flatMap(([name, value]) => [bulk(name), value])
    });
    const server = inspectorServer(KEYS(), ([name, sub]) => {
      if (name !== 'XINFO') return undefined;
      if (sub === 'GROUPS') {
        return {
          kind: 'array',
          items: [
            flat([
              ['name', bulk('billing')],
              ['consumers', int(1)],
              ['pending', int(2)],
              ['last-delivered-id', bulk('1-2')],
              ['entries-read', int(2)],
              ['lag', int(1)]
            ])
          ]
        };
      }
      if (sub === 'CONSUMERS') {
        return {
          kind: 'array',
          items: [
            flat([
              ['name', bulk('worker-1')],
              ['pending', int(2)],
              ['idle', int(1500)]
            ])
          ]
        };
      }
      return undefined;
    });
    const answer = await page('stream:events', '0', server);
    if (answer.value.shape !== 'table') throw new Error('not a table');
    expect(answer.value.extra?.groups?.rows).toEqual([['billing', '1', '2', '1-2', '2', '1']]);
    expect(answer.value.extra?.consumers?.rows).toEqual([['billing', 'worker-1', '2', '1500']]);
  });
});
