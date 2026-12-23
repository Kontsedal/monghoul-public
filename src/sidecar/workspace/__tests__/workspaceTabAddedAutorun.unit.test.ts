import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { subscribe } from '@sidecar/platform/eventBus';
import { WorkspaceModel } from '@sidecar/workspace/workspaceModel';
import { WorkspaceRepository } from '@sidecar/workspace/workspaceRepository';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';

/**
 * A tab that a detached window's palette opens shows in the main window, and the fresh mark that
 * runs it on open lives in one webview. So the `workspace:tab-added` push carries the caller's
 * `autorun`, and the main window marks the tab. A tab with no `autorun` sends none, so the main
 * window's own opens keep their one mark.
 */
describe('WorkspaceModel — the tab-added push carries autorun', () => {
  let dbPath: string;
  let model: WorkspaceModel;
  let pushes: { type: string; payload?: unknown }[];
  let stop: () => void;

  beforeEach(() => {
    const ctx = createTestDatabase('workspace-tab-added-autorun');
    dbPath = ctx.path;
    model = new WorkspaceModel(new WorkspaceRepository(ctx.db));
    const layout = JSON.stringify({ type: 'panel', panelId: 'p1' });
    ctx.sqlite.exec(`
      INSERT INTO workspace (id, layout, active_panel_id, created_at, updated_at)
      VALUES (1, '${layout}', 'p1', ${Date.now()}, ${Date.now()});
      INSERT INTO panels (id, name, active_tab_id, created_at, updated_at)
      VALUES ('p1', NULL, NULL, ${Date.now()}, ${Date.now()});
    `);
    pushes = [];
    stop = subscribe((event) => {
      if (event.type === 'workspace:tab-added') pushes.push(event);
    });
  });

  afterEach(() => {
    stop();
    cleanupTestDatabase(dbPath);
  });

  const query = { connectionId: 'c1', dbName: 'shop', code: 'db.x.find()', title: 'x' };

  it('a query tab: autorun when the caller asks, none when it does not', async () => {
    await model.addQueryTab({ ...query, autorun: true });
    await model.addQueryTab(query);
    expect(pushes[0]?.payload).toMatchObject({ source: 'user', autorun: true });
    expect(pushes[1]?.payload).not.toHaveProperty('autorun');
  });

  it('a SQL draft: autorun when the caller asks, none when it does not', async () => {
    const request = {
      version: 1 as const,
      providerId: 'postgresql' as const,
      kind: 'sql' as const,
      database: 'shop',
      schema: 'public',
      text: 'SELECT 1',
      parameters: []
    };
    await model.addProviderTab({ connectionId: 'pg1', title: 'orders', request, autorun: true });
    await model.addProviderTab({ connectionId: 'pg1', title: 'orders', request });
    expect(pushes[0]?.payload).toMatchObject({ autorun: true });
    expect(pushes[1]?.payload).not.toHaveProperty('autorun');
  });
});
