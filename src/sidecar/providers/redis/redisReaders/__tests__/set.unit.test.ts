import { describe, expect, it } from 'bun:test';
import type { RedisInspectorRead } from '@shared/providers/redis/redisInspector';
import { readRedisKey } from '@sidecar/providers/redis/inspector/redisInspectorReads';
import { b64, bulk, inspectorServer, keysOf } from '@tests/helpers/servers/inspectorServer';

/**
 * The set reader: SSCAN pages with the hash reader's shrink rule, exact members, and never
 * SMEMBERS.
 */

const enc = new TextEncoder();
type Ok = Extract<RedisInspectorRead, { state: 'ok' }>;
const KEYS = () =>
  keysOf({
    'set:tags': { type: 'set', members: ['red', 'green', 'blue'].map((m) => enc.encode(m)) },
    'set:bin': { type: 'set', members: [Uint8Array.from([0xc3, 0x28])] },
    'set:big': {
      type: 'set',
      members: Array.from({ length: 1_500 }, (_, i) => enc.encode(`m${i}`))
    },
    'set:huge': {
      type: 'set',
      members: Array.from({ length: 12 }, (_, i) => enc.encode(`${i}`.padEnd(3 * 1024 * 1024, 'z')))
    }
  });
const page = async (key: string, cursor = '0', server = inspectorServer(KEYS())) =>
  (await readRedisKey(server.read, {
    connectionId: 'rd1',
    database: 0,
    key: b64(key),
    cursor,
    ...(cursor === '0' ? {} : { expect: 'set' })
  })) as Ok;
const rowsOf = (answer: Ok) => (answer.value.shape === 'table' ? answer.value.table.rows : []);

describe('the set reader', () => {
  it('reads the members with SCARD and SSCAN, never SMEMBERS', async () => {
    const server = inspectorServer(KEYS());
    const answer = await page('set:tags', '0', server);
    expect(rowsOf(answer)).toEqual([['red'], ['green'], ['blue']]);
    expect(answer.fact.size).toEqual({ command: 'SCARD', count: '3' });
    expect(answer.page).toEqual({ cursor: '0', next: null, unit: 'members', kept: 3, cut: null });
    expect(server.names()).toEqual([
      ['TYPE', 'PTTL', 'OBJECT'],
      ['SCARD', 'MEMORY', 'SSCAN', 'TYPE']
    ]);
  });

  it('walks a large set by cursor, each member once', async () => {
    const server = inspectorServer(KEYS());
    const seen = new Set<string>();
    let cursor: string | null = '0';
    // A bound on the walk, so a cursor that never ends fails the case instead of hanging it.
    for (let calls = 0; cursor !== null && calls < 50; calls++) {
      const answer: Ok = await page('set:big', cursor, server);
      for (const [member] of rowsOf(answer)) seen.add(member as string);
      cursor = answer.page.next;
    }
    expect(seen.size).toBe(1_500);
    expect(server.names().flat()).not.toContain('SMEMBERS');
  });

  it('a member that is not UTF-8 is a bytes cell; a member SSCAN gives twice shows once', async () => {
    expect(rowsOf(await page('set:bin'))).toEqual([
      [{ kind: 'bytes', hex: 'c328', originalBytes: 2 }]
    ]);
    const twice = inspectorServer(KEYS(), ([name]) =>
      name === 'SSCAN'
        ? {
            kind: 'array',
            items: [bulk('0'), { kind: 'array', items: [bulk('x'), bulk('x'), bulk('y')] }]
          }
        : undefined
    );
    expect(rowsOf(await page('set:tags', '0', twice))).toEqual([['x'], ['y']]);
  });

  it('a batch over the budget shrinks to one member, cut at 1 MiB', async () => {
    const server = inspectorServer(KEYS());
    const answer = await page('set:huge', '0', server);
    expect(
      server.calls
        .flat()
        .filter((words) => words[0] === 'SSCAN')
        .map((words) => words[4])
    ).toEqual(['1000', '100', '10', '1']);
    expect(answer.page).toMatchObject({ kept: 1, next: '1', cut: 'values' });
  });
});
