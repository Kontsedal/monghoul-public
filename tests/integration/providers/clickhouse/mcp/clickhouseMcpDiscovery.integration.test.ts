import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { ClickhouseProfileInput } from '@shared/providers/clickhouse/clickhouseProfile';
import { callTool } from '@tests/helpers/app/mcpV2';
import {
  CH_FIXTURE_DATABASE,
  CH_FIXTURE_USERS,
  CH_SERVER_NAMES,
  CH_SERVERS,
  type ChFixtureServer,
  chFixtureHost,
  clickhouseFixtureUp
} from '@tests/helpers/servers/clickhouseFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * MCP discovers ClickHouse on the fixture: `server_info` names the catalog, `resource_list` lists
 * the databases and a database's objects with locators, `resource_describe` reads a table's keys
 * and columns and no row, the scope keeps a database out, a MongoDB tool refuses a ClickHouse
 * connection, and `workspace_open` opens a draft that runs nothing. Run with `bun run
 * test:clickhouse`.
 */

const up = await clickhouseFixtureUp();
const host = up ? chFixtureHost() : '127.0.0.1';

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`ch-mcp-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

async function profile(server: ChFixtureServer): Promise<string> {
  const input: ClickhouseProfileInput = {
    providerId: 'clickhouse',
    name: `ch-mcp-${Math.random().toString(36).slice(2, 6)}`,
    color: null,
    storeResultDocs: null,
    writeProtection: null,
    savePassword: true,
    config: {
      version: 1,
      host,
      port: CH_SERVERS[server].port,
      database: CH_FIXTURE_DATABASE,
      username: CH_FIXTURE_USERS.reader.user,
      tls: { mode: 'disable' },
      connectTimeoutMs: 5000,
      queryTimeoutMs: 30_000,
      resultCap: 1000,
      accessMode: 'read-only'
    },
    secrets: {
      password: { action: 'set', value: CH_FIXTURE_USERS.reader.password, persist: true },
      sshPassword: { action: 'keep' }
    }
  };
  return (await app.caller.providerProfiles.create({ profile: input })).id;
}

const EVENTS = {
  version: 1,
  providerId: 'clickhouse',
  kind: 'table',
  database: CH_FIXTURE_DATABASE,
  name: 'events'
} as const;

describe.skipIf(!up)('MCP discovers ClickHouse', () => {
  for (const server of CH_SERVER_NAMES) {
    it(`${server}: the provider, the profile, the databases, the objects and a table's keys`, async () => {
      const connectionId = await profile(server);
      const mcp = await app.connectMCP();
      const info = await callTool(mcp, 'server_info');
      expect(info.json.providers).toContainEqual(
        expect.objectContaining({ id: 'clickhouse', features: ['catalog', 'databaseMap'] })
      );
      const profiles = await callTool(mcp, 'profile_list');
      const listed = (profiles.json as Array<Record<string, unknown>>).find(
        (row) => row['id'] === connectionId
      );
      expect(listed).toMatchObject({ id: connectionId, providerId: 'clickhouse' });
      expect(JSON.stringify(listed)).not.toContain(CH_FIXTURE_USERS.reader.password);

      const databases = await callTool(mcp, 'resource_list', { connectionId });
      expect(databases.isError).toBe(false);
      const databaseNames = databases.json.items.map((item: { name: string }) => item.name);
      expect(databaseNames).toContain(CH_FIXTURE_DATABASE);
      // No system database unless asked.
      expect(databaseNames).not.toContain('system');
      // The listing filled the cache that the AI Access picker reads.
      expect(
        await app.caller.providerCatalog.listCachedDatabases({ providerId: 'clickhouse' })
      ).toContainEqual({ connectionId, name: CH_FIXTURE_DATABASE });
      const withSystem = await callTool(mcp, 'resource_list', { connectionId, showSystem: true });
      expect(withSystem.json.items.map((item: { name: string }) => item.name)).toContain('system');

      const objects = await callTool(mcp, 'resource_list', {
        connectionId,
        dbName: CH_FIXTURE_DATABASE
      });
      expect(objects.isError).toBe(false);
      const kinds = new Map(
        objects.json.items.map((item: { name: string; kind: string }) => [item.name, item.kind])
      );
      expect(kinds.get('events')).toBe('table');
      expect(kinds.get('big_buyers')).toBe('view');
      expect(kinds.get('daily_counts_mv')).toBe('materialized-view');
      expect(kinds.get('user_names')).toBe('dictionary');
      const events = objects.json.items.find((item: { name: string }) => item.name === 'events');
      expect(events.locator).toEqual(EVENTS);

      const described = await callTool(mcp, 'resource_describe', {
        connectionId,
        locator: events.locator
      });
      expect(described.isError).toBe(false);
      expect(described.json).toMatchObject({
        kind: 'table',
        providerId: 'clickhouse',
        capabilities: ['catalog', 'databaseMap'],
        description: { engine: 'MergeTree', keys: { sorting: 'kind, user_id, event_time' } }
      });
      expect(
        described.json.description.columns.map((column: { name: string }) => column.name)
      ).toContain('user_id');
      // The catalog only: no row of the table.
      expect(described.json.description).not.toHaveProperty('rows');
      // A database by its name alone needs no server read.
      const database = await callTool(mcp, 'resource_describe', {
        connectionId,
        dbName: CH_FIXTURE_DATABASE
      });
      expect(database.json).toMatchObject({
        kind: 'database',
        locator: { providerId: 'clickhouse', kind: 'database', database: CH_FIXTURE_DATABASE }
      });
    });
  }

  it('refuses a schema, a collection, a MongoDB tool and a database that is not there', async () => {
    const connectionId = await profile('ch268');
    const mcp = await app.connectMCP({ enableAll: true });
    const schema = await callTool(mcp, 'resource_list', {
      connectionId,
      dbName: CH_FIXTURE_DATABASE,
      schema: 'public'
    });
    expect(schema.isError).toBe(true);
    expect(schema.text).toContain('schema is not a ClickHouse level');
    const collection = await callTool(mcp, 'resource_describe', {
      connectionId,
      dbName: CH_FIXTURE_DATABASE,
      collectionName: 'events'
    });
    expect(collection.isError).toBe(true);
    expect(collection.text).toContain('collectionName for a MongoDB one');
    const mongo = await callTool(mcp, 'mongodb_collection_stats', {
      connectionId,
      dbName: CH_FIXTURE_DATABASE,
      collectionName: 'events'
    });
    expect(mongo.isError).toBe(true);
    expect(mongo.text).toContain('CAPABILITY_UNAVAILABLE');
    expect(mongo.text).toContain('is a MongoDB tool');
    const missing = await callTool(mcp, 'resource_list', { connectionId, dbName: 'no_such_db' });
    expect(missing.isError).toBe(true);
    expect(missing.text).toContain('Failed to list the catalog');
  });

  it('keeps a database out of scope out of discovery and drafts', async () => {
    const connectionId = await profile('ch268');
    await app.caller.mcp.updateSettings({
      scope: { mode: 'selected', connections: [{ connectionId, databases: ['another'] }] }
    });
    const mcp = await app.connectMCP();
    const databases = await callTool(mcp, 'resource_list', { connectionId });
    expect(databases.json.items.map((item: { name: string }) => item.name)).not.toContain(
      CH_FIXTURE_DATABASE
    );
    const objects = await callTool(mcp, 'resource_list', {
      connectionId,
      dbName: CH_FIXTURE_DATABASE
    });
    expect(objects.text).toContain('Out of MCP scope');
    // A locator names its database: the scope reads it when no dbName is given.
    const described = await callTool(mcp, 'resource_describe', { connectionId, locator: EVENTS });
    expect(described.text).toContain('Out of MCP scope');
    const opened = await callTool(mcp, 'workspace_open', {
      connectionId,
      dbName: CH_FIXTURE_DATABASE,
      code: 'SELECT 1'
    });
    expect(opened.text).toContain('Out of MCP scope');
  });

  it('workspace_open opens a ClickHouse draft that runs nothing, and workspace_update edits it', async () => {
    const connectionId = await profile('ch268');
    const mcp = await app.connectMCP({ enableAll: true });
    const refused = await callTool(mcp, 'workspace_open', {
      connectionId,
      dbName: CH_FIXTURE_DATABASE,
      schema: 'public',
      code: 'SELECT 1'
    });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain('schema is not a ClickHouse level');
    const opened = await callTool(mcp, 'workspace_open', {
      connectionId,
      dbName: CH_FIXTURE_DATABASE,
      code: 'SELECT count() FROM events',
      title: 'Events'
    });
    expect(opened.isError).toBe(false);
    const tabId = opened.json.id as string;
    const tab = await app.caller.tab.get({ id: tabId });
    expect(tab).toMatchObject({
      type: 'provider-query',
      providerId: 'clickhouse',
      origin: 'mcp',
      request: { database: CH_FIXTURE_DATABASE, schema: null, text: 'SELECT count() FROM events' }
    });
    expect(tab?.type === 'provider-query' && tab.result).toBeFalsy();
    const revision = tab?.type === 'provider-query' ? tab.requestRevision : 0;
    const updated = await callTool(mcp, 'workspace_update', {
      tabId,
      code: 'SELECT 2',
      expectedRevision: revision
    });
    expect(updated.json).toMatchObject({ updated: true, revision: revision + 1 });
    // A stale revision writes nothing.
    const stale = await callTool(mcp, 'workspace_update', {
      tabId,
      code: 'SELECT 3',
      expectedRevision: revision
    });
    expect(stale.json).toMatchObject({ code: 'REQUEST_CONFLICT', currentCode: 'SELECT 2' });
    const after = await app.caller.tab.get({ id: tabId });
    expect(after?.type === 'provider-query' && after.request.text).toBe('SELECT 2');
  });
});
