import {
  activateTabOptimistic,
  closeTabOptimistic,
  moveTabToPanelOptimistic,
  removePanelFromLayout,
  renameTabOptimistic,
  reorderTabsOptimistic,
  splitAndMoveTabOptimistic
} from '@renderer/data/writes/shellPatches';
import type { LayoutNode, Panel, TabMeta, WorkspaceShell } from '@shared/types';
import { describe, expect, it } from 'vitest';

// Shared test-fixture builders
//
// The optimistic helpers operate on `WorkspaceShell` now (panels +
// `tabMeta` identity map, no tab bodies). The source panel for a move/split is derived
// by scanning `panels` — there is no `tab.panelId` back-reference — so the old
// "updates the tab panelId" assertions are gone.

function makePanel(id: string, tabIds: string[], activeTabId?: string): Panel {
  return { id, tabIds, activeTabId: activeTabId ?? tabIds[0] };
}

function makeMeta(id: string): TabMeta {
  return { type: 'query', title: `Tab ${id}`, connectionId: 'conn1' };
}

function metaFor(ids: string[]): Record<string, TabMeta> {
  const out: Record<string, TabMeta> = {};
  for (const id of ids) out[id] = makeMeta(id);
  return out;
}

/** Single-panel shell — the simplest possible state. */
function singlePanelShell(): WorkspaceShell {
  return {
    version: 1,
    activePanelId: 'p1',
    panels: { p1: makePanel('p1', ['t1', 't2', 't3'], 't1') },
    tabMeta: metaFor(['t1', 't2', 't3']),
    windows: [
      {
        id: 'w1',
        type: 'main',
        layout: { type: 'panel', panelId: 'p1' }
      }
    ]
  };
}

/** Two-panel shell with a horizontal split layout. */
function twoPanelShell(): WorkspaceShell {
  const layout: LayoutNode = {
    type: 'split',
    direction: 'horizontal',
    children: [
      { type: 'panel', panelId: 'p1' },
      { type: 'panel', panelId: 'p2' }
    ],
    sizes: [50, 50]
  };
  return {
    version: 1,
    activePanelId: 'p1',
    panels: {
      p1: makePanel('p1', ['t1', 't2'], 't1'),
      p2: makePanel('p2', ['t3', 't4'], 't3')
    },
    tabMeta: metaFor(['t1', 't2', 't3', 't4']),
    windows: [{ id: 'w1', type: 'main', layout }]
  };
}

// removePanelFromLayout

describe('removePanelFromLayout', () => {
  it('returns a panel node unchanged when it is not a split', () => {
    const node: LayoutNode = { type: 'panel', panelId: 'p1' };
    expect(removePanelFromLayout(node, 'p1')).toEqual(node);
  });

  it('removes the target panel child and collapses the split to a single child', () => {
    const layout: LayoutNode = {
      type: 'split',
      direction: 'horizontal',
      children: [
        { type: 'panel', panelId: 'p1' },
        { type: 'panel', panelId: 'p2' }
      ],
      sizes: [60, 40]
    };
    const result = removePanelFromLayout(layout, 'p1');
    // With only one remaining child the split collapses
    expect(result).toEqual({ type: 'panel', panelId: 'p2' });
  });

  it('keeps remaining children and redistributes sizes proportionally', () => {
    const layout: LayoutNode = {
      type: 'split',
      direction: 'horizontal',
      children: [
        { type: 'panel', panelId: 'p1' },
        { type: 'panel', panelId: 'p2' },
        { type: 'panel', panelId: 'p3' }
      ],
      sizes: [20, 40, 40]
    };
    const result = removePanelFromLayout(layout, 'p1');
    // p1 (size 20) is removed; p2 and p3 had sizes 40 and 40 out of remaining 80
    // They should be scaled to sum to original total (100)
    expect(result.type).toBe('split');
    if (result.type === 'split') {
      expect(result.children).toHaveLength(2);
      const [s1, s2] = result.sizes;
      // Each remaining child was 40/80 = 50% of total 100
      expect(s1).toBeCloseTo(50);
      expect(s2).toBeCloseTo(50);
    }
  });

  it('recursively removes a panel nested inside a split', () => {
    const layout: LayoutNode = {
      type: 'split',
      direction: 'vertical',
      children: [
        { type: 'panel', panelId: 'p1' },
        {
          type: 'split',
          direction: 'horizontal',
          children: [
            { type: 'panel', panelId: 'p2' },
            { type: 'panel', panelId: 'p3' }
          ],
          sizes: [50, 50]
        }
      ],
      sizes: [50, 50]
    };
    // Removing p2 should collapse the inner split to just p3
    const result = removePanelFromLayout(layout, 'p2');
    expect(result.type).toBe('split');
    if (result.type === 'split') {
      expect(result.children[1]).toEqual({ type: 'panel', panelId: 'p3' });
    }
  });

  it('does nothing when the target panel is not present in the tree', () => {
    const layout: LayoutNode = {
      type: 'split',
      direction: 'horizontal',
      children: [
        { type: 'panel', panelId: 'p1' },
        { type: 'panel', panelId: 'p2' }
      ],
      sizes: [50, 50]
    };
    const result = removePanelFromLayout(layout, 'ghost');
    expect(result).toEqual(layout);
  });
});

// closeTabOptimistic

describe('closeTabOptimistic', () => {
  it('removes the closed tab from tabMeta', () => {
    const ws = singlePanelShell();
    const result = closeTabOptimistic(ws, 't2');
    expect(result.tabMeta['t2']).toBeUndefined();
  });

  it('removes the tab id from the panel tabIds', () => {
    const ws = singlePanelShell();
    const result = closeTabOptimistic(ws, 't2');
    expect(result.panels['p1']!.tabIds).not.toContain('t2');
  });

  it('keeps the active tab unchanged when closing a non-active tab', () => {
    const ws = singlePanelShell(); // activeTabId = 't1'
    const result = closeTabOptimistic(ws, 't2');
    expect(result.panels['p1']!.activeTabId).toBe('t1');
  });

  it('activates the next tab when closing the active tab', () => {
    const ws = singlePanelShell(); // active = 't1', tabs = ['t1','t2','t3']
    const result = closeTabOptimistic(ws, 't1');
    // idx 0 removed → new activeTabId should be the tab that was at idx 0 (now 't2')
    expect(result.panels['p1']!.activeTabId).toBe('t2');
  });

  it('activates the previous tab when closing the last tab', () => {
    const ws = {
      ...singlePanelShell(),
      panels: { p1: makePanel('p1', ['t1', 't2', 't3'], 't3') }
    };
    const result = closeTabOptimistic(ws, 't3');
    // 't3' was at idx 2; after removal there are 2 tabs so min(2, 1) = idx 1 → 't2'
    expect(result.panels['p1']!.activeTabId).toBe('t2');
  });

  it('does not remove an empty panel when it is the only panel', () => {
    // single-panel shell: even if we close all tabs, the panel must stay
    const ws: WorkspaceShell = {
      ...singlePanelShell(),
      panels: { p1: makePanel('p1', ['t1'], 't1') },
      tabMeta: metaFor(['t1'])
    };
    const result = closeTabOptimistic(ws, 't1');
    expect(result.panels['p1']).toBeDefined();
    expect(result.panels['p1']!.tabIds).toHaveLength(0);
  });

  it('removes an empty panel from a multi-panel shell and updates layout', () => {
    const ws = twoPanelShell();
    // Close both tabs from p1 so it becomes empty
    const after1 = closeTabOptimistic(ws, 't1');
    const after2 = closeTabOptimistic(after1, 't2');

    expect(after2.panels['p1']).toBeUndefined();
    // Layout should have collapsed — the root should now be a panel node for p2
    const layout = (after2.windows[0] as any).layout;
    expect(layout).toEqual({ type: 'panel', panelId: 'p2' });
  });

  it('updates activePanelId when the empty panel was active', () => {
    const ws: WorkspaceShell = {
      ...twoPanelShell(),
      activePanelId: 'p1'
    };
    // Close tab t1 from p1 (p1 still has t2 so won't become empty)
    // Then close t2 so p1 becomes empty
    const after1 = closeTabOptimistic(ws, 't1');
    const after2 = closeTabOptimistic(after1, 't2');

    // p1 is gone, activePanelId should shift to p2
    expect(after2.activePanelId).toBe('p2');
  });

  it('is a pure function — does not mutate the original shell', () => {
    const ws = singlePanelShell();
    const originalTabIds = [...ws.panels['p1']!.tabIds];
    closeTabOptimistic(ws, 't2');
    expect(ws.panels['p1']!.tabIds).toEqual(originalTabIds);
  });
});

// activateTabOptimistic

describe('activateTabOptimistic', () => {
  it('sets the tab as active within its panel', () => {
    const ws = singlePanelShell(); // active = 't1'
    const result = activateTabOptimistic(ws, 't3');
    expect(result.panels['p1']!.activeTabId).toBe('t3');
  });

  it('updates activePanelId to the panel that owns the tab', () => {
    const ws = { ...twoPanelShell(), activePanelId: 'p1' };
    const result = activateTabOptimistic(ws, 't3'); // t3 is in p2
    expect(result.activePanelId).toBe('p2');
  });

  it('returns the original shell when the tab id is not found', () => {
    const ws = singlePanelShell();
    const result = activateTabOptimistic(ws, 'nonexistent');
    expect(result).toBe(ws);
  });

  it('activating the already-active tab is a no-op for activeTabId', () => {
    const ws = singlePanelShell();
    const result = activateTabOptimistic(ws, 't1');
    expect(result.panels['p1']!.activeTabId).toBe('t1');
  });

  it('is a pure function — does not mutate the original shell', () => {
    const ws = twoPanelShell();
    const originalActive = ws.activePanelId;
    activateTabOptimistic(ws, 't3');
    expect(ws.activePanelId).toBe(originalActive);
  });
});

// reorderTabsOptimistic

describe('reorderTabsOptimistic', () => {
  it('updates tabIds for the specified panel', () => {
    const ws = singlePanelShell();
    const result = reorderTabsOptimistic(ws, 'p1', ['t3', 't1', 't2']);
    expect(result.panels['p1']!.tabIds).toEqual(['t3', 't1', 't2']);
  });

  it('returns the original shell when panelId does not exist', () => {
    const ws = singlePanelShell();
    const result = reorderTabsOptimistic(ws, 'ghost', ['t1', 't2']);
    expect(result).toBe(ws);
  });

  it('does not affect other panels', () => {
    const ws = twoPanelShell();
    const result = reorderTabsOptimistic(ws, 'p1', ['t2', 't1']);
    expect(result.panels['p2']!.tabIds).toEqual(['t3', 't4']);
  });

  it('is a pure function — does not mutate the original shell', () => {
    const ws = singlePanelShell();
    const original = [...ws.panels['p1']!.tabIds];
    reorderTabsOptimistic(ws, 'p1', ['t3', 't1', 't2']);
    expect(ws.panels['p1']!.tabIds).toEqual(original);
  });
});

// renameTabOptimistic (the strip title lives in tabMeta now)

describe('renameTabOptimistic', () => {
  it('updates the title of the specified tab in tabMeta', () => {
    const ws = singlePanelShell();
    const result = renameTabOptimistic(ws, 't1', 'My new title');
    expect(result.tabMeta['t1']!.title).toBe('My new title');
  });

  it('leaves other tab titles unchanged', () => {
    const ws = singlePanelShell();
    const result = renameTabOptimistic(ws, 't1', 'Changed');
    expect(result.tabMeta['t2']!.title).toBe('Tab t2');
  });

  it('returns the original shell when the tab id is not found', () => {
    const ws = singlePanelShell();
    const result = renameTabOptimistic(ws, 'ghost', 'title');
    expect(result).toBe(ws);
  });

  it('is a pure function — does not mutate the original shell', () => {
    const ws = singlePanelShell();
    const original = ws.tabMeta['t1']!.title;
    renameTabOptimistic(ws, 't1', 'changed');
    expect(ws.tabMeta['t1']!.title).toBe(original);
  });
});

// moveTabToPanelOptimistic (source panel derived by scanning panels)

describe('moveTabToPanelOptimistic', () => {
  it('moves the tab id from the source panel to the target panel', () => {
    const ws = twoPanelShell();
    const result = moveTabToPanelOptimistic(ws, 't1', 'p2');
    expect(result.panels['p1']!.tabIds).not.toContain('t1');
    expect(result.panels['p2']!.tabIds).toContain('t1');
  });

  it('sets the moved tab as active in the target panel', () => {
    const ws = twoPanelShell();
    const result = moveTabToPanelOptimistic(ws, 't1', 'p2');
    expect(result.panels['p2']!.activeTabId).toBe('t1');
  });

  it('updates activePanelId to the target panel', () => {
    const ws = { ...twoPanelShell(), activePanelId: 'p1' };
    const result = moveTabToPanelOptimistic(ws, 't1', 'p2');
    expect(result.activePanelId).toBe('p2');
  });

  it('updates source panel activeTabId when the active tab is moved', () => {
    const ws = twoPanelShell(); // p1 active = 't1', tabIds = ['t1','t2']
    const result = moveTabToPanelOptimistic(ws, 't1', 'p2');
    // active was t1 which moved away, so new active should be t2 (first remaining)
    expect(result.panels['p1']!.activeTabId).toBe('t2');
  });

  it('does not change source panel activeTabId when a non-active tab is moved', () => {
    const ws = twoPanelShell(); // p1 active = 't1'
    const result = moveTabToPanelOptimistic(ws, 't2', 'p2');
    expect(result.panels['p1']!.activeTabId).toBe('t1');
  });

  it('removes the source panel when it becomes empty after the move', () => {
    const ws: WorkspaceShell = {
      ...twoPanelShell(),
      panels: {
        p1: makePanel('p1', ['t1'], 't1'), // only one tab
        p2: makePanel('p2', ['t3', 't4'], 't3')
      },
      tabMeta: metaFor(['t1', 't3', 't4'])
    };
    const result = moveTabToPanelOptimistic(ws, 't1', 'p2');
    expect(result.panels['p1']).toBeUndefined();
  });

  it('returns the original shell when moving to the same panel', () => {
    const ws = twoPanelShell();
    const result = moveTabToPanelOptimistic(ws, 't1', 'p1');
    expect(result).toBe(ws);
  });

  it('returns the original shell when the tab does not exist in any panel', () => {
    const ws = twoPanelShell();
    const result = moveTabToPanelOptimistic(ws, 'ghost', 'p2');
    expect(result).toBe(ws);
  });

  it('returns the original shell when the target panel does not exist', () => {
    const ws = twoPanelShell();
    const result = moveTabToPanelOptimistic(ws, 't1', 'ghost');
    expect(result).toBe(ws);
  });

  it('is a pure function — does not mutate the original shell', () => {
    const ws = twoPanelShell();
    const original = [...ws.panels['p1']!.tabIds];
    moveTabToPanelOptimistic(ws, 't1', 'p2');
    expect(ws.panels['p1']!.tabIds).toEqual(original);
  });
});

// splitAndMoveTabOptimistic

describe('splitAndMoveTabOptimistic', () => {
  it('creates a new panel containing the moved tab', () => {
    const ws = singlePanelShell();
    const result = splitAndMoveTabOptimistic(ws, {
      srcPanelId: 'p1',
      tabId: 't1',
      direction: 'horizontal',
      newPanelId: 'pNew'
    });
    expect(result.panels['pNew']).toBeDefined();
    expect(result.panels['pNew']!.tabIds).toEqual(['t1']);
    expect(result.panels['pNew']!.activeTabId).toBe('t1');
  });

  it('removes the tab from the source panel tabIds', () => {
    const ws = singlePanelShell();
    const result = splitAndMoveTabOptimistic(ws, {
      srcPanelId: 'p1',
      tabId: 't1',
      direction: 'horizontal',
      newPanelId: 'pNew'
    });
    expect(result.panels['p1']!.tabIds).not.toContain('t1');
  });

  it('sets activePanelId to the new panel', () => {
    const ws = singlePanelShell();
    const result = splitAndMoveTabOptimistic(ws, {
      srcPanelId: 'p1',
      tabId: 't1',
      direction: 'horizontal',
      newPanelId: 'pNew'
    });
    expect(result.activePanelId).toBe('pNew');
  });

  /** The children of the split this patch inserted, in the order they will be rendered. */
  const splitChildIds = (result: WorkspaceShell): (string | null)[] => {
    const layout = (result.windows[0] as any).layout as LayoutNode;
    if (layout.type !== 'split') throw new Error(`expected a split node, got ${layout.type}`);
    return layout.children.map((c) => (c.type === 'panel' ? c.panelId : null));
  };

  it('inserts a split node in the layout replacing the source panel', () => {
    const ws = singlePanelShell();
    const result = splitAndMoveTabOptimistic(ws, {
      srcPanelId: 'p1',
      tabId: 't1',
      direction: 'horizontal',
      newPanelId: 'pNew'
    });
    const layout = (result.windows[0] as any).layout as LayoutNode;
    expect(layout.type).toBe('split');
    if (layout.type === 'split') {
      expect(layout.direction).toBe('horizontal');
      expect(layout.sizes).toEqual([50, 50]);
    }
    // ORDER, not membership. `toContain` on both ids passes for either arrangement, which is
    // exactly the assertion a placement bug walks through: the optimistic patch and the server
    // have to agree on which half the new panel takes, or the layout jumps sideways when the
    // real write lands.
    expect(splitChildIds(result)).toEqual(['p1', 'pNew']);
  });

  it('puts the new panel FIRST when the split is placed "before"', () => {
    // A tab dropped on a panel's left or top edge. The default stays `after`, so every existing
    // caller — the context menu's Split Right and Split Down — is unaffected.
    const ws = singlePanelShell();
    const result = splitAndMoveTabOptimistic(ws, {
      srcPanelId: 'p1',
      tabId: 't1',
      direction: 'horizontal',
      newPanelId: 'pNew',
      placement: 'before'
    });
    expect(splitChildIds(result)).toEqual(['pNew', 'p1']);
  });

  it('places a vertical split the same way', () => {
    const ws = singlePanelShell();
    const result = splitAndMoveTabOptimistic(ws, {
      srcPanelId: 'p1',
      tabId: 't1',
      direction: 'vertical',
      newPanelId: 'pNew',
      placement: 'before'
    });
    expect(splitChildIds(result)).toEqual(['pNew', 'p1']);
  });

  it('replaces the source panel node directly when it becomes empty (only tab moved)', () => {
    const ws: WorkspaceShell = {
      ...singlePanelShell(),
      panels: { p1: makePanel('p1', ['t1'], 't1') },
      tabMeta: metaFor(['t1'])
    };
    const result = splitAndMoveTabOptimistic(ws, {
      srcPanelId: 'p1',
      tabId: 't1',
      direction: 'horizontal',
      newPanelId: 'pNew'
    });
    // Source panel is gone — layout collapses to new panel node
    expect(result.panels['p1']).toBeUndefined();
    const layout = (result.windows[0] as any).layout as LayoutNode;
    expect(layout).toEqual({ type: 'panel', panelId: 'pNew' });
  });

  it('returns the original shell when the source panel does not exist', () => {
    const ws = singlePanelShell();
    const result = splitAndMoveTabOptimistic(ws, {
      srcPanelId: 'ghost',
      tabId: 't1',
      direction: 'horizontal',
      newPanelId: 'pNew'
    });
    expect(result).toBe(ws);
  });

  it('supports vertical split direction', () => {
    const ws = singlePanelShell();
    const result = splitAndMoveTabOptimistic(ws, {
      srcPanelId: 'p1',
      tabId: 't2',
      direction: 'vertical',
      newPanelId: 'pNew'
    });
    const layout = (result.windows[0] as any).layout as LayoutNode;
    if (layout.type === 'split') {
      expect(layout.direction).toBe('vertical');
    }
  });

  it('updates source panel activeTabId when the active tab is split-moved', () => {
    const ws = singlePanelShell(); // active = 't1'
    const result = splitAndMoveTabOptimistic(ws, {
      srcPanelId: 'p1',
      tabId: 't1',
      direction: 'horizontal',
      newPanelId: 'pNew'
    });
    // t1 moved away; remaining tabIds for p1 are ['t2','t3'], first = 't2'
    expect(result.panels['p1']!.activeTabId).toBe('t2');
  });

  it('is a pure function — does not mutate the original shell', () => {
    const ws = singlePanelShell();
    const origTabIds = [...ws.panels['p1']!.tabIds];
    splitAndMoveTabOptimistic(ws, {
      srcPanelId: 'p1',
      tabId: 't1',
      direction: 'horizontal',
      newPanelId: 'pNew'
    });
    expect(ws.panels['p1']!.tabIds).toEqual(origTabIds);
  });
});
