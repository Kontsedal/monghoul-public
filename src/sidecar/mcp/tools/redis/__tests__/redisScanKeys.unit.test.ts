import { describe, expect, it } from 'bun:test';
import type { RedisScanPage, RedisScanRequest } from '@shared/providers/redis/redisCatalog';
import { MCP_RESULT_BUDGET_BYTES } from '@shared/providers/resultEnvelope';
import { providerRefusal } from '@sidecar/mcp/access/mcpProviderGate';
import { listedKeyBytes } from '@sidecar/mcp/tools/redis/redisKeys';
import {
  type McpRedisScanCatalog,
  scanKeysShape,
  scanRedisKeys
} from '@sidecar/mcp/tools/redis/redisScanKeys';
import { z } from 'zod';

/**
 * `redis_scan_keys`: the input rules, the bounds and the COUNT cap it hands the scan, the answer,
 * the notes, and the proof that the worst page the bounds allow stays under the 1 MiB budget.
 */

const schema = z.strictObject(scanKeysShape);

function catalogOf(page: Partial<RedisScanPage> = {}) {
  const calls: { request: RedisScanRequest; options: unknown }[] = [];
  const catalog: McpRedisScanCatalog = {
    scan: async (request, _signal, options) => {
      calls.push({ request, options });
      return {
        providerId: 'redis',
        database: request.database,
        keys: [],
        cursor: '0',
        ended: 'complete',
        calls: 1,
        elapsedMs: 3,
        ...page
      };
    }
  };
  return { catalog, calls };
}

const json = (result: { content: unknown[] }) =>
  JSON.parse((result.content[0] as { text: string }).text);

describe('redis_scan_keys', () => {
  it('takes a canonical index, a cursor as text, a bounded pattern and a limit of 1 to 1000', () => {
    const ok = { connectionId: 'r1', dbName: '0' };
    expect(schema.safeParse(ok).success).toBe(true);
    expect(schema.safeParse({ connectionId: 'r1' }).success).toBe(false);
    for (const dbName of ['00', '+1', '1 ', '65536', '99999', '-1']) {
      expect(schema.safeParse({ ...ok, dbName }).success).toBe(false);
    }
    for (const cursor of ['-1', '01', '1.5']) {
      expect(schema.safeParse({ ...ok, cursor }).success).toBe(false);
    }
    expect(schema.safeParse({ ...ok, cursor: '18446744073709551615' }).success).toBe(true);
    expect(schema.safeParse({ ...ok, pattern: 'a'.repeat(4097) }).success).toBe(false);
    expect(schema.safeParse({ ...ok, pattern: 'a'.repeat(4096) }).success).toBe(true);
    for (const limit of [0, 1001, 1.5]) {
      expect(schema.safeParse({ ...ok, limit }).success).toBe(false);
    }
    expect(schema.safeParse({ ...ok, type: 'two words' }).success).toBe(false);
    expect(schema.safeParse({ ...ok, type: 'MBbloom--' }).success).toBe(true);
    expect(schema.safeParse({ ...ok, extra: 1 }).success).toBe(false);
  });

  it('runs one scan with the tool bounds and the COUNT cap, and maps the page', async () => {
    const { catalog, calls } = catalogOf({
      keys: [
        Buffer.from('user:1').toString('base64'),
        Buffer.from([0x00, 0xff]).toString('base64')
      ],
      cursor: '1234',
      ended: 'keys',
      calls: 4,
      elapsedMs: 31
    });
    const answer = json(
      (await scanRedisKeys(catalog, {
        connectionId: 'r1',
        dbName: '3',
        pattern: 'user:*',
        type: 'hash',
        limit: 50
      })) as never
    );
    expect(calls[0]?.request).toMatchObject({
      connectionId: 'r1',
      database: 3,
      pattern: 'user:*',
      type: 'hash',
      cursor: '0'
    });
    expect(calls[0]?.options).toEqual({
      bounds: { keyBytes: 256 * 1024, calls: 200, ms: 2000, newKeys: 50 },
      countCap: 100,
      keyCost: listedKeyBytes
    });
    expect(answer).toEqual({
      providerId: 'redis',
      connectionId: 'r1',
      dbName: '3',
      keys: [{ key: 'user:1' }, { keyBase64: 'AP8=' }],
      count: 2,
      cursor: '1234',
      done: false,
      ended: 'keys',
      calls: 4,
      elapsedMs: 31,
      notes: [
        'The TYPE filter reads each batch first and filters it, so a rare type gives empty batches.',
        'SCAN can return a key more than once across calls. Keep each key once.'
      ]
    });
  });

  it('defaults to every key from cursor 0 with 200 keys, and says an empty batch goes on', async () => {
    const { catalog, calls } = catalogOf({ cursor: '77', ended: 'calls' });
    const answer = json(
      (await scanRedisKeys(catalog, { connectionId: 'r1', dbName: '0' })) as never
    );
    expect(calls[0]?.request).toMatchObject({ pattern: '', cursor: '0' });
    expect(calls[0]?.options).toMatchObject({ bounds: { newKeys: 200 } });
    expect(calls[0]?.request).not.toHaveProperty('type');
    expect(answer).toMatchObject({
      done: false,
      notes: ['No keys in this batch. Call again with this cursor.']
    });
    const done = json(
      (await scanRedisKeys(catalogOf().catalog, { connectionId: 'r1', dbName: '0' })) as never
    );
    expect(done).toMatchObject({ done: true, cursor: '0', notes: [] });
  });

  it('the worst page the bounds allow stays under the 1 MiB budget', async () => {
    // 256 KiB of key bytes, then one call of 100 keys of 2 KiB: quotes, and bytes as base64.
    const quotes = Buffer.from('"'.repeat(2048)).toString('base64');
    const binary = Buffer.alloc(2048, 0xff).toString('base64');
    const keys = Array.from({ length: 128 + 100 }, (_, i) => (i % 2 === 0 ? quotes : binary));
    const result = await scanRedisKeys(catalogOf({ keys, cursor: '9' }).catalog, {
      connectionId: 'r1',
      dbName: '0',
      limit: 1000
    });
    expect(result.isError).toBeFalsy();
    const size = Buffer.byteLength((result.content[0] as { text: string }).text);
    expect(size).toBeLessThan(MCP_RESULT_BUDGET_BYTES);
  });

  it('a key over 2 KiB costs the 256 bytes it lists, and 1,000 of them stay under the budget', async () => {
    expect([listedKeyBytes(2048), listedKeyBytes(2049), listedKeyBytes(1024 * 1024)]).toEqual([
      2048, 256, 256
    ]);
    // 1,000 keys cost 250 KiB, under the 256 KiB bound: the limit ends the page, not the bytes.
    expect(1000 * listedKeyBytes(4096)).toBeLessThan(256 * 1024);
    const keys = Array.from({ length: 1000 }, (_, i) => {
      const key = Buffer.alloc(4096, 0xff);
      key.writeUInt32BE(i);
      return key.toString('base64');
    });
    const result = await scanRedisKeys(catalogOf({ keys, cursor: '9' }).catalog, {
      connectionId: 'r1',
      dbName: '0',
      limit: 1000
    });
    expect(result.isError).toBeFalsy();
    expect(Buffer.byteLength((result.content[0] as { text: string }).text)).toBeLessThan(
      MCP_RESULT_BUDGET_BYTES
    );
  });

  it('refuses a page over the budget rather than cut its keys', async () => {
    const keys = Array.from({ length: 1000 }, () =>
      Buffer.from('"'.repeat(2048)).toString('base64')
    );
    const result = await scanRedisKeys(catalogOf({ keys }).catalog, {
      connectionId: 'r1',
      dbName: '0'
    });
    expect(result.isError).toBe(true);
    expect((result.content[0] as { text: string }).text).toContain('lower limit');
  });

  it("a server's failure keeps its words", async () => {
    const catalog: McpRedisScanCatalog = {
      scan: async () => {
        throw Object.assign(new Error('NOPERM this user has no permissions'), {
          code: 'REDIS_ERROR'
        });
      }
    };
    expect(
      json((await scanRedisKeys(catalog, { connectionId: 'r1', dbName: '0' })) as never)
    ).toEqual({
      status: 'error',
      code: 'REDIS_ERROR',
      message: 'Failed to scan the keys: NOPERM this user has no permissions'
    });
  });

  it('the gate keeps the Redis tool to Redis connections, and other tools off them', async () => {
    const engines: Record<string, string> = { r: 'redis', p: 'postgresql', m: 'mongodb' };
    const refuse = (name: string, connectionId: string) =>
      providerRefusal(async (id) => engines[id], name, { connectionId });
    expect(await refuse('redis_scan_keys', 'r')).toBeNull();
    expect((await refuse('redis_scan_keys', 'p'))?.message).toBe(
      'redis_scan_keys is a Redis tool, and connection p is a postgresql connection.'
    );
    expect((await refuse('redis_scan_keys', 'm'))?.message).toBe(
      'redis_scan_keys is a Redis tool, and connection m is a mongodb connection.'
    );
    // query_execute serves a Redis connection; workspace_open does not.
    expect(await refuse('query_execute', 'r')).toBeNull();
    expect((await refuse('workspace_open', 'r'))?.message).toBe(
      'workspace_open does not serve a redis connection in this version.'
    );
    expect((await refuse('postgresql_map_get', 'r'))?.message).toBe(
      'postgresql_map_get is a PostgreSQL tool, and connection r is a redis connection.'
    );
  });
});
