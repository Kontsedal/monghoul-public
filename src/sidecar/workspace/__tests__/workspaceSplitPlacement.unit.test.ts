import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { LayoutNode } from '@shared/types';
import { WorkspaceModel } from '@sidecar/workspace/workspaceModel';
import { WorkspaceRepository } from '@sidecar/workspace/workspaceRepository';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';

/**
 * Which SIDE of a split the new panel lands on.
 *
 * `insertSplitInLayout` takes a placement: the context menu's **Split Right** and **Split Down**
 * put the new panel on the right or the bottom, and dropping a tab on a panel's LEFT or TOP edge
 * asks for the other side. An indicator that says "here" while the panel appears on the far side
 * is worse than no indicator.
 *
 * The default is asserted alongside each placement, since an omitted argument must behave as the
 * right or bottom split.
 */
describe('WorkspaceModel — which side of a split the new panel takes', () => {
  let dbPath: string;
  let model: WorkspaceModel;

  const layout = JSON.stringify({ type: 'panel', panelId: 'p1' });

  beforeEach(() => {
    const ctx = createTestDatabase('workspace-split-placement');
    dbPath = ctx.path;
    model = new WorkspaceModel(new WorkspaceRepository(ctx.db));

    ctx.sqlite.exec(`
      INSERT INTO workspace (id, layout, active_panel_id, created_at, updated_at)
      VALUES (1, '${layout}', 'p1', ${Date.now()}, ${Date.now()});
      INSERT INTO panels (id, name, active_tab_id, created_at, updated_at)
      VALUES ('p1', NULL, 'q1', ${Date.now()}, ${Date.now()});
      INSERT INTO tabs (id, type, title, "order", panel_id, data, closed_at, created_at, updated_at)
      VALUES
        ('q1', 'query', 'One', 0, 'p1', '${JSON.stringify({ connectionId: 'c', dbName: 'd', code: '' })}', NULL, ${Date.now()}, ${Date.now()}),
        ('q2', 'query', 'Two', 1, 'p1', '${JSON.stringify({ connectionId: 'c', dbName: 'd', code: '' })}', NULL, ${Date.now()}, ${Date.now()});
    `);
  });

  afterEach(() => {
    cleanupTestDatabase(dbPath);
  });

  /** The main window's layout, which is the only thing placement is observable in. */
  const readLayout = async (): Promise<LayoutNode> => {
    const main = await model.getMainWindow();
    return main!.layout;
  };

  /** The panel ids of a split node's children, in the order they will be rendered. */
  const childPanelIds = (node: LayoutNode): string[] => {
    if (node.type !== 'split') throw new Error(`expected a split node, got ${node.type}`);
    return node.children.map((child) => {
      if (child.type !== 'panel') throw new Error('expected a panel child');
      return child.panelId;
    });
  };

  describe('splitPanel', () => {
    it('puts the new panel second by default', async () => {
      const { newPanelId } = await model.splitPanel('p1', 'horizontal');

      expect(childPanelIds(await readLayout())).toEqual(['p1', newPanelId]);
    });

    it('puts the new panel second for an explicit "after"', async () => {
      const { newPanelId } = await model.splitPanel('p1', 'horizontal', undefined, 'after');

      expect(childPanelIds(await readLayout())).toEqual(['p1', newPanelId]);
    });

    it('puts the new panel FIRST for "before"', async () => {
      const { newPanelId } = await model.splitPanel('p1', 'horizontal', undefined, 'before');

      expect(childPanelIds(await readLayout())).toEqual([newPanelId, 'p1']);
    });

    it('places the same way whichever direction the split runs', async () => {
      // `before` is left in a horizontal split and top in a vertical one — one flag, because the
      // direction already says which axis it is naming.
      const { newPanelId } = await model.splitPanel('p1', 'vertical', undefined, 'before');

      const root = await readLayout();
      expect(root.type === 'split' && root.direction).toBe('vertical');
      expect(childPanelIds(root)).toEqual([newPanelId, 'p1']);
    });

    it('leaves the halves evenly sized', async () => {
      await model.splitPanel('p1', 'horizontal', undefined, 'before');

      const root = await readLayout();
      expect(root.type === 'split' && root.sizes).toEqual([50, 50]);
    });
  });

  describe('splitAndMoveTab', () => {
    it('puts the new panel second by default, holding the moved tab', async () => {
      const { newPanelId } = await model.splitAndMoveTab('p1', 'horizontal', 'q1');

      expect(childPanelIds(await readLayout())).toEqual(['p1', newPanelId]);
      const workspace = await model.getWorkspace();
      expect(workspace.panels[newPanelId]?.tabIds).toEqual(['q1']);
    });

    it('puts the new panel FIRST for "before", holding the moved tab', async () => {
      const { newPanelId } = await model.splitAndMoveTab(
        'p1',
        'vertical',
        'q1',
        undefined,
        'before'
      );

      expect(childPanelIds(await readLayout())).toEqual([newPanelId, 'p1']);
      const workspace = await model.getWorkspace();
      expect(workspace.panels[newPanelId]?.tabIds).toEqual(['q1']);
      expect(workspace.panels['p1']?.tabIds).toEqual(['q2']);
    });
  });

  it('splits a panel nested inside an existing split, on the side asked for', async () => {
    // The recursion is what carries `placement` down, and a one-level test cannot tell a
    // parameter that is threaded from one that is read off a closure at the top.
    const { newPanelId: right } = await model.splitPanel('p1', 'horizontal');
    const { newPanelId: aboveRight } = await model.splitPanel(
      right,
      'vertical',
      undefined,
      'before'
    );

    const root = await readLayout();
    if (root.type !== 'split') throw new Error('expected a split root');
    expect(root.children[0]).toEqual({ type: 'panel', panelId: 'p1' });
    expect(childPanelIds(root.children[1]!)).toEqual([aboveRight, right]);
  });
});
