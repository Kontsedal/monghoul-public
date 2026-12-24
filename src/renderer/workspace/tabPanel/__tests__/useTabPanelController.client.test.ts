import { act, renderHook } from '@testing-library/react';
import { testHarness } from '@tests/helpers/client/testing';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockOpenModal,
  mockMutate,
  mockHandleChange,
  mockHandleReorder,
  mockRenamingTabId,
  mockContextMenuAnchor,
  mockContextMenuSections,
  mockHandleContextMenu,
  mockHandleContextMenuClose,
  mockGetConnection,
  mockDraggedTab,
  mockOverPanelId,
  mockExecuteCommand
} = vi.hoisted(() => ({
  mockOpenModal: vi.fn(),
  mockMutate: vi.fn(),
  mockHandleChange: vi.fn(),
  mockHandleReorder: vi.fn(),
  mockRenamingTabId: { value: null as string | null },
  mockContextMenuAnchor: { value: null as HTMLElement | null },
  mockContextMenuSections: [] as any[],
  mockHandleContextMenu: vi.fn(),
  mockHandleContextMenuClose: vi.fn(),
  mockGetConnection: vi.fn().mockReturnValue(null),
  mockDraggedTab: { value: null as any },
  mockOverPanelId: { value: null as string | null },
  mockExecuteCommand: vi.fn()
}));

vi.mock('@renderer/components/menu/utils', () => ({
  buildMenuSections: (sections: any) => sections,
  createMenuItem: (id: string, label: string, opts: any) => ({ id, label, ...opts }),
  createMenuSection: (id: string, items: any[]) => ({ id, items })
}));

vi.mock('@renderer/workspace/modals/modalSystem', () => ({
  useModals: () => ({ openModal: mockOpenModal })
}));

vi.mock('@renderer/contexts/tabDragContext', () => ({
  useTabDrag: () => ({
    draggedTab: mockDraggedTab.value,
    overPanelId: mockOverPanelId.value
  })
}));

vi.mock('@renderer/features/modals/system/renamePanelModal', () => ({
  RenamePanelModal: (props: any) => React.createElement('div', props)
}));

vi.mock('@renderer/keybindings/useKeybindings', () => ({
  useKeybindings: () => ({ executeCommand: mockExecuteCommand })
}));

// The controller reads the structure (`multiPanel`, rename-panel name) from the
// owned `getShellQuery` signal off the root. The harness root fetches the shell through the
// vanilla client.
const mockShell = {
  version: 1,
  activePanelId: 'panel-1',
  windows: [{ id: 'main', type: 'main', layout: { type: 'panel', panelId: 'panel-1' } }],
  panels: {
    'panel-1': { id: 'panel-1', name: 'Main', tabIds: ['tab-1', 'tab-2'] },
    'panel-2': { id: 'panel-2', name: 'Side', tabIds: ['tab-3'] }
  },
  tabMeta: {
    'tab-1': { type: 'query', title: 'Tab 1', connectionId: 'conn-1' },
    'tab-2': { type: 'query', title: 'Tab 2', connectionId: 'conn-1' },
    'tab-3': { type: 'query', title: 'Tab 3', connectionId: 'conn-1' }
  }
};

/**
 * The vanilla client `createAppRoot` injects as `deps.trpc`.
 *
 * `workspace.getShell` alone is not enough, even though this file tests panel behaviour. The shell
 * above lists three tabs, so as soon as it lands the root's `tabCollection` builds a
 * `queryTabController` member for each (`tabMemberFactory.ts`), and that controller wires its
 * mutations at construction: `trpcMutation(ctx, ctx.deps.trpc.tab.setCode, …)` and four siblings
 * (`queryTab.controller.ts`). With those absent, construction throws `Cannot read properties of
 * undefined (reading 'setCode')` into olas's root error sink on every case, which is noise on a
 * green run and leaves a half-built tab member under the panel. None of these are called here;
 * the members exist, and that is the point.
 */
vi.mock('@renderer/platform/client', () => ({
  trpcClient: {
    workspace: { getShell: { query: async () => mockShell } },
    tab: {
      setCode: { mutate: vi.fn(async () => ({})) },
      execute: { mutate: vi.fn(async () => ({})) },
      setEditorMode: { mutate: vi.fn(async () => ({})) },
      setResultFullscreen: { mutate: vi.fn(async () => ({})) },
      setEditorSplitSize: { mutate: vi.fn(async () => ({})) }
    },
    connectionTree: { analyzeSchema: { mutate: vi.fn(async () => ({})) } }
  }
}));

const makeMutationMock = () => ({
  mutate: mockMutate,
  mutateAsync: vi.fn().mockResolvedValue({}),
  isPending: false
});

vi.mock('@renderer/workspace/tabPanel/useTabActions', () => ({
  useTabActions: () => ({
    renamingTabId: mockRenamingTabId.value,
    renamingValue: '',
    setRenamingTabId: vi.fn(),
    setRenamingValue: vi.fn(),
    handleChange: mockHandleChange,
    handleReorder: mockHandleReorder,
    handleClose: vi.fn(),
    handleRename: vi.fn(),
    handleStartRename: vi.fn(),
    handleCommitRename: vi.fn(),
    handleCancelRename: vi.fn(),
    closeTab: vi.fn(),
    addMarkdownTabMutation: makeMutationMock(),
    reorderTabsMutation: makeMutationMock(),
    splitAndMoveTab: vi.fn(),
    detachTab: vi.fn(),
    moveToPanelMutation: makeMutationMock(),
    executeCodeMutation: makeMutationMock(),
    stopOperationMutation: makeMutationMock()
  })
}));

vi.mock('@renderer/workspace/tabPanel/useTabContextMenu', () => ({
  useTabContextMenu: () => ({
    contextMenuAnchor: mockContextMenuAnchor.value,
    handleContextMenu: mockHandleContextMenu,
    handleContextMenuClose: mockHandleContextMenuClose,
    contextMenuSections: mockContextMenuSections,
    getConnection: mockGetConnection
  })
}));

/**
 * Spread the real module rather than replacing it. The two stubs are what this file asserts on,
 * but the import graph reaches further: pulling in the tab-member factory pulls in modules that
 * draw icons at module scope (the menu converters). A replace-everything mock turns that into an
 * import-time crash in a file that has nothing to do with icons.
 */
vi.mock('react-icons/md', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  MdCode: () => React.createElement('span', null, 'QueryIcon'),
  MdDescription: () => React.createElement('span', null, 'MarkdownIcon')
}));

import { applyOperationEvent, resetOperationsFeed } from '@renderer/data/operationsFeed';
import {
  type TabPanelProps,
  useTabPanelController
} from '@renderer/workspace/tabPanel/useTabPanelController';
import type { Tab } from '@shared/types';

const defaultTabs: Tab[] = [
  {
    id: 'tab-1',
    type: 'query',
    code: 'db.test.find()',
    connectionId: 'conn-1',
    dbName: 'mydb',
    title: 'Tab 1',
    order: 0,
    active: true
  } as Tab,
  {
    id: 'tab-2',
    type: 'query',
    code: 'db.test.find()',
    connectionId: 'conn-1',
    dbName: 'mydb',
    title: 'Tab 2',
    order: 1,
    active: false
  } as Tab
];

const defaultProps: TabPanelProps = {
  panelId: 'panel-1',
  tabs: defaultTabs,
  activeTabId: 'tab-1'
};

/**
 * Mounts the controller and drains the root's in-flight queries inside `act`.
 *
 * `renderHook` returns as soon as React commits, but the root has queries in flight from
 * construction, and their mocked promises resolve on the microtask queue after the test body has
 * returned: one un-`act`ed re-render per case. `waitForIdle()` loops until nothing is fetching and
 * costs nothing on an already-idle tree.
 */
async function renderController(props: Partial<TabPanelProps> = {}) {
  const harness = testHarness();
  const rendered = renderHook(() => useTabPanelController({ ...defaultProps, ...props }), {
    wrapper: harness.wrapper
  });
  await act(async () => {
    await harness.root.waitForIdle();
  });
  return { ...rendered, events: harness.events };
}

describe('TabPanel.controller', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRenamingTabId.value = null;
    mockDraggedTab.value = null;
    mockOverPanelId.value = null;
    mockContextMenuAnchor.value = null;
  });

  describe('initial state', () => {
    it('exposes panelId from props', async () => {
      const { result } = await renderController();
      expect(result.current.panelId).toBe('panel-1');
    });

    it('exposes tabs from props', async () => {
      const { result } = await renderController();
      expect(result.current.tabs).toHaveLength(2);
    });

    it('sets activeTab from activeTabId', async () => {
      const { result } = await renderController();
      expect(result.current.activeTab?.id).toBe('tab-1');
    });

    it('falls back to first tab when activeTabId is undefined', async () => {
      const { result } = await renderController({ activeTabId: undefined });
      expect(result.current.activeTab?.id).toBe('tab-1');
    });

    it('defaults useExternalDnd to false', async () => {
      const { result } = await renderController();
      expect(result.current.useExternalDnd).toBe(false);
    });

    it('defaults isActivePanel to false', async () => {
      const { result } = await renderController();
      expect(result.current.isActivePanel).toBe(false);
    });

    it('defaults showTrafficLightInset to false', async () => {
      const { result } = await renderController();
      expect(result.current.showTrafficLightInset).toBe(false);
    });

    it('detects multiPanel when the structure has more than one panel', async () => {
      // `multiPanel` reads the owned shell, which resolves asynchronously
      // (the getShell fetch through the vanilla client) — flush it before asserting.
      const { result } = await renderController();
      await act(async () => {});
      expect(result.current.multiPanel).toBe(true);
    });

    it('starts with empty executingTabIds', async () => {
      const { result } = await renderController();
      expect(result.current.executingTabIds.size).toBe(0);
    });

    it('provides stableContentTabs sorted by id', async () => {
      const { result } = await renderController();
      const ids = result.current.stableContentTabs.map((t) => t.id);
      expect(ids).toEqual([...ids].sort());
    });
  });

  describe('drag and drop', () => {
    it('isDraggedOver is false when nothing is dragged', async () => {
      const { result } = await renderController();
      expect(result.current.isDraggedOver).toBe(false);
    });

    it('isDraggedOver is true when dragged over from another panel', async () => {
      mockDraggedTab.value = { tabId: 'tab-3', sourcePanelId: 'panel-2' };
      mockOverPanelId.value = 'panel-1';
      const { result } = await renderController();
      expect(result.current.isDraggedOver).toBe(true);
    });

    it('isDraggedOver is false when dragging within the same panel', async () => {
      mockDraggedTab.value = { tabId: 'tab-1', sourcePanelId: 'panel-1' };
      mockOverPanelId.value = 'panel-1';
      const { result } = await renderController();
      expect(result.current.isDraggedOver).toBe(false);
    });
  });

  describe('execution tracking', () => {
    it('adds tab to executingTabIds on query-execute-start', async () => {
      const { result, events } = await renderController();

      act(() => {
        events.queryExecuteStart.emit({ tabId: 'tab-1' });
      });

      expect(result.current.executingTabIds.has('tab-1')).toBe(true);
    });

    it('removes tab from executingTabIds on query-execute-complete', async () => {
      const { result, events } = await renderController();

      act(() => {
        events.queryExecuteStart.emit({ tabId: 'tab-1' });
      });
      expect(result.current.executingTabIds.has('tab-1')).toBe(true);

      act(() => {
        events.queryExecuteComplete.emit({ tabId: 'tab-1' });
      });

      expect(result.current.executingTabIds.has('tab-1')).toBe(false);
    });

    /** A lifecycle event for the feed, as the sidecar would push it. */
    const scanEvent = (
      type: 'operation:started' | 'operation:settled',
      kind: 'databaseMap' | 'schemaAnalysis',
      status: 'running' | 'completed'
    ) => ({
      type,
      payload: {
        operation: {
          id: `op-${kind}`,
          kind,
          status,
          progress: 0,
          title: 'Database Map: shop',
          progressDescription: '',
          createdAt: new Date(Date.now() - 10_000).toISOString(),
          tabId: 'tab-2',
          cancellable: true
        }
      }
    });

    it("shows a Database Map tab as busy for as long as its scan's operation runs", async () => {
      const { result } = await renderController();
      try {
        act(() => {
          applyOperationEvent(scanEvent('operation:started', 'databaseMap', 'running'), Date.now());
        });
        expect(result.current.executingTabIds.has('tab-2')).toBe(true);

        act(() => {
          applyOperationEvent(
            scanEvent('operation:settled', 'databaseMap', 'completed'),
            Date.now()
          );
        });
        expect(result.current.executingTabIds.has('tab-2')).toBe(false);
      } finally {
        resetOperationsFeed();
      }
    });

    it('does not show a query tab as busy for a schema analysis that names it', async () => {
      const { result } = await renderController();
      try {
        act(() => {
          applyOperationEvent(
            scanEvent('operation:started', 'schemaAnalysis', 'running'),
            Date.now()
          );
        });
        expect(result.current.executingTabIds.has('tab-2')).toBe(false);
      } finally {
        resetOperationsFeed();
      }
    });
  });

  describe('handleTabChange', () => {
    it('updates local active tab and calls actions.handleChange', async () => {
      const { result } = await renderController();
      const syntheticEvent = {} as React.SyntheticEvent;

      act(() => {
        result.current.handleTabChange(syntheticEvent, 'tab-2');
      });

      expect(result.current.localActiveTabId).toBe('tab-2');
      expect(mockHandleChange).toHaveBeenCalledWith(syntheticEvent, 'tab-2');
    });

    it('does nothing when a tab is being renamed', async () => {
      mockRenamingTabId.value = 'tab-1';
      const { result } = await renderController();
      const syntheticEvent = {} as React.SyntheticEvent;

      act(() => {
        result.current.handleTabChange(syntheticEvent, 'tab-2');
      });

      expect(mockHandleChange).not.toHaveBeenCalled();
    });
  });

  describe('context menu', () => {
    it('exposes context menu handlers', async () => {
      const { result } = await renderController();
      expect(typeof result.current.handleContextMenu).toBe('function');
      expect(typeof result.current.handleContextMenuClose).toBe('function');
      expect(result.current.contextMenuAnchor).toBeNull();
    });
  });

  describe('add menu', () => {
    it('starts with add menu closed', async () => {
      const { result } = await renderController();
      expect(result.current.addMenuAnchor).toBeNull();
    });

    it('toggles add menu on click', async () => {
      const { result } = await renderController();
      const element = document.createElement('button');
      const event = { currentTarget: element } as unknown as React.MouseEvent<HTMLElement>;

      act(() => {
        result.current.handleAddMenuClick(event);
      });

      expect(result.current.addMenuAnchor).toBe(element);

      // Toggle off
      act(() => {
        result.current.handleAddMenuClick(event);
      });

      expect(result.current.addMenuAnchor).toBeNull();
    });

    it('closes add menu via handleAddMenuClose', async () => {
      const { result } = await renderController();
      const element = document.createElement('button');
      const event = { currentTarget: element } as unknown as React.MouseEvent<HTMLElement>;

      act(() => {
        result.current.handleAddMenuClick(event);
      });

      act(() => {
        result.current.handleAddMenuClose();
      });

      expect(result.current.addMenuAnchor).toBeNull();
    });

    it('provides add menu sections with query and markdown items', async () => {
      const { result } = await renderController();
      const sections = result.current.addMenuSections;
      expect(sections).toBeDefined();
      expect(Array.isArray(sections)).toBe(true);
    });

    it('opens the command palette when the query item is clicked', async () => {
      const { result } = await renderController();
      const queryItem = result.current.addMenuSections
        .flatMap((section: any) => section.items)
        .find((item: any) => item.id === 'tab-add-query');

      expect(queryItem).toBeDefined();

      act(() => {
        queryItem.onClick();
      });

      expect(mockExecuteCommand).toHaveBeenCalledWith('app.toggleCommandPalette');
      expect(result.current.addMenuAnchor).toBeNull();
    });
  });

  describe('misc', () => {
    it('exposes renameInputRef and renameCancelledRef', async () => {
      const { result } = await renderController();
      expect(result.current.renameInputRef).toBeDefined();
      expect(result.current.renameCancelledRef).toBeDefined();
    });

    it('exposes handleReorder from actions', async () => {
      const { result } = await renderController();
      expect(result.current.handleReorder).toBe(mockHandleReorder);
    });
  });
});
