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
 * ClickHouse's Database Map over MCP on the fixture: the six `clickhouse_map_*` tools read the
 * Likely lines with their ClickHouse joins, Scan them without making one Verified, write a join
 * path, read the findings, open the tab, and confirm, dismiss and add a line. A MongoDB map tool
 * refuses the profile, and a database out of scope is refused. Run with `bun run test:clickhouse`.
 */

const up = await clickhouseFixtureUp();
const host = up ? chFixtureHost() : '127.0.0.1';

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`ch-map-mcp-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

async function profile(server: ChFixtureServer = 'ch268'): Promise<string> {
  const input: ClickhouseProfileInput = {
    providerId: 'clickhouse',
    name: `ch-map-mcp-${Math.random().toString(36).slice(2, 6)}`,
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

type Line = {
  id: string;
  from: string;
  to: string;
  tier: string;
  verdict: string | null;
  origin: string;
  evidence: string[];
  whyNotVerified?: string;
  join?: string;
};

const DB = `\`${CH_FIXTURE_DATABASE}\``;

describe.skipIf(!up)("ClickHouse's map over MCP", () => {
  for (const server of CH_SERVER_NAMES) {
    it(`${server}: reads the Likely line with its ClickHouse join; a Scan keeps it Likely`, async () => {
      const connectionId = await profile(server);
      const mcp = await app.connectMCP();
      const base = { connectionId, dbName: CH_FIXTURE_DATABASE };
      const get = async () => {
        const answer = await callTool(mcp, 'clickhouse_map_get', {
          ...base,
          collectionName: 'events',
          includeFields: true
        });
        expect(answer.isError).toBe(false);
        return answer.json as {
          collections: { name: string; fields?: unknown[] }[];
          relationships: Line[];
          scan: { status: string };
        };
      };
      const first = await get();
      expect(first.collections.map((c) => c.name)).toContain('users');
      const likely = first.relationships.find((r) => r.from === 'events.user_id');
      expect(likely).toMatchObject({
        to: 'users.id',
        tier: 'likely',
        origin: 'scan',
        join: `SELECT *\nFROM ${DB}.\`events\` AS t0\nJOIN ${DB}.\`users\` AS t1 ON t0.\`user_id\` = t1.\`id\`\nLIMIT 100`
      });
      const scan = await callTool(mcp, 'clickhouse_map_scan', { ...base, sampleSize: 100 });
      expect(scan.json).toMatchObject({ alreadyRunning: false });
      let after = first;
      for (let i = 0; i < 100; i++) {
        after = await get();
        const line = after.relationships.find((r) => r.id === likely?.id);
        if (after.scan.status !== 'running' && line?.evidence.some((e) => e.includes('30 of 30'))) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      // Every value found, but no key is unique: the line stays Likely and says why.
      const checked = after.relationships.find((r) => r.id === likely?.id);
      expect(checked?.tier).toBe('likely');
      expect(checked?.whyNotVerified).toContain('which no unique key holds');
    });
  }

  it('writes the join path, reads the findings with their SQL, and opens the tab', async () => {
    const connectionId = await profile();
    const mcp = await app.connectMCP();
    const base = { connectionId, dbName: CH_FIXTURE_DATABASE };
    await callTool(mcp, 'clickhouse_map_get', base);
    const path = await callTool(mcp, 'clickhouse_map_join_path', {
      ...base,
      fromCollection: 'users',
      toCollection: 'events'
    });
    expect(path.json).toMatchObject({
      sql: `SELECT *\nFROM ${DB}.\`users\` AS t0\nJOIN ${DB}.\`events\` AS t1 ON t0.\`id\` = t1.\`user_id\`\nLIMIT 100`,
      note: 'Text only. Nothing was run.'
    });
    const findings = await callTool(mcp, 'clickhouse_map_findings', {
      ...base,
      kind: 'no-sorting-key'
    });
    expect((findings.json as { findings: { id: string }[] }).findings.map((f) => f.id)).toContain(
      'no-sorting-key:unsorted'
    );
    const opened = await callTool(mcp, 'clickhouse_map_open', {
      ...base,
      collectionName: 'events'
    });
    expect(opened.json).toMatchObject({ message: 'Opened the map.' });
  });

  it('confirms and dismisses a Likely line, and adds a line by hand that is never Verified', async () => {
    const connectionId = await profile();
    const mcp = await app.connectMCP();
    const base = { connectionId, dbName: CH_FIXTURE_DATABASE };
    const map = (await callTool(mcp, 'clickhouse_map_get', base)).json as {
      relationships: Line[];
    };
    const likely = map.relationships.find((r) => r.from === 'events.user_id');
    if (!likely) throw new Error('no line');
    const confirmed = await callTool(mcp, 'clickhouse_map_set_verdict', {
      ...base,
      action: 'confirm',
      relationshipId: likely.id
    });
    expect(confirmed.json).toMatchObject({ relationship: { verdict: 'confirmed' } });
    // A confirmed line links a result's cell.
    const hint = (await app.caller.databaseMap.getHints(base)).relationships.find(
      (h) => h.id === likely.id
    );
    expect(hint?.shown).toBe('confirmed');
    const dismissed = await callTool(mcp, 'clickhouse_map_set_verdict', {
      ...base,
      action: 'dismiss',
      relationshipId: likely.id
    });
    expect(dismissed.json).toMatchObject({ relationship: { verdict: 'dismissed' } });
    const added = await callTool(mcp, 'clickhouse_map_set_verdict', {
      ...base,
      action: 'add',
      fromCollection: 'events',
      fromField: 'user_id',
      toCollection: 'big_buyers',
      toField: 'user_id',
      note: 'Buyers are users.'
    });
    expect(added.isError).toBe(false);
    expect(added.json.relationship.tier).not.toBe('verified');
    expect(added.json.checked.tested).toBeGreaterThan(0);
  });

  it('a MongoDB map tool refuses the profile, and a database out of scope is refused', async () => {
    const connectionId = await profile();
    let mcp = await app.connectMCP({ enableAll: true });
    const mongo = await callTool(mcp, 'mongodb_map_get', {
      connectionId,
      dbName: CH_FIXTURE_DATABASE
    });
    expect(mongo.isError).toBe(true);
    expect(mongo.text).toContain('CAPABILITY_UNAVAILABLE');
    await app.caller.mcp.updateSettings({
      scope: { mode: 'selected', connections: [{ connectionId, databases: ['another'] }] }
    });
    mcp = await app.connectMCP({ enableAll: true });
    const out = await callTool(mcp, 'clickhouse_map_get', {
      connectionId,
      dbName: CH_FIXTURE_DATABASE
    });
    expect(out.text).toContain('Out of MCP scope');
  });
});
