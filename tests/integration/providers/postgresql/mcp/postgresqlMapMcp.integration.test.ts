import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { callTool } from '@tests/helpers/app/mcpV2';
import {
  FIXTURE_CONNECT_TIMEOUT_MS,
  FIXTURE_DATABASE,
  FIXTURE_ROLES,
  FIXTURE_SERVERS,
  fixtureConfig,
  postgresFixtureUp
} from '@tests/helpers/servers/postgresFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';
import pg from 'pg';

/**
 * PostgreSQL's Database Map over MCP: the six `postgresql_map_*` tools over the fixture, with the
 * declared foreign keys, a Likely line, its Scan, the SQL join path, the catalog findings, the
 * verdicts, a line added by hand and the tab; MongoDB's map tool refuses the profile, and the scope
 * holds. The admin role makes the `sc_mcp` schema here and drops it after.
 */

const up = await postgresFixtureUp();

const SETUP = `
DROP SCHEMA IF EXISTS sc_mcp CASCADE;
CREATE SCHEMA sc_mcp;
CREATE TABLE sc_mcp.customers (id integer PRIMARY KEY, name text);
INSERT INTO sc_mcp.customers SELECT n, 'c' || n FROM generate_series(1, 30) AS n;
CREATE TABLE sc_mcp.orders (id integer PRIMARY KEY, customer_id integer, label text);
INSERT INTO sc_mcp.orders SELECT n, n, 'c' || n FROM generate_series(1, 25) AS n;
CREATE TABLE sc_mcp.items (id integer PRIMARY KEY, order_id integer REFERENCES sc_mcp.orders (id));
GRANT USAGE ON SCHEMA sc_mcp TO monghoul_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA sc_mcp TO monghoul_reader;
`;

async function admin(sql: string): Promise<void> {
  const client = new pg.Client(fixtureConfig('pg18', 'admin'));
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

beforeAll(async () => {
  if (up) await admin(SETUP);
});
afterAll(async () => {
  if (up) await admin('DROP SCHEMA IF EXISTS sc_mcp CASCADE;');
});

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`pg-map-mcp-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

async function profile(): Promise<string> {
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'postgresql',
      name: `map-mcp-${Math.random().toString(36).slice(2, 6)}`,
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config: {
        version: 1,
        host: '127.0.0.1',
        port: FIXTURE_SERVERS.pg18.port,
        database: FIXTURE_DATABASE,
        username: FIXTURE_ROLES.reader.user,
        tls: { mode: 'disable' },
        connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
        queryTimeoutMs: 30_000,
        resultCap: 1000,
        accessMode: 'read-only'
      },
      secrets: {
        password: { action: 'set', value: FIXTURE_ROLES.reader.password, persist: true },
        sshPassword: { action: 'keep' }
      }
    }
  });
  return id;
}

type Line = {
  id: string;
  from: string;
  to: string;
  tier: string;
  verdict: string | null;
  origin: string;
  evidence: string[];
  join?: string;
};

describe.skipIf(!up)("PostgreSQL's map over MCP", () => {
  it('reads the declared and Likely lines with their SQL joins; Scan moves the Likely one', async () => {
    const connectionId = await profile();
    const mcp = await app.connectMCP();
    const base = { connectionId, dbName: FIXTURE_DATABASE };
    const get = async () => {
      const answer = await callTool(mcp, 'postgresql_map_get', {
        ...base,
        collectionName: 'sc_mcp.orders',
        includeFields: true
      });
      expect(answer.isError).toBe(false);
      return answer.json as {
        collections: { name: string; schema?: string; fields?: unknown[] }[];
        relationships: Line[];
        scan: { status: string };
      };
    };
    const first = await get();
    expect(first.collections.map((c) => c.name).sort()).toEqual([
      'sc_mcp.customers',
      'sc_mcp.items',
      'sc_mcp.orders'
    ]);
    expect(first.collections[0]).toMatchObject({ schema: 'sc_mcp', fields: expect.any(Array) });
    const declared = first.relationships.find((r) => r.origin === 'catalog');
    expect(declared).toMatchObject({
      from: 'sc_mcp.items (order_id)',
      to: 'sc_mcp.orders (id)',
      tier: 'verified',
      evidence: ['ok: The database declares this foreign key, so every value has its row'],
      join: 'SELECT *\nFROM "sc_mcp"."items" AS t0\nJOIN "sc_mcp"."orders" AS t1 ON t0."order_id" = t1."id"\nLIMIT 100'
    });
    const likely = first.relationships.find((r) => r.from === 'sc_mcp.orders (customer_id)');
    expect(likely).toMatchObject({ to: 'sc_mcp.customers (id)', tier: 'likely', origin: 'scan' });
    expect(likely?.evidence.some((line) => line.includes('No saved query'))).toBe(false);

    const scan = await callTool(mcp, 'postgresql_map_scan', { ...base, sampleSize: 100 });
    expect(scan.json).toMatchObject({ alreadyRunning: false });
    let after = first;
    for (let i = 0; i < 100; i++) {
      after = await get();
      const line = after.relationships.find((r) => r.id === likely?.id);
      if (after.scan.status !== 'running' && line?.tier === 'verified') break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(after.relationships.find((r) => r.id === likely?.id)).toMatchObject({
      tier: 'verified',
      evidence: expect.arrayContaining(['ok: 25 of 25 sampled values found in sc_mcp.customers.id'])
    });
  });

  it('writes the join path as SQL, reads the findings with their SQL, and opens the tab', async () => {
    const connectionId = await profile();
    const mcp = await app.connectMCP();
    const base = { connectionId, dbName: FIXTURE_DATABASE };
    // A first read stores the Likely line the path walks.
    await callTool(mcp, 'postgresql_map_get', base);
    const path = await callTool(mcp, 'postgresql_map_join_path', {
      ...base,
      fromCollection: 'sc_mcp.items',
      toCollection: 'sc_mcp.customers'
    });
    expect(path.json).toMatchObject({
      sql: [
        'SELECT *',
        'FROM "sc_mcp"."items" AS t0',
        'JOIN "sc_mcp"."orders" AS t1 ON t0."order_id" = t1."id"',
        'JOIN "sc_mcp"."customers" AS t2 ON t1."customer_id" = t2."id"',
        'LIMIT 100'
      ].join('\n'),
      note: 'Text only. Nothing was run.'
    });
    const findings = await callTool(mcp, 'postgresql_map_findings', {
      ...base,
      kind: 'foreign-key-no-index'
    });
    expect(
      (findings.json as { findings: { subject: string; sql?: string }[] }).findings
    ).toContainEqual(
      expect.objectContaining({ sql: 'CREATE INDEX ON "sc_mcp"."items" ("order_id");' })
    );
    const opened = await callTool(mcp, 'postgresql_map_open', {
      ...base,
      collectionName: 'sc_mcp.orders'
    });
    expect(opened.json).toMatchObject({ message: 'Opened the map.' });
    const again = await callTool(mcp, 'postgresql_map_open', base);
    expect(again.json).toMatchObject({ message: 'The map was already open; it is in front now.' });
  });

  it('confirms and dismisses a Likely line, refuses a declared one, and adds a line by hand', async () => {
    const connectionId = await profile();
    const mcp = await app.connectMCP();
    const base = { connectionId, dbName: FIXTURE_DATABASE };
    const map = (await callTool(mcp, 'postgresql_map_get', base)).json as {
      relationships: Line[];
    };
    const likely = map.relationships.find((r) => r.from === 'sc_mcp.orders (customer_id)')!;
    const declared = map.relationships.find((r) => r.origin === 'catalog')!;
    const confirmed = await callTool(mcp, 'postgresql_map_set_verdict', {
      ...base,
      action: 'confirm',
      relationshipId: likely.id
    });
    expect(confirmed.json).toMatchObject({ relationship: { id: likely.id, verdict: 'confirmed' } });
    const refused = await callTool(mcp, 'postgresql_map_set_verdict', {
      ...base,
      action: 'dismiss',
      relationshipId: declared.id
    });
    expect(refused.isError).toBe(true);
    expect(refused.text).toBe('A declared foreign key takes no verdict: the database holds it.');
    const added = await callTool(mcp, 'postgresql_map_set_verdict', {
      ...base,
      action: 'add',
      fromCollection: 'sc_mcp.orders',
      fromField: 'label',
      toCollection: 'sc_mcp.customers',
      toField: 'name',
      note: 'The label names the customer.'
    });
    expect(added.json).toMatchObject({
      relationship: { from: 'sc_mcp.orders (label)', to: 'sc_mcp.customers (name)', origin: 'mcp' },
      checked: { tested: 25, matched: 25 }
    });
    const noField = await callTool(mcp, 'postgresql_map_set_verdict', {
      ...base,
      action: 'add',
      fromCollection: 'sc_mcp.orders',
      fromField: 'label',
      toCollection: 'sc_mcp.customers'
    });
    expect(noField.text).toBe('add needs fromCollection, fromField, toCollection and toField.');
    // The user's map holds what the assistant wrote.
    const lines = await app.caller.databaseMap.get(base);
    expect(lines.relationships.find((r) => r.id === likely.id)?.verdict).toBe('confirmed');
    // The assistant's line keeps its note.
    expect(
      lines.relationships.find((r) => r.source.path === 'label' && r.origin === 'mcp')
    ).toMatchObject({ note: 'The label names the customer.' });
    // A column a declared key holds takes no line: the tool answers, it does not throw.
    const held = await callTool(mcp, 'postgresql_map_set_verdict', {
      ...base,
      action: 'add',
      fromCollection: 'sc_mcp.items',
      fromField: 'order_id',
      toCollection: 'sc_mcp.customers',
      toField: 'id'
    });
    expect(held.isError).toBe(true);
    expect(held.text).toBe(
      'A foreign key holds sc_mcp.items.order_id already: it ends at sc_mcp.orders.'
    );
  });

  it("an assistant's Scan is the tab's: stopped by the tab's route", async () => {
    const connectionId = await profile();
    const mcp = await app.connectMCP();
    const base = { connectionId, dbName: FIXTURE_DATABASE };
    await callTool(mcp, 'postgresql_map_get', base);
    // The admin holds a lock on the table the check looks up, so the Scan waits in its check.
    const lock = new pg.Client(fixtureConfig('pg18', 'admin'));
    await lock.connect();
    try {
      await lock.query('BEGIN; LOCK TABLE sc_mcp.customers IN ACCESS EXCLUSIVE MODE;');
      const scan = await callTool(mcp, 'postgresql_map_scan', { ...base, sampleSize: 1000 });
      expect(scan.json).toMatchObject({ alreadyRunning: false });
      // One provider for both transports: the tab's route sees and stops the run.
      const running = await app.caller.databaseMap.get(base);
      expect(running.scan).toMatchObject({ status: 'running', options: { sampleSize: 1000 } });
      expect(await app.caller.databaseMap.stopScan(base)).toEqual({ stopped: true });
    } finally {
      await lock.query('ROLLBACK;');
      await lock.end();
    }
    let after = await app.caller.databaseMap.get(base);
    for (let i = 0; i < 100 && after.scan?.status === 'running'; i++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      after = await app.caller.databaseMap.get(base);
    }
    // The map says the last Scan stopped.
    expect(after.scan).toMatchObject({ status: 'stopped', remaining: 0 });
  });

  it("MongoDB's map tool refuses the profile, and a database out of scope is refused", async () => {
    const connectionId = await profile();
    const mcp = await app.connectMCP();
    const base = { connectionId, dbName: FIXTURE_DATABASE };
    const mongo = await callTool(mcp, 'mongodb_map_get', base);
    expect(mongo.json).toMatchObject({ code: 'CAPABILITY_UNAVAILABLE', providerId: 'postgresql' });
    await app.caller.mcp.updateSettings({
      scope: { mode: 'selected', connections: [{ connectionId, databases: ['another'] }] }
    });
    const outside = await callTool(mcp, 'postgresql_map_get', base);
    expect(outside.isError).toBe(true);
    expect(outside.text).toContain('Out of MCP scope');
  });
});
