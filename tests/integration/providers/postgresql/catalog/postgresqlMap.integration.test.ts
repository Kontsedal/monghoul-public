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
 * The PostgreSQL Database Map over the fixture: `databaseMap.get` reads the catalog on 15 and 18. A
 * result's lookups: the sources of a result's columns, and the one row a key names. The objects the
 * cases need (a cross-schema key, quoted names, a composite key, a table the reader cannot read)
 * are made here by the admin role in two schemas of their own, and dropped after, so the fixture
 * keeps its seed.
 */

const up = await postgresFixtureUp();
const SERVERS = ['pg15', 'pg18'] as const;

async function admin(server: (typeof SERVERS)[number], sql: string): Promise<void> {
  const client = new pg.Client(fixtureConfig(server, 'admin'));
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

const SETUP = `
DROP SCHEMA IF EXISTS sc_map CASCADE; DROP SCHEMA IF EXISTS "SC Map" CASCADE;
CREATE SCHEMA sc_map; CREATE SCHEMA "SC Map";
CREATE TABLE sc_map.customers (id integer, region text, PRIMARY KEY (id, region));
CREATE TABLE "SC Map"."Order Lines" (
  line integer PRIMARY KEY, customer integer, region text, code bigint,
  CONSTRAINT lines_customer_fk FOREIGN KEY (customer, region) REFERENCES sc_map.customers (id, region)
);
CREATE TABLE sc_map.secret (id integer PRIMARY KEY);
CREATE TABLE sc_map.no_key (v text, secret_id integer REFERENCES sc_map.secret (id));
CREATE TABLE sc_map.partial (id integer PRIMARY KEY, note text);
CREATE TABLE sc_map.refs (id integer PRIMARY KEY, pid integer REFERENCES sc_map.partial (id));
CREATE INDEX ON sc_map.refs (pid);
INSERT INTO sc_map.customers VALUES (7, 'eu'), (8, 'it''s \\ x');
INSERT INTO "SC Map"."Order Lines" VALUES (1, 7, 'eu', 5), (2, 8, 'it''s \\ x', 9007199254740993);
INSERT INTO sc_map.partial VALUES (1, 'secret');
INSERT INTO sc_map.refs VALUES (1, 1);
GRANT USAGE ON SCHEMA sc_map, "SC Map" TO monghoul_reader;
GRANT SELECT ON sc_map.customers, "SC Map"."Order Lines", sc_map.no_key, sc_map.refs
  TO monghoul_reader;
GRANT SELECT (id) ON sc_map.partial TO monghoul_reader;
CREATE TABLE sc_map.people (id integer PRIMARY KEY);
INSERT INTO sc_map.people SELECT generate_series(1, 30);
CREATE TABLE sc_map.visits (id integer PRIMARY KEY, person_id integer, guest_id text);
INSERT INTO sc_map.visits SELECT n, n, CASE WHEN n % 3 = 0 THEN 'x' || n ELSE n::text END
  FROM generate_series(1, 25) AS n;
CREATE TABLE sc_map.tickets (id integer PRIMARY KEY, person_id integer);
INSERT INTO sc_map.tickets VALUES (1, 1);
GRANT SELECT ON sc_map.people, sc_map.visits TO monghoul_reader;
GRANT SELECT (id) ON sc_map.tickets TO monghoul_reader;
`;
const TEARDOWN = 'DROP SCHEMA IF EXISTS sc_map CASCADE; DROP SCHEMA IF EXISTS "SC Map" CASCADE;';

beforeAll(async () => {
  if (!up) return;
  for (const server of SERVERS) await admin(server, SETUP);
});
afterAll(async () => {
  if (!up) return;
  for (const server of SERVERS) await admin(server, TEARDOWN);
});

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`pg-map-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

async function profile(server: (typeof SERVERS)[number]): Promise<string> {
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
      name: `map-${server}`,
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

describe.skipIf(!up)('the PostgreSQL Database Map', () => {
  for (const server of SERVERS) {
    it(`${server}: readable relations by schema, exact lines across schemas, catalog findings`, async () => {
      const connectionId = await profile(server);
      const map = await app.caller.databaseMap.get({ connectionId, dbName: FIXTURE_DATABASE });
      expect(map.providerId).toBe('postgresql');
      const names = map.collections.map((c) => c.name);
      expect(names).toEqual(
        expect.arrayContaining([
          'sc_map.customers',
          '"SC Map"."Order Lines"',
          'sc_map.no_key',
          // The fixture's partitioned table is one node with its partitions counted.
          'describe.parted_target'
        ])
      );
      // A table the reader cannot read is no node, and the line to it is a gap.
      expect(names).not.toContain('sc_map.secret');
      expect(names.some((name) => name.startsWith('pg_catalog.'))).toBe(false);
      // A partition is counted on its table, not drawn, and its inherited keys are no lines.
      expect(names).not.toContain('describe.parted_target_1');
      expect(JSON.stringify(map.scan?.gaps)).not.toContain('parted_target_1');
      expect(
        map.relationships.filter((r) => r.source.collection === 'describe.refers')
      ).toHaveLength(1);
      expect(map.collections.find((c) => c.name === 'describe.parted_target')).toMatchObject({
        group: 'describe',
        kind: 'table',
        partitions: 2
      });
      expect(map.scan?.gaps).toContainEqual(
        expect.objectContaining({ kind: 'unauthorized', collection: 'sc_map.no_key' })
      );
      // A composite key across schemas, its columns in key order.
      expect(map.relationships).toContainEqual(
        expect.objectContaining({
          origin: 'catalog',
          tier: 'verified',
          source: {
            collection: '"SC Map"."Order Lines"',
            path: 'customer',
            columns: ['customer', 'region']
          },
          target: { collection: 'sc_map.customers', path: 'id', columns: ['id', 'region'] }
        })
      );
      // The fixture's key into a partitioned table, in key order.
      expect(map.relationships).toContainEqual(
        expect.objectContaining({
          source: { collection: 'describe.refers', path: 'y', columns: ['y', 'x'] },
          target: { collection: 'describe.parted_target', path: 'b', columns: ['b', 'a'] }
        })
      );
      const findings = map.findings.map((f) => [f.kind, f.collection]);
      expect(findings).toContainEqual(['foreign-key-no-index', '"SC Map"."Order Lines"']);
      expect(findings).toContainEqual(['no-primary-key', 'sc_map.no_key']);
      expect(map.findings.find((f) => f.kind === 'foreign-key-no-index')).toMatchObject({
        sql: 'CREATE INDEX ON "SC Map"."Order Lines" ("customer", "region");'
      });
      // The map row: the map opens again from it, and Delete Map removes it.
      const deleted = await app.caller.databaseMap.deleteMap({
        connectionId,
        dbName: FIXTURE_DATABASE,
        keepDecisions: true
      });
      expect(deleted).toMatchObject({ scans: 1 });
    });
  }
});

describe.skipIf(!up)('the lookups of a SQL result', () => {
  let runs = 0;
  /** A draft of `text`, run once; answers the tab and the run's operation. */
  async function ran(connectionId: string, text: string) {
    const tab = await app.caller.providerTabs.create({
      connectionId,
      request: {
        version: 1,
        providerId: 'postgresql',
        kind: 'sql',
        database: FIXTURE_DATABASE,
        schema: null,
        text,
        parameters: []
      }
    });
    const operationId = `lookup-${++runs}-${Math.random().toString(36).slice(2, 6)}`;
    const answer = await app.caller.providerTabs.execute({
      tabId: tab.id,
      expectedRequestRevision: tab.requestRevision,
      selectionStart: 0,
      selectionEnd: 0,
      cursorOffset: 0,
      operationId
    });
    expect(answer.status).toBe('success');
    return { tabId: tab.id, operationId };
  }

  for (const server of SERVERS) {
    it(`${server}: each result column names its node and column; a computed one does not`, async () => {
      const connectionId = await profile(server);
      const run = await ran(
        connectionId,
        `SELECT l.line, l.customer, l.region, c.region AS c_region, 1 AS one
         FROM "SC Map"."Order Lines" l JOIN sc_map.customers c
           ON c.id = l.customer AND c.region = l.region ORDER BY l.line`
      );
      expect(await app.caller.providerTabs.resultSources(run)).toEqual({
        c0: { collection: '"SC Map"."Order Lines"', column: 'line' },
        c1: { collection: '"SC Map"."Order Lines"', column: 'customer' },
        c2: { collection: '"SC Map"."Order Lines"', column: 'region' },
        c3: { collection: 'sc_map.customers', column: 'region' }
      });
    });

    it(`${server}: a table the statement reads two times marks its columns repeated`, async () => {
      const connectionId = await profile(server);
      const run = await ran(
        connectionId,
        `SELECT a.line, a.customer, b.region, c.region AS c_region
         FROM "SC Map"."Order Lines" a JOIN "SC Map"."Order Lines" b ON b.line = a.line
           JOIN sc_map.customers c ON c.id = a.customer ORDER BY a.line`
      );
      expect(await app.caller.providerTabs.resultSources(run)).toEqual({
        c0: { collection: '"SC Map"."Order Lines"', column: 'line', repeated: true },
        c1: { collection: '"SC Map"."Order Lines"', column: 'customer', repeated: true },
        c2: { collection: '"SC Map"."Order Lines"', column: 'region', repeated: true },
        c3: { collection: 'sc_map.customers', column: 'region' }
      });
    });

    it(`${server}: a composite key reads its one row with bound values, as the peek shows it`, async () => {
      const connectionId = await profile(server);
      const target = { connectionId, dbName: FIXTURE_DATABASE };
      const hints = await app.caller.databaseMap.getHints(target);
      expect(hints.relationships).toContainEqual(
        expect.objectContaining({
          source: {
            collection: '"SC Map"."Order Lines"',
            path: 'customer',
            columns: ['customer', 'region']
          },
          target: { collection: 'sc_map.customers', path: 'id', columns: ['id', 'region'] },
          shown: 'verified',
          summary: 'Declared foreign key lines_customer_fk.'
        })
      );
      const key = {
        ...target,
        collection: 'sc_map.customers',
        path: 'id',
        columns: ['id', 'region']
      };
      const found = await app.caller.databaseMap.followReference({ ...key, value: ['7', 'eu'] });
      expect(found.document).toEqual({ id: 7, region: 'eu' });
      // A quote and a backslash go to the server as a parameter, not as SQL text.
      const quoted = await app.caller.databaseMap.followReference({
        ...key,
        value: ['8', "it's \\ x"]
      });
      expect(quoted.document).toEqual({ id: 8, region: "it's \\ x" });
      const missing = await app.caller.databaseMap.followReference({ ...key, value: ['9', 'eu'] });
      expect(missing.document).toBeNull();
      const notInt = await rejection<{ code: string }>(
        app.caller.databaseMap.followReference({ ...key, value: ['seven', 'eu'] })
      );
      expect(notInt.code).not.toBe('FORBIDDEN');
      expect(app.operationsModel.getAll().filter((op) => op.connectionId === connectionId)).toEqual(
        []
      );
    });

    it(`${server}: a table the login reads only some columns of is refused by name`, async () => {
      const connectionId = await profile(server);
      const error = await rejection<{ code: string; message: string }>(
        app.caller.databaseMap.followReference({
          connectionId,
          dbName: FIXTURE_DATABASE,
          collection: 'sc_map.partial',
          path: 'id',
          value: '1'
        })
      );
      expect(error).toMatchObject({
        code: 'FORBIDDEN',
        message: 'This login cannot read sc_map.partial.'
      });
    });
  }
});

describe.skipIf(!up)('Likely lines and Scan', () => {
  for (const server of SERVERS) {
    it(`${server}: a Scan moves a Likely line by its values; a refused read says why`, async () => {
      const connectionId = await profile(server);
      const target = { connectionId, dbName: FIXTURE_DATABASE };
      const lineFrom = (map: Awaited<ReturnType<typeof app.caller.databaseMap.get>>, at: string) =>
        map.relationships.find(
          (line) =>
            `${line.source.collection}.${line.source.path}` === at && line.origin !== 'catalog'
        );
      const before = await app.caller.databaseMap.get(target);
      expect(lineFrom(before, 'sc_map.visits.person_id')).toMatchObject({
        tier: 'likely',
        target: { collection: 'sc_map.people', path: 'id' },
        evidence: { valuesUnknown: 'not-checked' }
      });
      // `guest_id` is text and `guests` has no table: no line.
      expect(lineFrom(before, 'sc_map.visits.guest_id')).toBeUndefined();
      await app.caller.databaseMap.startScan({ ...target, sampleSize: 100 });
      let after = before;
      for (let i = 0; i < 100; i++) {
        after = await app.caller.databaseMap.get(target);
        if (
          after.scan?.status !== 'running' &&
          lineFrom(after, 'sc_map.visits.person_id')?.evidence?.values
        ) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      expect(lineFrom(after, 'sc_map.visits.person_id')).toMatchObject({
        tier: 'verified',
        evidence: {
          values: { tested: 25, matched: 25, valueType: 'integer' },
          presence: { documents: 25, sampled: 25 }
        }
      });
      // The login reads only `tickets.id`, so `person_id` cannot be checked.
      expect(lineFrom(after, 'sc_map.tickets.person_id')).toMatchObject({
        tier: 'likely',
        evidence: { valuesUnknown: 'unauthorized' }
      });
      // A line added by hand between text and an integer key compares both as text.
      const added = await app.caller.databaseMap.addRelationship({
        ...target,
        source: { collection: 'sc_map.visits', path: 'guest_id' },
        target: { collection: 'sc_map.people', path: 'id' }
      });
      expect(added).toMatchObject({
        origin: 'user',
        verdict: 'confirmed',
        evidence: { values: { tested: 25, matched: 17 } }
      });
    });
  }
});
