import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { subscribe } from '@sidecar/platform/eventBus';
import { UNDER_REVIEW_TEXT } from '@sidecar/query/previewProcedures';
import { activityRows } from '@tests/helpers/app/activityRows';
import { rejection } from '@tests/helpers/rejection';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';
import { FindCursor, MongoClient } from 'mongodb';

const URI = 'mongodb://localhost:27025';
const DB = 'monghoul_stream_feature_test';

/**
 * The streaming export of a query as the `mongodb.stream` feature.
 */
describe('the query stream export', () => {
  let client: MongoClient;
  let app: TestApp;
  let connectionId: string;
  let workDir: string;

  beforeAll(async () => {
    client = new MongoClient(URI);
    await client.connect();
    await client.db(DB).dropDatabase();
    await client
      .db(DB)
      .collection('events')
      .insertMany(Array.from({ length: 50 }, (_, n) => ({ n })));
    workDir = mkdtempSync(join(tmpdir(), 'monghoul-stream-'));
  });

  afterAll(async () => {
    await client.db(DB).dropDatabase();
    await client.close();
    rmSync(workDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    app = await createTestApp(`stream-${Math.random().toString(36).slice(2, 8)}`);
    connectionId = seedConnection(app, { name: 'stream', uri: URI });
  });

  const onCleanup: (() => void)[] = [];
  afterEach(async () => {
    for (const cleanup of onCleanup.splice(0)) cleanup();
    await app.cleanup();
  });

  async function queryTab(code: string, tabConnection = connectionId) {
    return app.caller.tab.addQuery({
      connectionId: tabConnection,
      dbName: DB,
      code,
      title: 'stream',
      panelId: app.defaultPanelId
    });
  }

  it('an export of a tab whose query waits for review is refused with the review text', async () => {
    const tab = await queryTab("db.collection('events').find()");
    const pending = spyOn(app.runtime.approvalBroker, 'findByTabId').mockImplementation(
      (tabId: string) => (tabId === tab.id ? ({ status: 'pending' } as never) : undefined)
    );
    try {
      const error = await rejection(
        app.caller.export.exportQuery({
          tabId: tab.id,
          format: 'json',
          grant: app.grant(join(workDir, 'review.json'), 'write'),
          operationId: 'op-review'
        })
      );
      expect((error as { code?: string }).code).toBe('FORBIDDEN');
      expect((error as Error).message).toBe(UNDER_REVIEW_TEXT);
      expect(app.operationsModel.has('op-review')).toBe(false);
    } finally {
      pending.mockRestore();
    }
  });

  /** Wraps the runtime's stream feature so a case can count the handle closes. */
  function countCloses(): { closes: () => number; restore: () => void } {
    const real = app.runtime.features.stream;
    if (!real) throw new Error('no stream feature');
    let closes = 0;
    app.runtime.features.stream = {
      open: async (connection, request, context) => {
        const stream = await real.open(connection, request, context);
        return {
          ...stream,
          close: () => {
            closes++;
            return stream.close();
          }
        };
      }
    };
    return {
      closes: () => closes,
      restore: () => {
        app.runtime.features.stream = real;
      }
    };
  }

  async function settled(operationId: string): Promise<string | undefined> {
    for (let i = 0; i < 600; i++) {
      const status = app.operationsModel.getAll().find((op) => op.id === operationId)?.status;
      if (status && status !== 'running') return status;
      await Bun.sleep(10);
    }
    return undefined;
  }

  async function exportLog() {
    for (let i = 0; i < 100; i++) {
      const rows = await activityRows(app.operationLogsModel, { connectionId });
      if (rows.length > 0) return rows;
      await Bun.sleep(10);
    }
    return [];
  }

  it('an export completes, closes its cursor, logs one row, and its row leaves after the linger', async () => {
    const counter = countCloses();
    try {
      const tab = await queryTab("db.collection('events').find().limit(3)");
      await app.caller.export.exportQuery({
        tabId: tab.id,
        format: 'json',
        grant: app.grant(join(workDir, 'done.json'), 'write'),
        operationId: 'op-done'
      });
      expect(await settled('op-done')).toBe('completed');
      expect(counter.closes()).toBe(1);
      const rows = await exportLog();
      expect(rows.map((row) => [row.category, row.action, row.state])).toEqual([
        ['transfer', 'export', 'success']
      ]);
      expect(rows[0]?.counts).toEqual({ returned: '50' });
      await Bun.sleep(5_200);
      expect(app.operationsModel.has('op-done')).toBe(false);
    } finally {
      counter.restore();
    }
  }, 15_000);

  it('a cancel closes the cursor and writes a cancelled log row', async () => {
    const real = app.runtime.features.stream;
    if (!real) throw new Error('no stream feature');
    let closed = 0;
    // Documents that arrive slowly, so the cancel lands mid-stream.
    app.runtime.features.stream = {
      open: async (connection, request, context) => {
        const stream = await real.open(connection, request, context);
        const slow = (async function* () {
          for await (const doc of stream.documents as AsyncIterable<unknown>) {
            await Bun.sleep(20);
            yield doc;
          }
        })();
        return {
          ...stream,
          documents: slow,
          close: () => {
            closed++;
            return stream.close();
          }
        };
      }
    };
    try {
      const toasts: string[] = [];
      const unsubscribe = subscribe((event) => {
        if (event.type === 'toast:show')
          toasts.push((event.payload as { message: string }).message);
      });
      const cursorClose = spyOn(FindCursor.prototype, 'close');
      const tab = await queryTab("db.collection('events').find()");
      await app.caller.export.exportQuery({
        tabId: tab.id,
        format: 'json',
        grant: app.grant(join(workDir, 'cancel.json'), 'write'),
        operationId: 'op-cancel'
      });
      await Bun.sleep(100);
      onCleanup.push(() => {
        unsubscribe();
        cursorClose.mockRestore();
      });
      expect((await app.caller.operations.cancelTask({ operationId: 'op-cancel' })).stopped).toBe(
        true
      );
      expect(await settled('op-cancel')).toBe('cancelled');
      expect((await exportLog()).map((row) => row.state)).toEqual(['cancelled']);
      expect(closed).toBe(1);
      // The handle closed the driver's cursor itself; a cancelled cursor is not exhausted.
      expect(cursorClose).toHaveBeenCalled();
      // The footer's cancel toast, as v1 showed for a background export.
      expect(toasts).toContain('Export query results to JSON cancelled');
    } finally {
      app.runtime.features.stream = real;
    }
  });

  it('a code that writes before it returns a cursor settles the write first', async () => {
    const tab = await queryTab(
      "db.collection('settled').insertOne({ a: 1 }); return db.collection('settled').find()"
    );
    await app.caller.export.exportQuery({
      tabId: tab.id,
      format: 'json',
      grant: app.grant(join(workDir, 'settled.json'), 'write'),
      operationId: 'op-settled'
    });
    expect(await settled('op-settled')).toBe('completed');
    expect(await client.db(DB).collection('settled').countDocuments()).toBe(1);
    const rows = await exportLog();
    expect(rows[0]?.counts).toEqual({ returned: '1' });
  });

  it('a code whose value is no cursor fails its row and logs the error', async () => {
    const tab = await queryTab("db.collection('events').countDocuments()");
    await app.caller.export.exportQuery({
      tabId: tab.id,
      format: 'json',
      grant: app.grant(join(workDir, 'count.json'), 'write'),
      operationId: 'op-count'
    });
    expect(await settled('op-count')).toBe('failed');
    const rows = await exportLog();
    expect(rows.map((row) => row.state)).toEqual(['error']);
    expect(rows[0]?.error?.message).toContain('not exportable as a stream');
  });

  it('a profile of a provider this build does not register is refused before any client', async () => {
    // The tab route refuses a MongoDB tab on another provider's profile, so the
    // tab is made first and the row then names a provider this build does not register, as a
    // row a later version wrote would.
    const other = seedConnection(app, { name: 'kv', uri: URI });
    const tab = await queryTab("db.collection('events').find()", other);
    app.sqlite.query("UPDATE connections SET provider_id = 'test-kv' WHERE id = ?").run(other);
    const error = await rejection(
      app.caller.export.exportQuery({
        tabId: tab.id,
        format: 'json',
        grant: app.grant(join(workDir, 'kv.json'), 'write'),
        operationId: 'op-kv'
      })
    );
    expect((error as { code?: string }).code).toBe('PRECONDITION_FAILED');
    expect(app.operationsModel.has('op-kv')).toBe(false);
  });

  it("the handle's close closes the cursor once, however often it is called", async () => {
    const feature = app.runtime.features.stream;
    const connection = await app.runtime.connectionService.getById(connectionId);
    if (!feature || !connection) throw new Error('no feature or profile');
    const cursorClose = spyOn(FindCursor.prototype, 'close');
    try {
      const stream = await feature.open(
        connection,
        { database: DB, code: "db.collection('events').find()" },
        {
          operationId: 'op-direct',
          signal: new AbortController().signal,
          owner: { kind: 'user' },
          registerResourceCleanup: () => {}
        }
      );
      await Promise.all([stream.close(), stream.close()]);
      await stream.close();
      expect(cursorClose).toHaveBeenCalledTimes(1);
    } finally {
      cursorClose.mockRestore();
    }
  });

  it('a stop while the code waits on a sandbox timer still ends the export and logs it', async () => {
    const tab = await queryTab(
      "await new Promise((r) => setTimeout(r, 1500));\nreturn db.collection('events').find()"
    );
    await app.caller.export.exportQuery({
      tabId: tab.id,
      format: 'json',
      grant: app.grant(join(workDir, 'timer.json'), 'write'),
      operationId: 'op-timer'
    });
    await Bun.sleep(200);
    await app.caller.operations.cancelTask({ operationId: 'op-timer' });
    expect(await settled('op-timer')).toBe('cancelled');
    expect((await exportLog()).map((row) => row.state)).toEqual(['cancelled']);
  });

  it('a value with toArray exports its documents, and the row carries the v1 title', async () => {
    const tab = await queryTab('return { toArray: async () => [{ a: 1 }, { a: 2 }] }');
    await app.caller.export.exportQuery({
      tabId: tab.id,
      format: 'json',
      grant: app.grant(join(workDir, 'toarray.json'), 'write'),
      operationId: 'op-toarray'
    });
    expect(app.operationsModel.getAll().find((op) => op.id === 'op-toarray')?.title).toBe(
      'Export query results to JSON'
    );
    expect(await settled('op-toarray')).toBe('completed');
    expect((await exportLog())[0]?.counts).toEqual({ returned: '2' });
  });

  it('a failed export shows the footer failure toast, as v1 did', async () => {
    const toasts: string[] = [];
    const unsubscribe = subscribe((event) => {
      if (event.type === 'toast:show') toasts.push((event.payload as { message: string }).message);
    });
    onCleanup.push(unsubscribe);
    const tab = await queryTab("db.collection('events').aggregate([{ $nope: {} }])");
    await app.caller.export.exportQuery({
      tabId: tab.id,
      format: 'json',
      grant: app.grant(join(workDir, 'failed.json'), 'write'),
      operationId: 'op-failed'
    });
    expect(await settled('op-failed')).toBe('failed');
    expect(toasts.some((text) => text.startsWith('Export query results to JSON failed:'))).toBe(
      true
    );
  });

  it('an export of a tab whose connection is gone answers not found', async () => {
    const doomed = seedConnection(app, { name: 'doomed', uri: URI });
    const tab = await queryTab("db.collection('events').find()", doomed);
    // The profile went between the tab read and the feature lookup.
    const gone = spyOn(app.runtime.profileService, 'providerOf').mockImplementation(
      async () => undefined
    );
    onCleanup.push(() => gone.mockRestore());
    const error = await rejection(
      app.caller.export.exportQuery({
        tabId: tab.id,
        format: 'json',
        grant: app.grant(join(workDir, 'gone.json'), 'write'),
        operationId: 'op-gone'
      })
    );
    expect((error as { code?: string }).code).toBe('NOT_FOUND');
    expect((error as Error).message).toBe(`Connection ${doomed} not found`);
    expect(app.operationsModel.has('op-gone')).toBe(false);
  });
});
