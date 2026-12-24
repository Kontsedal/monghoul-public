import { describe, expect, it } from 'bun:test';
import type {
  ClickhouseCatalogItem,
  ClickhouseCatalogPage
} from '@shared/providers/clickhouse/clickhouseCatalog';
import { providerRefusal } from '@sidecar/mcp/access/mcpProviderGate';
import { mcpFeaturesOf } from '@sidecar/mcp/access/mcpProviders';
import {
  describeClickhouseResource,
  listClickhouseResources,
  type McpClickhouseCatalog
} from '@sidecar/mcp/tools/browsing/clickhouseBrowsing';

/**
 * MCP's ClickHouse discovery and the gate of each engine's tools, with a fake catalog: the
 * listing's parent, its page token and scope filter, the refusals, a database locator that reads
 * nothing, and which tools serve which engine.
 */

const database = (name: string): ClickhouseCatalogItem => ({
  id: `pr:${name}`,
  locator: { version: 1, providerId: 'clickhouse', kind: 'database', database: name },
  kind: 'database',
  name,
  parentKey: 'root',
  hasChildren: true,
  metadata: { kind: 'database', engine: 'Atomic', comment: '', system: false }
});

function fakeCatalog(items: ClickhouseCatalogItem[], failure?: Error) {
  const calls: unknown[] = [];
  const described: unknown[] = [];
  const catalog: McpClickhouseCatalog = {
    listChildren: (async (request: unknown) => {
      calls.push(request);
      if (failure) throw failure;
      return {
        providerId: 'clickhouse',
        items,
        nextToken: 'next-1',
        observedAt: 0,
        complete: false,
        coverage: 'partial',
        listedAt: 0
      } satisfies ClickhouseCatalogPage;
    }) as McpClickhouseCatalog['listChildren'],
    describe: (async (_id: string, locator: unknown) => {
      described.push(locator);
      return { engine: 'MergeTree' };
    }) as unknown as McpClickhouseCatalog['describe']
  };
  return { catalog, calls, described };
}

const json = (answer: { content: unknown[] }) =>
  JSON.parse((answer.content[0] as { text?: string } | undefined)?.text ?? '');

describe("MCP's ClickHouse listing", () => {
  it('lists the databases in scope, with the page token, refresh and system flag', async () => {
    const { catalog, calls } = fakeCatalog([database('shop'), database('secret')]);
    const answer = await listClickhouseResources(
      catalog,
      { connectionId: 'c1', pageToken: 'tok', showSystem: true },
      (names) => names.filter((name) => name !== 'secret')
    );
    expect(json(answer)).toMatchObject({
      providerId: 'clickhouse',
      parent: null,
      nextToken: 'next-1',
      items: [{ name: 'shop', kind: 'database', engine: 'Atomic' }]
    });
    expect(calls).toEqual([
      {
        connectionId: 'c1',
        providerId: 'clickhouse',
        parent: null,
        pageSize: 200,
        nextToken: 'tok',
        refresh: true,
        showSystem: true
      }
    ]);
  });

  it("lists a database's objects with its locator as the parent; the scope filters only the root", async () => {
    const { catalog, calls } = fakeCatalog([database('x')]);
    const answer = await listClickhouseResources(
      catalog,
      { connectionId: 'c1', dbName: 'shop' },
      () => []
    );
    expect(json(answer).items).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      parent: { version: 1, providerId: 'clickhouse', kind: 'database', database: 'shop' },
      showSystem: false
    });
  });

  it('refuses an empty database name, and answers a failure with its code', async () => {
    const { catalog, calls } = fakeCatalog([]);
    const empty = await listClickhouseResources(
      catalog,
      { connectionId: 'c1', dbName: '' },
      (n) => n
    );
    expect(empty.isError).toBe(true);
    expect(calls).toHaveLength(0);
    const failure = Object.assign(new Error('no database'), { code: 'CATALOG_NOT_FOUND' });
    const failed = await listClickhouseResources(
      fakeCatalog([], failure).catalog,
      { connectionId: 'c1', dbName: 'gone' },
      (n) => n
    );
    expect(failed.isError).toBe(true);
    expect(json(failed)).toEqual({
      status: 'error',
      code: 'CATALOG_NOT_FOUND',
      message: 'Failed to list the catalog: no database'
    });
  });
});

describe("MCP's ClickHouse description", () => {
  it('a database locator reads nothing; an object is described; another engine is refused', async () => {
    const { catalog, described } = fakeCatalog([]);
    const db = await describeClickhouseResource(
      catalog,
      {
        connectionId: 'c1',
        locator: { version: 1, providerId: 'clickhouse', kind: 'database', database: 'shop' }
      },
      ['catalog']
    );
    expect(json(db)).toMatchObject({ kind: 'database', capabilities: ['catalog'] });
    expect(described).toHaveLength(0);
    const table = {
      version: 1,
      providerId: 'clickhouse',
      kind: 'table',
      database: 'shop',
      name: 't'
    };
    const object = await describeClickhouseResource(
      catalog,
      { connectionId: 'c1', locator: table },
      []
    );
    expect(json(object)).toMatchObject({ kind: 'table', description: { engine: 'MergeTree' } });
    expect(described).toEqual([table]);
    const postgres = await describeClickhouseResource(
      catalog,
      { connectionId: 'c1', locator: { ...table, providerId: 'postgresql', schema: 'public' } },
      []
    );
    expect(postgres.isError).toBe(true);
  });
});

describe('the tools each engine serves', () => {
  const providers: Record<string, string> = { m: 'mongodb', p: 'postgresql', c: 'clickhouse' };
  const refusal = (name: string, connectionId: string) =>
    providerRefusal(async (id) => providers[id], name, { connectionId });

  it('MCP serves the features of ClickHouse its tools serve, and every feature of the others', () => {
    expect(mcpFeaturesOf('clickhouse')).toEqual(['catalog', 'databaseMap']);
    expect(mcpFeaturesOf('postgresql')).toEqual(['catalog', 'databaseMap']);
    expect(mcpFeaturesOf('redis')).toEqual(['catalog']);
  });

  it('a ClickHouse connection takes the drafts, the reads and the discovery tools, and no other', async () => {
    expect(await refusal('workspace_open', 'c')).toBeNull();
    expect(await refusal('resource_list', 'c')).toBeNull();
    expect(await refusal('resource_describe', 'c')).toBeNull();
    expect(await refusal('query_execute', 'c')).toBeNull();
    // A common tool that does not serve ClickHouse yet says so.
    expect(await refusal('favorite_save', 'c')).toMatchObject({
      code: 'CAPABILITY_UNAVAILABLE',
      message: 'favorite_save does not serve a clickhouse connection in this version.'
    });
    expect(await refusal('mongodb_collection_stats', 'c')).toMatchObject({
      message:
        'mongodb_collection_stats is a MongoDB tool, and connection c is a clickhouse connection.'
    });
    expect(await refusal('postgresql_map_get', 'c')).toMatchObject({
      message:
        'postgresql_map_get is a PostgreSQL tool, and connection c is a clickhouse connection.'
    });
  });

  it("each engine's tool refuses a MongoDB connection; PostgreSQL keeps its tools", async () => {
    expect(await refusal('postgresql_map_get', 'm')).toMatchObject({
      message: 'postgresql_map_get is a PostgreSQL tool, and connection m is a mongodb connection.'
    });
    expect(await refusal('clickhouse_map_get', 'm')).toMatchObject({
      message: 'clickhouse_map_get is a ClickHouse tool, and connection m is a mongodb connection.'
    });
    expect(await refusal('mongodb_collection_stats', 'm')).toBeNull();
    for (const name of ['query_execute', 'pin_set', 'favorite_save', 'postgresql_map_scan']) {
      expect(await refusal(name, 'p')).toBeNull();
    }
    expect(await refusal('mongodb_collection_stats', 'p')).toMatchObject({
      message:
        'mongodb_collection_stats is a MongoDB tool, and connection p is a postgresql connection.'
    });
  });
});
