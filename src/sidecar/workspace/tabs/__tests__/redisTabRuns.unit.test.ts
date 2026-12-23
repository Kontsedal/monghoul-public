import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { RedisResult } from '@shared/providers/redis/redisResult';
import { forgetProviderResult } from '@sidecar/workspace/tabs/providerSessionResults';
import {
  INTERRUPTED_COMMAND_TEXT,
  RedisTabRuns,
  storedRedisResult,
  WITHHELD_ERROR_TEXT
} from '@sidecar/workspace/tabs/redisTabRuns';
import { WorkspaceModel } from '@sidecar/workspace/workspaceModel';
import { WorkspaceRepository } from '@sidecar/workspace/workspaceRepository';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';

/**
 * A Redis tab's console runs: the executing mark with the text revision the run read, the stored
 * result and the end of the run's own mark, a closed tab that loses its mark and takes no result, a
 * copy with no reply when the profile keeps no result data, a SQL draft's row the Redis writer
 * never touches, and the startup sweep's interrupted result.
 */

let dbPath: string;
let sqlite: ReturnType<typeof createTestDatabase>['sqlite'];
let model: WorkspaceModel;

beforeEach(() => {
  const ctx = createTestDatabase('redis-tab-runs');
  dbPath = ctx.path;
  sqlite = ctx.sqlite;
  model = new WorkspaceModel(new WorkspaceRepository(ctx.db));
  const layout = JSON.stringify({ type: 'panel', panelId: 'p1' });
  ctx.sqlite.exec(`
    INSERT INTO workspace (id, layout, active_panel_id, created_at, updated_at)
    VALUES (1, '${layout}', 'p1', ${Date.now()}, ${Date.now()});
    INSERT INTO panels (id, name, active_tab_id, created_at, updated_at)
    VALUES ('p1', NULL, NULL, ${Date.now()}, ${Date.now()});
  `);
});

afterEach(() => {
  cleanupTestDatabase(dbPath);
});

const rowData = (tabId: string) =>
  JSON.parse(
    (sqlite.query('SELECT data FROM tabs WHERE id = ?').get(tabId) as { data: string }).data
  ) as Record<string, unknown>;
const storedResult = (tabId: string) => {
  const row = sqlite.query('SELECT result FROM tab_results WHERE tab_id = ?').get(tabId) as {
    result: string;
  } | null;
  return row ? (JSON.parse(row.result) as RedisResult) : null;
};

/** A Redis tab whose console is at text revision 4. */
async function redisTab(): Promise<string> {
  const { tab } = await model.redisTabs.openKeys({ connectionId: 'r1', database: 3 });
  const data = rowData(tab.id);
  sqlite
    .query('UPDATE tabs SET data = ? WHERE id = ?')
    .run(JSON.stringify({ ...data, console: { text: 'GET k', requestRevision: 4 } }), tab.id);
  return tab.id;
}

const result = (patch: Partial<RedisResult> = {}): RedisResult => ({
  version: 1,
  providerId: 'redis',
  operationId: 'op-1',
  requestDigest: 'digest',
  status: 'success',
  executedAt: '2026-11-01T12:00:00.000Z',
  executionTimeMs: 3,
  connectionTimeMs: 1,
  database: '3',
  requestRevision: 4,
  command: 'GET',
  commandClass: 'read',
  reply: { kind: 'bulk', text: 'v' } as never,
  completeness: { complete: true, reason: 'complete' },
  ...patch
});

describe('RedisTabRuns', () => {
  it('marks the run with its text revision, stores the result and ends its own mark', async () => {
    const tabId = await redisTab();
    await model.redisTabRuns.setExecuting(tabId, 'op-1');
    expect(rowData(tabId)['execution']).toMatchObject({ operationId: 'op-1', requestRevision: 4 });
    // A result of another run stores, and leaves this run's mark.
    expect(
      await model.redisTabRuns.setResult(tabId, result({ operationId: 'op-0' }), {
        operationId: 'op-0'
      })
    ).toBe(true);
    expect(rowData(tabId)['execution']).toMatchObject({ operationId: 'op-1' });
    expect(await model.redisTabRuns.setResult(tabId, result(), { operationId: 'op-1' })).toBe(true);
    expect(rowData(tabId)['execution']).toBeUndefined();
    expect(storedResult(tabId)).toMatchObject({ operationId: 'op-1', reply: { text: 'v' } });
  });

  it("ends its own mark when its result could not be stored, and leaves another run's", async () => {
    const tabId = await redisTab();
    await model.redisTabRuns.setExecuting(tabId, 'op-1');
    await model.redisTabRuns.setUnsaved(tabId, 'op-0', 'lost');
    expect(rowData(tabId)['execution']).toMatchObject({ operationId: 'op-1' });
    await model.redisTabRuns.setUnsaved(tabId, 'op-1', 'lost');
    expect(rowData(tabId)['execution']).toBeUndefined();
  });

  it('holds a withheld reply for the session, so every read shows it, until a stored one', async () => {
    const tabId = await redisTab();
    await model.redisTabRuns.setResult(tabId, result(), {
      operationId: 'op-1',
      storeDocuments: false
    });
    expect(storedResult(tabId)).toMatchObject({ rowsWithheld: true });
    const read = (await model.getTab(tabId)) as { result?: RedisResult };
    expect(read.result).toMatchObject({ operationId: 'op-1', reply: { text: 'v' } });
    expect(read.result).not.toHaveProperty('rowsWithheld');
    // A result that stores normally drops what the session held.
    await model.redisTabRuns.setResult(tabId, result({ operationId: 'op-2' }), {
      operationId: 'op-2'
    });
    await model.redisTabRuns.setResult(tabId, result({ operationId: 'op-3' }), {
      operationId: 'op-3',
      storeDocuments: false
    });
    forgetProviderResult(tabId);
    const gone = (await model.getTab(tabId)) as { result?: RedisResult };
    expect(gone.result).toMatchObject({ operationId: 'op-3', rowsWithheld: true });
  });

  it('a closed tab loses its mark and takes no result', async () => {
    const tabId = await redisTab();
    await model.redisTabRuns.setExecuting(tabId, 'op-1');
    sqlite.query('UPDATE tabs SET closed_at = ? WHERE id = ?').run(Date.now(), tabId);
    expect(await model.redisTabRuns.setResult(tabId, result(), { operationId: 'op-1' })).toBe(
      false
    );
    expect(rowData(tabId)['execution']).toBeUndefined();
    expect(storedResult(tabId)).toBeNull();
    // A closed tab takes no new mark either.
    await model.redisTabRuns.setExecuting(tabId, 'op-2');
    expect(rowData(tabId)['execution']).toBeUndefined();
  });

  it('keeps no reply, no table and no server words when the profile keeps no result data', async () => {
    const tabId = await redisTab();
    await model.redisTabRuns.setResult(
      tabId,
      result({
        status: 'error',
        reply: undefined,
        error: { code: 'QUERY_FAILED', message: 'WRONGTYPE secret-value', retryable: false }
      }),
      { operationId: 'op-1', storeDocuments: false }
    );
    const stored = storedResult(tabId);
    expect(stored).toMatchObject({ rowsWithheld: true, error: { message: WITHHELD_ERROR_TEXT } });
    expect(JSON.stringify(stored)).not.toContain('secret-value');
    expect(storedRedisResult(result(), false)).not.toHaveProperty('reply');
    expect(storedRedisResult(result(), true)).toEqual(result());
  });

  it("never writes a SQL draft's row, nor a gone tab", async () => {
    const now = Date.now();
    sqlite.exec(`
      INSERT INTO tabs (id, panel_id, type, title, data, created_at, updated_at)
      VALUES ('sql-1', 'p1', 'provider-query', 'q', '{"execution":{"operationId":"op-9"}}', ${now}, ${now});
    `);
    expect(await model.redisTabRuns.setResult('sql-1', result(), { operationId: 'op-9' })).toBe(
      false
    );
    expect(rowData('sql-1')['execution']).toMatchObject({ operationId: 'op-9' });
    expect(await model.redisTabRuns.setResult('gone', result(), { operationId: 'op-1' })).toBe(
      false
    );
  });

  it('the sweep clears each mark and gives an open tab an interrupted result; the SQL sweep leaves it', async () => {
    const tabId = await redisTab();
    await model.redisTabRuns.setExecuting(tabId, 'op-7');
    // The SQL drafts' sweep never reads a Redis row.
    expect(await model.providerTabRuns.sweep()).toBe(0);
    expect(rowData(tabId)['execution']).toBeDefined();
    // The startup sweep of the model sweeps the Redis tabs too.
    expect(await model.clearStaleExecutingFlags()).toBe(1);
    expect(rowData(tabId)['execution']).toBeUndefined();
    expect(storedResult(tabId)).toMatchObject({
      operationId: 'op-7',
      status: 'error',
      database: '3',
      requestRevision: 4,
      error: { code: 'QUERY_INTERRUPTED', message: INTERRUPTED_COMMAND_TEXT }
    });
    expect(await model.redisTabRuns.sweep()).toBe(0);
  });

  it("the sweep gives a write's tab its receipt's outcome: unknown, never Retry", async () => {
    const tabId = await redisTab();
    await model.redisTabRuns.setExecuting(tabId, 'op-w');
    const receipts: Record<string, unknown> = {
      'op-w': {
        operationId: 'op-w',
        providerId: 'redis',
        requestDigest: 'digest',
        targetDatabase: '3',
        phase: 'executing',
        command: null,
        createdAt: Date.UTC(2026, 10, 2)
      }
    };
    model.redisTabRuns.bindWriteReceipts({ get: (id: string) => (receipts[id] ?? null) as never });
    expect(await model.redisTabRuns.sweep()).toBe(1);
    expect(storedResult(tabId)).toMatchObject({
      operationId: 'op-w',
      status: 'unknown',
      writeOutcome: 'unknown',
      commandClass: 'write',
      requestRevision: 4,
      error: { code: 'WRITE_OUTCOME_UNKNOWN', retryable: false }
    });
    // A receipt of another engine leaves the interrupted read.
    receipts['op-s'] = {
      ...(receipts['op-w'] as object),
      operationId: 'op-s',
      providerId: 'sqlite'
    };
    await model.redisTabRuns.setExecuting(tabId, 'op-s');
    await model.redisTabRuns.sweep();
    expect(storedResult(tabId)?.error?.code).toBe('QUERY_INTERRUPTED');
  });

  it("a write's own words stay in a copy with no result data", () => {
    const unknown = result({
      status: 'unknown',
      commandClass: 'write',
      writeOutcome: 'unknown',
      reply: undefined,
      error: { code: 'WRITE_OUTCOME_UNKNOWN', message: 'Check the keys.', retryable: false }
    });
    expect(storedRedisResult(unknown, false).error?.message).toBe('Check the keys.');
    const refused = result({
      status: 'error',
      commandClass: 'write',
      reply: undefined,
      error: { code: 'QUERY_FAILED', message: 'WRONGTYPE secret-value', retryable: false }
    });
    // A server's error of a write still hides its words.
    expect(storedRedisResult(refused, false).error?.message).toBe(WITHHELD_ERROR_TEXT);
  });

  it('the sweep leaves the result of the run it clears, and a row it cannot read', async () => {
    const tabId = await redisTab();
    await model.redisTabRuns.setExecuting(tabId, 'op-1');
    sqlite
      .query('INSERT INTO tab_results (tab_id, result, updated_at) VALUES (?, ?, ?)')
      .run(tabId, JSON.stringify(result()), Date.now());
    expect(await model.redisTabRuns.sweep()).toBe(1);
    expect(storedResult(tabId)?.status).toBe('success');
    const now = Date.now();
    sqlite.exec(`
      INSERT INTO tabs (id, panel_id, type, title, data, created_at, updated_at)
      VALUES ('bad-1', 'p1', 'redis', 'x', '{"version":99,"execution":{"operationId":"op-3"}}', ${now}, ${now});
    `);
    expect(await model.redisTabRuns.sweep()).toBe(0);
    expect(rowData('bad-1')['execution']).toMatchObject({ operationId: 'op-3' });
  });
});

describe('RedisTabRuns.heldResult', () => {
  /** A console holding the stored result of op-1. */
  async function consoleWithResult(): Promise<string> {
    const tabId = await redisTab();
    sqlite
      .query('UPDATE tabs SET data = ? WHERE id = ?')
      .run(JSON.stringify({ ...rowData(tabId), view: 'console' }), tabId);
    // A reply the stored row parses (the fixture's own is session-only).
    await model.redisTabRuns.setResult(tabId, result({ reply: { kind: 'integer', text: '7' } }), {
      operationId: 'op-1'
    });
    return tabId;
  }

  it("answers a console's stored result with the tab's target", async () => {
    const tabId = await consoleWithResult();
    expect(await model.redisTabRuns.heldResult('op-1')).toMatchObject({
      tabId,
      connectionId: 'r1',
      database: '3',
      result: { operationId: 'op-1', reply: { kind: 'integer', text: '7' } }
    });
    expect(await model.redisTabRuns.heldResult('op-2')).toBeUndefined();
  });

  it('a key browser and a closed tab answer nothing', async () => {
    const tabId = await consoleWithResult();
    sqlite
      .query('UPDATE tabs SET data = ? WHERE id = ?')
      .run(JSON.stringify({ ...rowData(tabId), view: 'keys' }), tabId);
    expect(await model.redisTabRuns.heldResult('op-1')).toBeUndefined();
    const other = await consoleWithResult();
    sqlite.query('UPDATE tabs SET closed_at = ? WHERE id = ?').run(Date.now(), other);
    expect(await model.redisTabRuns.heldResult('op-1')).toBeUndefined();
  });

  it('a result that changed after the lookup is not the operation asked for', async () => {
    const tabId = await consoleWithResult();
    // The row named op-9 at the lookup, and holds op-1 by the read.
    const runs = new RedisTabRuns(
      {
        findTabIdByResultOperation: async () => tabId,
        updateProviderTabRun: async () => undefined,
        providerRunMarks: async () => []
      } as never,
      (id) => model.getTab(id)
    );
    expect(await runs.heldResult('op-9')).toBeUndefined();
    expect(await runs.heldResult('op-1')).toMatchObject({ tabId });
  });
});
