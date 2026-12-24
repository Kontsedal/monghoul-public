/**
 * The export of loaded rows names its source.
 *
 * `export.exportQueryResultTo*` write the rows the window holds. A query tab's rows name the tab
 * and the operation of the result they came from, and the sidecar refuses them when a later run
 * replaced that result. The profiler's rows name their connection. A refusal writes no file, keeps
 * the grant and records nothing; each export that ran writes one history row.
 */
import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { RESULT_CHANGED_TEXT } from '@sidecar/dataTransfer/export/resultExportSource';
import { TelemetryEvents } from '@sidecar/telemetry';
import { activityRows, targetOf } from '@tests/helpers/app/activityRows';
import { activityOf } from '@tests/helpers/app/logRows';
import { rejection } from '@tests/helpers/rejection';
import { spyTelemetry } from '@tests/helpers/telemetrySpy';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';

const ROWS = [{ _id: 1, status: 'paid' }];

describe('an export of loaded rows', () => {
  let app: TestApp;
  let dir: string;
  let connectionId: string;
  let tabId: string;

  beforeEach(async () => {
    app = await createTestApp(`result-export-${Math.random().toString(36).slice(2, 8)}`);
    dir = mkdtempSync(join(tmpdir(), 'monghoul-result-export-'));
    connectionId = seedConnection(app, { name: 'conn', uri: 'mongodb://localhost' });
    tabId = (
      await app.caller.tab.addQuery({
        connectionId,
        dbName: 'shop',
        code: 'db.orders.find({})',
        title: 'orders',
        panelId: app.defaultPanelId
      })
    ).id;
  });

  afterEach(async () => {
    await app.cleanup();
    rmSync(dir, { recursive: true, force: true });
  });

  const ranAs = (operationId: string | undefined, database?: string) =>
    app.mcpModels.workspaceModel.setTabResult(
      tabId,
      { value: ROWS as never, executedAt: new Date().toISOString(), collectionName: 'orders' },
      {
        ...(operationId === undefined ? {} : { operationId }),
        ...(database === undefined ? {} : { target: { connectionId, database, configRevision: 1 } })
      }
    );
  const tabSource = (operationId: string | null) => ({ kind: 'tab' as const, tabId, operationId });
  const history = () =>
    activityRows(app.mcpModels.operationLogsModel, {
      categories: ['transfer'],
      actions: ['export']
    });

  it('writes the rows of the result it names, and records one history row', async () => {
    await ranAs('op-1');
    const path = join(dir, 'rows.json');
    const answer = await app.caller.export.exportQueryResultToJSON({
      source: tabSource('op-1'),
      data: ROWS as never,
      grant: app.grant(path, 'write')
    });

    expect(answer).toMatchObject({ success: true, documentCount: 1 });
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(ROWS);
    const rows = await history();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ connectionId, state: 'success' });
    expect(targetOf(rows[0]!)).toEqual({ database: 'shop', collection: 'orders' });
    // The activity: an export from the tab, with its count.
    expect(activityOf(app.db, rows[0]!.logId)).toMatchObject({
      category: 'transfer',
      action: 'export',
      source: 'tab',
      counts: { returned: '1' },
      transfer: { format: 'json' }
    });
  });

  it('a written export sends export:completed with the engine, as a SQL one does', async () => {
    const telemetry = spyTelemetry();
    try {
      await ranAs('op-1');
      await app.caller.export.exportQueryResultToJSON({
        source: tabSource('op-1'),
        data: ROWS as never,
        grant: app.grant(join(dir, 'rows.json'), 'write')
      });
      expect(telemetry.tracked).toEqual([
        [
          TelemetryEvents.EXPORT_COMPLETED,
          {
            provider: 'mongodb',
            format: 'json',
            doc_count_bucket: '<100',
            duration_bucket: expect.any(String)
          }
        ]
      ]);
    } finally {
      telemetry.restore();
    }
  });

  it('refuses rows of a result a later run replaced: no file, no history row, the grant kept', async () => {
    await ranAs('op-1');
    await ranAs('op-2');
    const path = join(dir, 'stale.csv');
    const grant = app.grant(path, 'write');

    const error = await rejection<{ code: string; message: string }>(
      app.caller.export.exportQueryResultToCSV({
        source: tabSource('op-1'),
        data: ROWS as never,
        grant
      })
    );
    expect([error.code, error.message]).toEqual(['CONFLICT', RESULT_CHANGED_TEXT]);
    expect(existsSync(path)).toBe(false);
    expect(await history()).toEqual([]);

    // The same grant still serves the export of the result shown now.
    await app.caller.export.exportQueryResultToCSV({
      source: tabSource('op-2'),
      data: ROWS as never,
      grant
    });
    expect(existsSync(path)).toBe(true);
  });

  it('takes null for a result with no operation, and refuses null once a run has one', async () => {
    await ranAs(undefined);
    const first = join(dir, 'old.json');
    await app.caller.export.exportQueryResultToJSON({
      source: tabSource(null),
      data: ROWS as never,
      grant: app.grant(first, 'write')
    });
    expect(existsSync(first)).toBe(true);

    await ranAs('op-3');
    const error = await rejection<{ code: string }>(
      app.caller.export.exportQueryResultToJSON({
        source: tabSource(null),
        data: ROWS as never,
        grant: app.grant(join(dir, 'new.json'), 'write')
      })
    );
    expect(error.code).toBe('CONFLICT');
  });

  it('answers NOT_FOUND for a tab that is gone or is not a query tab, and for a gone connection', async () => {
    const markdown = await app.caller.tab.addMarkdown({
      content: '# notes',
      title: 'notes',
      panelId: app.defaultPanelId
    } as never);
    for (const source of [
      { kind: 'tab' as const, tabId: 'no-such-tab', operationId: null },
      { kind: 'tab' as const, tabId: markdown.id, operationId: null },
      { kind: 'profiler' as const, connectionId: 'no-such-connection' }
    ]) {
      const error = await rejection<{ code: string }>(
        app.caller.export.exportQueryResultToJSON({
          source,
          data: ROWS as never,
          grant: app.grant(join(dir, 'x.json'), 'write')
        })
      );
      expect(error.code).toBe('NOT_FOUND');
    }
    expect(await history()).toEqual([]);
  });

  it('writes the profiler rows of a connection, and records the connection with no database', async () => {
    const path = join(dir, 'profiler.json');
    await app.caller.export.exportQueryResultToJSON({
      source: { kind: 'profiler', connectionId },
      data: [{ op: 'query', millis: 12 }] as never,
      grant: app.grant(path, 'write')
    });
    expect(existsSync(path)).toBe(true);
    const [row] = await history();
    expect(row).toMatchObject({ connectionId, state: 'success' });
    expect(targetOf(row!).database).toBeUndefined();
  });

  it('records a failed write as an error with its message, which names no folder', async () => {
    await ranAs('op-1');
    // A directory where the file should be: the write fails after the source check.
    const error = await rejection<{ message: string }>(
      app.caller.export.exportQueryResultToJSON({
        source: tabSource('op-1'),
        data: ROWS as never,
        grant: app.grant(dir, 'write')
      })
    );
    const [row] = await history();
    expect(row).toMatchObject({ state: 'error', connectionId });
    expect(targetOf(row!).database).toBe('shop');
    // The message names the target by its base name; the folder that holds it stays out.
    expect(error.message).toContain(dir);
    expect(row?.error?.message).toBe(error.message.replaceAll(`${dirname(dir)}${sep}`, ''));
    expect(row?.error?.message).not.toContain(dirname(dir));
  });

  it('refuses a source with a field the union does not name', async () => {
    await ranAs('op-1');
    const error = await rejection<{ code: string }>(
      app.caller.export.exportQueryResultToJSON({
        source: { ...tabSource('op-1'), connectionId } as never,
        data: ROWS as never,
        grant: app.grant(join(dir, 'strict.json'), 'write')
      })
    );
    expect(error.code).toBe('BAD_REQUEST');
  });

  it('writes a Long the window sends wrapped with all its digits', async () => {
    await ranAs('op-1');
    const path = join(dir, 'long.json');
    await app.caller.export.exportQueryResultToJSON({
      source: tabSource('op-1'),
      data: [{ _id: 1, n: { $numberLong: '9007199254740993' } }] as never,
      grant: app.grant(path, 'write')
    });
    expect(readFileSync(path, 'utf8')).toContain('9007199254740993');
  });

  it('records the database of the run, not one the tab moved to after it', async () => {
    await ranAs('op-1', 'shop');
    await app.caller.tab.updateTarget({ id: tabId, connectionId, dbName: 'other' });
    await app.caller.export.exportQueryResultToJSON({
      source: tabSource('op-1'),
      data: ROWS as never,
      grant: app.grant(join(dir, 'moved.json'), 'write')
    });
    const [row] = await history();
    expect(row).toMatchObject({ connectionId });
    expect(targetOf(row!).database).toBe('shop');
  });

  it('answers NOT_FOUND for a tab closed while the dialog was open', async () => {
    await ranAs('op-1');
    await app.caller.tab.remove({ id: tabId });
    const error = await rejection<{ code: string; message: string }>(
      app.caller.export.exportQueryResultToJSON({
        source: tabSource('op-1'),
        data: ROWS as never,
        grant: app.grant(join(dir, 'closed.json'), 'write')
      })
    );
    expect([error.code, error.message]).toEqual(['NOT_FOUND', 'The query tab was closed.']);
  });

  it('writes the result on screen while a new run is in flight', async () => {
    await ranAs('op-1');
    await app.mcpModels.workspaceModel.setTabExecuting(tabId, 'op-2');
    const path = join(dir, 'during.json');
    await app.caller.export.exportQueryResultToJSON({
      source: tabSource('op-1'),
      data: ROWS as never,
      grant: app.grant(path, 'write')
    });
    expect(existsSync(path)).toBe(true);
  });

  it('checks the source of an Excel export too, and records it', async () => {
    await ranAs('op-1');
    await ranAs('op-2');
    const error = await rejection<{ code: string }>(
      app.caller.export.exportQueryResultToExcel({
        source: tabSource('op-1'),
        data: ROWS as never,
        grant: app.grant(join(dir, 'stale.xlsx'), 'write')
      })
    );
    expect(error.code).toBe('CONFLICT');
    await app.caller.export.exportQueryResultToExcel({
      source: tabSource('op-2'),
      data: ROWS as never,
      grant: app.grant(join(dir, 'rows.xlsx'), 'write')
    });
    expect((await history())[0]).toMatchObject({
      counts: { returned: '1' },
      transfer: { format: 'xlsx' }
    });
  });

  it('keeps a written export when its history row cannot be written', async () => {
    await ranAs('op-1');
    const finish = spyOn(app.mcpModels.operationLogsModel.owner, 'finish').mockRejectedValueOnce(
      new Error('disk full')
    );
    try {
      const path = join(dir, 'unlogged.json');
      const answer = await app.caller.export.exportQueryResultToJSON({
        source: tabSource('op-1'),
        data: ROWS as never,
        grant: app.grant(path, 'write')
      });
      expect(answer).toMatchObject({ success: true });
      expect(existsSync(path)).toBe(true);
    } finally {
      finish.mockRestore();
    }
  });

  it('refuses a profiler source with a field the union does not name', async () => {
    const error = await rejection<{ code: string }>(
      app.caller.export.exportQueryResultToJSON({
        source: { kind: 'profiler', connectionId, tabId } as never,
        data: ROWS as never,
        grant: app.grant(join(dir, 'strict-profiler.json'), 'write')
      })
    );
    expect(error.code).toBe('BAD_REQUEST');
  });
});
