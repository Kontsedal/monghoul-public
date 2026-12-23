import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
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
 * Write protection turned on while a Generate Data into a PostgreSQL table runs: the next batch is
 * stopped before it is sent, the run ends failed with `BATCH_CANCELLED` in its log row, and the
 * rows of the batches before it stay. The unit test of `sqlTableGenerate` proves the words with a
 * fake writer; this file proves the path through the run coordinator on the fixture. The writer
 * role owns the schema `dg_protect`, which this file makes and drops.
 */

const up = await postgresFixtureUp();
const SERVER = 'pg18' as const;
const WRITER = FIXTURE_ROLES.writer;

async function admin<T>(run: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client(fixtureConfig(SERVER, 'admin'));
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

const SETUP = `
DROP SCHEMA IF EXISTS dg_protect CASCADE;
CREATE SCHEMA dg_protect AUTHORIZATION ${WRITER.user};
SET ROLE ${WRITER.user};
CREATE TABLE dg_protect.rows (id serial PRIMARY KEY, label text NOT NULL, n integer);
RESET ROLE;
`;

beforeAll(async () => {
  if (!up) return;
  await admin((client) => client.query(SETUP));
});
afterAll(async () => {
  if (!up) return;
  await admin((client) => client.query('DROP SCHEMA IF EXISTS dg_protect CASCADE'));
});

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`pg-generate-protect-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => {
  app.cleanup();
});

const locator = {
  version: 1 as const,
  providerId: 'postgresql' as const,
  kind: 'table' as const,
  database: FIXTURE_DATABASE,
  schema: 'dg_protect',
  name: 'rows'
};

const profileInput = (name: string, protect: boolean) => ({
  providerId: 'postgresql' as const,
  name,
  color: null,
  storeResultDocs: null,
  writeProtection: protect ? { enabled: true } : null,
  savePassword: true,
  config: {
    version: 1 as const,
    host: fixtureHost(),
    port: FIXTURE_SERVERS[SERVER].port,
    database: FIXTURE_DATABASE,
    username: WRITER.user,
    tls: { mode: 'disable' as const },
    connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
    queryTimeoutMs: 30_000,
    resultCap: 1000,
    accessMode: 'read-write' as const
  }
});

const operation = (id: string) => app.operationsModel.getAll().find((row) => row.id === id);

async function until(check: () => boolean, label: string, limitMs = 20_000) {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > limitMs) throw new Error(`${label} did not happen`);
    await Bun.sleep(10);
  }
}

const countRows = async () =>
  Number(
    (await admin((client) => client.query('SELECT count(*) FROM dg_protect.rows'))).rows[0]?.count
  );

describe.skipIf(!up)('write protection turned on during a SQL generation', () => {
  it('stops the next batch; the batches before it stay; the log row says BATCH_CANCELLED', async () => {
    const name = `protect-${Math.random().toString(36).slice(2, 8)}`;
    const { id: connectionId } = await app.caller.providerProfiles.create({
      profile: {
        ...profileInput(name, false),
        secrets: {
          password: { action: 'set', value: WRITER.password, persist: true },
          sshPassword: { action: 'keep' }
        }
      }
    });
    const description = await app.caller.sqlGenerate.describe({ connectionId, locator });
    const count = 100_000;
    const review = await app.caller.sqlGenerate.prepare({
      connectionId,
      locator,
      fields: description.fields,
      count
    });
    const operationId = 'gen-protect';
    await app.caller.sqlGenerate.start({
      connectionId,
      locator,
      operationId,
      fields: description.fields,
      count,
      fingerprint: description.table.fingerprint,
      writeReviewToken: review.token
    });
    // At least one batch committed before the edit.
    await until(() => (operation(operationId)?.progress ?? 0) > 0, 'the first batch');
    expect(operation(operationId)?.status).toBe('running');

    const view = await app.caller.providerProfiles.get({ connectionId });
    if (view.providerId !== 'postgresql' || view.availability !== 'available') {
      throw new Error('the profile is not available');
    }
    await app.caller.providerProfiles.update({
      connectionId,
      expectedConfigRevision: view.configRevision,
      profile: {
        ...profileInput(name, true),
        secrets: { password: { action: 'keep' }, sshPassword: { action: 'keep' } }
      }
    });

    await until(() => operation(operationId)?.status !== 'running', 'the stop');
    expect(operation(operationId)?.status).toBe('failed');
    const written = await countRows();
    expect(written).toBeGreaterThan(0);
    expect(written).toBeLessThan(count);

    const [row] = await activityRows(app.operationLogsModel, {
      categories: ['transfer'],
      actions: ['generate'],
      mode: 'all'
    });
    expect(row?.state).toBe('error');
    expect(row?.error?.code).toBe('BATCH_CANCELLED');
    // The log row counts the rows on the server: each batch is one transaction.
    expect(row?.counts?.affected).toBe(String(written));

    // A new run is refused before it writes anything.
    const refused = await app.caller.sqlGenerate
      .start({
        connectionId,
        locator,
        operationId: 'gen-protect-2',
        fields: description.fields,
        count: 10,
        fingerprint: description.table.fingerprint,
        writeReviewToken: review.token
      })
      .then(
        () => null,
        (error: Error) => error.message
      );
    expect(refused).not.toBeNull();
    expect(await countRows()).toBe(written);
  });
});
