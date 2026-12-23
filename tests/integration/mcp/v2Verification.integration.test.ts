/**
 * The 2.0 MCP acceptance cases no other suite covers:
 *
 *  - Every v2 tool that names a connection refuses one outside the scope, before any work, and
 *    AI Activity records the refusal as `denied_scope`.
 *  - `query_execute` with no operation ID is refused at input.
 *  - A result the store does not keep reads as suppressed by `result_get`, and `tab_get` gives no
 *    rows, once the app no longer holds them.
 *  - On a connection of a test-only provider that implements no MongoDB feature, every tool
 *    answers before any MongoDB client opens.
 *  - A profile created over MCP keeps its password out of every answer, out of AI Activity and out
 *    of the store's plain text.
 *  - No tool schema or workspace answer names an edit token or a v1 tool.
 *  - A recovered session's handshake takes the client's protocol version, as a fresh one does.
 */
import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  DEFAULT_NEGOTIATED_PROTOCOL_VERSION,
  LATEST_PROTOCOL_VERSION,
  SUPPORTED_PROTOCOL_VERSIONS
} from '@modelcontextprotocol/sdk/types.js';
import { retiredToolGuidance, V1_TOOL_MAP } from '@shared/mcp/mcpToolNames';
import { toMongoProfileInput } from '@shared/providers/mongodb/mongoProfileInput';
import { recoveryProtocolVersion } from '@sidecar/mcp/transport/transport';
import { providerRegistry } from '@sidecar/providers/providerRegistry';
import { forgetSessionResult } from '@sidecar/workspace/tabs/sessionResults';
import { callTool, executeQuery, newOperationId, placeholderFor } from '@tests/helpers/app/mcpV2';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';
import { MongoClient } from 'mongodb';

const URI = 'mongodb://localhost:27025';
const DB = 'monghoul_mcp_v2_verification';

interface ToolSchema {
  properties?: Record<string, { type?: string; enum?: unknown[]; pattern?: string }>;
  required?: string[];
}

describe('MCP 2.0 verification', () => {
  let app: TestApp;
  let mcp: Client;
  let tools: Array<{ name: string; inputSchema: unknown; description?: string }>;

  beforeEach(async () => {
    app = await createTestApp(`mcp-v2-verification-${Math.random().toString(36).slice(2, 8)}`);
    // No approval hold: these cases are about what each tool answers.
    await app.caller.mcp.updateSettings({
      toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' }
    });
    mcp = await app.connectMCP({ enableAll: true });
    tools = (await mcp.listTools()).tools as typeof tools;
  });

  afterEach(async () => {
    await app.cleanup();
  });

  /** A required argument filled from its declared type, with `connectionId` the target. */
  async function argsFor(
    tool: { inputSchema: unknown },
    connectionId: string,
    ends: Record<string, string> = {}
  ): Promise<Record<string, unknown>> {
    const schema = tool.inputSchema as ToolSchema;
    const args: Record<string, unknown> = {};
    for (const key of schema.required ?? []) {
      // `connectionId`, and a copy's `sourceConnectionId` and `targetConnectionId`.
      if (key.endsWith('onnectionId')) args[key] = ends[key] ?? connectionId;
      else if (key === 'operationId') args[key] = await newOperationId(mcp);
      else if (key === 'request') {
        args[key] = {
          version: 1,
          providerId: 'mongodb',
          kind: 'javascript',
          database: DB,
          text: '1'
        };
      } else if (schema.properties?.[key]?.enum?.length) {
        args[key] = schema.properties[key].enum?.[0];
      } else {
        const type = schema.properties?.[key]?.type;
        args[key] =
          type === 'number' || type === 'integer'
            ? 1
            : type === 'boolean'
              ? false
              : type === 'array'
                ? []
                : type === 'object'
                  ? {}
                  : placeholderFor(
                      schema.properties?.[key]?.pattern,
                      key === 'dbName' ? DB : 'placeholder'
                    );
      }
    }
    return args;
  }

  const connectionTools = () =>
    tools.filter((t) => ((t.inputSchema as ToolSchema).required ?? []).includes('connectionId'));
  /** The copy tools: they name two connections, `sourceConnectionId` and `targetConnectionId`. */
  const copyTools = () =>
    tools.filter((t) =>
      ((t.inputSchema as ToolSchema).required ?? []).includes('sourceConnectionId')
    );

  it('every tool that names a connection refuses one outside the scope, and records it', async () => {
    const inScope = seedConnection(app, { name: 'in-scope', uri: URI });
    const outside = seedConnection(app, { name: 'outside', uri: URI });
    await app.caller.mcp.updateSettings({
      scope: { mode: 'selected', connections: [{ connectionId: inScope, databases: null }] }
    });
    await app.mcpModels.mcpActivityModel.clear();

    const swept = connectionTools();
    expect(swept.length).toBeGreaterThan(10);
    const notRefused: string[] = [];
    for (const tool of swept) {
      const answer = await callTool(mcp, tool.name, await argsFor(tool, outside));
      if (!answer.isError || !answer.text.includes('Out of MCP scope')) {
        notRefused.push(`${tool.name}: ${answer.text.slice(0, 120)}`);
      }
    }
    // A copy names two connections, and either end outside the scope refuses it.
    const copies = copyTools();
    expect(copies.map((t) => t.name).sort()).toEqual([
      'mongodb_collection_copy',
      'mongodb_database_copy'
    ]);
    for (const tool of copies) {
      for (const ends of [
        { sourceConnectionId: outside, targetConnectionId: inScope },
        { sourceConnectionId: inScope, targetConnectionId: outside }
      ]) {
        const answer = await callTool(mcp, tool.name, await argsFor(tool, inScope, ends));
        if (!answer.isError || !answer.text.includes('Out of MCP scope')) {
          notRefused.push(`${tool.name} ${JSON.stringify(ends)}: ${answer.text.slice(0, 120)}`);
        }
      }
    }
    expect(notRefused).toEqual([]);

    const rows = await app.mcpModels.mcpActivityModel.list({ limit: 1000 });
    const unrecorded = [...swept, ...copies]
      .map((t) => t.name)
      .filter((name) => !rows.some((r) => r.toolName === name && r.outcome === 'denied_scope'));
    expect(unrecorded).toEqual([]);
    for (const tool of copies) {
      const denied = rows.filter((r) => r.toolName === tool.name && r.outcome === 'denied_scope');
      expect(denied, tool.name).toHaveLength(2);
    }
  });

  it("the SQL engines' map tools refuse a MongoDB profile, as MongoDB's refuse PostgreSQL", async () => {
    const mongo = seedConnection(app, { name: 'mongo-map', uri: URI });
    const connect = spyOn(MongoClient.prototype, 'connect');
    try {
      // ClickHouse's six.
      const mapTools = tools.filter(
        (t) => t.name.startsWith('postgresql_map_') || t.name.startsWith('clickhouse_map_')
      );
      expect(mapTools.map((t) => t.name).sort()).toEqual([
        'clickhouse_map_findings',
        'clickhouse_map_get',
        'clickhouse_map_join_path',
        'clickhouse_map_open',
        'clickhouse_map_scan',
        'clickhouse_map_set_verdict',
        'postgresql_map_findings',
        'postgresql_map_get',
        'postgresql_map_join_path',
        'postgresql_map_open',
        'postgresql_map_scan',
        'postgresql_map_set_verdict'
      ]);
      for (const tool of mapTools) {
        const answer = await callTool(mcp, tool.name, await argsFor(tool, mongo));
        expect(answer.isError, tool.name).toBe(true);
        expect(answer.json, tool.name).toMatchObject({
          code: 'CAPABILITY_UNAVAILABLE',
          providerId: 'mongodb'
        });
      }
      expect(connect).not.toHaveBeenCalled();
    } finally {
      connect.mockRestore();
    }
  });

  it('query_execute with no operation ID is refused at input, and runs nothing', async () => {
    const connectionId = seedConnection(app, { name: 'no-op-id', uri: URI });
    const connect = spyOn(MongoClient.prototype, 'connect');
    try {
      const answer = await callTool(mcp, 'query_execute', {
        connectionId,
        request: { version: 1, providerId: 'mongodb', kind: 'javascript', database: DB, text: '1' }
      });
      expect(answer.isError).toBe(true);
      expect(answer.text).toContain('operationId');
      expect(connect).not.toHaveBeenCalled();
    } finally {
      connect.mockRestore();
    }
  });

  it('a result the store does not keep reads as suppressed, and the tab gives no rows', async () => {
    const connectionId = seedConnection(app, {
      name: 'documents-off-disk',
      uri: URI,
      storeResultDocs: 'off'
    });
    const ran = (
      await executeQuery(mcp, {
        connectionId,
        dbName: DB,
        code: "[{ marker: 'kept' + '-off-disk' }]",
        mode: 'tab'
      })
    ).json;
    expect(ran.state).toBe('completed');

    // While the app holds the documents, both read them.
    const live = (await callTool(mcp, 'result_get', { operationId: ran.operationId })).json;
    expect(live.payloadAvailability).toBe('live');

    // What a restart leaves: no kept outcome and no session documents, only the stored row.
    app.runtime.queryRunCoordinator.registry.dropKept(() => true);
    forgetSessionResult(ran.tabId);

    const read = await callTool(mcp, 'result_get', { operationId: ran.operationId });
    expect(read.isError).toBe(false);
    expect(read.json.payloadAvailability).toBe('suppressed');
    expect(read.text).not.toContain('kept-off-disk');
    const tab = await callTool(mcp, 'tab_get', { tabId: ran.tabId });
    expect(tab.isError).toBe(false);
    expect(tab.text).not.toContain('kept-off-disk');
  });

  it('a test-only provider with no MongoDB feature is answered before any client opens', async () => {
    const now = Date.now();
    app.sqlite
      .query(
        "INSERT INTO connections (id, provider_id, config_revision, name, uri, created_at, updated_at) VALUES ('kv-registered', 'test-kv', 1, 'Cache', 'kv://cache:6379', ?, ?)"
      )
      .run(now, now);
    // The build registers the provider and none of its features: the shared contracts answer.
    const has = providerRegistry.has.bind(providerRegistry);
    const registered = spyOn(providerRegistry, 'has').mockImplementation(
      (id: string) => id === 'test-kv' || has(id)
    );
    const connect = spyOn(MongoClient.prototype, 'connect');
    try {
      const answered: string[] = [];
      for (const tool of [...connectionTools(), ...copyTools()]) {
        const answer = await callTool(mcp, tool.name, await argsFor(tool, 'kv-registered'));
        // Describing the connection needs no feature: it names the provider and no capability.
        if (tool.name === 'resource_describe') {
          expect(answer.isError).toBe(false);
          expect(answer.json).toMatchObject({
            kind: 'connection',
            providerId: 'test-kv',
            capabilities: []
          });
          continue;
        }
        // Every other tool answers the code as JSON: a refusal, or `query_execute`'s `rejected`.
        const code = answer.json?.code ?? answer.json?.error?.code;
        if (!answer.isError || code !== 'CAPABILITY_UNAVAILABLE') {
          answered.push(`${tool.name}: ${answer.text.slice(0, 120)}`);
        }
      }
      expect(answered).toEqual([]);
      const catalog = await callTool(mcp, 'resource_list', { connectionId: 'kv-registered' });
      expect(catalog.json).toMatchObject({ code: 'CAPABILITY_UNAVAILABLE', providerId: 'test-kv' });
      expect(connect).not.toHaveBeenCalled();
    } finally {
      registered.mockRestore();
      connect.mockRestore();
    }
  });

  it('every MongoDB tool refuses a PostgreSQL profile, and profile_list gives its summary', async () => {
    const now = Date.now();
    const config = JSON.stringify({
      version: 1,
      host: 'db.example',
      port: 5432,
      database: 'analytics',
      username: 'reader',
      tls: { mode: 'verify-full' },
      connectTimeoutMs: 10000,
      queryTimeoutMs: 30000,
      resultCap: 1000,
      accessMode: 'read-write'
    });
    app.sqlite
      .query(
        "INSERT INTO connections (id, provider_id, config_revision, provider_config_version, provider_config, name, uri, created_at, updated_at) VALUES ('pg-mcp', 'postgresql', 1, 1, ?, 'Analytics', NULL, ?, ?)"
      )
      .run(config, now, now);
    const connect = spyOn(MongoClient.prototype, 'connect');
    try {
      const answered: string[] = [];
      for (const tool of [...connectionTools(), ...copyTools()]) {
        const answer = await callTool(mcp, tool.name, await argsFor(tool, 'pg-mcp'));
        if (tool.name === 'resource_describe') {
          expect(answer.isError).toBe(false);
          expect(answer.json).toMatchObject({
            kind: 'connection',
            providerId: 'postgresql',
            // And the Database Map.
            capabilities: ['catalog', 'databaseMap']
          });
          continue;
        }
        // The common tools that serve PostgreSQL: their cases run over the fixture
        // (`postgresqlMcpReads.integration.test.ts`). PostgreSQL's map tools: `postgresqlMapMcp.integration.test.ts`.
        if (
          ['resource_list', 'pin_set', 'workspace_open', 'query_execute', 'favorite_save'].includes(
            tool.name
          ) ||
          tool.name.startsWith('postgresql_map_')
        ) {
          continue;
        }
        const code = answer.json?.code ?? answer.json?.error?.code;
        if (!answer.isError || code !== 'CAPABILITY_UNAVAILABLE') {
          answered.push(`${tool.name}: ${answer.text.slice(0, 120)}`);
        }
      }
      expect(answered).toEqual([]);
      const listed = await callTool(mcp, 'profile_list', {});
      const pg = (listed.json as Array<Record<string, unknown>>).find((p) => p['id'] === 'pg-mcp');
      // The summary only: no host, user, database or any other config field.
      expect(pg).toEqual({
        id: 'pg-mcp',
        name: 'Analytics',
        color: null,
        providerId: 'postgresql'
      });
      expect(listed.text).not.toContain('db.example');
      // A profile that needs its password typed is listed as well.
      app.sqlite
        .query(
          "INSERT INTO connections (id, provider_id, config_revision, provider_config_version, provider_config, name, uri, auth_config, created_at, updated_at) VALUES ('pg-mcp-locked', 'postgresql', 1, 1, ?, 'Locked', NULL, '{\"savePassword\":false}', ?, ?)"
        )
        .run(config, now, now);
      const summary = (await app.caller.providerProfiles.list()).find(
        (row) => row.id === 'pg-mcp-locked'
      );
      expect(summary?.availability).toBe('credentials-required');
      const again = await callTool(mcp, 'profile_list', {});
      expect(
        (again.json as Array<Record<string, unknown>>).some((p) => p['id'] === 'pg-mcp-locked')
      ).toBe(true);
      expect(connect).not.toHaveBeenCalled();
    } finally {
      connect.mockRestore();
    }
  });

  it('profile_create keeps the password out of answers, AI Activity and the store', async () => {
    const password = `pw-${Math.random().toString(36).slice(2)}-mt06`;
    // The widest audit: the activity row keeps the raw arguments.
    await app.caller.mcp.updateSettings({ activityArgsMode: 'full' });
    const created = await callTool(mcp, 'profile_create', {
      profile: toMongoProfileInput({
        name: 'with-a-password',
        uri: URI,
        authMethod: 'username-password',
        username: 'reader',
        password,
        savePassword: true
      } as never)
    });
    expect(created.isError).toBe(false);
    expect(created.text).not.toContain(password);
    // The positive control: the profile holds the password, so the checks below are not empty.
    expect((await app.runtime.connectionService.getById(created.json.id))?.password).toBe(password);

    for (const [name, args] of [
      ['profile_list', {}],
      ['resource_describe', { connectionId: created.json.id }],
      ['workspace_get', {}]
    ] as const) {
      expect((await callTool(mcp, name, args)).text, name).not.toContain(password);
    }
    const activity = await app.mcpModels.mcpActivityModel.list({ limit: 1000 });
    expect(JSON.stringify(activity)).not.toContain(password);

    // The store's bytes, the write-ahead log included: the password is not in plain text.
    app.sqlite.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    for (const file of [app.dbPath, `${app.dbPath}-wal`]) {
      if (existsSync(file)) expect(readFileSync(file).includes(password), file).toBe(false);
    }
  });

  it('no tool schema or workspace answer names an edit token or a v1 tool', async () => {
    const v1 = new RegExp(`\\b(${Object.keys(V1_TOOL_MAP).join('|')})\\b`);
    const listed = JSON.stringify(tools);
    expect(listed).not.toMatch(/edit[ _-]?token/i);
    // No listed tool is a removed 1.x name: no alias.
    expect(tools.map((t) => t.name).filter((name) => retiredToolGuidance(name))).toEqual([]);

    const connectionId = seedConnection(app, { name: 'mc16', uri: URI });
    const ran = (await executeQuery(mcp, { connectionId, dbName: DB, code: '1', mode: 'tab' }))
      .json;
    for (const [name, args] of [
      ['workspace_get', {}],
      ['tab_get', { tabId: ran.tabId }],
      ['result_get', { operationId: ran.operationId }]
    ] as const) {
      const text = (await callTool(mcp, name, args)).text;
      expect(text, name).not.toMatch(/edit[ _-]?token/i);
      expect(text.match(v1)?.[0], name).toBeUndefined();
    }
  });
});

describe('the recovered session protocol version', () => {
  it('takes a version the client names and the SDK supports, and the latest otherwise', () => {
    for (const version of SUPPORTED_PROTOCOL_VERSIONS) {
      expect(recoveryProtocolVersion(version)).toBe(version);
    }
    // No header: a client older than the header, so the spec's default negotiated version.
    expect(recoveryProtocolVersion(null)).toBe(DEFAULT_NEGOTIATED_PROTOCOL_VERSION);
    expect(recoveryProtocolVersion('1999-01-01')).toBe(LATEST_PROTOCOL_VERSION);
  });
});
