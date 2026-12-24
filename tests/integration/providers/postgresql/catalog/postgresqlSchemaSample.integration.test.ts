import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { PostgresqlConfig } from '@shared/providers/postgresql/postgresqlConfig';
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
 * Schema Analysis of a PostgreSQL relation on the fixture: a large analyzed table samples with
 * TABLESAMPLE, a partitioned table too, a view reads its first rows, and the bounds of an int8
 * column keep every digit. The objects are made here by the admin role in the schema `sa_sample`,
 * and dropped after.
 */

const up = await postgresFixtureUp();
const SERVERS = ['pg15', 'pg18'] as const;
type Server = (typeof SERVERS)[number];

async function admin(server: Server, sql: string): Promise<void> {
  const client = new pg.Client(fixtureConfig(server, 'admin'));
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

const SETUP = `
DROP SCHEMA IF EXISTS sa_sample CASCADE;
CREATE SCHEMA sa_sample;
CREATE TABLE sa_sample.big (id integer PRIMARY KEY, big int8, kind text);
INSERT INTO sa_sample.big
  SELECT g, 9223372036854775000 + (g % 800), (ARRAY['a', 'b', 'c'])[g % 3 + 1]
  FROM generate_series(1, 200000) AS g;
CREATE TABLE sa_sample.parted (id integer, at date) PARTITION BY RANGE (at);
CREATE TABLE sa_sample.parted_2026 PARTITION OF sa_sample.parted
  FOR VALUES FROM ('2026-01-01') TO ('2027-01-01');
INSERT INTO sa_sample.parted SELECT g, DATE '2026-01-01' + (g % 300) FROM generate_series(1, 50000) AS g;
ANALYZE sa_sample.big;
ANALYZE sa_sample.parted;
CREATE VIEW sa_sample.kinds AS SELECT kind, count(*) AS n FROM sa_sample.big GROUP BY kind;
GRANT USAGE ON SCHEMA sa_sample TO monghoul_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA sa_sample TO monghoul_reader;
`;

beforeAll(async () => {
  if (!up) return;
  for (const server of SERVERS) await admin(server, SETUP);
});
afterAll(async () => {
  if (!up) return;
  for (const server of SERVERS) await admin(server, 'DROP SCHEMA IF EXISTS sa_sample CASCADE');
});

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`pg-sample-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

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
      name: `sample-${server}`,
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
  schema: 'sa_sample',
  name
});

let operations = 0;
const analyze = (connectionId: string, locator: unknown, sampleSize = 500) =>
  app.caller.sqlSchema.analyze({
    connectionId,
    locator,
    sampleSize,
    operationId: `pg-sample-${++operations}`
  });

describe.skipIf(!up)('Schema Analysis of a PostgreSQL relation', () => {
  for (const server of SERVERS) {
    it(`${server}: a large table samples pages, and the bounds keep every digit`, async () => {
      const connectionId = await profile(server);
      const schema = await analyze(connectionId, relation('big'));
      expect(schema.sampling?.method).toBe('tablesample');
      expect(schema.sampling?.percent).toBeGreaterThan(0);
      expect(schema.sampleSize).toBeGreaterThan(0);
      expect(schema.sampleSize).toBeLessThanOrEqual(500);
      expect(schema.documentCount).toBeGreaterThan(150_000);
      const big = schema.fields.find((field) => field.name === 'big');
      expect(big?.types).toEqual(['int8']);
      // Every value is 9223372036854775000 to ...799: past 2^53, so a double would round them.
      // The sample is random, so the bounds are any two of them, in order and exact.
      const [min, max] = [BigInt(big?.min ?? '0'), BigInt(big?.max ?? '0')];
      expect(min >= 9223372036854775000n && min <= max && max <= 9223372036854775799n).toBe(true);
      const kind = schema.fields.find((field) => field.name === 'kind');
      expect(kind?.values?.map((value) => value.value).sort()).toEqual(['a', 'b', 'c']);
      expect(kind?.min).toBeUndefined();
    }, 60_000);

    it(`${server}: a partitioned table samples pages, and a view reads its first rows`, async () => {
      const connectionId = await profile(server);
      const parted = await analyze(connectionId, relation('parted'), 100);
      expect(parted.sampling?.method).toBe('tablesample');
      expect(parted.fields.map((field) => field.name)).toEqual(['id', 'at']);
      const view = await analyze(connectionId, relation('kinds', 'view'));
      expect(view.sampling).toEqual({ method: 'first-rows' });
      expect(view.sampleSize).toBe(3);
      expect(await rejection(analyze(connectionId, relation('gone')))).toMatchObject({
        code: 'BAD_REQUEST'
      });
    }, 60_000);
  }
});
