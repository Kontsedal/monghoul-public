import { describe, expect, it } from 'bun:test';
import type { RedisInspectorRead } from '@shared/providers/redis/redisInspector';
import type { RedisReply } from '@sidecar/providers/redis/client/redisReplies';
import { readRedisKey } from '@sidecar/providers/redis/inspector/redisInspectorReads';
import { replyPairs } from '@sidecar/providers/redis/redisReaders/common';
import { b64, bulk, inspectorServer, keysOf } from '@tests/helpers/servers/inspectorServer';

/**
 * The sorted set reader: ZRANGE by rank with WITHSCORES, RESP3 pairs and RESP2's flat array giving
 * the same table, and each score kept as the server's text.
 */

const enc = new TextEncoder();
type Ok = Extract<RedisInspectorRead, { state: 'ok' }>;
const SCORES: [string, string][] = [
  ['bottom', '-inf'],
  ['tenth', '0.1'],
  ['one', '1.5'],
  ['big', '12345678901234568'],
  ['top', 'inf']
];
const KEYS = () =>
  keysOf({
    'zset:scores': {
      type: 'zset',
      scores: SCORES.map(([member, score]) => [enc.encode(member), score])
    }
  });
const page = async (server: ReturnType<typeof inspectorServer>, cursor = '0') =>
  (await readRedisKey(server.read, {
    connectionId: 'rd1',
    database: 0,
    key: b64('zset:scores'),
    cursor,
    ...(cursor === '0' ? {} : { expect: 'zset' })
  })) as Ok;
const tableOf = (answer: Ok) => {
  if (answer.value.shape !== 'table') throw new Error('not a table');
  return answer.value.table;
};
const ROWS = SCORES.map(([member, score], rank) => [String(rank), member, score]);

describe('the sorted set reader', () => {
  it('reads rank, member and score by rank on RESP3, with ZCARD and no ZSCAN', async () => {
    const server = inspectorServer(KEYS());
    const answer = await page(server);
    expect(tableOf(answer).rows).toEqual(ROWS);
    expect(
      tableOf(answer).columns.map((column) => [column.name, column.category, column.typeName])
    ).toEqual([
      ['rank', 'integer', 'integer'],
      ['member', 'text', 'bulk'],
      ['score', 'float', 'double']
    ]);
    expect(answer.fact.size).toEqual({ command: 'ZCARD', count: '5' });
    expect(answer.page).toEqual({ cursor: '0', next: null, unit: 'members', kept: 5, cut: null });
    expect(server.calls[1]?.[2]).toEqual(['ZRANGE', 'zset:scores', '0', '999', 'WITHSCORES']);
    expect(server.names().flat()).not.toContain('ZSCAN');
  });

  it('RESP2 flat bulk strings give the same rows', async () => {
    const resp2 = inspectorServer(KEYS(), ([name, , start]) =>
      name === 'ZRANGE'
        ? {
            kind: 'array',
            items: SCORES.slice(Number(start)).flatMap(([member, score]) => [
              bulk(member),
              bulk(score)
            ])
          }
        : undefined
    );
    const answer = await page(resp2);
    expect(tableOf(answer).rows).toEqual(ROWS);
    // The score column has one type name on both protocols.
    expect(tableOf(answer).columns[2]?.typeName).toBe('double');
  });

  it('a later page starts its rank at the cursor', async () => {
    const answer = await page(inspectorServer(KEYS()), '3');
    expect(tableOf(answer).rows).toEqual(ROWS.slice(3));
    expect(answer.page).toMatchObject({ cursor: '3', next: null, kept: 2 });
  });

  it('replyPairs reads RESP3 pairs and RESP2 flat arrays, and nothing else', () => {
    const a = bulk('a');
    const one: RedisReply = { kind: 'double', text: '1' };
    expect(replyPairs({ kind: 'array', items: [{ kind: 'array', items: [a, one] }] })).toEqual([
      [a, one]
    ]);
    expect(replyPairs({ kind: 'array', items: [a, bulk('1')] })).toEqual([[a, bulk('1')]]);
    expect(replyPairs({ kind: 'array', items: [] })).toEqual([]);
    expect(replyPairs({ kind: 'null' })).toEqual([]);
  });
});
