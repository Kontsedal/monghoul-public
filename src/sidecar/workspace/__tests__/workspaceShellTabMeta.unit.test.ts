import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { WorkspaceModel } from '@sidecar/workspace/workspaceModel';
import { WorkspaceRepository } from '@sidecar/workspace/workspaceRepository';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';

/**
 * `getShell` carries `tabMeta` — a per-tab
 * `{ type, title, connectionId? }` read-projection. The renderer's tab collection
 * factory keys on `type` and the strip renders `title` / colors by `connectionId`,
 * but the shell's `panels` only carry `tabIds`/`order`, so those identity fields
 * must ride alongside. No schema change — the columns already exist.
 */
describe('WorkspaceRepository.getShell — tabMeta projection', () => {
  let dbPath: string;
  let repo: WorkspaceRepository;

  beforeEach(() => {
    const ctx = createTestDatabase('shell-tab-meta');
    dbPath = ctx.path;
    repo = new WorkspaceRepository(ctx.db);

    // One panel, four tab types, and one closed tab. (The test helper's tabs CHECK omits
    // 'user-management'; connectionId is exercised by query and cluster-monitor anyway.)
    ctx.sqlite.exec(`
      INSERT INTO workspace (id, layout, active_panel_id, created_at, updated_at)
      VALUES (1, '${JSON.stringify({ type: 'panel', panelId: 'p1' })}', 'p1', ${Date.now()}, ${Date.now()});
      INSERT INTO panels (id, name, active_tab_id, created_at, updated_at)
      VALUES ('p1', NULL, 'q1', ${Date.now()}, ${Date.now()});
      INSERT INTO tabs (id, type, title, "order", panel_id, data, closed_at, created_at, updated_at)
      VALUES
        ('q1', 'query',           'Users query', 0, 'p1', '${JSON.stringify({ connectionId: 'conn-A', dbName: 'app', code: 'db.users.find()' })}', NULL, ${Date.now()}, ${Date.now()}),
        ('md1','markdown',        'Notes',       1, 'p1', '${JSON.stringify({ content: '# hi' })}', NULL, ${Date.now()}, ${Date.now()}),
        ('js1','json-viewer',     'Payload',     2, 'p1', '${JSON.stringify({ content: '{}', language: 'json' })}', NULL, ${Date.now()}, ${Date.now()}),
        ('cm1','cluster-monitor', 'Cluster',     3, 'p1', '${JSON.stringify({ connectionId: 'conn-B', pollIntervalMs: 5000 })}', NULL, ${Date.now()}, ${Date.now()}),
        ('closed1','query',       'Closed',      4, 'p1', '${JSON.stringify({ connectionId: 'conn-A', dbName: 'app', code: '' })}', ${Date.now()}, ${Date.now()}, ${Date.now()});
    `);
  });

  afterEach(() => {
    cleanupTestDatabase(dbPath);
  });

  it('carries type + title + connectionId for connection-carrying tabs', async () => {
    const shell = await repo.getShell();

    expect(Object.keys(shell.tabMeta).sort()).toEqual(['cm1', 'js1', 'md1', 'q1']);
    expect(shell.tabMeta['q1']).toEqual({
      type: 'query',
      title: 'Users query',
      connectionId: 'conn-A'
    });
    expect(shell.tabMeta['cm1']).toEqual({
      type: 'cluster-monitor',
      title: 'Cluster',
      connectionId: 'conn-B'
    });
  });

  it('leaves connectionId undefined for connection-less tab types', async () => {
    const shell = await repo.getShell();

    expect(shell.tabMeta['md1']).toEqual({
      type: 'markdown',
      title: 'Notes',
      connectionId: undefined
    });
    expect(shell.tabMeta['js1']).toEqual({
      type: 'json-viewer',
      title: 'Payload',
      connectionId: undefined
    });
  });

  it('excludes closed (soft-deleted) tabs, matching the panel tabIds', async () => {
    const shell = await repo.getShell();

    expect(shell.tabMeta['closed1']).toBeUndefined();
    // tabMeta keys are exactly the panel's open tabIds.
    const panelTabIds = Object.values(shell.panels).flatMap((p) => p.tabIds);
    expect(Object.keys(shell.tabMeta).sort()).toEqual([...panelTabIds].sort());
  });

  it('empty-workspace fallback returns an empty tabMeta', async () => {
    const empty = createTestDatabase('shell-tab-meta-empty');
    try {
      const emptyModel = new WorkspaceModel(new WorkspaceRepository(empty.db));
      const shell = await emptyModel.getWorkspaceShell();
      expect(shell.tabMeta).toEqual({});
    } finally {
      cleanupTestDatabase(empty.path);
    }
  });
});
