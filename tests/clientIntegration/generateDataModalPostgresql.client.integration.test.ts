/**
 * The generate window on a PostgreSQL table through the real sidecar: the seed tree comes from the
 * table's columns (a serial key off, a generated column locked, a foreign key on a parent row), the
 * preview shows rows keyed by column, a turned-off required column keeps Generate off, and Generate
 * writes the rows with the review's token. The rows are read back with the driver.
 *
 * Needs the PostgreSQL fixture (`bun run test:postgres:up`) and `bun run test:client:integration`.
 * With `MONGHOUL_PG_REQUIRED=1` a fixture that is not up fails the file; without it the file skips.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import type { generateDataController } from '@renderer/features/modals/dataTransfer/generateDataModal/generateDataModal.controller';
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

const up = await postgresFixtureUp();
const WRITER = FIXTURE_ROLES.writer;

let harness: IntegrationHarness;
let connectionId: string;

async function admin(sql: string): Promise<unknown[]> {
  const client = new pg.Client(fixtureConfig('pg18', 'admin'));
  await client.connect();
  try {
    return (await client.query(sql)).rows;
  } finally {
    await client.end();
  }
}

const LOCATOR = {
  version: 1 as const,
  providerId: 'postgresql' as const,
  kind: 'table' as const,
  database: FIXTURE_DATABASE,
  schema: 'dg_client',
  name: 'child'
};

beforeAll(async () => {
  if (!up) return;
  await admin(`
DROP SCHEMA IF EXISTS dg_client CASCADE;
CREATE SCHEMA dg_client AUTHORIZATION ${WRITER.user};
SET ROLE ${WRITER.user};
CREATE TABLE dg_client.parent (id serial PRIMARY KEY, label text);
INSERT INTO dg_client.parent (label) VALUES ('a'), ('b'), ('c');
CREATE TABLE dg_client.child (
  id serial PRIMARY KEY,
  owner integer NOT NULL REFERENCES dg_client.parent (id),
  email varchar(40) NOT NULL UNIQUE,
  made timestamptz DEFAULT now(),
  twice integer GENERATED ALWAYS AS (id * 2) STORED
);
RESET ROLE;
`);
  await installModalCatalog();
  harness = await createIntegrationHarness();
  const created = await harness.trpc.providerProfiles.create.mutate({
    profile: {
      providerId: 'postgresql',
      name: 'Generate PG',
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config: {
        version: 1,
        host: fixtureHost(),
        port: FIXTURE_SERVERS.pg18.port,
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
  connectionId = created.id;
}, 180_000);

afterAll(async () => {
  if (!up) return;
  resetModalCatalog();
  await harness.dispose();
  await stopSharedSidecar();
  await admin('DROP SCHEMA IF EXISTS dg_client CASCADE');
});

async function openWindow(): Promise<GenerateDataApi> {
  const api = await openModal<GenerateDataApi, 'generate-data'>(harness, 'generate-data', {
    connectionId,
    dbName: FIXTURE_DATABASE,
    collectionName: 'dg_client.child',
    sql: { locator: LOCATOR }
  });
  await waitFor(() => api.fields.peek().length === 5, { label: 'the columns' });
  return api;
}

const count = async () =>
  ((await admin('SELECT count(*)::int AS n FROM dg_client.child'))[0] as { n: number }).n;

describe.skipIf(!up)('Generate Data on a PostgreSQL table', () => {
  it('seeds the columns, previews rows and writes them with the review token', async () => {
    const api = await openWindow();
    expect(api.fields.peek().map((f) => [f.name, f.enabled])).toEqual([
      ['id', false],
      ['owner', true],
      ['email', true],
      ['made', false],
      ['twice', false]
    ]);
    const rows = api.sqlPart?.rows.peek() ?? {};
    expect(rows['sql:twice']?.locked).toBe('twice is a generated column.');
    expect(rows['sql:owner']).toMatchObject({ source: 'parent' });
    expect(rows['sql:owner']?.chips).toContain('Foreign key to dg_client.parent');
    expect(api.sqlProblem.peek()).toBeNull();

    await waitFor(() => api.previewDocs.peek().length === 2, {
      label: 'the preview rows',
      timeoutMs: 15_000
    });
    const [first] = api.previewDocs.peek() as Record<string, string>[];
    expect(Object.keys(first ?? {})).toEqual(['owner', 'email']);
    expect(['1', '2', '3']).toContain(first?.['owner']);
    expect(first?.['email']).toContain('@');

    // A required column turned off keeps Generate off and says why.
    api.updateField('sql:email', { enabled: false });
    expect(api.sqlProblem.peek()).toBe('Turn on email: it has no default and cannot be NULL.');
    api.updateField('sql:email', { enabled: true });

    api.documentCount.set('300');
    await api.handleGenerate();
    await waitForServer(async () => (await count()) === 300, {
      label: 'the generated rows',
      timeoutMs: 30_000
    });
    const owners = (await admin(
      'SELECT count(DISTINCT owner)::int AS n FROM dg_client.child WHERE owner IN (1, 2, 3)'
    )) as { n: number }[];
    expect(owners[0]?.n).toBeGreaterThan(0);
    await waitFor(() => harness.root.api.modal.api.peek() === null, {
      label: 'the window closed after the run',
      timeoutMs: 15_000
    });
  }, 90_000);
});
