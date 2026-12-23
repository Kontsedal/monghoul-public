import { describe, expect, it } from 'bun:test';
import { classifyRedisCommand } from '@shared/providers/redis/redisClassify';
import type { RedisInspectorRequest } from '@shared/providers/redis/redisInspector';
import { RD_INSPECTOR_PAGE, RD_MCP_READ, RD_MCP_SCAN } from '@shared/providers/redis/redisLimits';
import { runRedisScan } from '@sidecar/providers/redis/catalog/redisScan';
import { readRedisKey } from '@sidecar/providers/redis/inspector/redisInspectorReads';
import { b64, inspectorServer, keysOf } from '@tests/helpers/servers/inspectorServer';

/**
 * Every command the key readers send is a read of the command table, with no refusal.
 * `redis_read_key` sends only the readers' commands, so the access mode and the refusal list have
 * nothing to refuse. A reader that adds a command fails this test until the table classes it as a
 * read.
 */

const enc = new TextEncoder();
const bytes = (text: string) => enc.encode(text);
const many = (count: number, prefix: string) =>
  Array.from({ length: count }, (_, i) => bytes(`${prefix}${i}`));

const KEYS = () =>
  keysOf({
    'str:plain': { type: 'string', encoding: 'embstr', value: bytes('hello'), memory: 56 },
    'hash:user': {
      type: 'hash',
      encoding: 'listpack',
      fields: many(30, 'f').map((field, i) => [field, bytes(`v${i}`)]),
      ttls: { f1: 5000 },
      memory: 104
    },
    'set:tags': { type: 'set', encoding: 'listpack', members: many(30, 'm'), memory: 80 },
    'list:small': { type: 'list', encoding: 'listpack', items: many(30, 'i'), memory: 80 },
    'zset:scores': {
      type: 'zset',
      encoding: 'listpack',
      scores: many(30, 'z').map((member, i) => [member, String(i)]),
      memory: 80
    },
    'stream:events': {
      type: 'stream',
      encoding: 'stream',
      entries: [
        ['1-1', [['kind', 'created']]],
        ['1-2', [['kind', 'paid']]]
      ],
      groups: [
        {
          name: 'billing',
          pending: 1,
          lastId: '1-1',
          consumers: [{ name: 'worker-1', pending: 1, idle: 10 }]
        }
      ],
      memory: 300
    },
    'json:doc': {
      type: 'ReJSON-RL',
      encoding: 'raw',
      json: '{"name":"Ada","tags":["a"]}',
      memory: 64
    },
    'bloom:seen': { type: 'MBbloom--', encoding: 'raw', memory: 64 }
  });

const ask = (key: string, more: Partial<RedisInspectorRequest> = {}): RedisInspectorRequest => ({
  connectionId: 'rd1',
  database: 0,
  key: b64(key),
  cursor: '0',
  ...more
});

describe("the readers' commands", () => {
  it('are table reads with no refusal, for every type, page and bound', async () => {
    const server = inspectorServer(KEYS());
    const requests: RedisInspectorRequest[] = [
      ...[
        'str:plain',
        'hash:user',
        'set:tags',
        'list:small',
        'zset:scores',
        'stream:events',
        'json:doc',
        'bloom:seen'
      ].map((key) => ask(key, { pageSize: 10 })),
      ask('hash:user', { cursor: '10', expect: 'hash', pageSize: 10 }),
      ask('list:small', { cursor: '10', expect: 'list', pageSize: 10 }),
      ask('stream:events', { cursor: '1-2', expect: 'stream', pageSize: 10 }),
      ask('json:doc', { path: '$.tags' })
    ];
    const mcp = { ...RD_MCP_READ.bounds, items: 10 };
    // The inspector's bounds, the tool's, the tool's after 3 halvings, and bounds so small that a
    // JSON document reads its top keys (JSON.OBJKEYS) and a value is cut.
    const eighth = {
      items: 10,
      payloadBytes: mcp.payloadBytes / 8,
      cellBytes: mcp.cellBytes / 8,
      stringBytes: mcp.stringBytes / 8
    };
    const tiny = { items: 10, payloadBytes: 1024, cellBytes: 4, stringBytes: 8 };
    for (const bounds of [RD_INSPECTOR_PAGE, mcp, eighth, tiny]) {
      for (const request of requests) {
        const answer = await readRedisKey(server.read, request, Date.now, bounds);
        expect(answer.state, request.key).not.toBe('error');
      }
    }
    // The tool's scan: SCAN with MATCH, COUNT and TYPE.
    // The fake has no keyspace: SCAN answers one empty last batch, and the words are kept.
    const scanned: string[][] = [];
    await runRedisScan({
      read: async (_database, commands) =>
        commands.map((args) => {
          scanned.push(
            args.map((arg) => (typeof arg === 'string' ? arg : Buffer.from(arg).toString()))
          );
          return {
            kind: 'array',
            items: [
              { kind: 'bulk', bytes: bytes('0') },
              { kind: 'array', items: [] }
            ]
          };
        }),
      database: 0,
      pattern: 'app:*',
      type: 'hash',
      cursor: '0',
      count: RD_MCP_SCAN.countCap,
      bounds: { ...RD_MCP_SCAN.bounds, newKeys: 5 },
      stop: new AbortController().signal
    });
    expect(scanned[0]).toEqual(['SCAN', '0', 'MATCH', 'app:*', 'COUNT', '5', 'TYPE', 'hash']);
    const sent = [...server.calls.flat(), ...scanned];
    const names = new Set(sent.map((words) => words[0]));
    // The reads reached each reader's own commands.
    for (const name of [
      'GETRANGE',
      'HSCAN',
      'HPTTL',
      'SSCAN',
      'LRANGE',
      'ZRANGE',
      'XRANGE',
      'XINFO',
      'JSON.GET',
      'JSON.OBJKEYS',
      'SCAN'
    ]) {
      expect(names.has(name), name).toBe(true);
    }
    // A read, never one that reads a whole key with a notice (slow), such as LRANGE 0 -1.
    const wrong = sent.filter((words) => {
      const classified = classifyRedisCommand(words.map(bytes));
      return !classified.ok || classified.commandClass !== 'read' || classified.slow;
    });
    expect(wrong.map((words) => words.join(' '))).toEqual([]);
  });
});
