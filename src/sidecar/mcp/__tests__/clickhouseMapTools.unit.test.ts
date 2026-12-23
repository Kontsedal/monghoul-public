import { describe, expect, it, mock } from 'bun:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { DatabaseMap, DatabaseMapRelationship } from '@shared/databaseMap/databaseMap';
import { defaultMCPScope } from '@shared/mcp/mcpScope';
import type { MapProvider } from '@sidecar/databaseMap/mapProvider';
import { createMCPServer, type MCPDependencies } from '@sidecar/mcp/mcpServer';

/**
 * ClickHouse's six map tools with a fake map provider: the dialect reads the provider, writes each
 * line's join and a path's join in ClickHouse's quoting in the map's database, starts a Scan and
 * adds a line through the provider. The live suite (`clickhouseMapMcp.integration.test.ts`) runs them on the
 * fixture.
 */

const LINE: DatabaseMapRelationship = {
  id: 'likely:events:user_id:users:id',
  source: { collection: 'events', path: 'user_id', columns: ['user_id'] },
  target: { collection: 'users', path: 'id', columns: ['id'] },
  tier: 'likely',
  score: 60,
  evidence: null,
  verdict: null,
  origin: 'scan',
  updatedAt: '2026-10-24T00:00:00.000Z'
};

const MAP = {
  connectionId: 'ch1',
  dbName: 'my db',
  providerId: 'clickhouse',
  collections: [
    { name: 'events', kind: 'table', status: 'done', fields: [] },
    { name: 'users', kind: 'table', status: 'done', fields: [] }
  ],
  relationships: [LINE],
  findings: [],
  scan: {
    id: 'catalog:x',
    status: 'finished',
    options: {},
    startedAt: 'x',
    finishedAt: 'x',
    elapsedMs: 0,
    progress: { collectionsDone: 2, collectionsTotal: 2 },
    budget: { valuesChecked: 0, valuesBudget: 0, commands: 3 },
    found: { verified: 0, likely: 1 },
    gaps: [],
    remaining: 0
  },
  scannedAt: 'x'
} as unknown as DatabaseMap;

function connectWith(provider: Partial<MapProvider>) {
  const deps = {
    mcpSettings: {
      get: () => ({
        scope: defaultMCPScope(),
        toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' },
        blockedCategories: [],
        blockedTools: []
      })
    },
    mcpActivityModel: { record: mock(async () => null), resolve: async () => null },
    queryRunCoordinator: { registry: { generation: 'G' } },
    profileService: { providerOf: async () => 'clickhouse' },
    clickhouseMap: provider
  } as unknown as MCPDependencies;
  return deps;
}

async function connect(provider: Partial<MapProvider>) {
  const server = createMCPServer(connectWith(provider));
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0.0.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  await client.callTool({ name: 'enable_tools', arguments: { categories: ['*'] } });
  return client;
}

const json = (raw: unknown) =>
  JSON.parse(((raw as { content: Array<{ text?: string }> }).content[0]?.text ?? '') || '{}');

describe("ClickHouse's map tools", () => {
  it("reads the map and writes each line's join in the map's database", async () => {
    const client = await connect({ map: async () => MAP });
    const answer = json(
      await client.callTool({
        name: 'clickhouse_map_get',
        arguments: { connectionId: 'ch1', dbName: 'my db' }
      })
    );
    expect(answer.relationships).toEqual([
      expect.objectContaining({
        from: 'events.user_id',
        to: 'users.id',
        tier: 'likely',
        join: 'SELECT *\nFROM `my db`.`events` AS t0\nJOIN `my db`.`users` AS t1 ON t0.`user_id` = t1.`id`\nLIMIT 100'
      })
    ]);
    const path = json(
      await client.callTool({
        name: 'clickhouse_map_join_path',
        arguments: {
          connectionId: 'ch1',
          dbName: 'my db',
          fromCollection: 'users',
          toCollection: 'events'
        }
      })
    );
    expect(path.sql).toBe(
      'SELECT *\nFROM `my db`.`users` AS t0\nJOIN `my db`.`events` AS t1 ON t0.`id` = t1.`user_id`\nLIMIT 100'
    );
  });

  it('starts a Scan and adds a line through the provider', async () => {
    const startScan = mock(async (_target: unknown, _input: unknown) => ({
      scanId: 's1',
      alreadyRunning: false
    }));
    const addLine = mock(async () => ({ ...LINE, id: 'added', origin: 'mcp' }) as never);
    const client = await connect({ map: async () => MAP, startScan, addLine });
    const scan = json(
      await client.callTool({
        name: 'clickhouse_map_scan',
        arguments: { connectionId: 'ch1', dbName: 'my db', sampleSize: 50 }
      })
    );
    expect(scan).toMatchObject({ scanId: 's1', alreadyRunning: false });
    expect(startScan).toHaveBeenCalledTimes(1);
    expect(startScan.mock.calls[0]?.[1]).toMatchObject({ options: { sampleSize: 50 } });
    const added = json(
      await client.callTool({
        name: 'clickhouse_map_set_verdict',
        arguments: {
          connectionId: 'ch1',
          dbName: 'my db',
          action: 'add',
          fromCollection: 'events',
          fromField: 'user_id',
          toCollection: 'users',
          toField: 'id'
        }
      })
    );
    expect(added.relationship).toMatchObject({ id: 'added' });
    expect(addLine).toHaveBeenCalledWith(
      expect.objectContaining({
        target: { connectionId: 'ch1', dbName: 'my db' },
        source: { collection: 'events', path: 'user_id' },
        end: { collection: 'users', path: 'id' },
        origin: 'mcp'
      })
    );
  });
});
