import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PostgresqlConfig } from '@shared/providers/postgresql/postgresqlConfig';
import { runLabelOf } from '@sidecar/providers/postgresql/run/postgresqlRunIdentity';
import { rejection } from '@tests/helpers/rejection';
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
 * A PostgreSQL table's export to files on the fixture: every value keeps the server's text, a
 * filter and a limit go into the statement, a filter the server cannot parse and a refused read
 * answer before a file exists, a Stop cancels the FETCH on the server and removes the file, and
 * Export Database writes one file a chosen table. The objects are made here by the admin role in
 * the schema `ta_export`, and dropped after.
 */

const up = await postgresFixtureUp();
const SERVERS = ['pg15', 'pg18'] as const;
type Server = (typeof SERVERS)[number];

async function admin<T>(server: Server, run: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client(fixtureConfig(server, 'admin'));
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

const SETUP = `
DROP SCHEMA IF EXISTS ta_export CASCADE;
CREATE SCHEMA ta_export;
CREATE TABLE ta_export."Mixed Values" (
  id integer PRIMARY KEY, big int8, price numeric, ratio float8, ok boolean, note text,
  doc jsonb, tags integer[], at timestamptz
);
INSERT INTO ta_export."Mixed Values" VALUES
  (1, 9223372036854775807, 1234567890.123456789012345678901234567890, 'NaN', true,
   'a,b "c"' || chr(10) || 'd', '{"k": [1, 2.50]}', '{1,2}', '2026-10-24 10:00:00+00'),
  (2, -1, 12.50, -0.5, false, '', '[]', '{}', NULL),
  (3, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL);
CREATE VIEW ta_export.endless AS SELECT g FROM generate_series(1, 1000000000) AS g;
CREATE MATERIALIZED VIEW ta_export.daily AS SELECT id, price FROM ta_export."Mixed Values";
CREATE TABLE ta_export.secret (id integer);
CREATE TABLE ta_export.wide AS SELECT g AS id, repeat('x', 1000) AS pad FROM generate_series(1, 200) AS g;
GRANT USAGE ON SCHEMA ta_export TO monghoul_reader;
GRANT SELECT ON ta_export."Mixed Values", ta_export.endless, ta_export.daily, ta_export.wide TO monghoul_reader;
`;

beforeAll(async () => {
  if (!up) return;
  for (const server of SERVERS) await admin(server, (client) => client.query(SETUP));
});
afterAll(async () => {
  if (!up) return;
  for (const server of SERVERS) {
    await admin(server, (client) => client.query('DROP SCHEMA IF EXISTS ta_export CASCADE'));
  }
});

let app: TestApp;
let dir: string;
beforeEach(async () => {
  app = await createTestApp(`pg-export-${Math.random().toString(36).slice(2, 8)}`);
  dir = mkdtempSync(join(tmpdir(), 'monghoul-pg-export-'));
});
afterEach(async () => {
  await app.cleanup();
  rmSync(dir, { recursive: true, force: true });
});

async function profile(server: Server): Promise<string> {
  const config: PostgresqlConfig = {
    version: 1,
    host: '127.0.0.1',
    port: FIXTURE_SERVERS[server].port,
    database: FIXTURE_DATABASE,
    username: FIXTURE_ROLES.reader.user,
    tls: { mode: 'disable' },
    connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
    queryTimeoutMs: 30_000,
    resultCap: 1000,
    accessMode: 'read-only'
  };
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'postgresql',
      name: `export-${server}`,
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config,
      secrets: {
        password: { action: 'set', value: FIXTURE_ROLES.reader.password, persist: true },
        sshPassword: { action: 'keep' }
      }
    }
  });
  return id;
}

const relation = (name: string, kind = 'table') => ({
  version: 1 as const,
  providerId: 'postgresql' as const,
  kind,
  database: FIXTURE_DATABASE,
  schema: 'ta_export',
  name
});

async function settled(operationId: string): Promise<string> {
  for (let i = 0; i < 600; i++) {
    const row = app.operationsModel.getAll().find((operation) => operation.id === operationId);
    if (row && row.status !== 'running') return row.status;
    await Bun.sleep(50);
  }
  throw new Error(`${operationId} did not settle`);
}

describe.skipIf(!up)('a PostgreSQL table to files', () => {
  for (const server of SERVERS) {
    it(`${server}: JSON keeps every value's text, and CSV takes the filter and the limit`, async () => {
      const connectionId = await profile(server);
      const json = join(dir, 'mixed.json');
      await app.caller.sqlExport.exportTable({
        connectionId,
        locator: relation('Mixed Values'),
        grant: app.grant(json, 'write'),
        operationId: `pg-json-${server}`,
        format: 'json'
      });
      expect(await settled(`pg-json-${server}`)).toBe('completed');
      const text = readFileSync(json, 'utf8');
      expect(text).toContain('"big":9223372036854775807');
      expect(text).toContain('"price":1234567890.123456789012345678901234567890');
      expect(text).toContain('"ratio":"NaN"');
      expect(text).toContain('"doc":{"k": [1, 2.50]}');
      expect(text).toContain('"tags":"{1,2}"');
      expect(text).toContain('"ok":true');
      const rows = JSON.parse(text) as Record<string, unknown>[];
      expect(rows).toHaveLength(3);
      expect(rows[0]?.['note']).toBe('a,b "c"\nd');
      expect(rows[2]).toMatchObject({ big: null, note: null, at: null });

      const csv = join(dir, 'mixed.csv');
      await app.caller.sqlExport.exportTable({
        connectionId,
        locator: relation('Mixed Values'),
        grant: app.grant(csv, 'write'),
        operationId: `pg-csv-${server}`,
        format: 'csv',
        csvBom: false,
        filter: 'id <= 2 -- the first two rows',
        limit: 1
      });
      expect(await settled(`pg-csv-${server}`)).toBe('completed');
      const lines = readFileSync(csv, 'utf8').split('\n');
      expect(lines[0]).toBe('id,big,price,ratio,ok,note,doc,tags,at');
      expect(lines[1]).toBe(
        '1,9223372036854775807,1234567890.123456789012345678901234567890,NaN,t,"a,b ""c""'
      );
      expect(lines).toHaveLength(4);
    }, 60_000);

    it(`${server}: a bad filter and a refused read answer before any file`, async () => {
      const connectionId = await profile(server);
      const bad = join(dir, 'bad.csv');
      const syntax = await rejection(
        app.caller.sqlExport.exportTable({
          connectionId,
          locator: relation('Mixed Values'),
          grant: app.grant(bad, 'write'),
          operationId: `pg-bad-${server}`,
          format: 'csv',
          filter: 'id = = 1'
        })
      );
      expect(syntax).toMatchObject({ code: 'BAD_REQUEST' });
      expect(syntax.message).toContain('syntax error');
      const denied = await rejection(
        app.caller.sqlExport.exportTable({
          connectionId,
          locator: relation('secret'),
          grant: app.grant(bad, 'write'),
          operationId: `pg-denied-${server}`,
          format: 'csv'
        })
      );
      expect(denied.message).toContain('permission denied');
      expect(existsSync(bad)).toBe(false);
    }, 60_000);

    it(`${server}: Stop cancels the FETCH on the server and removes the file`, async () => {
      const connectionId = await profile(server);
      const file = join(dir, 'endless.csv');
      const operationId = `pg-stop-${server}-${Math.random().toString(36).slice(2, 8)}`;
      await app.caller.sqlExport.exportTable({
        connectionId,
        locator: relation('endless', 'view'),
        grant: app.grant(file, 'write'),
        operationId,
        format: 'csv'
      });
      // The rows go to a part file, which takes the chosen name only when it is whole.
      const written = () => readdirSync(dir).filter((name) => name.startsWith('endless.csv'));
      for (let i = 0; i < 200 && written().length === 0; i++) await Bun.sleep(25);
      expect(written()).toEqual([expect.stringMatching(/\.part$/)]);
      await Bun.sleep(300);
      app.operationsModel.stop(operationId);
      expect(await settled(operationId)).toBe('cancelled');
      for (let i = 0; i < 100 && written().length > 0; i++) await Bun.sleep(50);
      expect(written()).toEqual([]);
      const active = await admin(server, async (client) => {
        const { rows } = await client.query(
          "SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name = $1 AND state = 'active'",
          [runLabelOf(operationId)]
        );
        return rows[0].n as number;
      });
      expect(active).toBe(0);
    }, 60_000);

    it(`${server}: the reader stops at its byte budget and at its deadline`, async () => {
      const reader = app.runtime.sqlTableReaders.find((r) => r.providerId === 'postgresql')!;
      const connectionId = await profile(server);
      let kept = 0;
      let bytes = 0;
      const budget = await reader.read(
        {
          connectionId,
          locator: relation('wide') as never,
          text: 'SELECT * FROM "ta_export"."wide"',
          queryId: `pg-budget-${server}-${Math.random().toString(36).slice(2, 8)}`,
          deadlineAt: Date.now() + 30_000,
          signal: new AbortController().signal,
          maxBytes: 50_000
        },
        {
          columns: async () => {},
          rows: async (rows) => {
            kept += rows.length;
            for (const row of rows) {
              for (const cell of row) bytes += typeof cell === 'string' ? cell.length : 0;
            }
          }
        }
      );
      expect(budget.stoppedAtBytes).toBe(true);
      expect(kept).toBeGreaterThan(0);
      expect(bytes).toBeLessThanOrEqual(50_000);
      expect(kept).toBeLessThan(200);

      // A read past its deadline ends on the server.
      const queryId = `pg-deadline-${server}-${Math.random().toString(36).slice(2, 8)}`;
      const late = await rejection(
        reader.read(
          {
            connectionId,
            locator: relation('endless', 'view') as never,
            text: 'SELECT * FROM "ta_export"."endless"',
            queryId,
            deadlineAt: Date.now() + 800,
            signal: new AbortController().signal
          },
          { columns: async () => {}, rows: async () => {} }
        )
      );
      expect(late.message).toBe('The read passed its time limit.');
      const active = await admin(server, async (client) => {
        const { rows } = await client.query(
          "SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name = $1 AND state = 'active'",
          [runLabelOf(queryId)]
        );
        return rows[0].n as number;
      });
      expect(active).toBe(0);
    }, 60_000);

    it(`${server}: Export Database lists the relations and writes the chosen ones`, async () => {
      const connectionId = await profile(server);
      const listed = await app.caller.sqlExport.listTables({
        connectionId,
        database: FIXTURE_DATABASE
      });
      const ours = listed.tables.filter((table) => table.schema === 'ta_export');
      expect(ours).toEqual([
        { schema: 'ta_export', name: 'Mixed Values', kind: 'table' },
        { schema: 'ta_export', name: 'daily', kind: 'materialized-view' },
        { schema: 'ta_export', name: 'endless', kind: 'view' },
        { schema: 'ta_export', name: 'secret', kind: 'table' },
        { schema: 'ta_export', name: 'wide', kind: 'table' }
      ]);
      const folder = mkdtempSync(join(dir, 'db-'));
      await app.caller.sqlExport.exportDatabase({
        connectionId,
        database: FIXTURE_DATABASE,
        grant: app.grant(folder, 'directory'),
        operationId: `pg-db-${server}`,
        format: 'json',
        tables: [
          { schema: 'ta_export', name: 'Mixed Values' },
          { schema: 'ta_export', name: 'daily' }
        ]
      });
      expect(await settled(`pg-db-${server}`)).toBe('completed');
      expect(readdirSync(folder).sort()).toEqual([
        'ta_export.Mixed Values.json',
        'ta_export.daily.json'
      ]);
      expect(JSON.parse(readFileSync(join(folder, 'ta_export.daily.json'), 'utf8'))).toHaveLength(
        3
      );
    }, 60_000);
  }
});
