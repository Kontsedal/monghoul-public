/**
 * The export of a PostgreSQL draft's loaded result.
 *
 * `export.exportSqlResult` reads the draft's own result by its tab and operation, and never takes
 * rows from the window. CSV keeps the column names in ordinal order, duplicates too, and every
 * digit; JSON is `{columns, rows, completeness}`; Excel writes a value a double cannot hold as
 * text. A replaced result, a result whose rows were not saved, and a cut value the user did not
 * confirm write no file and no history row. No case needs a PostgreSQL server.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { PostgresqlConfig } from '@shared/providers/postgresql/postgresqlConfig';
import {
  type SqlCell,
  type SqlColumn,
  type SqlResult,
  tabularOf
} from '@shared/providers/sql/sqlResult';
import { RESULT_CHANGED_TEXT } from '@sidecar/dataTransfer/export/resultExportSource';
import { CUT_VALUES_TEXT, ROWS_NOT_SAVED_TEXT } from '@sidecar/dataTransfer/export/sqlResultExport';
import { setBundlePath } from '@sidecar/platform/workerPaths';
import { TelemetryEvents } from '@sidecar/telemetry';
import { forgetProviderResult } from '@sidecar/workspace/tabs/providerSessionResults';
import { ProviderTabRuns } from '@sidecar/workspace/tabs/providerTabRuns';
import { activityRows } from '@tests/helpers/app/activityRows';
import { activityOf } from '@tests/helpers/app/logRows';
import { rejection } from '@tests/helpers/rejection';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import { spyTelemetry } from '@tests/helpers/telemetrySpy';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';
import ExcelJS from 'exceljs';

let app: TestApp;
let runs: ProviderTabRuns;
let dir: string;
let tabId: string;
let connectionId: string;

const column = (ordinal: number, name: string, typeName: string, category: SqlColumn['category']) =>
  ({
    id: `c${ordinal}`,
    ordinal,
    name,
    typeOid: 20,
    typeName,
    category,
    format: 'postgres-text'
  }) as SqlColumn;

/** Two columns named `n`, a big integer, a decimal, a boolean, text that needs quotes, NULL. */
const COLUMNS = [
  column(0, 'n', 'int8', 'integer'),
  column(1, 'n', 'text', 'text'),
  column(2, 'price', 'numeric', 'decimal'),
  column(3, 'ok', 'bool', 'boolean')
];
const ROWS: SqlCell[][] = [
  ['9007199254740993', 'a,b', '12.50', 't'],
  ['7', 'x"y', '0.5', 'f'],
  [null, 'line\nbreak', null, null]
];

/** The same result as ClickHouse's: its columns have ClickHouse's type text and format. */
function clickhouseResultOf(result: SqlResult): SqlResult {
  const payload = tabularOf(result)!;
  return {
    ...result,
    providerId: 'clickhouse',
    payload: {
      ...payload,
      columns: payload.columns.map(({ typeOid: _oid, ...column }) => ({
        ...column,
        typeName: 'String',
        format: 'clickhouse-json'
      }))
    }
  } as SqlResult;
}

/** The same result as SQLite's: its columns have SQLite's type text and format. */
function sqliteResultOf(result: SqlResult): SqlResult {
  const payload = tabularOf(result)!;
  return {
    ...result,
    providerId: 'sqlite',
    payload: {
      ...payload,
      columns: payload.columns.map(({ typeOid: _oid, ...column }) => ({
        ...column,
        typeName: 'TEXT',
        format: 'sqlite-text'
      }))
    }
  } as SqlResult;
}

function resultOf(operationId: string, rows: SqlCell[][] = ROWS): SqlResult {
  const cut = rows.some((row) => row.some((cell) => cell !== null && typeof cell !== 'string'));
  return {
    version: 1,
    providerId: 'postgresql',
    operationId,
    requestDigest: 'd'.repeat(64),
    status: 'success',
    executedAt: '2026-10-22T00:00:00.000Z',
    executionTimeMs: 3,
    connectionTimeMs: 1,
    resultLimit: 1000,
    statementClass: 'read',
    command: 'SELECT',
    payload: {
      kind: 'tabular',
      columns: COLUMNS,
      rows,
      completeness: {
        reason: cut ? 'value-limit' : 'complete',
        rowsComplete: true,
        // A cut value makes the values incomplete; the stored result checks the flags.
        valuesComplete: !cut,
        continuation: null,
        rerunRequired: cut
      }
    }
  };
}

beforeEach(async () => {
  app = await createTestApp(`sql-export-${Math.random().toString(36).slice(2, 8)}`);
  runs = new ProviderTabRuns(app.workspaceRepo, (id) => app.caller.tab.get({ id }));
  dir = mkdtempSync(join(tmpdir(), 'monghoul-sql-export-'));
  const config: PostgresqlConfig = {
    version: 1,
    host: '127.0.0.1',
    port: 1,
    database: 'shop',
    username: 'reader',
    tls: { mode: 'disable' },
    connectTimeoutMs: 5000,
    queryTimeoutMs: 30_000,
    resultCap: 1000,
    accessMode: 'read-only'
  };
  connectionId = (
    await app.caller.providerProfiles.create({
      profile: {
        providerId: 'postgresql',
        name: 'Analytics',
        color: null,
        storeResultDocs: null,
        writeProtection: null,
        savePassword: true,
        config,
        secrets: { password: { action: 'keep' }, sshPassword: { action: 'keep' } }
      }
    })
  ).id;
  tabId = (
    await app.caller.providerTabs.create({
      connectionId,
      request: {
        version: 1,
        providerId: 'postgresql',
        kind: 'sql',
        database: 'shop',
        schema: 'sales',
        text: 'SELECT 1',
        parameters: []
      }
    })
  ).id;
});

afterEach(async () => {
  forgetProviderResult(tabId);
  await app.cleanup();
  rmSync(dir, { recursive: true, force: true });
});

async function ranAs(operationId: string, rows?: SqlCell[][], storeDocuments = true) {
  await runs.setExecuting(tabId, operationId);
  await runs.setResult(tabId, resultOf(operationId, rows), { operationId, storeDocuments });
}

const history = () =>
  activityRows(app.mcpModels.operationLogsModel, { categories: ['transfer'], actions: ['export'] });

const exportAs = (
  operationId: string,
  format: 'csv' | 'tsv' | 'json' | 'xlsx',
  name: string,
  acceptCut?: boolean
) =>
  app.caller.export.exportSqlResult({
    tabId,
    operationId,
    format,
    grant: app.grant(join(dir, name), 'write'),
    ...(acceptCut === undefined ? {} : { acceptCut })
  });

describe('export.exportSqlResult', () => {
  it('writes CSV with the ordinal headers, duplicates kept, every digit, and one history row', async () => {
    await ranAs('op-1');
    const answer = await exportAs('op-1', 'csv', 'rows.csv');
    expect(answer).toMatchObject({ success: true, documentCount: 3 });
    const text = readFileSync(join(dir, 'rows.csv'), 'utf8');
    expect(text).toBe(
      '﻿n,n,price,ok\n9007199254740993,"a,b",12.50,t\n7,"x""y",0.5,f\n,"line\nbreak",,\n'
    );
    const rows = await history();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      connectionId,
      providerId: 'postgresql',
      state: 'success',
      counts: { returned: '3' },
      transfer: { format: 'csv' }
    });
    // One root row, from the tab.
    expect(activityOf(app.db, rows[0]!.logId)).toMatchObject({
      category: 'transfer',
      action: 'export',
      source: 'tab',
      origin: 'user'
    });
    // The draft's connection by name, its database and schema.
    const snapshot = app.sqlite
      .query('SELECT target_snapshot FROM operation_logs WHERE id = ?')
      .get(rows[0]!.logId) as { target_snapshot: string };
    expect(JSON.parse(snapshot.target_snapshot)).toMatchObject({
      profileId: connectionId,
      label: 'Analytics',
      native: { locator: { kind: 'schema', database: 'shop', schema: 'sales' } }
    });
    expect(rows[0]!.parentOperationId).toBeNull();
  });

  it('a written export sends export:completed with the engine, the format and buckets', async () => {
    const telemetry = spyTelemetry();
    try {
      await ranAs('op-1');
      await exportAs('op-1', 'csv', 'rows.csv');
      expect(telemetry.tracked).toEqual([
        [
          TelemetryEvents.EXPORT_COMPLETED,
          {
            provider: 'postgresql',
            format: 'csv',
            doc_count_bucket: '<100',
            duration_bucket: expect.any(String)
          }
        ]
      ]);
    } finally {
      telemetry.restore();
    }
  });

  it('a write that fails ends its row as an error', async () => {
    await ranAs('op-1');
    const missing = join(dir, 'no-such-dir', 'rows.csv');
    await rejection(
      app.caller.export.exportSqlResult({
        tabId,
        operationId: 'op-1',
        format: 'csv',
        grant: app.grant(missing, 'write')
      })
    );
    const rows = await history();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ state: 'error', error: { code: 'OPERATION_FAILED' } });
  });

  it('writes TSV as CSV with a tab: the BOM, a field with a tab or a break is quoted', async () => {
    await ranAs('op-1', [
      ['1', 'tab\there', '2.5', 't'],
      [null, 'a,b', null, 'f']
    ]);
    const answer = await exportAs('op-1', 'tsv', 'rows.tsv');
    expect(answer).toMatchObject({ success: true, documentCount: 2 });
    expect(readFileSync(join(dir, 'rows.tsv'), 'utf8')).toBe(
      '﻿n\tn\tprice\tok\n1\t"tab\there"\t2.5\tt\n\ta,b\t\tf\n'
    );
    expect((await history())[0]).toMatchObject({ transfer: { format: 'tsv' } });
  });

  it('writes JSON as {columns, rows, completeness}', async () => {
    await ranAs('op-1');
    await exportAs('op-1', 'json', 'rows.json');
    const json = JSON.parse(readFileSync(join(dir, 'rows.json'), 'utf8'));
    expect(json.columns.map((c: SqlColumn) => c.id)).toEqual(['c0', 'c1', 'c2', 'c3']);
    expect(json.rows).toEqual(ROWS);
    expect(json.completeness).toMatchObject({ rowsComplete: true });
  });

  it('writes Excel; a number Excel cannot hold to every digit is text', async () => {
    await ranAs('op-1');
    await exportAs('op-1', 'xlsx', 'rows.xlsx');
    const book = new ExcelJS.Workbook();
    await book.xlsx.readFile(join(dir, 'rows.xlsx'));
    const sheet = book.worksheets[0]!;
    expect(sheet.getRow(1).values).toEqual([undefined, 'n', 'n', 'price', 'ok']);
    expect(sheet.getRow(2).values).toEqual([undefined, '9007199254740993', 'a,b', 12.5, true]);
    // A decimal keeps its scale as the number format.
    expect(sheet.getRow(2).getCell(3).numFmt).toBe('0.00');
    expect(sheet.getRow(3).values).toEqual([undefined, 7, 'x"y', 0.5, false]);
  });

  it('refuses a result a later run replaced, and records nothing', async () => {
    await ranAs('op-1');
    await ranAs('op-2');
    expect(await rejection(exportAs('op-1', 'csv', 'old.csv'))).toMatchObject({
      code: 'CONFLICT',
      message: RESULT_CHANGED_TEXT
    });
    expect(existsSync(join(dir, 'old.csv'))).toBe(false);
    expect(await history()).toHaveLength(0);
  });

  it('exports the rows this session kept off disk, and refuses once they are gone', async () => {
    await ranAs('op-1', ROWS, false);
    await exportAs('op-1', 'csv', 'session.csv');
    expect(readFileSync(join(dir, 'session.csv'), 'utf8')).toContain('9007199254740993');
    forgetProviderResult(tabId);
    expect(await rejection(exportAs('op-1', 'csv', 'gone.csv'))).toMatchObject({
      code: 'PRECONDITION_FAILED',
      message: ROWS_NOT_SAVED_TEXT
    });
    expect(existsSync(join(dir, 'gone.csv'))).toBe(false);
  });

  it('asks before it writes the start of a cut value, and writes it once confirmed', async () => {
    const cut: SqlCell[][] = [
      ['1', { kind: 'truncated', prefix: 'start of', originalBytes: 2_000_000 }, '1', 't']
    ];
    await ranAs('op-1', cut);
    expect(await rejection(exportAs('op-1', 'csv', 'cut.csv'))).toMatchObject({
      code: 'PRECONDITION_FAILED',
      message: CUT_VALUES_TEXT
    });
    expect(existsSync(join(dir, 'cut.csv'))).toBe(false);
    await exportAs('op-1', 'csv', 'cut.csv', true);
    // The start of a cut value carries its label.
    expect(readFileSync(join(dir, 'cut.csv'), 'utf8')).toContain(
      '1,start of [cut: the full value is 2000000 bytes],1,t'
    );
  });

  it("exports a RETURNING write's loaded rows and runs nothing; a command-only write has no rows to export", async () => {
    const write = (operationId: string, payload: SqlResult['payload']): SqlResult => ({
      ...resultOf(operationId),
      statementClass: 'dml',
      command: 'UPDATE',
      payload,
      affectedRows: '3',
      writeOutcome: 'committed',
      commitAcknowledgedAt: '2026-10-22T00:00:01.000Z'
    });
    await runs.setExecuting(tabId, 'op-w');
    await runs.setResult(tabId, write('op-w', resultOf('op-w').payload), {
      operationId: 'op-w',
      storeDocuments: true
    });
    const logsBefore = app.sqlite
      .query("SELECT count(*) AS n FROM operation_logs WHERE category = 'query'")
      .get();
    expect(await exportAs('op-w', 'json', 'returned.json')).toMatchObject({
      success: true,
      documentCount: 3
    });
    expect(JSON.parse(readFileSync(join(dir, 'returned.json'), 'utf8')).rows).toEqual(ROWS);
    // CSV and Excel take the same rows as a read's.
    await exportAs('op-w', 'csv', 'returned.csv');
    expect(readFileSync(join(dir, 'returned.csv'), 'utf8')).toBe(
      '\uFEFFn,n,price,ok\n9007199254740993,"a,b",12.50,t\n7,"x""y",0.5,f\n,"line\nbreak",,\n'
    );
    await exportAs('op-w', 'xlsx', 'returned.xlsx');
    const book = new ExcelJS.Workbook();
    await book.xlsx.readFile(join(dir, 'returned.xlsx'));
    expect(book.worksheets[0]?.rowCount).toBe(4);
    // The export reads the stored rows: no query row, so nothing ran again.
    expect(
      app.sqlite.query("SELECT count(*) AS n FROM operation_logs WHERE category = 'query'").get()
    ).toEqual(logsBefore);
    expect(await history()).toHaveLength(3);

    await runs.setExecuting(tabId, 'op-c');
    await runs.setResult(
      tabId,
      write('op-c', { kind: 'command', command: 'UPDATE', affectedRows: '3' }),
      { operationId: 'op-c', storeDocuments: true }
    );
    expect(await rejection(exportAs('op-c', 'csv', 'command.csv'))).toMatchObject({
      code: 'PRECONDITION_FAILED',
      message: ROWS_NOT_SAVED_TEXT
    });
    expect(existsSync(join(dir, 'command.csv'))).toBe(false);
  });

  it('a ClickHouse export logs a ClickHouse database as its target', async () => {
    const chId = (
      await app.caller.providerProfiles.create({
        profile: {
          providerId: 'clickhouse',
          name: 'Events',
          color: null,
          storeResultDocs: null,
          writeProtection: null,
          savePassword: true,
          config: {
            version: 1,
            host: '127.0.0.1',
            port: 1,
            database: 'events',
            username: 'reader',
            tls: { mode: 'disable' },
            connectTimeoutMs: 5000,
            queryTimeoutMs: 30_000,
            resultCap: 1000,
            accessMode: 'read-only'
          },
          secrets: { password: { action: 'keep' }, sshPassword: { action: 'keep' } }
        }
      })
    ).id;
    const chTab = (
      await app.caller.providerTabs.create({
        connectionId: chId,
        request: {
          version: 1,
          providerId: 'clickhouse',
          kind: 'sql',
          database: 'events',
          schema: null,
          text: 'SELECT 1',
          parameters: []
        }
      })
    ).id;
    await runs.setExecuting(chTab, 'op-ch');
    await runs.setResult(chTab, clickhouseResultOf(resultOf('op-ch')), {
      operationId: 'op-ch',
      storeDocuments: true
    });
    const answer = await app.caller.export.exportSqlResult({
      tabId: chTab,
      operationId: 'op-ch',
      format: 'csv',
      grant: app.grant(join(dir, 'events.csv'), 'write')
    });
    expect(answer).toMatchObject({ success: true });
    const row = (await history()).find((r) => r.connectionId === chId)!;
    const snapshot = app.sqlite
      .query('SELECT target_snapshot FROM operation_logs WHERE id = ?')
      .get(row.logId) as { target_snapshot: string };
    expect(JSON.parse(snapshot.target_snapshot)).toMatchObject({
      profileId: chId,
      label: 'Events',
      native: {
        providerId: 'clickhouse',
        locator: { providerId: 'clickhouse', kind: 'database', database: 'events' }
      }
    });
    forgetProviderResult(chTab);
  });

  it('a SQLite export logs the profile only, with no PostgreSQL target and no path', async () => {
    // The profile's create opens the file in a host process from the source entry.
    setBundlePath(resolve(REPO_ROOT, 'src/sidecar/index.ts'));
    const file = join(dir, 'local.db');
    const sqliteId = (
      await app.caller.providerProfiles.create({
        profile: {
          providerId: 'sqlite',
          name: 'Local',
          color: null,
          storeResultDocs: null,
          writeProtection: null,
          config: { version: 1, queryTimeoutMs: 30_000, resultCap: 1000, accessMode: 'read-only' },
          file: { grant: app.grant(file, 'write'), intent: 'create' }
        }
      })
    ).id;
    const sqliteTab = (
      await app.caller.providerTabs.create({
        connectionId: sqliteId,
        request: {
          version: 1,
          providerId: 'sqlite',
          kind: 'sql',
          database: 'main',
          schema: null,
          text: 'SELECT 1',
          parameters: []
        }
      })
    ).id;
    await runs.setExecuting(sqliteTab, 'op-sq');
    await runs.setResult(sqliteTab, sqliteResultOf(resultOf('op-sq')), {
      operationId: 'op-sq',
      storeDocuments: true
    });
    const answer = await app.caller.export.exportSqlResult({
      tabId: sqliteTab,
      operationId: 'op-sq',
      format: 'csv',
      grant: app.grant(join(dir, 'local.csv'), 'write')
    });
    expect(answer).toMatchObject({ success: true });
    const row = (await history()).find((r) => r.connectionId === sqliteId)!;
    const snapshot = app.sqlite
      .query('SELECT target_snapshot FROM operation_logs WHERE id = ?')
      .get(row.logId) as { target_snapshot: string };
    const target = JSON.parse(snapshot.target_snapshot);
    expect(target).toMatchObject({ profileId: sqliteId, label: 'Local' });
    expect(target.native).toBeUndefined();
    expect(snapshot.target_snapshot).not.toContain('local.db');
    forgetProviderResult(sqliteTab);
  });

  it('refuses a closed draft', async () => {
    await ranAs('op-1');
    await app.caller.tab.remove({ id: tabId });
    expect(await rejection(exportAs('op-1', 'csv', 'closed.csv'))).toMatchObject({
      code: 'NOT_FOUND'
    });
  });
});
