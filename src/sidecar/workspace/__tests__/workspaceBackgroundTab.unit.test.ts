import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { subscribe } from '@sidecar/platform/eventBus';
import { WorkspaceModel } from '@sidecar/workspace/workspaceModel';
import { WorkspaceRepository } from '@sidecar/workspace/workspaceRepository';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';

/**
 * A Database Map opened in the background: the scan offer opens the map behind the tab the user
 * reads, so nothing is focused, and an open map stays where it is.
 */
describe('WorkspaceModel — a map opened in the background', () => {
  let dbPath: string;
  let model: WorkspaceModel;
  let sqlite: ReturnType<typeof createTestDatabase>['sqlite'];
  const layout = JSON.stringify({ type: 'panel', panelId: 'p1' });

  beforeEach(() => {
    const ctx = createTestDatabase('workspace-background-tab');
    dbPath = ctx.path;
    model = new WorkspaceModel(new WorkspaceRepository(ctx.db));
    sqlite = ctx.sqlite;
    ctx.sqlite.exec(`
      INSERT INTO workspace (id, layout, active_panel_id, created_at, updated_at)
      VALUES (1, '${layout}', 'p1', ${Date.now()}, ${Date.now()});
      INSERT INTO panels (id, name, active_tab_id, created_at, updated_at)
      VALUES ('p1', NULL, 'q1', ${Date.now()}, ${Date.now()});
      INSERT INTO tabs (id, type, title, "order", panel_id, data, closed_at, created_at, updated_at)
      VALUES ('q1', 'query', 'One', 0, 'p1', '${JSON.stringify({ connectionId: 'c', dbName: 'd', code: '' })}', NULL, ${Date.now()}, ${Date.now()});
    `);
  });

  afterEach(() => {
    cleanupTestDatabase(dbPath);
  });

  const map = { connectionId: 'c', dbName: 'shop', title: 'shop map' };

  it('a new map joins the panel, the query tab stays active, and the push says background', async () => {
    const pushed: unknown[] = [];
    const stop = subscribe((event) => {
      if (event.type === 'workspace:tab-added') pushed.push(event.payload);
    });
    try {
      const { tab, existed } = await model.openDatabaseMapTab({ ...map, background: true });
      expect(existed).toBe(false);
      const workspace = await model.getWorkspace();
      expect(workspace.panels['p1']?.tabIds).toEqual(['q1', tab.id]);
      expect(workspace.panels['p1']?.activeTabId).toBe('q1');
      expect(pushed).toEqual([expect.objectContaining({ panelId: 'p1', background: true })]);
    } finally {
      stop();
    }
  });

  it('an open map is not brought to the front by a background open', async () => {
    const first = await model.openDatabaseMapTab(map);
    await model.activateTab('q1');
    const again = await model.openDatabaseMapTab({ ...map, background: true });
    expect(again).toMatchObject({ existed: true, tab: { id: first.tab.id } });
    expect((await model.getWorkspace()).panels['p1']?.activeTabId).toBe('q1');
  });

  it('a panel with no tab gets the map as its active tab, background or not', async () => {
    sqlite.exec(
      `INSERT INTO panels (id, name, active_tab_id, created_at, updated_at) VALUES ('p2', NULL, NULL, ${Date.now()}, ${Date.now()});`
    );
    const { tab } = await model.openDatabaseMapTab({ ...map, panelId: 'p2', background: true });
    const workspace = await model.getWorkspace();
    expect(workspace.panels['p2']?.activeTabId).toBe(tab.id);
  });

  it('an open with no background flag focuses the map, as before', async () => {
    const { tab } = await model.openDatabaseMapTab(map);
    expect((await model.getWorkspace()).panels['p1']?.activeTabId).toBe(tab.id);
  });
});
