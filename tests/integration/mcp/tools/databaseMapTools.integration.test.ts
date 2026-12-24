import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { Client as MCPClient } from '@modelcontextprotocol/sdk/client/index.js';
import { isServiceUp, TEST_PORTS } from '@tests/helpers/servers/docker';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';
import { MongoClient, ObjectId } from 'mongodb';

/**
 * The three Database Map tools through a real MCP client, sharing one `DatabaseMapModel` with the
 * tRPC caller the way `app.ts` wires them: a scan an assistant starts is the scan the tab shows.
 */
const UP = await isServiceUp(TEST_PORTS.MONGODB_PLAIN);
const URI = `mongodb://localhost:${TEST_PORTS.MONGODB_PLAIN}`;
const DB = 'dbmap_mcp';

const textOf = (result: unknown): string =>
  ((result as { content: { text: string }[] }).content[0]?.text ?? '') as string;

describe.skipIf(!UP)('Database Map MCP tools', () => {
  let app: TestApp;
  let client: MCPClient;
  let connectionId: string;

  beforeAll(async () => {
    const mongo = new MongoClient(URI);
    await mongo.connect();
    const db = mongo.db(DB);
    await db.dropDatabase();
    const customers = Array.from({ length: 30 }, () => new ObjectId());
    await db.collection('customers').insertMany(customers.map((_id) => ({ _id })));
    await db.collection('orders').insertMany(customers.map((customerId) => ({ customerId })));
    await mongo.close();
  });
  afterAll(async () => {
    const mongo = new MongoClient(URI);
    await mongo.connect();
    await mongo.db(DB).dropDatabase();
    await mongo.close();
  });

  beforeEach(async () => {
    app = await createTestApp('database-map-mcp');
    connectionId = seedConnection(app, { name: 'plain', uri: URI });
    client = await app.connectMCP();
  });
  afterEach(() => app.cleanup());

  it('says there is no scan yet, and does not start one', async () => {
    const answer = JSON.parse(
      textOf(
        await client.callTool({ name: 'mongodb_map_get', arguments: { connectionId, dbName: DB } })
      )
    );
    expect(answer.note).toContain('No scan yet');
    expect(answer.relationships).toEqual([]);
    const map = await app.caller.databaseMap.get({ connectionId, dbName: DB });
    expect(map.scan).toBeNull();
  });

  it('scans, and the map it reads back has the reference with its $lookup', async () => {
    await client.callTool({ name: 'mongodb_map_scan', arguments: { connectionId, dbName: DB } });
    for (;;) {
      const map = await app.caller.databaseMap.get({ connectionId, dbName: DB });
      if (map.scan && map.scan.status !== 'running') break;
      await Bun.sleep(100);
    }
    const answer = JSON.parse(
      textOf(
        await client.callTool({
          name: 'mongodb_map_get',
          arguments: { connectionId, dbName: DB, collectionName: 'orders', includeFields: true }
        })
      )
    );
    const reference = answer.relationships.find(
      (r: { from: string }) => r.from === 'orders.customerId'
    );
    expect(reference).toMatchObject({ to: 'customers._id', tier: 'verified' });
    // MongoDB's answer has its own evidence words and no schema.
    expect(reference.evidence.some((line: string) => line.includes('No saved query'))).toBe(true);
    expect(
      answer.collections.some(
        (c: { schema?: unknown; partitions?: unknown }) =>
          c.schema !== undefined || c.partitions !== undefined
      )
    ).toBe(false);
    expect(reference.lookup).toEqual({
      from: 'customers',
      localField: 'customerId',
      foreignField: '_id',
      as: 'customer'
    });
    expect(
      answer.collections.find((c: { name: string }) => c.name === 'orders').fields.length
    ).toBeGreaterThan(0);
  });

  it('finds a join path, lists the findings, and stores a verdict with origin mcp', async () => {
    await client.callTool({ name: 'mongodb_map_scan', arguments: { connectionId, dbName: DB } });
    for (;;) {
      const map = await app.caller.databaseMap.get({ connectionId, dbName: DB });
      if (map.scan && map.scan.status !== 'running') break;
      await Bun.sleep(100);
    }
    const join = JSON.parse(
      textOf(
        await client.callTool({
          name: 'mongodb_map_join_path',
          arguments: {
            connectionId,
            dbName: DB,
            fromCollection: 'customers',
            toCollection: 'orders'
          }
        })
      )
    );
    expect(join.path).toHaveLength(1);
    expect(join.path[0]).toMatchObject({ from: 'orders.customerId', walked: 'reverse' });
    expect(join.pipeline).toContain("localField: '_id', foreignField: 'customerId'");

    const findings = JSON.parse(
      textOf(
        await client.callTool({
          name: 'mongodb_map_findings',
          arguments: { connectionId, dbName: DB }
        })
      )
    );
    // Nothing indexes orders.customerId in the seed.
    expect(findings.findings.map((f: { id: string }) => f.id)).toContain(
      'no-index:orders:customerId'
    );

    const confirmed = JSON.parse(
      textOf(
        await client.callTool({
          name: 'mongodb_map_set_verdict',
          arguments: {
            connectionId,
            dbName: DB,
            action: 'confirm',
            relationshipId: join.path[0].id
          }
        })
      )
    );
    expect(confirmed.relationship.verdict).toBe('confirmed');
    const map = await app.caller.databaseMap.get({ connectionId, dbName: DB });
    expect(map.relationships.find((r) => r.id === join.path[0].id)?.verdictOrigin).toBe('mcp');

    const added = JSON.parse(
      textOf(
        await client.callTool({
          name: 'mongodb_map_set_verdict',
          arguments: {
            connectionId,
            dbName: DB,
            action: 'add',
            fromCollection: 'orders',
            fromField: '_id',
            toCollection: 'customers',
            note: 'A test link'
          }
        })
      )
    );
    expect(added.relationship).toMatchObject({ origin: 'mcp', verdict: null });
  });

  it('opens one map tab per database, and focuses it the second time', async () => {
    const first = JSON.parse(
      textOf(
        await client.callTool({
          name: 'mongodb_map_open',
          arguments: { connectionId, dbName: DB }
        })
      )
    );
    const second = JSON.parse(
      textOf(
        await client.callTool({
          name: 'mongodb_map_open',
          arguments: { connectionId, dbName: DB, collectionName: 'orders' }
        })
      )
    );
    expect(second.tabId).toBe(first.tabId);
    expect(second.message).toContain('already open');
    const tab = await app.caller.tab.get({ id: first.tabId });
    expect(tab).toMatchObject({ type: 'database-map', dbName: DB, origin: 'mcp' });
  });
});
