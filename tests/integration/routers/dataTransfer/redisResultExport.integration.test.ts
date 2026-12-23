/**
 * The export of a Redis console's stored result.
 *
 * `export.exportRedisResult` reads the console's stored reply by its tab and operation, and never
 * runs the command. CSV, TSV and Excel write the table of a flat reply; JSON writes the typed
 * reply. A nested reply exports as JSON only. A replaced result, a result with no reply or whose
 * reply stayed off disk, and a cut value the user did not confirm write no file and no history
 * row. No case needs a Redis server: the profile points at a port nothing listens on.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RedisReplyJson } from '@shared/providers/redis/redisReply';
import type { RedisResult } from '@shared/providers/redis/redisResult';
import {
  CONSOLE_CLOSED_TEXT,
  JSON_ONLY_TEXT,
  NO_REPLY_TEXT,
  REPLY_NOT_SAVED_TEXT
} from '@sidecar/dataTransfer/export/redisResultExport';
import { RESULT_CHANGED_TEXT } from '@sidecar/dataTransfer/export/resultExportSource';
import { CUT_VALUES_TEXT } from '@sidecar/dataTransfer/export/sqlResultExport';
import { TelemetryEvents } from '@sidecar/telemetry';
import { forgetProviderResult } from '@sidecar/workspace/tabs/providerSessionResults';
import { RedisTabRuns } from '@sidecar/workspace/tabs/redisTabRuns';
import { activityRows } from '@tests/helpers/app/activityRows';
import { rejection } from '@tests/helpers/rejection';
import { spyTelemetry } from '@tests/helpers/telemetrySpy';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';
import ExcelJS from 'exceljs';

let app: TestApp;
let runs: RedisTabRuns;
let dir: string;
let tabId: string;
let connectionId: string;

const bulk = (text: string): RedisReplyJson => ({
  kind: 'bulk',
  bytes: { base64: Buffer.from(text).toString('base64'), size: Buffer.byteLength(text) }
});

/** HGETALL's map of three fields, with its table; one value needs quotes, one is NULL. */
const TABLE_RESULT = (operationId: string): RedisResult => ({
  version: 1,
  providerId: 'redis',
  operationId,
  requestDigest: 'd'.repeat(64),
  status: 'success',
  executedAt: '2026-11-01T12:00:00.000Z',
  executionTimeMs: 2,
  connectionTimeMs: 1,
  database: '0',
  requestRevision: 1,
  command: 'HGETALL',
  commandClass: 'read',
  reply: {
    kind: 'map',
    entries: [
      [bulk('name'), bulk('Ada, Countess')],
      [bulk('visits'), { kind: 'integer', text: '9007199254740993' }],
      [bulk('plan'), { kind: 'null' }]
    ]
  },
  table: {
    kind: 'tabular',
    columns: [
      {
        id: 'c0',
        ordinal: 0,
        name: 'entry',
        typeName: 'bulk',
        format: 'redis-text',
        category: 'text'
      },
      {
        id: 'c1',
        ordinal: 1,
        name: 'value',
        typeName: 'other',
        format: 'redis-text',
        category: 'other'
      }
    ],
    rows: [
      ['name', 'Ada, Countess'],
      ['visits', '9007199254740993'],
      ['plan', null]
    ],
    completeness: {
      rowsComplete: true,
      valuesComplete: true,
      reason: 'complete',
      continuation: null,
      rerunRequired: false
    }
  },
  completeness: { complete: true, reason: 'complete' },
  notices: [{ code: 'not-checked', text: 'The command was not checked.' }]
});

beforeEach(async () => {
  app = await createTestApp(`redis-export-${Math.random().toString(36).slice(2, 8)}`);
  runs = new RedisTabRuns(app.workspaceRepo, (id) => app.caller.tab.get({ id }) as never);
  dir = mkdtempSync(join(tmpdir(), 'monghoul-redis-export-'));
  connectionId = (
    await app.caller.providerProfiles.create({
      profile: {
        providerId: 'redis',
        name: 'Sessions',
        color: null,
        storeResultDocs: null,
        writeProtection: null,
        savePassword: true,
        config: {
          version: 1,
          host: '127.0.0.1',
          port: 1,
          database: 0,
          username: '',
          tls: { mode: 'disable' },
          connectTimeoutMs: 5000,
          queryTimeoutMs: 30_000,
          accessMode: 'read-only',
          keySeparator: ':',
          scanCount: 500,
          databaseFilter: 'with-keys'
        },
        secrets: { password: { action: 'keep' }, sshPassword: { action: 'keep' } }
      } as never
    })
  ).id;
  tabId = (await app.caller.redisTabs.openConsole({ connectionId, database: 0 })).tab.id;
});

afterEach(async () => {
  forgetProviderResult(tabId);
  await app.cleanup();
  rmSync(dir, { recursive: true, force: true });
});

async function ranAs(result: RedisResult, storeDocuments = true) {
  await runs.setResult(tabId, result, {
    operationId: result.operationId,
    storeDocuments
  });
}

const history = () =>
  activityRows(app.mcpModels.operationLogsModel, { categories: ['transfer'], actions: ['export'] });

const exportAs = (
  operationId: string,
  format: 'csv' | 'tsv' | 'json' | 'xlsx',
  name: string,
  acceptCut?: boolean
) =>
  app.caller.export.exportRedisResult({
    tabId,
    operationId,
    format,
    grant: app.grant(join(dir, name), 'write'),
    ...(acceptCut === undefined ? {} : { acceptCut })
  });

describe('export.exportRedisResult', () => {
  it('writes the table as CSV and TSV, every digit, NULL empty, with one history row each', async () => {
    const telemetry = spyTelemetry();
    try {
      await ranAs(TABLE_RESULT('op-1'));
      expect(await exportAs('op-1', 'csv', 'reply.csv')).toMatchObject({
        success: true,
        documentCount: 3
      });
      expect(readFileSync(join(dir, 'reply.csv'), 'utf8')).toBe(
        '﻿entry,value\nname,"Ada, Countess"\nvisits,9007199254740993\nplan,\n'
      );
      await exportAs('op-1', 'tsv', 'reply.tsv');
      expect(readFileSync(join(dir, 'reply.tsv'), 'utf8')).toBe(
        '﻿entry\tvalue\nname\tAda, Countess\nvisits\t9007199254740993\nplan\t\n'
      );
      const rows = await history();
      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({
        connectionId,
        providerId: 'redis',
        state: 'success',
        counts: { returned: '3' }
      });
      const snapshot = app.sqlite
        .query('SELECT target_snapshot FROM operation_logs WHERE id = ?')
        .get(rows[0]!.logId) as { target_snapshot: string };
      expect(JSON.parse(snapshot.target_snapshot)).toMatchObject({
        kind: 'saved',
        profileId: connectionId,
        label: 'Sessions'
      });
      expect(telemetry.tracked[0]).toEqual([
        TelemetryEvents.EXPORT_COMPLETED,
        {
          provider: 'redis',
          format: 'csv',
          doc_count_bucket: '<100',
          duration_bucket: expect.any(String)
        }
      ]);
    } finally {
      telemetry.restore();
    }
  });

  it('writes the typed reply as JSON: the kinds, the base64 bytes, the command name, no argument', async () => {
    await ranAs(TABLE_RESULT('op-1'));
    expect(await exportAs('op-1', 'json', 'reply.json')).toMatchObject({ documentCount: 3 });
    const json = JSON.parse(readFileSync(join(dir, 'reply.json'), 'utf8'));
    expect(json).toMatchObject({
      version: 1,
      command: 'HGETALL',
      database: '0',
      executedAt: '2026-11-01T12:00:00.000Z',
      completeness: { complete: true, reason: 'complete' },
      notices: [{ code: 'not-checked' }]
    });
    expect(json.reply.kind).toBe('map');
    expect(json.reply.entries[1][1]).toEqual({ kind: 'integer', text: '9007199254740993' });
    expect(json.reply.entries[0][1].bytes).toEqual({
      base64: Buffer.from('Ada, Countess').toString('base64'),
      size: 13
    });
  });

  it('writes Excel, with the header row', async () => {
    await ranAs(TABLE_RESULT('op-1'));
    await exportAs('op-1', 'xlsx', 'reply.xlsx');
    const book = new ExcelJS.Workbook();
    await book.xlsx.readFile(join(dir, 'reply.xlsx'));
    const sheet = book.worksheets[0]!;
    expect(sheet.getRow(1).values).toEqual([undefined, 'entry', 'value']);
    expect(sheet.getRow(2).values).toEqual([undefined, 'name', 'Ada, Countess']);
  });

  it('a nested reply exports as JSON only, with its top-level count', async () => {
    const { table: _table, ...nested } = TABLE_RESULT('op-2');
    await ranAs({
      ...nested,
      command: 'XRANGE',
      reply: { kind: 'array', items: [{ kind: 'array', items: [bulk('1-0')] }, { kind: 'null' }] }
    });
    expect((await rejection(exportAs('op-2', 'csv', 'n.csv'))).message).toBe(JSON_ONLY_TEXT);
    expect(existsSync(join(dir, 'n.csv'))).toBe(false);
    expect(await exportAs('op-2', 'json', 'n.json')).toMatchObject({ documentCount: 2 });
  });

  it('refuses a reply of a run that did not succeed, and a keys tab', async () => {
    // A stopped run may hold part of a reply; it is not the command's answer.
    await ranAs({ ...TABLE_RESULT('op-5'), status: 'cancelled' });
    expect((await rejection(exportAs('op-5', 'json', 'stopped.json'))).message).toBe(NO_REPLY_TEXT);
    const keys = (await app.caller.redisTabs.open({ connectionId, database: 0 })).tab.id;
    await runs.setResult(keys, TABLE_RESULT('op-6'), { operationId: 'op-6', storeDocuments: true });
    const answer = await rejection(
      app.caller.export.exportRedisResult({
        tabId: keys,
        operationId: 'op-6',
        format: 'json',
        grant: app.grant(join(dir, 'keys.json'), 'write')
      })
    );
    expect(answer.message).toBe(CONSOLE_CLOSED_TEXT);
    expect(existsSync(join(dir, 'stopped.json'))).toBe(false);
    expect(existsSync(join(dir, 'keys.json'))).toBe(false);
    forgetProviderResult(keys);
  });

  it('refuses a replaced result, a result with no reply, a closed console, writing nothing', async () => {
    await ranAs(TABLE_RESULT('op-1'));
    expect((await rejection(exportAs('op-0', 'csv', 'a.csv'))).message).toBe(RESULT_CHANGED_TEXT);
    const { reply: _reply, table: _table, ...failed } = TABLE_RESULT('op-3');
    await ranAs({
      ...failed,
      status: 'error',
      error: { code: 'QUERY_FAILED', prefix: 'ERR', message: 'ERR no', retryable: false }
    });
    expect((await rejection(exportAs('op-3', 'json', 'b.json'))).message).toBe(NO_REPLY_TEXT);
    await app.caller.tab.remove({ id: tabId });
    expect((await rejection(exportAs('op-3', 'json', 'c.json'))).message).toBe(CONSOLE_CLOSED_TEXT);
    for (const name of ['a.csv', 'b.json', 'c.json'])
      expect(existsSync(join(dir, name))).toBe(false);
    expect(await history()).toEqual([]);
  });

  it('exports the reply this session kept off disk, and refuses once it is gone', async () => {
    await ranAs(TABLE_RESULT('op-1'), false);
    await exportAs('op-1', 'json', 'session.json');
    expect(readFileSync(join(dir, 'session.json'), 'utf8')).toContain('9007199254740993');
    forgetProviderResult(tabId);
    expect(await rejection(exportAs('op-1', 'json', 'gone.json'))).toMatchObject({
      code: 'PRECONDITION_FAILED',
      message: REPLY_NOT_SAVED_TEXT
    });
    expect(existsSync(join(dir, 'gone.json'))).toBe(false);
  });

  it('a cut value asks first: no file without acceptCut, its start with it', async () => {
    const result = TABLE_RESULT('op-4');
    await ranAs({
      ...result,
      reply: {
        kind: 'array',
        items: [{ kind: 'bulk', bytes: { base64: 'YWJj', size: 2_000_000 } }]
      }
    });
    expect((await rejection(exportAs('op-4', 'json', 'cut.json'))).message).toBe(CUT_VALUES_TEXT);
    expect(existsSync(join(dir, 'cut.json'))).toBe(false);
    expect(await exportAs('op-4', 'json', 'cut.json', true)).toMatchObject({ success: true });
  });
});
