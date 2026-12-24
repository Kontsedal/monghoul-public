import { describe, expect, it } from 'bun:test';
import { WorkspaceModel } from '@sidecar/workspace/workspaceModel';
import type { WorkspaceRepository } from '@sidecar/workspace/workspaceRepository';
import { getTargetPanelId } from '@sidecar/workspace/workspaceState';

/**
 * The paths a router cannot reach: what `WorkspaceModel` answers when its repository cannot
 * read the workspace at all. That happens on a first run before the default row exists, and
 * after a partially-failed migration — and the answer decides whether the app opens on an
 * empty workspace or on a blank screen.
 *
 * A stub repository rather than a real database, because the point is the throw.
 */
function modelOver(repository: Partial<WorkspaceRepository>): WorkspaceModel {
  return new WorkspaceModel(repository as WorkspaceRepository);
}

const throwingRepository = {
  get: async () => {
    throw new Error('no such table: workspace');
  },
  getShell: async () => {
    throw new Error('no such table: workspace');
  }
};

describe('WorkspaceModel — reading a workspace that is not there', () => {
  it('answers an empty workspace with one default panel', async () => {
    const workspace = await modelOver(throwingRepository).getWorkspace();

    expect(workspace.version).toBe(1);
    expect(Object.keys(workspace.panels)).toEqual(['default-panel']);
    expect(workspace.panels['default-panel']).toEqual({
      id: 'default-panel',
      tabIds: [],
      activeTabId: undefined
    });
    expect(workspace.tabs).toEqual({});
    expect(workspace.activePanelId).toBe('default-panel');
    expect(workspace.windows).toEqual([
      { id: 'main', type: 'main', layout: { type: 'panel', panelId: 'default-panel' } }
    ]);
  });

  it('answers a matching empty SHELL, with no tab metadata', async () => {
    const shell = await modelOver(throwingRepository).getWorkspaceShell();

    expect(shell.version).toBe(1);
    expect(shell.activePanelId).toBe('default-panel');
    expect(shell.tabMeta).toEqual({});
    expect(shell.windows[0]).toEqual({
      id: 'main',
      type: 'main',
      layout: { type: 'panel', panelId: 'default-panel' }
    });
  });

  it('still finds the main window and reports no detached ones', async () => {
    const model = modelOver(throwingRepository);

    expect((await model.getMainWindow())?.id).toBe('main');
    expect(await model.getDetachedWindows()).toEqual([]);
  });

  it('still answers the panel getters off the fallback', async () => {
    const model = modelOver(throwingRepository);

    expect((await model.getPanel('default-panel'))?.id).toBe('default-panel');
    expect(await model.getPanel('nope')).toBeUndefined();
    expect((await model.getAllPanels()).map((p) => p.id)).toEqual(['default-panel']);
    expect(await model.getAllTabs()).toEqual([]);
  });
});

/**
 * Where a NEW tab lands, which is a different question from which panel IS the default. Every
 * creation path asked the second one, so in a split layout a tab opened from the sidebar, the
 * command palette or a favorite landed in the original panel rather than the focused one.
 */
describe('getTargetPanelId', () => {
  const splitWorkspace = (activePanelId: string | undefined) => ({
    version: 1,
    windows: [
      {
        id: 'main',
        type: 'main',
        layout: {
          type: 'split',
          direction: 'horizontal',
          children: [
            { type: 'panel', panelId: 'left' },
            { type: 'panel', panelId: 'right' }
          ],
          sizes: [50, 50]
        }
      }
    ],
    panels: { left: {}, right: {} },
    tabs: {},
    activePanelId
  });

  const repositoryOver = (workspace: unknown) =>
    ({ get: async () => workspace }) as unknown as WorkspaceRepository;

  it('is the focused panel, not the first one', async () => {
    expect(await getTargetPanelId(repositoryOver(splitWorkspace('right')))).toBe('right');
  });

  it('falls back to the default when nothing is focused', async () => {
    expect(await getTargetPanelId(repositoryOver(splitWorkspace(undefined)))).toBe('left');
  });

  it('falls back when the focused panel is gone, which panel removal can leave behind', async () => {
    expect(await getTargetPanelId(repositoryOver(splitWorkspace('closed')))).toBe('left');
  });
});

describe('WorkspaceModel — getDefaultPanelId', () => {
  const workspaceWith = (overrides: Record<string, unknown>) => ({
    version: 1,
    windows: [{ id: 'main', type: 'main', layout: { type: 'panel', panelId: 'default-panel' } }],
    panels: {},
    tabs: {},
    activePanelId: undefined,
    ...overrides
  });

  it('prefers the default panel when it exists', async () => {
    const model = modelOver({
      get: async () => workspaceWith({ panels: { 'default-panel': {}, other: {} } }) as never
    });

    expect(await model.getDefaultPanelId()).toBe('default-panel');
  });

  it('falls back to the single panel the layout names', async () => {
    const model = modelOver({
      get: async () =>
        workspaceWith({
          windows: [{ id: 'main', type: 'main', layout: { type: 'panel', panelId: 'only' } }],
          panels: { only: {} }
        }) as never
    });

    expect(await model.getDefaultPanelId()).toBe('only');
  });

  it('falls back to any panel when the layout is a split', async () => {
    const model = modelOver({
      get: async () =>
        workspaceWith({
          windows: [
            {
              id: 'main',
              type: 'main',
              layout: {
                type: 'split',
                direction: 'horizontal',
                children: [
                  { type: 'panel', panelId: 'left' },
                  { type: 'panel', panelId: 'right' }
                ],
                sizes: [50, 50]
              }
            }
          ],
          panels: { left: {}, right: {} }
        }) as never
    });

    expect(await model.getDefaultPanelId()).toBe('left');
  });

  /**
   * The last resort, reached only by a workspace whose panel table is empty. It creates the default
   * panel, writes a layout that names it, and makes it the active panel. A layout that did not
   * name the new panel would leave it where nobody could see it.
   */
  it('creates the default panel when the workspace has none, and names it in the layout', async () => {
    const created: unknown[] = [];
    const model = modelOver({
      get: async () =>
        workspaceWith({
          windows: [
            {
              id: 'main',
              type: 'main',
              layout: {
                type: 'split',
                direction: 'horizontal',
                children: [],
                sizes: []
              }
            }
          ]
        }) as never,
      createPanelInLayout: async (id: string, layout: unknown, options: unknown) => {
        created.push({ id, layout, options });
      }
    } as Partial<WorkspaceRepository>);

    expect(await model.getDefaultPanelId()).toBe('default-panel');
    expect(created).toEqual([
      {
        id: 'default-panel',
        layout: { type: 'panel', panelId: 'default-panel' },
        options: { activate: true }
      }
    ]);
  });

  it('does not answer a layout panel that has no row', async () => {
    const created: string[] = [];
    const model = modelOver({
      get: async () =>
        workspaceWith({
          windows: [{ id: 'main', type: 'main', layout: { type: 'panel', panelId: 'gone' } }]
        }) as never,
      createPanelInLayout: async (id: string) => {
        created.push(id);
      }
    } as Partial<WorkspaceRepository>);

    expect(await model.getDefaultPanelId()).toBe('default-panel');
    expect(created).toEqual(['default-panel']);
  });
});
