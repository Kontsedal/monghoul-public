import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { overlappingKeysText, type SqlGenerateField } from '@shared/providers/sql/sqlGenerate';
import { activityRows } from '@tests/helpers/app/activityRows';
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
 * Generate Data into a PostgreSQL table through the routes on the fixture: the default tree of a
 * table with a serial key, a unique varchar, an enum, a compound unique index, a foreign key and a
 * compound foreign key writes 1,200 rows in three batches, and every row satisfies the constraints;
 * a second run does not repeat the first; a unique enum with two labels stops at the server's
 * unique violation with its code in the log row; one `transfer` `generate` row a run. The writer
 * role owns the schema `dg_route`, which this file makes and drops.
 */

const up = await postgresFixtureUp();
const SERVERS = ['pg15', 'pg18'] as const;
type Server = (typeof SERVERS)[number];
const WRITER = FIXTURE_ROLES.writer;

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
DROP SCHEMA IF EXISTS dg_route CASCADE;
CREATE SCHEMA dg_route AUTHORIZATION ${WRITER.user};
SET ROLE ${WRITER.user};
CREATE TYPE dg_route.mood AS ENUM ('ok', 'sad');
CREATE TABLE dg_route.parent (id serial PRIMARY KEY, label text);
CREATE TABLE dg_route.region (code text, n integer, PRIMARY KEY (code, n));
CREATE TABLE dg_route.facts (
  id serial PRIMARY KEY,
  mood dg_route.mood NOT NULL,
  email varchar(40) NOT NULL UNIQUE,
  day date,
  at timestamptz,
  price numeric(8,2),
  owner integer NOT NULL REFERENCES dg_route.parent (id),
  code text NOT NULL,
  n integer NOT NULL,
  tags text[],
  doc jsonb,
  FOREIGN KEY (code, n) REFERENCES dg_route.region (code, n)
);
CREATE UNIQUE INDEX facts_day_at ON dg_route.facts (day, at);
CREATE TABLE dg_route.moods (id serial PRIMARY KEY, mood dg_route.mood UNIQUE);
CREATE TABLE dg_route.stamps (id serial PRIMARY KEY, at timestamp(0) NOT NULL UNIQUE);
CREATE TABLE dg_route.pairs (a integer, b integer, PRIMARY KEY (a, b));
INSERT INTO dg_route.pairs VALUES (2, 20);
CREATE TABLE dg_route.overlap (
  a integer NOT NULL REFERENCES dg_route.parent (id),
  b integer NOT NULL,
  FOREIGN KEY (a, b) REFERENCES dg_route.pairs (a, b)
);
INSERT INTO dg_route.parent (label) VALUES ('a'), ('b'), ('c');
INSERT INTO dg_route.region VALUES ('eu', 1), ('us', 2);
RESET ROLE;
`;

beforeAll(async () => {
  if (!up) return;
  for (const server of SERVERS) await admin(server, (client) => client.query(SETUP));
});
afterAll(async () => {
  if (!up) return;
  for (const server of SERVERS) {
    await admin(server, (client) => client.query('DROP SCHEMA IF EXISTS dg_route CASCADE'));
  }
});

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`pg-generate-route-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => {
  app.cleanup();
});

async function profile(server: Server) {
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'postgresql',
      name: `generate-${Math.random().toString(36).slice(2, 8)}`,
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
  schema: 'dg_route',
  name
});

async function settled(operationId: string) {
  for (let i = 0; i < 1200; i++) {
    const row = app.operationsModel.getAll().find((operation) => operation.id === operationId);
    if (row && row.status !== 'running') return row;
    await Bun.sleep(50);
  }
  throw new Error(`${operationId} did not settle`);
}

/** describe, prepare and start of one run; answers the settled operation. */
async function generate(
  connectionId: string,
  name: string,
  count: number,
  operationId: string,
  change: (fields: SqlGenerateField[]) => SqlGenerateField[] = (fields) => fields
) {
  const description = await app.caller.sqlGenerate.describe({ connectionId, locator: table(name) });
  const fields = change(description.fields);
  const review = await app.caller.sqlGenerate.prepare({
    connectionId,
    locator: table(name),
    fields,
    count
  });
  await app.caller.sqlGenerate.start({
    connectionId,
    locator: table(name),
    operationId,
    fields,
    count,
    fingerprint: description.table.fingerprint,
    writeReviewToken: review.token
  });
  return settled(operationId);
}

const countOf = async (server: Server, sql: string) =>
  Number((await admin(server, (client) => client.query(sql))).rows[0]?.count);

describe.skipIf(!up)('Generate Data into PostgreSQL through the routes', () => {
  for (const server of SERVERS) {
    it(`${server}: 1,200 rows that satisfy every constraint, twice, with one log row a run`, async () => {
      await admin(server, (client) => client.query('TRUNCATE dg_route.facts'));
      const connectionId = await profile(server);
      // The serial key has a default, so the server fills it; the rest is the default tree.
      const first = await generate(connectionId, 'facts', 1200, `gen-a-${server}`);
      expect(first.status).toBe('completed');
      const second = await generate(connectionId, 'facts', 1200, `gen-b-${server}`);
      expect(second.status).toBe('completed');
      expect(await countOf(server, 'SELECT count(*) FROM dg_route.facts')).toBe(2400);
      // Each compound foreign key row is a whole parent tuple.
      expect(
        await countOf(
          server,
          `SELECT count(*) FROM dg_route.facts f JOIN dg_route.region r USING (code, n)`
        )
      ).toBe(2400);
      expect(await countOf(server, 'SELECT count(DISTINCT email) FROM dg_route.facts')).toBe(2400);
      const rows = await activityRows(app.operationLogsModel, {
        categories: ['transfer'],
        actions: ['generate'],
        mode: 'all'
      });
      // One row for each of the two runs, and no other.
      expect(rows.map((row) => row.operationId).sort()).toEqual([
        `gen-a-${server}`,
        `gen-b-${server}`
      ]);
      expect(rows.every((row) => row.state === 'success')).toBe(true);
    });

    it(`${server}: a unique timestamp(0) steps a second, so two runs write 600 rows`, async () => {
      const connectionId = await profile(server);
      expect((await generate(connectionId, 'stamps', 300, `gen-s1-${server}`)).status).toBe(
        'completed'
      );
      expect((await generate(connectionId, 'stamps', 300, `gen-s2-${server}`)).status).toBe(
        'completed'
      );
      expect(await countOf(server, 'SELECT count(DISTINCT at) FROM dg_route.stamps')).toBe(600);
    });

    it(`${server}: a column that two foreign keys hold is refused before the start`, async () => {
      const connectionId = await profile(server);
      const description = await app.caller.sqlGenerate.describe({
        connectionId,
        locator: table('overlap')
      });
      const refused = await app.caller.sqlGenerate
        .prepare({ connectionId, locator: table('overlap'), fields: description.fields, count: 10 })
        .then(
          () => null,
          (error: Error) => error.message
        );
      expect(refused).toBe(overlappingKeysText('a', ['overlap_a_b_fkey', 'overlap_a_fkey']));
      expect(await countOf(server, 'SELECT count(*) FROM dg_route.overlap')).toBe(0);
    });

    it(`${server}: a unique value that exists stops the run with the code in the log`, async () => {
      const connectionId = await profile(server);
      const done = await generate(connectionId, 'moods', 10, `gen-c-${server}`);
      expect(done.status).toBe('failed');
      // Two labels hold two rows at most; the batch of all ten rolled back.
      expect(await countOf(server, 'SELECT count(*) FROM dg_route.moods')).toBe(0);
      const [row] = await activityRows(app.operationLogsModel, {
        categories: ['transfer'],
        actions: ['generate'],
        mode: 'all'
      });
      expect(row?.state).toBe('error');
      expect(row?.error?.code).toBe('23505');
      expect(row?.error?.message).not.toContain('Key (mood)');
    });
  }
});
