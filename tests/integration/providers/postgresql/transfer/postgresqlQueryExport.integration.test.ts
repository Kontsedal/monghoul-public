import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PostgresqlConfig } from '@shared/providers/postgresql/postgresqlConfig';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import type { SqlParameter } from '@shared/providers/sql/sqlRequest';
import {
  NOT_ROWS_TEXT,
  OPEN_TRANSACTION_EXPORT_TEXT,
  QUERY_CHANGED_TEXT,
  READS_ONLY_TEXT,
  RESULT_CHANGED_TEXT
} from '@sidecar/dataTransfer/export/sqlQueryExportRoute';
import { rejection } from '@tests/helpers/rejection';
import {
  FIXTURE_CONNECT_TIMEOUT_MS,
  FIXTURE_DATABASE,
  FIXTURE_ROLES,
  FIXTURE_SERVERS,
  postgresFixtureUp
} from '@tests/helpers/servers/postgresFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * The export of a SQL draft's query: the statement of the result on screen, read again with no row
 * cap, its values bound and its schema on the search path, written to a part file that takes the
 * chosen name only when it is whole. A write, an EXPLAIN, a changed query and another result are
 * refused before any file.
 */

const up = await postgresFixtureUp();
const SERVERS = ['pg15', 'pg18'] as const;
type Server = (typeof SERVERS)[number];

let app: TestApp;
let dir: string;
beforeEach(async () => {
  app = await createTestApp(`pg-qexport-${Math.random().toString(36).slice(2, 8)}`);
  dir = mkdtempSync(join(tmpdir(), 'monghoul-pg-qexport-'));
});
afterEach(async () => {
  await app.cleanup();
  rmSync(dir, { recursive: true, force: true });
});

async function profile(server: Server): Promise<string> {
  const config: PostgresqlConfig = {
    version: 1,
    host: '127.0.0.1',
    port: FIXTURE_SERVERS[server].port,
    database: FIXTURE_DATABASE,
    username: FIXTURE_ROLES.writer.user,
    tls: { mode: 'disable' },
    connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
    queryTimeoutMs: 30_000,
    resultCap: 1000,
    accessMode: 'read-write'
  };
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'postgresql',
      name: `qexport-${server}`,
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config,
      secrets: {
        password: { action: 'set', value: FIXTURE_ROLES.writer.password, persist: true },
        sshPassword: { action: 'keep' }
      }
    }
  });
  return id;
}

async function draft(
  connectionId: string,
  text: string,
  parameters: SqlParameter[] = [],
  schema: string | null = null
): Promise<ProviderQueryTab> {
  return app.caller.providerTabs.create({
    connectionId,
    request: {
      version: 1,
      providerId: 'postgresql',
      kind: 'sql',
      database: FIXTURE_DATABASE,
      schema,
      text,
      parameters
    }
  });
}

let operations = 0;
const nextId = () => `qexport-${Date.now()}-${++operations}`;

/** Runs the draft's only statement and answers its result's operation. */
async function ran(tab: ProviderQueryTab): Promise<string> {
  const operationId = nextId();
  const answer = await app.caller.providerTabs.execute({
    tabId: tab.id,
    expectedRequestRevision: tab.requestRevision,
    selectionStart: 0,
    selectionEnd: 0,
    cursorOffset: 0,
    operationId
  });
  expect(answer.status).toBe('success');
  return operationId;
}

async function settled(operationId: string): Promise<string> {
  for (let i = 0; i < 1200; i++) {
    const row = app.operationsModel.getAll().find((operation) => operation.id === operationId);
    if (row && row.status !== 'running') return row.status;
    await Bun.sleep(50);
  }
  throw new Error(`${operationId} did not settle`);
}

function exportQuery(
  tab: ProviderQueryTab,
  resultOperationId: string,
  file: string,
  format: 'csv' | 'json' = 'csv',
  csvDelimiter?: '\t'
) {
  const operationId = nextId();
  return {
    operationId,
    done: app.caller.sqlExport.exportQuery({
      tabId: tab.id,
      resultOperationId,
      grant: app.grant(file, 'write'),
      operationId,
      format,
      ...(csvDelimiter ? { csvDelimiter } : {})
    })
  };
}

describe.skipIf(!up)('a SQL draft query to a file', () => {
  for (const server of SERVERS) {
    it(`${server}: every row past the cap, with the bound value and the draft's search path`, async () => {
      const id = await profile(server);
      const value = (text: string): SqlParameter => ({ name: null, typeOid: null, text });
      const tab = await draft(
        id,
        'SELECT g, g * $1::int AS twice, current_schema() AS s FROM generate_series(1, 250000) g',
        [value('2')],
        'pg_catalog'
      );
      const result = await ran(tab);
      const file = join(dir, 'all.csv');
      const { operationId, done } = exportQuery(tab, result, file);
      await done;
      expect(await settled(operationId)).toBe('completed');
      const lines = readFileSync(file, 'utf8').trimEnd().split(/\r?\n/);
      expect(lines.length).toBe(250_001);
      expect(lines[1]).toBe('1,2,pg_catalog');
      expect(lines.at(-1)).toBe('250000,500000,pg_catalog');
      // No part file stays beside it.
      expect(readdirSync(dir)).toEqual(['all.csv']);
    });

    it(`${server}: All rows as TSV, a CSV with tabs, and its operation says TSV`, async () => {
      const id = await profile(server);
      const tab = await draft(
        id,
        "SELECT g, 'a' || chr(9) || 'b' AS t FROM generate_series(1, 2500) g",
        [],
        'public'
      );
      const result = await ran(tab);
      const file = join(dir, 'all.tsv');
      const { operationId, done } = exportQuery(tab, result, file, 'csv', '\t');
      await done;
      expect(await settled(operationId)).toBe('completed');
      const operation = app.operationsModel.getAll().find((row) => row.id === operationId);
      expect(operation?.title).toBe('Export the query to TSV');
      const lines = readFileSync(file, 'utf8')
        .replace(/^\uFEFF/, '')
        .trimEnd()
        .split(/\r?\n/);
      expect(lines.length).toBe(2501);
      expect(lines[0]).toBe('g\tt');
      // A field that holds the delimiter is quoted.
      expect(lines[1]).toBe('1\t"a\tb"');
      expect(lines.at(-1)).toBe('2500\t"a\tb"');
    });

    it(`${server}: All rows drops the query's own LIMIT and OFFSET, not a subquery's`, async () => {
      const id = await profile(server);
      const tab = await draft(
        id,
        'WITH few AS (SELECT 1 AS one LIMIT 1) SELECT g FROM generate_series(1, 3000) g, few ORDER BY g LIMIT 10 OFFSET 5',
        [],
        'public'
      );
      const result = await ran(tab);
      const file = join(dir, 'unlimited.csv');
      const { operationId, done } = exportQuery(tab, result, file);
      await done;
      expect(await settled(operationId)).toBe('completed');
      const lines = readFileSync(file, 'utf8').trimEnd().split(/\r?\n/);
      expect(lines.length).toBe(3001);
      expect(lines[1]).toBe('1');
      expect(lines.at(-1)).toBe('3000');
    });

    it(`${server}: a stop removes the part file and keeps the file already there`, async () => {
      const id = await profile(server);
      const tab = await draft(id, 'SELECT g, pg_sleep(0.0005) FROM generate_series(1, 2000000) g');
      const result = await ran(tab);
      const file = join(dir, 'kept.csv');
      writeFileSync(file, 'old\n');
      const { operationId, done } = exportQuery(tab, result, file);
      await done;
      await Bun.sleep(1500);
      app.operationsModel.stop(operationId);
      expect(await settled(operationId)).toBe('cancelled');
      expect(readFileSync(file, 'utf8')).toBe('old\n');
      // The part file goes when the stopped read has ended.
      for (let i = 0; i < 100 && readdirSync(dir).length > 1; i++) await Bun.sleep(50);
      expect(readdirSync(dir)).toEqual(['kept.csv']);
    });

    it(`${server}: two columns of one name fail a JSON file; a failed rename keeps the whole part file`, async () => {
      const id = await profile(server);
      const twice = await draft(id, 'SELECT 1 AS n, 2 AS n');
      const twiceResult = await ran(twice);
      const json = exportQuery(twice, twiceResult, join(dir, 'twice.json'), 'json');
      await json.done;
      expect(await settled(json.operationId)).toBe('failed');
      for (let i = 0; i < 100 && readdirSync(dir).length > 0; i++) await Bun.sleep(50);
      expect(readdirSync(dir)).toEqual([]);
      // A folder at the chosen name: the rename fails, and the whole part file stays.
      const read = await draft(id, 'SELECT g FROM generate_series(1, 10) g');
      const readResult = await ran(read);
      const target = join(dir, 'taken.csv');
      mkdirSync(join(target, 'inside'), { recursive: true });
      const blocked = exportQuery(read, readResult, target);
      await blocked.done;
      expect(await settled(blocked.operationId)).toBe('failed');
      await Bun.sleep(300);
      const kept = readdirSync(dir).filter((name) => name.endsWith('.part'));
      expect(kept).toHaveLength(1);
      expect(readFileSync(join(dir, kept[0]!), 'utf8').trimEnd().split(/\r?\n/)).toHaveLength(11);
    });

    it(`${server}: an open transaction waits for its commit or rollback`, async () => {
      const id = await profile(server);
      const tab = await draft(id, 'SELECT 1 AS a');
      const result = await ran(tab);
      await app.caller.providerTabs.sessionBegin({ tabId: tab.id });
      try {
        const refused = await rejection<{ message: string }>(
          exportQuery(tab, result, join(dir, 'open.csv')).done
        );
        expect(refused.message).toBe(OPEN_TRANSACTION_EXPORT_TEXT);
      } finally {
        await app.caller.providerTabs.sessionRollback({ tabId: tab.id });
      }
    });

    it(`${server}: a write, an EXPLAIN, a changed query and another result are refused before any file`, async () => {
      const id = await profile(server);
      const file = join(dir, 'never.csv');
      const plan = await draft(id, 'EXPLAIN SELECT 1');
      const planResult = await ran(plan);
      expect(
        (await rejection<{ message: string }>(exportQuery(plan, planResult, file).done)).message
      ).toBe(NOT_ROWS_TEXT);
      const read = await draft(id, 'SELECT 1 AS a');
      const readResult = await ran(read);
      expect(
        (await rejection<{ message: string }>(exportQuery(read, 'another-run', file).done)).message
      ).toBe(RESULT_CHANGED_TEXT);
      // The text moved past the result: the export waits for a new Run.
      await app.caller.providerTabs.updateRequest({
        tabId: read.id,
        expectedRequestRevision: read.requestRevision,
        request: { ...read.request, text: 'SELECT 2 AS a' }
      });
      expect(
        (await rejection<{ message: string }>(exportQuery(read, readResult, file).done)).message
      ).toBe(QUERY_CHANGED_TEXT);
      const write = await draft(id, 'UPDATE pg_catalog.pg_class SET relname = relname WHERE false');
      const writeResult = await ran(write).catch(() => 'none');
      const refused = await rejection<{ message: string }>(
        exportQuery(write, writeResult, file).done
      );
      expect([READS_ONLY_TEXT, RESULT_CHANGED_TEXT, QUERY_CHANGED_TEXT]).toContain(refused.message);
      expect(existsSync(file)).toBe(false);
    });
  }
});
