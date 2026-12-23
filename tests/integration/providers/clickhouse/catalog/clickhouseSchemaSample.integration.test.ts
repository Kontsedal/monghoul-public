import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { ClickhouseProfileInput } from '@shared/providers/clickhouse/clickhouseProfile';
import { READONLY_VALUES_NOTICE } from '@sidecar/providers/clickhouse/run/clickhouseReads';
import { DICTIONARY_SCHEMA_TEXT } from '@sidecar/schema/sqlSchemaRouter';
import { rejection } from '@tests/helpers/rejection';
import {
  CH_FIXTURE_DATABASE,
  CH_FIXTURE_USERS,
  CH_SERVER_NAMES,
  CH_SERVERS,
  type ChFixtureServer,
  type ChFixtureUser,
  chFixtureHost,
  clickhouseFixtureUp
} from '@tests/helpers/servers/clickhouseFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * Schema Analysis of a ClickHouse table on the fixture: a table with a sampling key samples with
 * SAMPLE, a table with none reads its first rows, a `readonly = 1` user analyzes a MergeTree table
 * but not a plain view, and a dictionary is refused. The sampled table is made here by the admin
 * user, and dropped after.
 */

const up = await clickhouseFixtureUp();
const host = up ? chFixtureHost() : '127.0.0.1';

async function adminQuery(server: ChFixtureServer, query: string): Promise<void> {
  const response = await fetch(`http://${host}:${CH_SERVERS[server].port}/`, {
    method: 'POST',
    headers: {
      'X-ClickHouse-User': CH_FIXTURE_USERS.admin.user,
      'X-ClickHouse-Key': CH_FIXTURE_USERS.admin.password
    },
    body: query
  });
  if (!response.ok) throw new Error(await response.text());
}

beforeAll(async () => {
  if (!up) return;
  for (const server of CH_SERVER_NAMES) {
    await adminQuery(server, `DROP TABLE IF EXISTS ${CH_FIXTURE_DATABASE}.sa_sampled`);
    await adminQuery(
      server,
      `CREATE TABLE ${CH_FIXTURE_DATABASE}.sa_sampled (id UInt64, kind String)
       ENGINE = MergeTree ORDER BY intHash32(id) SAMPLE BY intHash32(id)`
    );
    await adminQuery(
      server,
      `INSERT INTO ${CH_FIXTURE_DATABASE}.sa_sampled
       SELECT number, ['a', 'b'][number % 2 + 1] FROM numbers(100000)`
    );
  }
});
afterAll(async () => {
  if (!up) return;
  for (const server of CH_SERVER_NAMES) {
    await adminQuery(server, `DROP TABLE IF EXISTS ${CH_FIXTURE_DATABASE}.sa_sampled`);
  }
});

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`ch-sample-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

async function profile(server: ChFixtureServer, user: ChFixtureUser = 'reader'): Promise<string> {
  const input: ClickhouseProfileInput = {
    providerId: 'clickhouse',
    name: `ch-sample-${Math.random().toString(36).slice(2, 6)}`,
    color: null,
    storeResultDocs: null,
    writeProtection: null,
    savePassword: true,
    config: {
      version: 1,
      host,
      port: CH_SERVERS[server].port,
      database: CH_FIXTURE_DATABASE,
      username: CH_FIXTURE_USERS[user].user,
      tls: { mode: 'disable' },
      connectTimeoutMs: 5000,
      queryTimeoutMs: 30_000,
      resultCap: 1000,
      accessMode: 'read-only'
    },
    secrets: {
      password: { action: 'set', value: CH_FIXTURE_USERS[user].password, persist: true },
      sshPassword: { action: 'keep' }
    }
  };
  return (await app.caller.providerProfiles.create({ profile: input })).id;
}

const object = (name: string, kind = 'table') => ({
  version: 1 as const,
  providerId: 'clickhouse' as const,
  kind,
  database: CH_FIXTURE_DATABASE,
  name
});

let operations = 0;
const analyze = (connectionId: string, locator: unknown, sampleSize = 500) =>
  app.caller.sqlSchema.analyze({
    connectionId,
    locator,
    sampleSize,
    operationId: `ch-sample-${++operations}`
  });

describe.skipIf(!up)('Schema Analysis of a ClickHouse table', () => {
  for (const server of CH_SERVER_NAMES) {
    it(`${server}: SAMPLE on a sampling key, the first rows else, with the exact bounds`, async () => {
      const connectionId = await profile(server);
      const sampled = await analyze(connectionId, object('sa_sampled'));
      expect(sampled.sampling).toEqual({ method: 'sample' });
      expect(sampled.sampleSize).toBeGreaterThan(0);
      expect(sampled.sampleSize).toBeLessThanOrEqual(500);
      expect(sampled.documentCount).toBe(100_000);
      const values = await analyze(connectionId, object('value_types'), 10);
      expect(values.sampling).toEqual({ method: 'first-rows' });
      const u64 = values.fields.find((field) => field.name === 'u64');
      expect(u64).toMatchObject({ types: ['UInt64'], max: '18446744073709551615', min: '0' });
      const d76 = values.fields.find((field) => field.name === 'd76');
      expect(
        d76?.min?.startsWith('-12345678901234567890123456789012345678901234567890123456.')
      ).toBe(true);
    }, 60_000);

    it(`${server}: a readonly = 1 user analyzes a table but not a plain view`, async () => {
      const connectionId = await profile(server, 'readonly');
      const users = await analyze(connectionId, object('users'), 50);
      expect(users.sampleSize).toBe(50);
      // NaN and infinity come as NULL for this user: the float columns show no NULL count, and
      // the answer says why.
      const values = await analyze(connectionId, object('value_types'), 10);
      const f64 = values.fields.find((field) => field.name === 'f64');
      expect(f64).toMatchObject({ statsUnknown: true });
      // no count, range or values that NaN and infinity could change.
      for (const key of ['nulls', 'distinct', 'min', 'max', 'values'] as const) {
        expect(f64?.[key]).toBeUndefined();
      }
      expect(values.notices).toContain(READONLY_VALUES_NOTICE);
      const view = await rejection(analyze(connectionId, object('big_buyers', 'view')));
      expect(view).toMatchObject({ code: 'BAD_REQUEST' });
      expect(view.message).toContain('cannot set a time limit');
      expect(
        await rejection(analyze(connectionId, object('user_names', 'dictionary')))
      ).toMatchObject({ code: 'PRECONDITION_FAILED', message: DICTIONARY_SCHEMA_TEXT });
    }, 60_000);
  }
});
