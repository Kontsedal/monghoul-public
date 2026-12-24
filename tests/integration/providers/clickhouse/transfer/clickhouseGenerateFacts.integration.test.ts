import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import {
  defaultFieldsOf,
  generateAggregateText,
  generateNestedText,
  generateProblem,
  generateTableOf,
  type SqlGenerateTable
} from '@shared/providers/sql/sqlGenerate';
import { IMPORT_TABLE_ONLY_TEXT } from '@shared/providers/sql/sqlTableImport';
import type { SqlTableWriter } from '@sidecar/providers/sql/transfer/sqlTableWriter';
import { rejection } from '@tests/helpers/rejection';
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
 * ClickHouse's facts of a Generate Data run on the fixture: MATERIALIZED, ALIAS and DEFAULT
 * columns, Enum8, Decimal, DateTime64, Nullable, LowCardinality, a DateTime with no zone of its
 * own, an Array and an aggregate state column that generation does not write, the sorting key and
 * the CHECK count; a view refused. The admin user makes and drops the suite's own database with its
 * tables; the writer user reads the facts through the app's runtime.
 */

const up = await clickhouseFixtureUp();
const host = up ? chFixtureHost() : '127.0.0.1';
const RUN = crypto.randomUUID().slice(0, 8);
const suite = chSuiteDatabase('genfacts');
const DB = suite.name;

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

const names = { facts: `dg05_${RUN}_facts`, view: `dg05_${RUN}_view` } as const;

const TABLES = [
  `CREATE TABLE ${DB}.${names.facts} (
    id UInt32,
    label String DEFAULT 'none',
    day Date MATERIALIZED today(),
    calc String ALIAS concat('x', label),
    e8 Enum8('red' = 1, 'it''s' = 2),
    price Decimal(9, 2),
    at64 DateTime64(3, 'UTC'),
    local DateTime,
    n Nullable(Int32),
    lc LowCardinality(String),
    tags Array(String),
    total AggregateFunction(sum, UInt64),
    CONSTRAINT positive CHECK price >= 0
  ) ENGINE = MergeTree ORDER BY (id, lc)`,
  `CREATE VIEW ${DB}.${names.view} AS SELECT id FROM ${DB}.${names.facts}`
];

let app: TestApp;

describe.skipIf(!up)('Generate Data facts on ClickHouse', () => {
  beforeAll(async () => {
    await suite.create();
    for (const server of CH_SERVER_NAMES) {
      for (const sql of TABLES) await asAdmin(server, sql);
    }
  });
  afterAll(() => suite.drop());
  beforeEach(async () => {
    app = await createTestApp(`ch-generate-${Math.random().toString(36).slice(2, 8)}`);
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

  const table = (name: string) => ({
    version: 1 as const,
    providerId: 'clickhouse' as const,
    kind: 'table' as const,
    database: DB,
    name
  });

  const writer = (): SqlTableWriter => {
    const found = app.runtime.sqlTableWriters.find((w) => w.providerId === 'clickhouse');
    if (!found?.generationFacts) throw new Error('No ClickHouse generationFacts');
    return found;
  };

  async function generateTable(connectionId: string, name: string): Promise<SqlGenerateTable> {
    const w = writer();
    const described = await w.describe(connectionId, table(name));
    const facts = await w.generationFacts?.(connectionId, table(name), { sampleRows: 20 });
    if (!facts) throw new Error('No facts');
    expect(facts.sortingKey).toEqual(['id', 'lc']);
    return generateTableOf('clickhouse', described.table, facts);
  }

  for (const server of CH_SERVER_NAMES) {
    it(`${server}: computed columns, Enum8, Decimal, DateTime64, Nullable, LowCardinality, Array`, async () => {
      const connectionId = await profile(server);
      const zone = await asAdmin(server, 'SELECT timezone()');
      const t = await generateTable(connectionId, names.facts);
      const col = (name: string) => {
        const found = t.columns.find((c) => c.name === name);
        if (!found) throw new Error(`no column ${name}`);
        return found;
      };
      expect(col('id')).toMatchObject({ inKey: true, unique: false, value: { kind: 'integer' } });
      expect(col('label')).toMatchObject({ hasDefault: true, refusal: null });
      expect(col('day').refusal).toBe('day is a MATERIALIZED column: the server computes it.');
      expect(col('calc').refusal).toBe('calc is a ALIAS column: the server computes it.');
      expect(col('e8').value).toMatchObject({ kind: 'enum', labels: ['red', "it's"] });
      expect(col('price').value).toMatchObject({ kind: 'decimal', precision: 9, scale: 2 });
      expect(col('at64').value).toMatchObject({
        kind: 'timestamp',
        fraction: 3,
        timeZone: 'UTC'
      });
      expect(col('local').value).toMatchObject({ kind: 'timestamp', fraction: 0, timeZone: zone });
      expect(col('n')).toMatchObject({ nullable: true, value: { kind: 'integer' } });
      expect(col('lc')).toMatchObject({ inKey: true, value: { kind: 'text' } });
      // Generation does not write an Array or an aggregate state; the server fills them.
      expect(col('tags')).toMatchObject({
        hasDefault: true,
        refusal: generateNestedText('tags', 'Array(String)')
      });
      expect(col('total')).toMatchObject({
        hasDefault: true,
        refusal: generateAggregateText('total')
      });
      expect(t.checkCount).toBe(1);
      expect(t.foreignKeys).toEqual([]);
      // The default tree: the key counts up, the computed and refused columns are off.
      const fields = defaultFieldsOf(t);
      const on = fields.filter((f) => f.node.enabled).map((f) => f.column);
      expect(on).toEqual(['id', 'e8', 'price', 'at64', 'local', 'n', 'lc']);
      expect(fields.find((f) => f.column === 'id')?.source).toBe('sequence');
      expect(generateProblem(t, fields, 1000)).toBeNull();
    });

    it(`${server}: a view is refused as describe refuses it`, async () => {
      const connectionId = await profile(server);
      const error = await rejection<Error>(
        writer().generationFacts?.(connectionId, table(names.view), { sampleRows: 1 }) ??
          Promise.resolve()
      );
      expect(error.message).toContain(IMPORT_TABLE_ONLY_TEXT);
    });
  }
});
