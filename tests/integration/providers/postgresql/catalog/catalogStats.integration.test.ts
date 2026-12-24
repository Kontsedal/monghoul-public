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
 * `providerCatalog.postgresqlStats` over the fixture: a database's size and a relation's sizes,
 * index count and row estimate, for the tree's hover cards.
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
DROP SCHEMA IF EXISTS ud49_stats CASCADE;
CREATE SCHEMA ud49_stats;
CREATE TABLE ud49_stats.items (id integer PRIMARY KEY, label text);
CREATE INDEX ON ud49_stats.items (label);
INSERT INTO ud49_stats.items SELECT n, 'x' || n FROM generate_series(1, 500) AS n;
ANALYZE ud49_stats.items;
CREATE VIEW ud49_stats.items_view AS SELECT id FROM ud49_stats.items;
GRANT USAGE ON SCHEMA ud49_stats TO monghoul_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA ud49_stats TO monghoul_reader;
`;

beforeAll(async () => {
  if (!up) return;
  for (const server of SERVERS) await admin(server, SETUP);
});
afterAll(async () => {
  if (!up) return;
  for (const server of SERVERS) await admin(server, 'DROP SCHEMA IF EXISTS ud49_stats CASCADE');
});

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`pg-stats-${Math.random().toString(36).slice(2, 8)}`);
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
      name: `stats-${server}`,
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

const base = { version: 1, providerId: 'postgresql', database: FIXTURE_DATABASE } as const;

describe.skipIf(!up)('providerCatalog.postgresqlStats', () => {
  for (const server of SERVERS) {
    it(`${server}: a database's size, a table's sizes, indexes and estimate, a view's none`, async () => {
      const connectionId = await profile(server);
      const database = await app.caller.providerCatalog.postgresqlStats({
        connectionId,
        locator: { ...base, kind: 'database' }
      });
      expect(database?.kind).toBe('database');
      expect(database?.kind === 'database' ? database.bytes : 0).toBeGreaterThan(0);
      const table = await app.caller.providerCatalog.postgresqlStats({
        connectionId,
        locator: { ...base, kind: 'table', schema: 'ud49_stats', name: 'items' }
      });
      expect(table).toMatchObject({ kind: 'relation', indexCount: 2, estimatedRows: 500 });
      if (table?.kind !== 'relation') throw new Error('not a relation');
      expect(table.totalBytes).toBeGreaterThan(table.indexBytes ?? 0);
      const view = await app.caller.providerCatalog.postgresqlStats({
        connectionId,
        locator: { ...base, kind: 'view', schema: 'ud49_stats', name: 'items_view' }
      });
      expect(view).toMatchObject({ kind: 'relation', indexCount: 0, estimatedRows: null });
      expect(
        await app.caller.providerCatalog.postgresqlStats({
          connectionId,
          locator: { ...base, kind: 'table', schema: 'ud49_stats', name: 'gone' }
        })
      ).toBeNull();
    });
  }

  it('a schema has no stats', async () => {
    const connectionId = await profile('pg18');
    const schema = await rejection<{ code: string }>(
      app.caller.providerCatalog.postgresqlStats({
        connectionId,
        locator: { ...base, kind: 'schema', schema: 'ud49_stats' } as never
      })
    );
    expect(schema.code).toBe('BAD_REQUEST');
  });
});
