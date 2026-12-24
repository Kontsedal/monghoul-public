import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import {
  CH_FIXTURE_USERS,
  CH_SERVER_NAMES,
  CH_SERVERS,
  type ChFixtureServer,
  chFixtureHost,
  chSuiteDatabase,
  clickhouseFixtureUp
} from '@tests/helpers/servers/clickhouseFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * Generate Data into a ClickHouse table through the routes on the fixture: the default tree of a
 * table with every generated type writes 12,000 rows in three batches of 5,000, and the writer's
 * checks pass every value. A DateTime in a zone with a clock change is written as the zone's wall
 * clock of a real instant, so no value falls in the skipped hour. The Array and the MATERIALIZED
 * column stay out of the INSERT and take their defaults. The admin user makes and drops the suite's
 * own table in its own database; the writer user generates.
 */

const up = await clickhouseFixtureUp();
const host = up ? chFixtureHost() : '127.0.0.1';
const RUN = crypto.randomUUID().slice(0, 8);
const suite = chSuiteDatabase('generate');
const DB = suite.name;
const NAME = `dg07_${RUN}_all`;

async function asAdmin(server: ChFixtureServer, query: string): Promise<string> {
  const admin = CH_FIXTURE_USERS.admin;
  const response = await fetch(`http://${host}:${CH_SERVERS[server].port}/`, {
    method: 'POST',
    headers: { 'X-ClickHouse-User': admin.user, 'X-ClickHouse-Key': admin.password },
    body: query
  });
  const text = await response.text();
  if (!response.ok) throw new Error(text);
  return text.replace(/\n$/, '');
}

const CREATE = `CREATE TABLE ${DB}.${NAME} (
  id UInt32, u8 UInt8, i128 Int128, f Float64, price Decimal(9, 2), flag Bool, s String,
  fs FixedString(4), d Date, d32 Date32, kyiv DateTime('Europe/Kyiv'), at64 DateTime64(3, 'UTC'),
  local DateTime, uid UUID, ip IPv4, ip6 IPv6, e8 Enum8('red' = 1, 'green' = 2),
  n Nullable(Int32), lc LowCardinality(String), tags Array(String),
  made Date MATERIALIZED today()
) ENGINE = MergeTree ORDER BY id`;

let app: TestApp;

describe.skipIf(!up)('Generate Data into ClickHouse through the routes', () => {
  beforeAll(async () => {
    await suite.create();
    for (const server of CH_SERVER_NAMES) await asAdmin(server, CREATE);
  });
  afterAll(() => suite.drop());
  beforeEach(async () => {
    app = await createTestApp(`ch-generate-route-${Math.random().toString(36).slice(2, 8)}`);
  });
  afterEach(() => {
    app.cleanup();
  });

  async function profile(server: ChFixtureServer) {
    const login = CH_FIXTURE_USERS.writer;
    const { id } = await app.caller.providerProfiles.create({
      profile: {
        providerId: 'clickhouse',
        name: `ch-generate-${Math.random().toString(36).slice(2, 8)}`,
        color: null,
        storeResultDocs: null,
        writeProtection: null,
        savePassword: true,
        config: {
          version: 1,
          host,
          port: CH_SERVERS[server].port,
          database: DB,
          username: login.user,
          tls: { mode: 'disable' },
          connectTimeoutMs: 5000,
          queryTimeoutMs: 30_000,
          resultCap: 1000,
          accessMode: 'read-write'
        },
        secrets: {
          password: { action: 'set', value: login.password, persist: true },
          sshPassword: { action: 'keep' }
        }
      }
    });
    return id;
  }

  const locator = {
    version: 1 as const,
    providerId: 'clickhouse' as const,
    kind: 'table' as const,
    database: DB,
    name: NAME
  };

  async function settled(operationId: string) {
    for (let i = 0; i < 1200; i++) {
      const row = app.operationsModel.getAll().find((operation) => operation.id === operationId);
      if (row && row.status !== 'running') return row;
      await Bun.sleep(50);
    }
    throw new Error(`${operationId} did not settle`);
  }

  for (const server of CH_SERVER_NAMES) {
    it(`${server}: 12,000 rows of every generated type pass the writer's checks`, async () => {
      const connectionId = await profile(server);
      const description = await app.caller.sqlGenerate.describe({ connectionId, locator });
      const fields = description.fields;
      // Every column takes a value except the Array and the MATERIALIZED column.
      expect(fields.filter((f) => !f.node.enabled).map((f) => f.column)).toEqual(['tags', 'made']);
      const review = await app.caller.sqlGenerate.prepare({
        connectionId,
        locator,
        fields,
        count: 12_000
      });
      const operationId = `gen-ch-${server}`;
      await app.caller.sqlGenerate.start({
        connectionId,
        locator,
        operationId,
        fields,
        count: 12_000,
        fingerprint: description.table.fingerprint,
        writeReviewToken: review.token
      });
      const done = await settled(operationId);
      expect(done.status).toBe('completed');
      expect(await asAdmin(server, `SELECT count() FROM ${DB}.${NAME}`)).toBe('12000');
      // The sorting key counts up from 1; the Array took its default.
      expect(await asAdmin(server, `SELECT min(id), max(id) FROM ${DB}.${NAME}`)).toBe('1\t12000');
      expect(await asAdmin(server, `SELECT countIf(length(tags) > 0) FROM ${DB}.${NAME}`)).toBe(
        '0'
      );
      await asAdmin(server, `TRUNCATE TABLE ${DB}.${NAME}`);
    }, 120_000);
  }
});
