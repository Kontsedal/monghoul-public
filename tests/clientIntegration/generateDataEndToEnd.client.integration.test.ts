/**
 * Generate Data end to end: MongoDB's window drives the real sidecar into a PostgreSQL table with a
 * foreign key and a ClickHouse table, and the row counts are read back from the servers.
 *
 * - PostgreSQL: `orders.customer_id` is a NOT NULL foreign key to `customers`, which starts empty,
 *   so the window on `orders` refuses and says to fill `customers` first. 200 customers, then 600
 *   orders. Every order's customer exists, and a field added inside the `meta` jsonb column
 *   is in every row.
 * - ClickHouse: a MergeTree table with an Array and a MATERIALIZED column, which the window does
 *   not write, takes 450 rows; the Array keeps its empty default.
 *
 * Needs the PostgreSQL and ClickHouse fixtures and `bun run test:client:integration`. With
 * `MONGHOUL_PG_REQUIRED=1` or `MONGHOUL_CH_REQUIRED=1` a fixture that is not up fails the file.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import type { generateDataController } from '@renderer/features/modals/dataTransfer/generateDataModal/generateDataModal.controller';
import { type BrowseLocator, browseDatabaseOf } from '@shared/providers/providerTab';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor,
  waitForServer
} from '@tests/clientIntegration/harness';
import {
  installModalCatalog,
  openModal,
  resetModalCatalog
} from '@tests/clientIntegration/modalCatalog';
import {
  CH_FIXTURE_DATABASE,
  CH_FIXTURE_USERS,
  CH_SERVERS,
  chFixtureHost,
  clickhouseFixtureUp
} from '@tests/helpers/servers/clickhouseFixture';
import {
  FIXTURE_CONNECT_TIMEOUT_MS,
  FIXTURE_DATABASE,
  FIXTURE_ROLES,
  FIXTURE_SERVERS,
  fixtureConfig,
  fixtureHost,
  postgresFixtureUp
} from '@tests/helpers/servers/postgresFixture';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

type GenerateDataApi = CtrlApi<typeof generateDataController>;

const pgUp = await postgresFixtureUp();
const chUp = await clickhouseFixtureUp();
const up = pgUp && chUp;
const PG_WRITER = FIXTURE_ROLES.writer;
const CH_WRITER = CH_FIXTURE_USERS.writer;
const CH_TABLE = `dg12_${crypto.randomUUID().slice(0, 8)}_hits`;

let harness: IntegrationHarness;
let pgId: string;
let chId: string;

async function pgAdmin(sql: string): Promise<Record<string, unknown>[]> {
  const client = new pg.Client(fixtureConfig('pg18', 'admin'));
  await client.connect();
  try {
    return (await client.query(sql)).rows;
  } finally {
    await client.end();
  }
}

async function chAdmin(query: string): Promise<string> {
  const admin = CH_FIXTURE_USERS.admin;
  const response = await fetch(`http://${chFixtureHost()}:${CH_SERVERS.ch268.port}/`, {
    method: 'POST',
    headers: { 'X-ClickHouse-User': admin.user, 'X-ClickHouse-Key': admin.password },
    body: query
  });
  const text = await response.text();
  if (!response.ok) throw new Error(text);
  return text.replace(/\n$/, '');
}

const pgCount = async (table: string) =>
  Number((await pgAdmin(`SELECT count(*)::int AS n FROM dg_e2e.${table}`))[0]?.['n']);

const pgTable = (name: string): BrowseLocator => ({
  version: 1,
  providerId: 'postgresql',
  kind: 'table',
  database: FIXTURE_DATABASE,
  schema: 'dg_e2e',
  name
});

beforeAll(async () => {
  if (!up) return;
  await pgAdmin(`
DROP SCHEMA IF EXISTS dg_e2e CASCADE;
CREATE SCHEMA dg_e2e AUTHORIZATION ${PG_WRITER.user};
SET ROLE ${PG_WRITER.user};
CREATE TABLE dg_e2e.customers (id serial PRIMARY KEY, name text NOT NULL);
CREATE TABLE dg_e2e.orders (
  id serial PRIMARY KEY,
  customer_id integer NOT NULL REFERENCES dg_e2e.customers (id),
  total numeric(10,2) NOT NULL,
  placed date,
  tags text[],
  meta jsonb
);
RESET ROLE;
`);
  await chAdmin(`CREATE TABLE ${CH_FIXTURE_DATABASE}.${CH_TABLE} (
  id UInt64, url String, at DateTime, tags Array(String), day Date MATERIALIZED today()
) ENGINE = MergeTree ORDER BY id`);
  await installModalCatalog();
  harness = await createIntegrationHarness();
  const base = {
    color: null,
    storeResultDocs: null,
    writeProtection: null,
    savePassword: true
  } as const;
  pgId = (
    await harness.trpc.providerProfiles.create.mutate({
      profile: {
        ...base,
        providerId: 'postgresql',
        name: 'E2E PG',
        config: {
          version: 1,
          host: fixtureHost(),
          port: FIXTURE_SERVERS.pg18.port,
          database: FIXTURE_DATABASE,
          username: PG_WRITER.user,
          tls: { mode: 'disable' },
          connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
          queryTimeoutMs: 30_000,
          resultCap: 1000,
          accessMode: 'read-write'
        },
        secrets: {
          password: { action: 'set', value: PG_WRITER.password, persist: true },
          sshPassword: { action: 'keep' }
        }
      }
    })
  ).id;
  chId = (
    await harness.trpc.providerProfiles.create.mutate({
      profile: {
        ...base,
        providerId: 'clickhouse',
        name: 'E2E CH',
        config: {
          version: 1,
          host: chFixtureHost(),
          port: CH_SERVERS.ch268.port,
          database: CH_FIXTURE_DATABASE,
          username: CH_WRITER.user,
          tls: { mode: 'disable' },
          connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
          queryTimeoutMs: 30_000,
          resultCap: 1000,
          accessMode: 'read-write'
        },
        secrets: {
          password: { action: 'set', value: CH_WRITER.password, persist: true },
          sshPassword: { action: 'keep' }
        }
      }
    })
  ).id;
}, 180_000);

afterAll(async () => {
  if (!up) return;
  harness.fakes.deps.modals?.closeAll();
  await harness.dispose();
  await stopSharedSidecar();
  resetModalCatalog();
  await pgAdmin('DROP SCHEMA IF EXISTS dg_e2e CASCADE');
  await chAdmin(`DROP TABLE IF EXISTS ${CH_FIXTURE_DATABASE}.${CH_TABLE}`);
});

/** The window on a table, once its columns are read. */
async function openWindow(
  connectionId: string,
  locator: BrowseLocator,
  columns: number
): Promise<GenerateDataApi> {
  const api = await openModal<GenerateDataApi, 'generate-data'>(harness, 'generate-data', {
    connectionId,
    dbName: browseDatabaseOf(locator),
    collectionName: locator.name,
    sql: { locator }
  });
  await waitFor(() => api.fields.peek().length === columns, {
    label: `the ${locator.name} columns`,
    timeoutMs: 30_000
  });
  return api;
}

/** Generate `count`, wait for the window to close after its run. */
async function generate(api: GenerateDataApi, count: number): Promise<void> {
  api.documentCount.set(String(count));
  expect(api.sqlProblem.peek()).toBeNull();
  await api.handleGenerate();
  await waitFor(() => harness.root.api.modal.api.peek() === null, {
    label: 'the window closed after the run',
    timeoutMs: 60_000
  });
}

describe.skipIf(!up)('Generate Data end to end', () => {
  it('fills a parent, then its child with a foreign key, then a ClickHouse table', async () => {
    // The child first: its NOT NULL key has no parent row, so Generate is off and says why.
    const refused = await openWindow(pgId, pgTable('orders'), 6);
    expect(refused.sqlProblem.peek()).toContain('Generate rows into dg_e2e.customers first.');
    refused.closeModal(refused.modalId);
    await waitFor(() => harness.root.api.modal.api.peek() === null, { label: 'closed' });

    await generate(await openWindow(pgId, pgTable('customers'), 2), 200);
    await waitForServer(async () => (await pgCount('customers')) === 200, {
      label: 'the customers',
      timeoutMs: 30_000
    });

    // Now the key has parent rows. A field inside the jsonb column rides in every row.
    const orders = await openWindow(pgId, pgTable('orders'), 6);
    orders.addField('sql:meta');
    await generate(orders, 600);
    await waitForServer(async () => (await pgCount('orders')) === 600, {
      label: 'the orders',
      timeoutMs: 60_000
    });
    const joined = await pgAdmin(
      `SELECT count(*)::int AS n FROM dg_e2e.orders o JOIN dg_e2e.customers c ON c.id = o.customer_id`
    );
    expect(joined[0]?.['n']).toBe(600);
    const withField = await pgAdmin(
      `SELECT count(*)::int AS n FROM dg_e2e.orders WHERE meta ? 'newField'`
    );
    expect(withField[0]?.['n']).toBe(600);

    // ClickHouse: the Array and the MATERIALIZED column stay out; the server fills them.
    const hits = await openWindow(
      chId,
      {
        version: 1,
        providerId: 'clickhouse',
        kind: 'table',
        database: CH_FIXTURE_DATABASE,
        name: CH_TABLE
      },
      5
    );
    expect(
      hits.fields
        .peek()
        .filter((f) => !f.enabled)
        .map((f) => f.name)
    ).toEqual(['tags', 'day']);
    await generate(hits, 450);
    await waitForServer(
      async () =>
        (await chAdmin(`SELECT count() FROM ${CH_FIXTURE_DATABASE}.${CH_TABLE}`)) === '450',
      { label: 'the ClickHouse rows', timeoutMs: 60_000 }
    );
    expect(
      await chAdmin(`SELECT countIf(length(tags) > 0) FROM ${CH_FIXTURE_DATABASE}.${CH_TABLE}`)
    ).toBe('0');
  }, 240_000);
});
