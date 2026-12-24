import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { WorkspaceModel } from '@sidecar/workspace/workspaceModel';
import { WorkspaceRepository } from '@sidecar/workspace/workspaceRepository';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';

/**
 * Closing a panel in a workspace that has no panel called `default-panel`.
 *
 * `removePanel` must not move the closing panel's tabs onto the literal id `'default-panel'`: it
 * is only a real row in a workspace this app bootstrapped. A workspace built by splitting and
 * closing back down, or restored from one, has UUID panels and no such row, so the move would
 * violate a foreign key (`FOREIGN KEY constraint failed`) and the close would be lost. Only a
 * NON-EMPTY panel is affected, which is why closing an empty one always worked.
 */
describe('WorkspaceModel — removePanel resolves the surviving panel rather than assuming one', () => {
  let dbPath: string;
  let model: WorkspaceModel;

  const layout = JSON.stringify({
    type: 'split',
    direction: 'horizontal',
    children: [
      { type: 'panel', panelId: 'left' },
      { type: 'panel', panelId: 'right' }
    ],
    sizes: [50, 50]
  });

  beforeEach(() => {
    const ctx = createTestDatabase('workspace-panel-removal');
    dbPath = ctx.path;
    model = new WorkspaceModel(new WorkspaceRepository(ctx.db));

    // Neither panel is called `default-panel` — the state every real workspace reaches.
    const data = JSON.stringify({ connectionId: 'c', dbName: 'd', code: '' });
    ctx.sqlite.exec(`
      INSERT INTO workspace (id, layout, active_panel_id, created_at, updated_at)
      VALUES (1, '${layout}', 'left', ${Date.now()}, ${Date.now()});
      INSERT INTO panels (id, name, active_tab_id, created_at, updated_at)
      VALUES ('left', NULL, NULL, ${Date.now()}, ${Date.now()}),
             ('right', NULL, 'q1', ${Date.now()}, ${Date.now()});
      INSERT INTO tabs (id, type, title, "order", panel_id, data, closed_at, created_at, updated_at)
      VALUES ('q1', 'query', 'One', 0, 'right', '${data}', NULL, ${Date.now()}, ${Date.now()}),
             ('q2', 'query', 'Two', 1, 'right', '${data}', NULL, ${Date.now()}, ${Date.now()});
    `);
  });

  afterEach(() => {
    cleanupTestDatabase(dbPath);
  });

  it('closes a panel that still holds tabs, moving them to the surviving panel', async () => {
    const survivor = await model.getDefaultPanelId();
    expect(survivor).not.toBe('default-panel');

    // The call that must not throw `FOREIGN KEY constraint failed`.
    await model.removePanel('right');

    const workspace = await model.getWorkspace();
    expect(workspace.panels['right']).toBeUndefined();
    expect(workspace.panels[survivor]?.tabIds).toEqual(['q1', 'q2']);
    // The panel that just received them has to have something selected.
    expect(workspace.panels[survivor]?.activeTabId).toBe('q1');
  });

  it('closes the resolved default panel too, when another panel is in the layout', async () => {
    const defaultPanel = await model.getDefaultPanelId();
    const other = defaultPanel === 'left' ? 'right' : 'left';

    await model.removePanel(defaultPanel);

    const workspace = await model.getWorkspace();
    expect(workspace.panels[defaultPanel]).toBeUndefined();
    expect(workspace.panels[other]).toBeDefined();
    expect(await model.getDefaultPanelId()).toBe(other);
  });
});

/**
 * An old store's `default-panel` closes by the same rule as any panel: another panel is in the
 * main layout. Its tabs go to that panel, since the default panel is the one closing.
 */
describe("WorkspaceModel — removePanel closes an old store's default-panel", () => {
  let dbPath: string;
  let model: WorkspaceModel;

  const insert = (layout: object, panels: string[]) => {
    const ctx = createTestDatabase('workspace-panel-removal-default');
    dbPath = ctx.path;
    model = new WorkspaceModel(new WorkspaceRepository(ctx.db));
    const data = JSON.stringify({ connectionId: 'c', dbName: 'd', code: '' });
    const now = Date.now();
    ctx.sqlite.exec(`
      INSERT INTO workspace (id, layout, active_panel_id, created_at, updated_at)
      VALUES (1, '${JSON.stringify(layout)}', 'default-panel', ${now}, ${now});
      ${panels
        .map(
          (id) =>
            `INSERT INTO panels (id, name, active_tab_id, created_at, updated_at)
             VALUES ('${id}', NULL, ${id === 'default-panel' ? "'q1'" : 'NULL'}, ${now}, ${now});`
        )
        .join(' ')}
      INSERT INTO tabs (id, type, title, "order", panel_id, data, closed_at, created_at, updated_at)
      VALUES ('q1', 'query', 'One', 0, 'default-panel', '${data}', NULL, ${now}, ${now});
    `);
  };

  afterEach(() => {
    cleanupTestDatabase(dbPath);
  });

  it('hands its tabs to the other panel and leaves that panel alone in the layout', async () => {
    insert(
      {
        type: 'split',
        direction: 'horizontal',
        children: [
          { type: 'panel', panelId: 'default-panel' },
          { type: 'panel', panelId: 'side' }
        ],
        sizes: [50, 50]
      },
      ['default-panel', 'side']
    );
    expect(await model.getDefaultPanelId()).toBe('default-panel');

    await model.removePanel('default-panel');

    const workspace = await model.getWorkspace();
    expect(workspace.panels['default-panel']).toBeUndefined();
    expect(workspace.panels['side']?.tabIds).toEqual(['q1']);
    expect(workspace.panels['side']?.activeTabId).toBe('q1');
    expect(workspace.activePanelId).toBe('side');
    const main = workspace.windows.find((w) => w.type === 'main');
    expect(main?.layout).toEqual({ type: 'panel', panelId: 'side' });
  });

  it('keeps the last panel of the layout, with its tabs', async () => {
    insert({ type: 'panel', panelId: 'default-panel' }, ['default-panel']);

    await model.removePanel('default-panel');

    const workspace = await model.getWorkspace();
    expect(workspace.panels['default-panel']?.tabIds).toEqual(['q1']);
  });
});

/**
 * `updateLayoutSizes` must report whether `updateSizesInLayout` found the split it was asked to
 * resize. A caller naming panels that are not the children of one split (the usual mistake, since
 * it needs the layout tree and not just a set of ids) must not be told the resize landed while
 * nothing moved.
 */
describe('WorkspaceModel — updateLayoutSizes reports whether it matched a split', () => {
  let dbPath: string;
  let model: WorkspaceModel;

  beforeEach(() => {
    const ctx = createTestDatabase('workspace-layout-sizes');
    dbPath = ctx.path;
    model = new WorkspaceModel(new WorkspaceRepository(ctx.db));

    const layout = JSON.stringify({
      type: 'split',
      direction: 'horizontal',
      children: [
        { type: 'panel', panelId: 'left' },
        { type: 'panel', panelId: 'right' }
      ],
      sizes: [50, 50]
    });
    ctx.sqlite.exec(`
      INSERT INTO workspace (id, layout, active_panel_id, created_at, updated_at)
      VALUES (1, '${layout}', 'left', ${Date.now()}, ${Date.now()});
      INSERT INTO panels (id, name, active_tab_id, created_at, updated_at)
      VALUES ('left', NULL, NULL, ${Date.now()}, ${Date.now()}),
             ('right', NULL, NULL, ${Date.now()}, ${Date.now()});
    `);
  });

  afterEach(() => {
    cleanupTestDatabase(dbPath);
  });

  it('returns true and writes the sizes when the panels are one split’s children', async () => {
    expect(await model.updateLayoutSizes(['left', 'right'], [30, 70])).toBe(true);

    const main = (await model.getWorkspace()).windows.find((w) => w.type === 'main');
    expect(main).toMatchObject({ layout: { sizes: [30, 70] } });
  });

  it('returns false for panels that are not a split’s children, in order', async () => {
    expect(await model.updateLayoutSizes(['right', 'left'], [30, 70])).toBe(false);
    expect(await model.updateLayoutSizes(['left'], [100])).toBe(false);
    expect(await model.updateLayoutSizes(['left', 'nope'], [30, 70])).toBe(false);

    // And nothing was written on the way to saying no.
    const main = (await model.getWorkspace()).windows.find((w) => w.type === 'main');
    expect(main).toMatchObject({ layout: { sizes: [50, 50] } });
  });
});

/**
 * An emptied panel is removed if and only if another panel is in the main layout. The rule is the
 * same for an old store, whose first panel is the literal `default-panel`, and for a store whose
 * panels have UUIDs. It counts the panels the layout names, not panel rows, so a row that no
 * layout names cannot keep an empty panel alive.
 */
describe('WorkspaceModel — an emptied panel goes when another panel is in the layout', () => {
  let dbPath: string;
  let model: WorkspaceModel;
  let sqlite: ReturnType<typeof createTestDatabase>['sqlite'];

  const data = JSON.stringify({ connectionId: 'c', dbName: 'd', code: '' });
  const panelLeaf = (panelId: string) => ({ type: 'panel', panelId });
  const split = (...ids: string[]) => ({
    type: 'split',
    direction: 'horizontal',
    children: ids.map(panelLeaf),
    sizes: ids.map(() => 100 / ids.length)
  });

  /** A workspace of these panel rows and tabs `[id, panelId]`, with this layout. */
  function seed(
    layout: object,
    panelIds: string[],
    tabs: Array<[string, string]>,
    active = panelIds[0]!
  ) {
    const now = Date.now();
    sqlite.exec(`
      INSERT INTO workspace (id, layout, active_panel_id, created_at, updated_at)
      VALUES (1, '${JSON.stringify(layout)}', '${active}', ${now}, ${now});
    `);
    for (const id of panelIds) {
      const first = tabs.find(([, panelId]) => panelId === id)?.[0];
      sqlite.exec(`
        INSERT INTO panels (id, name, active_tab_id, created_at, updated_at)
        VALUES ('${id}', NULL, ${first ? `'${first}'` : 'NULL'}, ${now}, ${now});
      `);
    }
    tabs.forEach(([id, panelId], order) => {
      sqlite.exec(`
        INSERT INTO tabs (id, type, title, "order", panel_id, data, closed_at, created_at, updated_at)
        VALUES ('${id}', 'query', '${id}', ${order}, '${panelId}', '${data}', NULL, ${now}, ${now});
      `);
    });
  }

  const mainLayout = async () =>
    (await model.getWorkspace()).windows.find((w) => w.type === 'main')?.layout;

  beforeEach(() => {
    const ctx = createTestDatabase('workspace-emptied-panel');
    dbPath = ctx.path;
    sqlite = ctx.sqlite;
    model = new WorkspaceModel(new WorkspaceRepository(ctx.db));
  });

  afterEach(() => {
    cleanupTestDatabase(dbPath);
  });

  it('removes default-panel when a split move empties it, as for a UUID panel', async () => {
    for (const id of ['default-panel', 'a1b2c3d4-uuid']) {
      cleanupTestDatabase(dbPath);
      const ctx = createTestDatabase('workspace-emptied-panel');
      dbPath = ctx.path;
      sqlite = ctx.sqlite;
      model = new WorkspaceModel(new WorkspaceRepository(ctx.db));
      seed(panelLeaf(id), [id], [['q1', id]]);

      const { newPanelId } = await model.splitAndMoveTab(id, 'horizontal', 'q1');

      const workspace = await model.getWorkspace();
      expect(workspace.panels[id], id).toBeUndefined();
      expect(workspace.panels[newPanelId]?.tabIds).toEqual(['q1']);
      expect((await mainLayout()) as unknown).toEqual(panelLeaf(newPanelId));
      expect(workspace.activePanelId).toBe(newPanelId);
    }
  });

  it('removes default-panel when moveTabToPanel empties it', async () => {
    seed(
      split('default-panel', 'right'),
      ['default-panel', 'right'],
      [
        ['q1', 'default-panel'],
        ['q2', 'right']
      ]
    );

    await model.moveTabToPanel('q1', 'right');

    const workspace = await model.getWorkspace();
    expect(workspace.panels['default-panel']).toBeUndefined();
    expect(workspace.panels['right']?.tabIds).toEqual(['q2', 'q1']);
    expect((await mainLayout()) as unknown).toEqual(panelLeaf('right'));
    expect(workspace.activePanelId).toBe('right');
  });

  it('keeps the last panel when its last tab closes, whatever its id', async () => {
    for (const id of ['default-panel', 'a1b2c3d4-uuid']) {
      cleanupTestDatabase(dbPath);
      const ctx = createTestDatabase('workspace-emptied-panel');
      dbPath = ctx.path;
      sqlite = ctx.sqlite;
      model = new WorkspaceModel(new WorkspaceRepository(ctx.db));
      seed(panelLeaf(id), [id], [['q1', id]]);

      await model.removeTab('q1');

      const workspace = await model.getWorkspace();
      expect(workspace.panels[id]?.tabIds, id).toEqual([]);
      expect((await mainLayout()) as unknown).toEqual(panelLeaf(id));
    }
  });

  it('does not count a panel row that no layout names', async () => {
    // `ghost` is a row with no leaf in the layout. Counting rows removed `only`, and the layout
    // then still named a panel that was gone.
    seed(panelLeaf('only'), ['only', 'ghost'], [['q1', 'only']]);

    await model.removeTab('q1');

    const workspace = await model.getWorkspace();
    expect(workspace.panels['only']).toBeDefined();
    expect((await mainLayout()) as unknown).toEqual(panelLeaf('only'));
  });

  it('removes an emptied panel next to an orphan row, and keeps the layout whole', async () => {
    seed(
      split('left', 'right'),
      ['left', 'right', 'ghost'],
      [
        ['q1', 'left'],
        ['q2', 'right']
      ]
    );

    await model.removeTab('q1');

    const workspace = await model.getWorkspace();
    expect(workspace.panels['left']).toBeUndefined();
    expect((await mainLayout()) as unknown).toEqual(panelLeaf('right'));
    // The next active panel is one the layout holds, not the orphan row.
    expect(workspace.activePanelId).toBe('right');
  });

  it('leaves a panel that still holds a tab', async () => {
    seed(
      split('default-panel', 'right'),
      ['default-panel', 'right'],
      [
        ['q1', 'default-panel'],
        ['q2', 'default-panel'],
        ['q3', 'right']
      ]
    );

    await model.moveTabToPanel('q1', 'right');

    expect((await model.getWorkspace()).panels['default-panel']?.tabIds).toEqual(['q2']);
    expect((await mainLayout()) as unknown).toEqual(split('default-panel', 'right'));
  });
});
