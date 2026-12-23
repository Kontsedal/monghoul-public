import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { WorkspaceModel } from '@sidecar/workspace/workspaceModel';
import { WorkspaceRepository } from '@sidecar/workspace/workspaceRepository';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';

describe('WorkspaceModel.clearStaleExecutingFlags', () => {
  let dbPath: string;
  let model: WorkspaceModel;
  let repo: WorkspaceRepository;

  beforeEach(async () => {
    const ctx = createTestDatabase('clear-stale-exec');
    dbPath = ctx.path;
    repo = new WorkspaceRepository(ctx.db);
    model = new WorkspaceModel(repo);

    // Seed: 3 query tabs — one executing (orphan), one finished, one with no result row.
    const now = new Date().toISOString();
    ctx.sqlite.exec(`
      INSERT INTO panels (id, name, active_tab_id, created_at, updated_at)
      VALUES ('p1', NULL, NULL, ${Date.now()}, ${Date.now()});
      INSERT INTO tabs (id, type, title, "order", panel_id, data, created_at, updated_at)
      VALUES
        ('tab-orphan', 'query', 'Orphan', 0, 'p1', '{"connectionId":"c1","dbName":"d","code":"db.x.find()"}', ${Date.now()}, ${Date.now()}),
        ('tab-done',   'query', 'Done',   1, 'p1', '{"connectionId":"c1","dbName":"d","code":"db.x.find()"}', ${Date.now()}, ${Date.now()}),
        ('tab-fresh',  'query', 'Fresh',  2, 'p1', '{"connectionId":"c1","dbName":"d","code":"db.x.find()"}', ${Date.now()}, ${Date.now()});
      INSERT INTO tab_results (tab_id, result, updated_at) VALUES
        ('tab-orphan', '${JSON.stringify({ executing: true, startedAt: now })}', ${Date.now()}),
        ('tab-done',   '${JSON.stringify({ executing: false, value: [{ a: 1 }], executedAt: now })}', ${Date.now()});
    `);
  });

  afterEach(() => {
    cleanupTestDatabase(dbPath);
  });

  it('clears executing=true on orphaned tabs and leaves the rest untouched', async () => {
    const cleared = await model.clearStaleExecutingFlags();
    expect(cleared).toBe(1);

    const orphan = await repo.getTab('tab-orphan');
    expect(orphan?.type).toBe('query');
    expect(
      (orphan as { result?: { executing?: boolean; startedAt?: string } }).result?.executing
    ).toBe(false);
    // startedAt is preserved — only `executing` is flipped.
    expect((orphan as { result?: { startedAt?: string } }).result?.startedAt).toBeTruthy();

    const done = await repo.getTab('tab-done');
    expect((done as { result?: { executing?: boolean; value?: unknown } }).result?.executing).toBe(
      false
    );
    expect((done as { result?: { value?: unknown } }).result?.value).toEqual([{ a: 1 }]);
  });

  it('leaves a result of a version this build does not read as it is', async () => {
    const ctx = createTestDatabase('clear-stale-exec-version');
    const ownRepo = new WorkspaceRepository(ctx.db);
    const stored = {
      version: 7,
      executing: true,
      executingOperationId: 'op-later',
      startedAt: '2026-10-20T00:00:00.000Z'
    };
    const current = { version: 1, executing: true, executingOperationId: 'op-now' };
    ctx.sqlite.exec(`
      INSERT INTO panels (id, name, active_tab_id, created_at, updated_at) VALUES ('p1', NULL, NULL, 1, 1);
      INSERT INTO tabs (id, type, title, "order", panel_id, data, created_at, updated_at) VALUES
        ('tab-later', 'query', 'Later', 0, 'p1', '{"connectionId":"c1","dbName":"d","code":"x"}', 1, 1),
        ('tab-now', 'query', 'Now', 1, 'p1', '{"connectionId":"c1","dbName":"d","code":"x"}', 1, 1);
      INSERT INTO tab_results (tab_id, result, updated_at) VALUES
        ('tab-later', '${JSON.stringify(stored)}', 1),
        ('tab-now', '${JSON.stringify(current)}', 1);
    `);
    expect(await ownRepo.clearStaleExecutingFlags()).toBe(1);
    const resultOf = (id: string) =>
      JSON.parse(
        (
          ctx.sqlite.query('SELECT result FROM tab_results WHERE tab_id = ?').get(id) as {
            result: string;
          }
        ).result
      );
    expect(resultOf('tab-later')).toEqual(stored);
    expect(resultOf('tab-now')).toEqual({ version: 1, executing: false });
    ctx.sqlite.close();
    cleanupTestDatabase(ctx.path);
  });

  it('is a no-op when there are no stale flags', async () => {
    await model.clearStaleExecutingFlags();
    const second = await model.clearStaleExecutingFlags();
    expect(second).toBe(0);
  });
});
