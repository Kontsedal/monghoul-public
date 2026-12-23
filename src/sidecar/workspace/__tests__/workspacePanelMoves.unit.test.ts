import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { WorkspaceModel } from '@sidecar/workspace/workspaceModel';
import { WorkspaceRepository } from '@sidecar/workspace/workspaceRepository';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';
import { rejection } from '@tests/helpers/rejection';

/**
 * The two multi-statement panel writes, and the ids they take from a caller.
 *
 * Both validate the panel id and run in a transaction. Without that, a move to a panel that does
 * not exist would write `activePanelId` to that id and only THEN throw on the tab's foreign key;
 * and a split from a panel the layout does not contain would create a real panel row, fail to
 * insert it into the layout, move the tab into it anyway and delete the now-empty source the
 * layout still pointed at. Either way the workspace would describe rows that are gone, and every
 * new tab would fail with `FOREIGN KEY constraint failed`.
 *
 * No client path reaches this today (every caller passes a live panel id); two windows racing,
 * one moving into or splitting a panel the other just closed, do.
 */
describe('WorkspaceModel — panel moves reject an id the workspace does not have', () => {
  let dbPath: string;
  let repo: WorkspaceRepository;
  let model: WorkspaceModel;

  const layout = JSON.stringify({ type: 'panel', panelId: 'p1' });

  beforeEach(() => {
    const ctx = createTestDatabase('workspace-panel-moves');
    dbPath = ctx.path;
    repo = new WorkspaceRepository(ctx.db);
    model = new WorkspaceModel(repo);

    // Two panel ROWS, one of which ('orphan') the layout does not reference — the state a
    // racing close leaves behind. `p1` holds two tabs.
    ctx.sqlite.exec(`
      INSERT INTO workspace (id, layout, active_panel_id, created_at, updated_at)
      VALUES (1, '${layout}', 'p1', ${Date.now()}, ${Date.now()});
      INSERT INTO panels (id, name, active_tab_id, created_at, updated_at)
      VALUES ('p1', NULL, 'q1', ${Date.now()}, ${Date.now()}),
             ('orphan', NULL, NULL, ${Date.now()}, ${Date.now()});
      INSERT INTO tabs (id, type, title, "order", panel_id, data, closed_at, created_at, updated_at)
      VALUES
        ('q1', 'query', 'One', 0, 'p1', '${JSON.stringify({ connectionId: 'c', dbName: 'd', code: '' })}', NULL, ${Date.now()}, ${Date.now()}),
        ('q2', 'query', 'Two', 1, 'p1', '${JSON.stringify({ connectionId: 'c', dbName: 'd', code: '' })}', NULL, ${Date.now()}, ${Date.now()});
    `);
  });

  afterEach(() => {
    cleanupTestDatabase(dbPath);
  });

  it('refuses a move to an unknown panel without touching the workspace', async () => {
    const error = await rejection(model.moveTabToPanel('q1', 'no-such-panel'));
    expect(error.message).toContain('Panel no-such-panel not found');

    // Nothing moved, and `activePanelId` still names a panel that exists.
    const workspace = await model.getWorkspace();
    expect(workspace.activePanelId).toBe('p1');
    expect(workspace.panels['p1']?.tabIds).toEqual(['q1', 'q2']);
  });

  it('refuses a split from a panel the layout does not contain, and creates no panel row', async () => {
    const before = (await model.getWorkspace()).panels;

    const error = await rejection(model.splitPanel('orphan', 'horizontal'));
    expect(error.message).toContain('Panel orphan is not in the layout');
    const error2 = await rejection(model.splitAndMoveTab('orphan', 'horizontal', 'q1'));
    expect(error2.message).toContain('Panel orphan is not in the layout');

    const after = await model.getWorkspace();
    expect(Object.keys(after.panels).sort()).toEqual(Object.keys(before).sort());
    // The source panel still owns both tabs, and the layout still points at it.
    expect(after.panels['p1']?.tabIds).toEqual(['q1', 'q2']);
    expect(after.windows.find((w) => w.type === 'main')).toMatchObject({
      layout: { type: 'panel', panelId: 'p1' }
    });
  });

  it('applies a real move as one write: source active tab, target, and the tab row', async () => {
    // `q1` is `p1`'s active tab, so the move has to hand `p1` a replacement.
    const { newPanelId } = await model.splitPanel('p1', 'vertical');
    await model.moveTabToPanel('q1', newPanelId);

    const workspace = await model.getWorkspace();
    expect(workspace.panels['p1']?.tabIds).toEqual(['q2']);
    expect(workspace.panels['p1']?.activeTabId).toBe('q2');
    expect(workspace.panels[newPanelId]?.tabIds).toEqual(['q1']);
    expect(workspace.panels[newPanelId]?.activeTabId).toBe('q1');
    expect(workspace.activePanelId).toBe(newPanelId);
  });
});

/**
 * Where a moved tab LANDS in the target strip. A cross-panel move must honour the index the
 * client computed, so a drop aimed between two tabs lands there and not at the end of the strip.
 */
describe('WorkspaceModel — a moved tab lands at the index it was dropped on', () => {
  let dbPath: string;
  let model: WorkspaceModel;

  const layout = JSON.stringify({ type: 'panel', panelId: 'p1' });

  /** `p1` holds the tab being moved; `p2` is the three-tab strip receiving it. */
  beforeEach(() => {
    const ctx = createTestDatabase('workspace-move-index');
    dbPath = ctx.path;
    model = new WorkspaceModel(new WorkspaceRepository(ctx.db));

    const data = JSON.stringify({ connectionId: 'c', dbName: 'd', code: '' });
    ctx.sqlite.exec(`
      INSERT INTO workspace (id, layout, active_panel_id, created_at, updated_at)
      VALUES (1, '${layout}', 'p1', ${Date.now()}, ${Date.now()});
      INSERT INTO panels (id, name, active_tab_id, created_at, updated_at)
      VALUES ('p1', NULL, 'moving', ${Date.now()}, ${Date.now()}),
             ('p2', NULL, 'b', ${Date.now()}, ${Date.now()});
      INSERT INTO tabs (id, type, title, "order", panel_id, data, closed_at, created_at, updated_at)
      VALUES
        ('moving', 'query', 'Moving', 0, 'p1', '${data}', NULL, ${Date.now()}, ${Date.now()}),
        ('stay', 'query', 'Stay', 1, 'p1', '${data}', NULL, ${Date.now()}, ${Date.now()}),
        ('a', 'query', 'A', 0, 'p2', '${data}', NULL, ${Date.now()}, ${Date.now()}),
        ('b', 'query', 'B', 1, 'p2', '${data}', NULL, ${Date.now()}, ${Date.now()}),
        ('c', 'query', 'C', 2, 'p2', '${data}', NULL, ${Date.now()}, ${Date.now()});
    `);
  });

  afterEach(() => {
    cleanupTestDatabase(dbPath);
  });

  it('inserts at the front', async () => {
    await model.moveTabToPanel('moving', 'p2', 0);
    const workspace = await model.getWorkspace();
    expect(workspace.panels['p2']?.tabIds).toEqual(['moving', 'a', 'b', 'c']);
  });

  it('inserts between two tabs', async () => {
    await model.moveTabToPanel('moving', 'p2', 2);
    const workspace = await model.getWorkspace();
    expect(workspace.panels['p2']?.tabIds).toEqual(['a', 'b', 'moving', 'c']);
  });

  it('appends when no index is given, which is what a drop on the panel body means', async () => {
    await model.moveTabToPanel('moving', 'p2');
    const workspace = await model.getWorkspace();
    expect(workspace.panels['p2']?.tabIds).toEqual(['a', 'b', 'c', 'moving']);
  });

  it('clamps an index past the end rather than leaving a hole in the order', async () => {
    // The index describes a strip the client measured before the drop; another window can have
    // closed tabs out of it in between. A gap in `order` would survive into every later reorder.
    await model.moveTabToPanel('moving', 'p2', 99);
    const workspace = await model.getWorkspace();
    expect(workspace.panels['p2']?.tabIds).toEqual(['a', 'b', 'c', 'moving']);
  });

  it('leaves the source strip renumbered and the target dense', async () => {
    await model.moveTabToPanel('moving', 'p2', 1);
    const workspace = await model.getWorkspace();
    expect(workspace.panels['p2']?.tabIds).toEqual(['a', 'moving', 'b', 'c']);
    expect(workspace.panels['p1']?.tabIds).toEqual(['stay']);
    // The arriving tab took slot 1, so everything after it shifted rather than colliding.
    expect(workspace.panels['p2']?.activeTabId).toBe('moving');
  });
});
