import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import {
  defaultFieldsOf,
  GENERATE_PARENT_SAMPLE_ROWS,
  generateProblem,
  generateTableOf,
  parentEmptyText,
  parentPrivilegeText,
  type SqlGenerateTable
} from '@shared/providers/sql/sqlGenerate';
import { IMPORT_TABLE_ONLY_TEXT } from '@shared/providers/sql/sqlTableImport';
import type { SqlTableWriter } from '@sidecar/providers/sql/transfer/sqlTableWriter';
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
 * PostgreSQL's facts of a Generate Data run on the fixture: a serial key, an identity ALWAYS and a
 * generated column, an enum, a unique column and a compound unique index, a foreign key, a compound
 * foreign key, an empty parent, a parent the reader may not read, the CHECK count and the maxima.
 * The writer reads them through the app's runtime, on a metadata client in a read-only transaction.
 * The tables belong to the writer role in the schema `dg_generate`, which this file makes and
 * drops.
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

const WRITER = FIXTURE_ROLES.writer.user;
const READER = FIXTURE_ROLES.reader.user;

const SETUP = `
DROP SCHEMA IF EXISTS dg_generate CASCADE;
CREATE SCHEMA dg_generate AUTHORIZATION ${WRITER};
SET ROLE ${WRITER};
CREATE TYPE dg_generate.mood AS ENUM ('ok', 'sad');
CREATE TABLE dg_generate.parent (id serial PRIMARY KEY, label text);
CREATE TABLE dg_generate.region (code text, n integer, PRIMARY KEY (code, n));
CREATE TABLE dg_generate.empty_parent (id integer PRIMARY KEY);
CREATE TABLE dg_generate.facts (
  id serial PRIMARY KEY,
  ident integer GENERATED ALWAYS AS IDENTITY,
  twice integer GENERATED ALWAYS AS (id * 2) STORED,
  mood dg_generate.mood NOT NULL,
  moods dg_generate.mood[],
  email varchar(40) UNIQUE,
  day date,
  at timestamptz,
  price numeric(8,2) CHECK (price >= 0),
  owner integer REFERENCES dg_generate.parent (id),
  code text,
  n integer CHECK (n > 0),
  CONSTRAINT facts_region FOREIGN KEY (code, n) REFERENCES dg_generate.region (code, n)
);
CREATE UNIQUE INDEX facts_day_at ON dg_generate.facts (day, at);
CREATE UNIQUE INDEX facts_lower_email ON dg_generate.facts (lower(email));
CREATE TABLE dg_generate.orphan (
  id integer PRIMARY KEY,
  lonely integer NOT NULL REFERENCES dg_generate.empty_parent (id)
);
CREATE VIEW dg_generate.facts_view AS SELECT id FROM dg_generate.facts;
INSERT INTO dg_generate.parent (label) VALUES ('a'), ('b'), ('c');
INSERT INTO dg_generate.region VALUES ('eu', 1), ('us', 2);
INSERT INTO dg_generate.facts (mood, email, day, at, price, owner, code, n) VALUES
  ('ok', 'a@example.com', '2026-01-31', '2026-01-31 23:59:59.999+00', 5, 1, 'eu', 1),
  ('sad', 'b@example.com', '2026-01-01', '2026-01-01 00:00:00+00', 7, 2, 'us', 2);
GRANT USAGE ON SCHEMA dg_generate TO ${READER};
GRANT SELECT ON dg_generate.facts, dg_generate.region TO ${READER};
RESET ROLE;
`;

beforeAll(async () => {
  if (!up) return;
  for (const server of SERVERS) await admin(server, (client) => client.query(SETUP));
});
afterAll(async () => {
  if (!up) return;
  for (const server of SERVERS) {
    await admin(server, (client) => client.query('DROP SCHEMA IF EXISTS dg_generate CASCADE'));
  }
});

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`pg-generate-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => {
  app.cleanup();
});

async function profile(server: Server, role: 'writer' | 'reader' = 'writer') {
  const { user, password } = FIXTURE_ROLES[role];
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
        username: user,
        tls: { mode: 'disable' },
        connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
        queryTimeoutMs: 30_000,
        resultCap: 1000,
        accessMode: 'read-write'
      },
      secrets: {
        password: { action: 'set', value: password, persist: true },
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
  schema: 'dg_generate',
  name
});

const writer = (): SqlTableWriter => {
  const found = app.runtime.sqlTableWriters.find((w) => w.providerId === 'postgresql');
  if (!found?.generationFacts) throw new Error('No PostgreSQL generationFacts');
  return found;
};

/** The import's describe and the generation facts, as the router will join them. */
async function generateTable(
  connectionId: string,
  name: string,
  sampleRows = GENERATE_PARENT_SAMPLE_ROWS
): Promise<SqlGenerateTable> {
  const w = writer();
  const described = await w.describe(connectionId, table(name));
  const facts = await w.generationFacts?.(connectionId, table(name), { sampleRows });
  if (!facts) throw new Error('No facts');
  return generateTableOf('postgresql', described.table, facts);
}

describe.skipIf(!up)('Generate Data facts on PostgreSQL', () => {
  for (const server of SERVERS) {
    it(`${server}: serial, identity ALWAYS, generated, enum, unique, foreign keys, CHECK, maxima`, async () => {
      const t = await generateTable(await profile(server), 'facts');
      const col = (name: string) => {
        const found = t.columns.find((c) => c.name === name);
        if (!found) throw new Error(`no column ${name}`);
        return found;
      };
      // serial: a unique key with a default, so it opens off and counts up when turned on.
      expect(col('id')).toMatchObject({
        hasDefault: true,
        unique: true,
        maximum: '2',
        value: { kind: 'integer', max: '2147483647' }
      });
      expect(defaultFieldsOf(t).find((f) => f.column === 'id')).toMatchObject({
        source: 'sequence',
        node: { enabled: false, unique: true }
      });
      expect(col('ident').refusal).toBe('ident is GENERATED ALWAYS AS IDENTITY.');
      expect(col('twice').refusal).toBe('twice is a generated column.');
      expect(col('mood')).toMatchObject({
        nullable: false,
        value: { kind: 'enum', labels: ['ok', 'sad'] }
      });
      expect(col('moods').value).toMatchObject({
        kind: 'array',
        element: { kind: 'enum', labels: ['ok', 'sad'] }
      });
      // A unique constraint, and a compound unique index: each of its columns is unique.
      expect(col('email')).toMatchObject({
        unique: true,
        maximum: null,
        value: { kind: 'text', length: 40 }
      });
      expect(col('day')).toMatchObject({ unique: true, maximum: '2026-01-31' });
      expect(col('at')).toMatchObject({
        unique: true,
        maximum: '2026-01-31T23:59:59.999Z',
        value: { kind: 'timestamp', zone: true }
      });
      expect(col('price')).toMatchObject({
        unique: false,
        maximum: null,
        value: { kind: 'decimal', precision: 8, scale: 2 }
      });
      expect(t.checkCount).toBe(2);
      // The single and the compound foreign key, with their parent rows.
      expect(col('owner').foreignKey).toBe('facts_owner_fkey');
      expect(col('code').foreignKey).toBe('facts_region');
      expect(col('n').foreignKey).toBe('facts_region');
      const owner = t.foreignKeys.find((k) => k.name === 'facts_owner_fkey');
      expect(owner).toMatchObject({
        columns: ['owner'],
        parent: { schema: 'dg_generate', name: 'parent' },
        parentColumns: ['id'],
        refusal: null
      });
      expect(owner?.sample.map((row) => row[0]).sort()).toEqual(['1', '2', '3']);
      const region = t.foreignKeys.find((k) => k.name === 'facts_region');
      expect(region?.columns).toEqual(['code', 'n']);
      expect(region?.sample.map((row) => row.join(':')).sort()).toEqual(['eu:1', 'us:2']);
      // The default tree passes the review.
      expect(generateProblem(t, defaultFieldsOf(t), 100)).toBeNull();
    });

    it(`${server}: a smaller parent sample for the preview`, async () => {
      const t = await generateTable(await profile(server), 'facts', 2);
      const owner = t.foreignKeys.find((k) => k.name === 'facts_owner_fkey');
      expect(owner?.sample).toHaveLength(2);
    });

    it(`${server}: an empty parent refuses a NOT NULL foreign key`, async () => {
      const t = await generateTable(await profile(server), 'orphan');
      const key = t.foreignKeys[0];
      expect(key).toMatchObject({ columns: ['lonely'], sample: [], refusal: null });
      expect(generateProblem(t, defaultFieldsOf(t), 1)).toBe(
        parentEmptyText(key as NonNullable<typeof key>)
      );
      // The primary key has no default and no rows: it counts up from 1.
      expect(t.columns[0]).toMatchObject({ name: 'id', unique: true, maximum: null });
    });

    it(`${server}: a parent the reader may not read carries the privilege text`, async () => {
      const t = await generateTable(await profile(server, 'reader'), 'facts');
      const owner = t.foreignKeys.find((k) => k.name === 'facts_owner_fkey');
      expect(owner).toMatchObject({
        sample: [],
        refusal: parentPrivilegeText({ schema: 'dg_generate', name: 'parent' })
      });
      // The reader may read the region, and the table's maxima.
      expect(t.foreignKeys.find((k) => k.name === 'facts_region')?.sample).toHaveLength(2);
      expect(t.columns.find((c) => c.name === 'id')?.maximum).toBe('2');
    });

    it(`${server}: a view is refused as describe refuses it`, async () => {
      const connectionId = await profile(server);
      const error = await rejection<Error>(
        writer().generationFacts?.(connectionId, table('facts_view'), { sampleRows: 1 }) ??
          Promise.resolve()
      );
      expect(error.message).toContain(IMPORT_TABLE_ONLY_TEXT);
    });
  }
});
