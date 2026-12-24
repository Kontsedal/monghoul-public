import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import type { SqlParameter } from '@shared/providers/sql/sqlRequest';
import { NOT_ROWS_TEXT } from '@sidecar/dataTransfer/export/sqlQueryExportRoute';
import { rejection } from '@tests/helpers/rejection';
import {
  CH_FIXTURE_DATABASE,
  CH_FIXTURE_USERS,
  CH_SERVER_NAMES,
  CH_SERVERS,
  type ChFixtureServer,
  chFixtureHost,
  clickhouseFixtureUp
} from '@tests/helpers/servers/clickhouseFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * The export of a ClickHouse draft's query: every row past the cap, its `{name:Type}` values sent
 * as the Run sends them, and Stop ends the query on the server.
 */

const up = await clickhouseFixtureUp();
const host = up ? chFixtureHost() : '127.0.0.1';
let operations = 0;
const nextId = () => `ch-qexport-${Date.now()}-${++operations}`;

let app: TestApp;
let dir: string;
beforeEach(async () => {
  app = await createTestApp(`ch-qexport-${Math.random().toString(36).slice(2, 8)}`);
  dir = mkdtempSync(join(tmpdir(), 'monghoul-ch-qexport-'));
});
afterEach(async () => {
  await app.cleanup();
  rmSync(dir, { recursive: true, force: true });
});

async function profile(server: ChFixtureServer): Promise<string> {
  const user = CH_FIXTURE_USERS.reader;
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'clickhouse',
      name: `ch-qexport-${server}`,
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config: {
        version: 1,
        host,
        port: CH_SERVERS[server].port,
        database: CH_FIXTURE_DATABASE,
        username: user.user,
        tls: { mode: 'disable' },
        connectTimeoutMs: 5000,
        queryTimeoutMs: 30_000,
        resultCap: 1000,
        accessMode: 'read-only'
      },
      secrets: {
        password: { action: 'set', value: user.password, persist: true },
        sshPassword: { action: 'keep' }
      }
    }
  });
  return id;
}

async function ranDraft(id: string, text: string, parameters: SqlParameter[] = []) {
  const tab: ProviderQueryTab = await app.caller.providerTabs.create({
    connectionId: id,
    request: {
      version: 1,
      providerId: 'clickhouse',
      kind: 'sql',
      database: CH_FIXTURE_DATABASE,
      schema: null,
      text,
      parameters
    }
  });
  const operationId = nextId();
  await app.caller.providerTabs.execute({
    tabId: tab.id,
    expectedRequestRevision: tab.requestRevision,
    selectionStart: 0,
    selectionEnd: 0,
    cursorOffset: 0,
    operationId
  });
  return { tab, result: operationId };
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
      format: 'csv',
      ...(csvDelimiter ? { csvDelimiter } : {})
    })
  };
}

describe.skipIf(!up)('a ClickHouse draft query to a file', () => {
  for (const server of CH_SERVER_NAMES) {
    it(`${server}: every row past the cap, with the draft's value`, async () => {
      const id = await profile(server);
      const { tab, result } = await ranDraft(
        id,
        'SELECT number, number * {k:UInt64} AS times FROM numbers(300000)',
        [{ name: 'k', typeOid: null, text: '3' }]
      );
      const file = join(dir, 'all.csv');
      const { operationId, done } = exportQuery(tab, result, file);
      await done;
      expect(await settled(operationId)).toBe('completed');
      const lines = readFileSync(file, 'utf8').trimEnd().split(/\r?\n/);
      expect(lines.length).toBe(300_001);
      expect(lines.at(-1)).toBe('299999,899997');
      expect(readdirSync(dir)).toEqual(['all.csv']);
    });

    it(`${server}: All rows as TSV, a CSV with tabs, and its operation says TSV`, async () => {
      const id = await profile(server);
      const { tab, result } = await ranDraft(
        id,
        "SELECT number, concat('a', char(9), 'b') AS t FROM numbers(2500)",
        []
      );
      const file = join(dir, 'all.tsv');
      const { operationId, done } = exportQuery(tab, result, file, '\t');
      await done;
      expect(await settled(operationId)).toBe('completed');
      const operation = app.operationsModel.getAll().find((row) => row.id === operationId);
      expect(operation?.title).toBe('Export the query to TSV');
      const lines = readFileSync(file, 'utf8')
        .replace(/^\uFEFF/, '')
        .trimEnd()
        .split(/\r?\n/);
      expect(lines.length).toBe(2501);
      expect(lines[0]).toBe('number\tt');
      expect(lines[1]).toBe('0\t"a\tb"');
      expect(lines.at(-1)).toBe('2499\t"a\tb"');
    });

    it(`${server}: Stop ends the query and leaves no file; an EXPLAIN is refused`, async () => {
      const id = await profile(server);
      const { tab, result } = await ranDraft(
        id,
        'SELECT number, sleepEachRow(0.001) FROM numbers(1000000) SETTINGS max_block_size = 100'
      );
      const file = join(dir, 'stopped.csv');
      const { operationId, done } = exportQuery(tab, result, file);
      await done;
      await Bun.sleep(1500);
      app.operationsModel.stop(operationId);
      expect(await settled(operationId)).toBe('cancelled');
      for (let i = 0; i < 100 && readdirSync(dir).length > 0; i++) await Bun.sleep(50);
      expect(readdirSync(dir)).toEqual([]);
      const plan = await ranDraft(id, 'EXPLAIN SELECT 1');
      const refused = await rejection<{ message: string }>(
        exportQuery(plan.tab, plan.result, join(dir, 'plan.csv')).done
      );
      expect(refused.message).toBe(NOT_ROWS_TEXT);
    });
  }
});
