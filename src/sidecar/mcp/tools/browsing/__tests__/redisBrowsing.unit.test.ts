import { describe, expect, it } from 'bun:test';
import type { RedisDatabasePage, RedisDatabaseRequest } from '@shared/providers/redis/redisCatalog';
import { mcpFeaturesOf } from '@sidecar/mcp/access/mcpProviders';
import {
  describeRedisResource,
  listRedisResources,
  type McpRedisListing,
  REDIS_INDEX_TEXT,
  REDIS_NO_LISTING_TEXT,
  redisFailure,
  redisIndexOf
} from '@sidecar/mcp/tools/browsing/redisBrowsing';
import { PasswordRequiredError } from '@sidecar/providers/profile/sessionPasswords';

/**
 * The Redis arms of resource_list and resource_describe: the databases live, filtered by the
 * scope, with no index the scope hides; nothing under a database; a describe from the cache only;
 * the words of each refusal.
 */

const item = (name: string, keys: number, source: 'info' | 'dbsize' | 'none') =>
  ({
    id: `pr:${name}`,
    locator: { version: 1, providerId: 'redis', kind: 'database', database: Number(name) },
    kind: 'database',
    name,
    parentKey: 'root',
    hasChildren: true,
    metadata: { keys, expires: source === 'info' ? 2 : 0, source }
  }) as RedisDatabasePage['items'][number];

const page = (items: RedisDatabasePage['items']): RedisDatabasePage =>
  ({
    providerId: 'redis',
    items,
    databases: 16,
    databasesAssumed: false,
    own: 0,
    counts: 'info',
    counted: 16,
    cut: false,
    factsKnown: true,
    observedAt: 1,
    complete: true,
    coverage: 'complete',
    listedAt: 1
  }) as RedisDatabasePage;

function catalogOf(answer: RedisDatabasePage | Error) {
  const calls: RedisDatabaseRequest[] = [];
  const catalog: McpRedisListing = {
    listDatabases: async (request) => {
      calls.push(request);
      if (answer instanceof Error) throw answer;
      return answer;
    }
  };
  return { catalog, calls };
}

const json = (result: { content: { text: string }[] }) => JSON.parse(result.content[0]?.text ?? '');

describe('Redis in MCP', () => {
  it('serves the catalog feature only', () => {
    expect(mcpFeaturesOf('redis')).toEqual(['catalog']);
  });

  it('resource_list reads the databases live and maps each, with null counts nothing read', async () => {
    const { catalog, calls } = catalogOf(
      page([item('0', 12, 'info'), item('3', 5, 'dbsize'), item('7', 0, 'none')])
    );
    const answer = await listRedisResources(catalog, { connectionId: 'r1' }, (names) => names);
    expect(calls).toEqual([{ connectionId: 'r1', providerId: 'redis', refresh: true }]);
    expect(json(answer as never)).toEqual({
      providerId: 'redis',
      parent: null,
      items: [
        { name: '0', kind: 'database', keys: 12, expires: 2, countSource: 'info' },
        { name: '3', kind: 'database', keys: 5, expires: null, countSource: 'dbsize' },
        { name: '7', kind: 'database', keys: null, expires: null, countSource: 'none' }
      ],
      nextToken: null,
      cut: false
    });
  });

  it('names no index the scope hides: not the profile own, not a count', async () => {
    const { catalog } = catalogOf(page([item('0', 12, 'info'), item('1', 4, 'info')]));
    const answer = json(
      (await listRedisResources(catalog, { connectionId: 'r1' }, (names) =>
        names.filter((name) => name === '1')
      )) as never
    );
    expect(answer.items.map((each: { name: string }) => each.name)).toEqual(['1']);
    const text = JSON.stringify(answer);
    for (const field of ['own', 'databases', 'counted', '"0"']) expect(text).not.toContain(field);
  });

  it('lists nothing under a database, and reads nothing for it', async () => {
    const { catalog, calls } = catalogOf(page([]));
    const answer = await listRedisResources(
      catalog,
      { connectionId: 'r1', dbName: '0' },
      (names) => names
    );
    expect([answer.isError, (answer.content[0] as { text: string }).text]).toEqual([
      true,
      REDIS_NO_LISTING_TEXT
    ]);
    expect(calls).toEqual([]);
  });

  it('resource_describe reads the cache only, with the counts or cached false', async () => {
    const { catalog, calls } = catalogOf(page([item('2', 9, 'info')]));
    const known = json(
      (await describeRedisResource(catalog, { connectionId: 'r1', dbName: '2' }, [
        'catalog'
      ])) as never
    );
    expect(known).toEqual({
      kind: 'database',
      providerId: 'redis',
      connectionId: 'r1',
      database: '2',
      cached: true,
      keys: 9,
      expires: 2,
      countSource: 'info',
      capabilities: ['catalog']
    });
    const unknown = json(
      (await describeRedisResource(catalog, { connectionId: 'r1', dbName: '5' }, [])) as never
    );
    expect(unknown).toMatchObject({ cached: false });
    expect(unknown).not.toHaveProperty('keys');
    expect(calls.every((call) => call.refresh === false)).toBe(true);
    expect(calls).toHaveLength(2);
    // Before any listing the cache holds the profile's own database with no counts.
    const never = catalogOf({ ...page([item('2', 0, 'none')]), listedAt: null });
    expect(
      json(
        (await describeRedisResource(
          never.catalog,
          { connectionId: 'r1', dbName: '2' },
          []
        )) as never
      )
    ).toMatchObject({ cached: false });
  });

  it('refuses a dbName that is not one canonical index', async () => {
    const { catalog, calls } = catalogOf(page([]));
    for (const dbName of ['01', '+1', '-1', '65536', 'db0', '']) {
      const answer = await describeRedisResource(catalog, { connectionId: 'r1', dbName }, []);
      expect([answer.isError, (answer.content[0] as { text: string }).text]).toEqual([
        true,
        REDIS_INDEX_TEXT
      ]);
    }
    expect(calls).toEqual([]);
    expect([redisIndexOf('0'), redisIndexOf('65535'), redisIndexOf('99999')]).toEqual([
      0,
      65535,
      null
    ]);
  });

  it('a password the session lacks says so in fixed words; another error keeps its own', async () => {
    const asked = json(
      redisFailure('list the databases', new PasswordRequiredError('r1')) as never
    );
    expect(asked).toEqual({
      status: 'error',
      code: 'PASSWORD_REQUIRED',
      message: 'This Redis connection needs its password. Enter it in Monghoul first.'
    });
    const { catalog } = catalogOf(Object.assign(new Error('NOAUTH needed'), { code: 'X' }));
    const failed = json(
      (await listRedisResources(catalog, { connectionId: 'r1' }, (n) => n)) as never
    );
    expect(failed).toEqual({
      status: 'error',
      code: 'X',
      message: 'Failed to list the databases: NOAUTH needed'
    });
  });
});
