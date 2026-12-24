import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WriteStrategy } from '@shared/dataTransfer';
import {
  DEFERRABLE_KEY_UPSERT_TEXT,
  IMPORT_TABLE_RULES_TEXT
} from '@shared/providers/sql/sqlTableImport';
import { rejection } from '@tests/helpers/rejection';
import {
  FIXTURE_CONNECT_TIMEOUT_MS,
  FIXTURE_DATABASE,
  FIXTURE_ROLES,
  FIXTURE_SERVERS,
  fixtureConfig,
  fixtureHost,
  postgresFixtureUp
} from '@tests/helpers/servers/postgresFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';
import pg from 'pg';

/**
 * The edges of Import into Table on the fixture: a table with a rewrite rule is refused; a
 * deferrable primary key turns Upsert off; an upsert key repeated as `1` and `01` names its line; a
 * line of spaces is no row; a JSON file's string goes to a json column as a JSON string; a refused
 * row in the middle of a batch is named after the search in halves; and a statement trigger that
 * refuses every INSERT names the batch, not its first row. The tables belong to the writer role in
 * the schema `b5_import_edges`.
 */

const up = await postgresFixtureUp();
const WRITER = FIXTURE_ROLES.writer;
const SERVERS = ['pg15', 'pg18'] as const;
type Server = (typeof SERVERS)[number];
const SCHEMA = 'b5_import_edges';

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
DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE;
CREATE SCHEMA ${SCHEMA} AUTHORIZATION ${WRITER.user};
SET ROLE ${WRITER.user};
CREATE TABLE ${SCHEMA}.items (id integer PRIMARY KEY, v text);
CREATE TABLE ${SCHEMA}.elsewhere (id integer, v text);
CREATE TABLE ${SCHEMA}.ruled (id integer PRIMARY KEY, v text);
CREATE RULE ruled_insert AS ON INSERT TO ${SCHEMA}.ruled
  DO INSTEAD INSERT INTO ${SCHEMA}.elsewhere VALUES (NEW.id, NEW.v);
CREATE TABLE ${SCHEMA}.deferred (id integer PRIMARY KEY DEFERRABLE INITIALLY IMMEDIATE, v text);
CREATE TABLE ${SCHEMA}.docs (id integer PRIMARY KEY, note text, doc json, docb jsonb);
CREATE TABLE ${SCHEMA}.checked (id integer PRIMARY KEY, v text CHECK (v <> 'bad'));
CREATE TABLE ${SCHEMA}.closed (id integer PRIMARY KEY, v text);
CREATE FUNCTION ${SCHEMA}.no_inserts() RETURNS trigger LANGUAGE plpgsql AS
  $$ BEGIN RAISE EXCEPTION 'this table takes no inserts'; END $$;
CREATE TRIGGER no_inserts BEFORE INSERT ON ${SCHEMA}.closed
  FOR EACH STATEMENT EXECUTE FUNCTION ${SCHEMA}.no_inserts();
RESET ROLE;
`;

beforeAll(async () => {
  if (!up) return;
  for (const server of SERVERS) await admin(server, (client) => client.query(SETUP));
});
afterAll(async () => {
  if (!up) return;
  for (const server of SERVERS) {
    await admin(server, (client) => client.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`));
  }
});

let app: TestApp;
let dir: string;
beforeEach(async () => {
  app = await createTestApp(`pg-import-edges-${Math.random().toString(36).slice(2, 8)}`);
  dir = mkdtempSync(join(tmpdir(), 'monghoul-pg-import-edges-'));
});
afterEach(() => {
  app.cleanup();
  rmSync(dir, { recursive: true, force: true });
});

async function profile(server: Server) {
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'postgresql',
      name: `import-edges-${Math.random().toString(36).slice(2, 8)}`,
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config: {
        version: 1,
        host: fixtureHost(),
        port: FIXTURE_SERVERS[server].port,
        database: FIXTURE_DATABASE,
        username: WRITER.user,
        tls: { mode: 'disable' },
        connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
        queryTimeoutMs: 30_000,
        resultCap: 1000,
        accessMode: 'read-write'
      },
      secrets: {
        password: { action: 'set', value: WRITER.password, persist: true },
        sshPassword: { action: 'keep' }
      }
    }
  });
  return id;
}

const table = (name: string) => ({
  version: 1 as const,
  providerId: 'postgresql' as const,
  kind: 'table' as const,
  database: FIXTURE_DATABASE,
  schema: SCHEMA,
  name
});

async function settled(operationId: string) {
  for (let i = 0; i < 600; i++) {
    const row = app.operationsModel.getAll().find((operation) => operation.id === operationId);
    if (row && row.status !== 'running') return row;
    await Bun.sleep(50);
  }
  throw new Error(`${operationId} did not settle`);
}

/** The preview, the review and the start of one import; answers the settled operation. */
async function importFile(
  connectionId: string,
  name: string,
  file: string,
  options: { format: 'csv' | 'json'; strategy?: WriteStrategy; operationId: string }
) {
  const grant = app.grant(file, 'read');
  const preview = await app.caller.sqlImport.preview({
    connectionId,
    locator: table(name),
    grant,
    format: options.format
  });
  const strategy = options.strategy ?? 'insert';
  const review = await app.caller.sqlImport.prepare({
    connectionId,
    locator: table(name),
    strategy,
    mapping: preview.suggested
  });
  await app.caller.sqlImport.start({
    connectionId,
    locator: table(name),
    grant,
    operationId: options.operationId,
    format: options.format,
    strategy,
    mapping: preview.suggested,
    fingerprint: preview.table.fingerprint,
    writeReviewToken: review.token
  });
  return settled(options.operationId);
}

const rowsOf = (server: Server, sql: string) =>
  admin(server, async (client) => (await client.query(sql)).rows);

describe.skipIf(!up)('Import into Table on PostgreSQL: the edges', () => {
  for (const server of SERVERS) {
    it(`${server}: a table with a rewrite rule is refused; a deferrable key turns Upsert off`, async () => {
      const connectionId = await profile(server);
      const file = join(dir, 'rows.csv');
      writeFileSync(file, 'id,v\n1,a\n');
      const grant = app.grant(file, 'read');
      const ruled = await rejection(
        app.caller.sqlImport.preview({
          connectionId,
          locator: table('ruled'),
          grant,
          format: 'csv'
        })
      );
      expect(ruled.message).toBe(IMPORT_TABLE_RULES_TEXT);
      const deferred = await app.caller.sqlImport.preview({
        connectionId,
        locator: table('deferred'),
        grant,
        format: 'csv'
      });
      expect(deferred.table.upsertDisabled).toBe(DEFERRABLE_KEY_UPSERT_TEXT);
      const upsert = await rejection(
        app.caller.sqlImport.prepare({
          connectionId,
          locator: table('deferred'),
          strategy: 'upsert',
          mapping: deferred.suggested
        })
      );
      expect(upsert.message).toBe(DEFERRABLE_KEY_UPSERT_TEXT);
      // Insert still works on that table.
      expect(
        (
          await importFile(connectionId, 'deferred', file, {
            format: 'csv',
            operationId: `deferred-${server}`
          })
        ).status
      ).toBe('completed');
    });

    it(`${server}: an upsert key repeated as 1 and 01 names the line of the repeat`, async () => {
      await admin(server, (client) => client.query(`TRUNCATE ${SCHEMA}.items`));
      const connectionId = await profile(server);
      const file = join(dir, 'repeat.csv');
      writeFileSync(file, 'id,v\n5,a\n1,b\n7,c\n01,d\n');
      const failed = await importFile(connectionId, 'items', file, {
        format: 'csv',
        strategy: 'upsert',
        operationId: `repeat-${server}`
      });
      expect(failed.status).toBe('failed');
      expect(failed.progressDescription).toContain('Stopped at line 5 of repeat.csv');
      expect((await rowsOf(server, `SELECT count(*)::int AS n FROM ${SCHEMA}.items`))[0]).toEqual({
        n: 0
      });
    });

    it(`${server}: a line of spaces is no row; a JSON string goes to a json column as a JSON string`, async () => {
      await admin(server, (client) => client.query(`TRUNCATE ${SCHEMA}.items, ${SCHEMA}.docs`));
      const connectionId = await profile(server);
      const csv = join(dir, 'spaces.csv');
      writeFileSync(csv, 'id,v\n1,a\n   \n\t\n2,b\n');
      expect(
        (
          await importFile(connectionId, 'items', csv, {
            format: 'csv',
            operationId: `sp-${server}`
          })
        ).status
      ).toBe('completed');
      expect(await rowsOf(server, `SELECT id, v FROM ${SCHEMA}.items ORDER BY id`)).toEqual([
        { id: 1, v: 'a' },
        { id: 2, v: 'b' }
      ]);

      // A quoted empty key is a NULL value, not a blank line: the key refuses it.
      await admin(server, (client) => client.query(`TRUNCATE ${SCHEMA}.items`));
      const quoted = join(dir, 'quoted.csv');
      writeFileSync(quoted, 'id\n""\n1\n');
      expect(
        (
          await importFile(connectionId, 'items', quoted, {
            format: 'csv',
            operationId: `quoted-${server}`
          })
        ).status
      ).toBe('failed');
      expect(await rowsOf(server, `SELECT id FROM ${SCHEMA}.items`)).toEqual([]);

      const json = join(dir, 'docs.json');
      writeFileSync(
        json,
        '[{"id": 1, "note": "plain", "doc": "abc", "docb": "x \\"y\\""},' +
          ' {"id": 2, "note": "n", "doc": {"k": 1}, "docb": 12}]'
      );
      expect(
        (
          await importFile(connectionId, 'docs', json, {
            format: 'json',
            operationId: `docs-${server}`
          })
        ).status
      ).toBe('completed');
      expect(
        await rowsOf(
          server,
          `SELECT id, note, doc::text AS doc, docb::text AS docb FROM ${SCHEMA}.docs ORDER BY id`
        )
      ).toEqual([
        { id: 1, note: 'plain', doc: '"abc"', docb: '"x \\"y\\""' },
        { id: 2, note: 'n', doc: '{"k":1}', docb: '12' }
      ]);
    });

    it(`${server}: a refused row in the middle of a batch is named after the search in halves`, async () => {
      await admin(server, (client) => client.query(`TRUNCATE ${SCHEMA}.items`));
      const connectionId = await profile(server);
      // Row 300 of the batch repeats the key of row 100: it fails only after that row went in.
      const lines = Array.from({ length: 400 }, (_, i) => `${i === 299 ? 100 : i + 1},v${i + 1}`);
      const file = join(dir, 'middle.csv');
      writeFileSync(file, `id,v\n${lines.join('\n')}\n`);
      const failed = await importFile(connectionId, 'items', file, {
        format: 'csv',
        operationId: `middle-${server}`
      });
      expect(failed.status).toBe('failed');
      expect(failed.progressDescription).toContain('Stopped at line 301 of middle.csv');
      expect((await rowsOf(server, `SELECT count(*)::int AS n FROM ${SCHEMA}.items`))[0]).toEqual({
        n: 0
      });
    });

    it(`${server}: a statement trigger that refuses every INSERT names the batch, not its first row`, async () => {
      const connectionId = await profile(server);
      const closed = join(dir, 'closed.csv');
      writeFileSync(closed, 'id,v\n1,a\n2,b\n3,c\n');
      const statement = await importFile(connectionId, 'closed', closed, {
        format: 'csv',
        operationId: `closed-${server}`
      });
      expect(statement.status).toBe('failed');
      expect(statement.progressDescription).toContain(
        'Stopped at line 2 to line 4 of closed.csv: The database refused the batch (P0001).'
      );
      // One row names its line once, and an upsert goes through the same probe,
      // with its conflict clause.
      const one = join(dir, 'one.csv');
      writeFileSync(one, 'id,v\n1,a\n');
      const single = await importFile(connectionId, 'closed', one, {
        format: 'csv',
        operationId: `closed-one-${server}`
      });
      expect(single.progressDescription).toContain(
        'Stopped at line 2 of one.csv: The database refused the batch (P0001).'
      );
      const upsert = await importFile(connectionId, 'closed', closed, {
        format: 'csv',
        strategy: 'upsert',
        operationId: `closed-upsert-${server}`
      });
      expect(upsert.progressDescription).toContain(
        'Stopped at line 2 to line 4 of closed.csv: The database refused the batch (P0001).'
      );
      // A guard, not the fix: a first row the server refuses alone is still named by its line.
      const checked = join(dir, 'checked.csv');
      writeFileSync(checked, 'id,v\n1,bad\n2,b\n');
      const row = await importFile(connectionId, 'checked', checked, {
        format: 'csv',
        operationId: `checked-${server}`
      });
      expect(row.status).toBe('failed');
      expect(row.progressDescription).toContain('Stopped at line 2 of checked.csv');
      expect((await rowsOf(server, `SELECT count(*)::int AS n FROM ${SCHEMA}.checked`))[0]).toEqual(
        {
          n: 0
        }
      );
    });
  }
});
