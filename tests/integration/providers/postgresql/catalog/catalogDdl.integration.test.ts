import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { PostgresqlConfig } from '@shared/providers/postgresql/postgresqlConfig';
import type { PostgresqlRelationDescription } from '@shared/providers/postgresql/postgresqlDescription';
import type { PostgresqlLocator } from '@shared/providers/postgresql/postgresqlLocator';
import { rejection } from '@tests/helpers/rejection';
import {
  FIXTURE_CONNECT_TIMEOUT_MS,
  FIXTURE_DATABASE,
  FIXTURE_ROLES,
  FIXTURE_SERVERS,
  type FixtureRole,
  type FixtureServer,
  fixtureConfig,
  postgresFixtureUp
} from '@tests/helpers/servers/postgresFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';
import pg from 'pg';

/**
 * The CREATE text of a relation through `providerCatalog.ddl`, proved by a round trip: the admin
 * makes one relation of each shape, the route reads each text, the schema is dropped, the texts
 * run, and the relations describe as before.
 */

const up = await postgresFixtureUp();
const SCHEMA = `ddl_${crypto.randomUUID().slice(0, 8)}`;

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`pg-ddl-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

async function profile(server: FixtureServer, role: FixtureRole) {
  const config: PostgresqlConfig = {
    version: 1,
    host: '127.0.0.1',
    port: FIXTURE_SERVERS[server].port,
    database: FIXTURE_DATABASE,
    username: FIXTURE_ROLES[role].user,
    tls: { mode: 'disable' },
    connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
    queryTimeoutMs: 30_000,
    resultCap: 1000,
    accessMode: 'read-only'
  };
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'postgresql',
      name: `ddl-${Math.random().toString(36).slice(2, 6)}`,
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config,
      secrets: {
        password: { action: 'set', value: FIXTURE_ROLES[role].password, persist: true },
        sshPassword: { action: 'keep' }
      }
    }
  });
  return id;
}

const at = (kind: string, name: string) =>
  ({
    version: 1,
    providerId: 'postgresql',
    kind,
    database: FIXTURE_DATABASE,
    schema: SCHEMA,
    name
  }) as Exclude<PostgresqlLocator, { kind: 'database' | 'schema' }>;

/** Parents before children: the texts run in this order. */
const OBJECTS: [string, string][] = [
  ['table', 'Orders'],
  ['table', 'lines'],
  ['table', 'events'],
  ['table', 'events_2026'],
  ['table', 'scratch'],
  ['view', 'open_orders'],
  ['materialized-view', 'totals']
];

const SETUP = `
CREATE SCHEMA ${SCHEMA};
CREATE TABLE ${SCHEMA}."Orders" (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  total numeric(12,2) NOT NULL DEFAULT 0,
  net numeric GENERATED ALWAYS AS (total * 0.8) STORED,
  note text COLLATE "C",
  "it's" text UNIQUE,
  CONSTRAINT positive CHECK (total >= 0)
);
ALTER TABLE ${SCHEMA}."Orders" ADD CONSTRAINT small CHECK (total < 1000000) NOT VALID;
CREATE INDEX by_note ON ${SCHEMA}."Orders" (note) WHERE note IS NOT NULL;
COMMENT ON TABLE ${SCHEMA}."Orders" IS 'the orders';
COMMENT ON COLUMN ${SCHEMA}."Orders".note IS 'it''s free text';
COMMENT ON INDEX ${SCHEMA}.by_note IS 'notes';
CREATE TABLE ${SCHEMA}.lines (
  order_id bigint NOT NULL REFERENCES ${SCHEMA}."Orders" (id) ON DELETE CASCADE,
  qty int DEFAULT 1
);
CREATE TABLE ${SCHEMA}.events (id bigint NOT NULL, at date NOT NULL) PARTITION BY RANGE (at);
CREATE TABLE ${SCHEMA}.events_2026 PARTITION OF ${SCHEMA}.events
  FOR VALUES FROM ('2026-01-01') TO ('2027-01-01');
CREATE UNLOGGED TABLE ${SCHEMA}.scratch (k int) WITH (fillfactor = 70);
CREATE VIEW ${SCHEMA}.open_orders WITH (security_barrier = true) AS
  SELECT id, total FROM ${SCHEMA}."Orders" WHERE total > 0;
CREATE MATERIALIZED VIEW ${SCHEMA}.totals AS
  SELECT count(*) AS n FROM ${SCHEMA}."Orders" WITH NO DATA;
CREATE INDEX totals_n ON ${SCHEMA}.totals (n);
`;

/** What a round trip must keep: the columns, the constraints and the indexes. */
const shape = (described: PostgresqlRelationDescription) => ({
  kind: described.kind,
  persistence: described.persistence,
  partitioned: described.partitioned,
  partitionOf: described.partitionOf,
  comment: described.comment ?? null,
  columns: described.columns.map((c) => ({
    name: c.name,
    type: c.type,
    nullable: c.nullable,
    default: c.default,
    identity: c.identity,
    generated: c.generated,
    comment: c.comment ?? null
  })),
  constraints: described.constraints.map((c) => `${c.type} ${c.definition} ${c.validated}`).sort(),
  indexes: described.indexes.map((i) => i.definition).sort(),
  definition: described.definition?.state === 'available' ? described.definition.text : null,
  populated: described.populated
});

for (const server of ['pg15', 'pg18'] as const) {
  describe.skipIf(!up)(`the CREATE text on ${server}`, () => {
    it('round trips: the texts make the same relations again', async () => {
      const admin = new pg.Client(fixtureConfig(server, 'admin'));
      await admin.connect();
      try {
        await admin.query(SETUP);
        const id = await profile(server, 'admin');
        const before: ReturnType<typeof shape>[] = [];
        const texts: string[] = [];
        for (const [kind, name] of OBJECTS) {
          const ddl = await app.caller.providerCatalog.ddl({
            connectionId: id,
            providerId: 'postgresql',
            locator: at(kind, name)
          });
          expect(ddl.truncated).toBe(false);
          texts.push(ddl.text);
          before.push(
            shape(
              (await app.caller.providerCatalog.describe({
                connectionId: id,
                providerId: 'postgresql',
                locator: at(kind, name)
              })) as PostgresqlRelationDescription
            )
          );
        }
        expect(texts[0]).toContain('-- Built from the catalog by Monghoul.');
        await admin.query(`DROP SCHEMA ${SCHEMA} CASCADE; CREATE SCHEMA ${SCHEMA};`);
        for (const text of texts) await admin.query(text);
        for (const [index, [kind, name]] of OBJECTS.entries()) {
          const after = shape(
            (await app.caller.providerCatalog.describe({
              connectionId: id,
              providerId: 'postgresql',
              locator: at(kind, name)
            })) as PostgresqlRelationDescription
          );
          expect({ name, after }).toEqual({ name, after: before[index]! });
        }
      } finally {
        await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
        await admin.end();
      }
    });

    it('a description carries the row estimate and the size; a view has none', async () => {
      const admin = new pg.Client(fixtureConfig(server, 'admin'));
      await admin.connect();
      try {
        await admin.query(SETUP);
        await admin.query(
          `INSERT INTO ${SCHEMA}."Orders" (total) SELECT g FROM generate_series(1, 500) g`
        );
        const id = await profile(server, 'admin');
        const statsOf = async (kind: string, name: string) =>
          (
            (await app.caller.providerCatalog.describe({
              connectionId: id,
              providerId: 'postgresql',
              locator: at(kind, name)
            })) as PostgresqlRelationDescription
          ).stats;
        // Not analyzed yet: no estimate, but a size.
        const fresh = await statsOf('table', 'Orders');
        expect(fresh?.estimatedRows).toBeNull();
        expect(fresh?.totalBytes).toBeGreaterThan(0);
        expect(fresh?.indexBytes).toBeGreaterThan(0);
        await admin.query(`ANALYZE ${SCHEMA}."Orders"`);
        expect((await statsOf('table', 'Orders'))?.estimatedRows).toBe(500);
        // A partitioned table's size is its leaves' sum; a view has no size.
        expect((await statsOf('table', 'events'))?.totalBytes).toBeGreaterThanOrEqual(0);
        expect(await statsOf('view', 'open_orders')).toEqual({
          estimatedRows: null,
          totalBytes: null,
          indexBytes: null
        });
      } finally {
        await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
        await admin.end();
      }
    });

    it('a table another session locks still describes, with no sizes', async () => {
      const admin = new pg.Client(fixtureConfig(server, 'admin'));
      const holder = new pg.Client(fixtureConfig(server, 'admin'));
      await admin.connect();
      await holder.connect();
      try {
        await admin.query(`CREATE SCHEMA ${SCHEMA}; CREATE TABLE ${SCHEMA}.t (a int);`);
        await holder.query(`BEGIN; LOCK TABLE ${SCHEMA}.t IN ACCESS EXCLUSIVE MODE`);
        const id = await profile(server, 'admin');
        const started = Date.now();
        const described = (await app.caller.providerCatalog.describe({
          connectionId: id,
          providerId: 'postgresql',
          locator: at('table', 't')
        })) as PostgresqlRelationDescription;
        expect(described.columns.map((c) => c.name)).toEqual(['a']);
        expect(described.stats).toMatchObject({ totalBytes: null, indexBytes: null });
        expect(Date.now() - started).toBeLessThan(10_000);
      } finally {
        await holder.query('ROLLBACK');
        await holder.end();
        await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
        await admin.end();
      }
    });

    it('a schema the role cannot use is FORBIDDEN, a relation that is gone NOT_FOUND', async () => {
      const admin = new pg.Client(fixtureConfig(server, 'admin'));
      await admin.connect();
      try {
        await admin.query(`CREATE SCHEMA ${SCHEMA}; CREATE TABLE ${SCHEMA}.t (a int);`);
        const reader = await profile(server, 'reader');
        const denied = await rejection<{ code: string }>(
          app.caller.providerCatalog.ddl({
            connectionId: reader,
            providerId: 'postgresql',
            locator: at('table', 't')
          })
        );
        expect(denied.code).toBe('FORBIDDEN');
        const owner = await profile(server, 'admin');
        const gone = await rejection<{ code: string }>(
          app.caller.providerCatalog.ddl({
            connectionId: owner,
            providerId: 'postgresql',
            locator: at('table', 'nothing')
          })
        );
        expect(gone.code).toBe('NOT_FOUND');
      } finally {
        await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
        await admin.end();
      }
    });
  });
}
