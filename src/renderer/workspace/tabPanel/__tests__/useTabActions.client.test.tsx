import { createRedisConsoleLane } from '@renderer/workspace/providers/redis/redisConsoleLane';
import {
  createRunSubmissions,
  type RunSubmissions
} from '@renderer/workspace/providers/runSubmissions';
import { createSaveLanes } from '@renderer/workspace/providers/saveLanes';
import { useTabActions } from '@renderer/workspace/tabPanel/useTabActions';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  client: { tag: 'vanilla-trpc' },
  openModal: vi.fn(),
  writes: {
    activateTabOptimistically: vi.fn(async () => {}),
    removeTabOptimistically: vi.fn(async () => {}),
    removeTabsOptimistically: vi.fn(async () => {}),
    addMarkdownTab: vi.fn(async () => {}),
    reorderTabs: vi.fn(async () => {}),
    updateTabTitle: vi.fn(async () => {}),
    moveTabToPanel: vi.fn(async () => {}),
    splitAndMoveTab: vi.fn(async () => {}),
    detachTab: vi.fn(async () => {})
  },
  /** The sidecar's `tab.execute` and `tab.stopOperation`, under the window's real Run action. */
  execute: vi.fn(async (_vars: unknown): Promise<unknown> => ({ success: true })),
  stop: vi.fn(async (_vars: unknown): Promise<unknown> => ({ stopped: true })),
  toastError: vi.fn(),
  /** The root's API as the hook reads it. */
  app: {
    runs: (): RunSubmissions => {
      throw new Error('set in beforeEach');
    },
    cloneTab: vi.fn(async (_tabId: string) => {}),
    closeTab: vi.fn(async (_tabId: string) => {}),
    closeTabs: vi.fn(async (_tabIds: readonly string[]) => {}),
    detachTab: vi.fn(async (_tabId: string) => {})
  }
}));

vi.mock('@kontsedal/olas-react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontsedal/olas-react')>()),
  useRoot: () => mocks.app
}));

vi.mock('@renderer/platform/client', () => ({ trpcClient: mocks.client }));

vi.mock('@renderer/workspace/modals/modalSystem', () => ({
  useModals: () => ({ openModal: mocks.openModal })
}));

vi.mock('@renderer/data/writes/tabs', () => ({
  activateTabOptimistically: mocks.writes.activateTabOptimistically,
  removeTabOptimistically: mocks.writes.removeTabOptimistically,
  removeTabsOptimistically: mocks.writes.removeTabsOptimistically,
  addMarkdownTab: mocks.writes.addMarkdownTab,
  reorderTabs: mocks.writes.reorderTabs,
  updateTabTitle: mocks.writes.updateTabTitle,
  moveTabToPanel: mocks.writes.moveTabToPanel,
  splitAndMoveTab: mocks.writes.splitAndMoveTab,
  detachTab: mocks.writes.detachTab
}));

const setup = (panelId = 'panel-1') => renderHook(() => useTabActions(panelId));

describe('useTabActions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const fn of Object.values(mocks.writes)) fn.mockResolvedValue(undefined);
    mocks.execute.mockResolvedValue({ success: true });
    let n = 0;
    vi.stubGlobal('crypto', { randomUUID: () => `uuid-${++n}` });
    // One window's real Run action over fakes: every tab is a query tab with a target, nothing
    // is protected and no code waits to save.
    const runs = createRunSubmissions({
      prepareRedisReview: () => Promise.reject(new Error('no Redis review in this test')),
      lanes: createSaveLanes({
        setCode: async () => ({ status: 'missing' }),
        setContent: async () => undefined,
        setRequest: async () => ({ status: 'saved' as const, requestRevision: 1 }),
        setBuilderState: async () => undefined
      }),
      consoleLane: createRedisConsoleLane({
        saveConsole: async () => ({ status: 'saved', requestRevision: 1 })
      }),
      executeRedis: async () => ({}) as never,
      record: async (id) =>
        ({ id, type: 'query', connectionId: 'c1', dbName: 'db', code: 'db.a.find()' }) as never,
      connection: async () => ({ id: 'c1', name: 'c1', writeProtection: undefined }) as never,
      code: () => undefined,
      confirm: async () => true,
      toastError: mocks.toastError,
      execute: mocks.execute,
      stop: mocks.stop,
      runningOperations: async () => new Set(),
      providerProfile: async () => undefined,
      askPassword: async () => false,
      sqlOffsets: () => undefined,
      prepareWriteReview: async () => {
        throw new Error('no review in this case');
      },
      prepareScriptReview: async () => {
        throw new Error('no review in this case');
      },
      executeScript: async () => {
        throw new Error('no PostgreSQL draft here');
      },
      executeProvider: async () => {
        throw new Error('no PostgreSQL draft here');
      },
      markedRun: () => undefined
    });
    mocks.app.runs = () => runs;
  });

  it('activates a tab through the optimistic write', () => {
    const { result } = setup();

    act(() => result.current.handleChange({} as React.SyntheticEvent, 'tab-9'));
    expect(mocks.writes.activateTabOptimistically).toHaveBeenCalledWith(mocks.client, {
      id: 'tab-9'
    });
  });

  it('closes from the ✕ optimistically, without letting the click select the tab', () => {
    const { result } = setup();
    const stopPropagation = vi.fn();

    act(() =>
      result.current.handleCloseTab({ stopPropagation } as unknown as React.MouseEvent, 'tab-3')
    );

    expect(stopPropagation).toHaveBeenCalled();
    // The root closes it after the tab's text is saved; its own cases
    // hold the optimistic write.
    expect(mocks.app.closeTab).toHaveBeenCalledWith('tab-3');
  });

  /**
   * Middle-click and the context menu's "Close Tab" paint the same way the ✕ does:
   * the tab closes optimistically, so on a slow connection it does not wait for the round trip.
   */
  it('closes a single tab optimistically, like the ✕', () => {
    const { result } = setup();

    act(() => result.current.closeTab('tab-3'));
    expect(mocks.app.closeTab).toHaveBeenCalledWith('tab-3');
    expect(mocks.app.closeTabs).not.toHaveBeenCalled();
  });

  /**
   * "Close Other Tabs" is optimistic too, through one batch write. N separate optimistic closes
   * would mean N shell snapshots in flight, where a late rollback restores a shell from before its
   * siblings' successful closes. The batch write takes one snapshot for all N, which is why the
   * assertion is a single call with every id rather than a call per id, and why calling
   * `removeTabOptimistically` in a loop would be the wrong fix.
   */
  it('closes a batch through one optimistic write, not one call per tab', () => {
    const { result } = setup();

    act(() => result.current.closeManyTabs(['tab-1', 'tab-2']));
    expect(mocks.app.closeTabs).toHaveBeenCalledTimes(1);
    expect(mocks.app.closeTabs).toHaveBeenCalledWith(['tab-1', 'tab-2']);
    expect(mocks.app.closeTab).not.toHaveBeenCalled();
  });

  it('adds a markdown tab to whichever panel asked for it', () => {
    const { result } = setup();

    act(() => result.current.addMarkdownTab('panel-2'));
    expect(mocks.writes.addMarkdownTab).toHaveBeenCalledWith(
      mocks.client,
      { content: '', title: 'Untitled', panelId: 'panel-2' },
      { errorPrefix: 'Failed to create tab' }
    );
  });

  it('swallows a failed markdown create rather than surfacing an unhandled rejection', async () => {
    mocks.writes.addMarkdownTab.mockRejectedValue(new Error('nope'));
    const { result } = setup();

    await act(async () => {
      result.current.addMarkdownTab('panel-2');
    });
    // Reaching here without an unhandled rejection is the assertion.
    expect(mocks.writes.addMarkdownTab).toHaveBeenCalled();
  });

  it('reorders within its own panel', () => {
    const { result } = setup('panel-7');

    act(() => result.current.handleReorder(['a', 'b']));
    expect(mocks.writes.reorderTabs).toHaveBeenCalledWith(mocks.client, {
      panelId: 'panel-7',
      tabIds: ['a', 'b']
    });
  });

  it("marks a tab as executing until the run answers (the window's Run action)", async () => {
    let settle!: () => void;
    mocks.execute.mockReturnValue(
      new Promise((resolve) => {
        settle = () => resolve({ success: true });
      })
    );
    const { result } = setup();

    act(() => result.current.handleExecuteQuery('tab-1'));
    await waitFor(() => expect(result.current.isTabExecuting('tab-1')).toBe(true));
    expect(mocks.execute).toHaveBeenCalledWith({ id: 'tab-1', operationId: 'uuid-1' });

    await act(async () => settle());
    await waitFor(() => expect(result.current.isTabExecuting('tab-1')).toBe(false));
  });

  it('clears the spinner on a refused run, and the Run action toasts it', async () => {
    mocks.execute.mockRejectedValue(new Error('boom'));
    const { result } = setup();

    await act(async () => {
      result.current.handleExecuteQuery('tab-1');
    });
    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith('Failed to execute query', 'boom')
    );
    expect(result.current.isTabExecuting('tab-1')).toBe(false);
  });

  it('stops a running query with the id it was started under', async () => {
    mocks.execute.mockReturnValue(new Promise(() => {}));
    const { result } = setup();

    act(() => result.current.handleExecuteQuery('tab-1'));
    await waitFor(() => expect(result.current.isTabExecuting('tab-1')).toBe(true));
    act(() => result.current.handleStopQuery('tab-1'));

    expect(mocks.stop).toHaveBeenCalledWith({ operationId: 'uuid-1' });
    expect(result.current.isTabExecuting('tab-1')).toBe(false);
  });

  it('does nothing when asked to stop a tab that is not running', () => {
    const { result } = setup();

    act(() => result.current.handleStopQuery('tab-1'));
    expect(mocks.stop).not.toHaveBeenCalled();
  });

  it('tracks each tab’s run independently', async () => {
    mocks.execute.mockReturnValue(new Promise(() => {}));
    const { result } = setup();

    act(() => result.current.handleExecuteQuery('tab-1'));
    act(() => result.current.handleExecuteQuery('tab-2'));
    await waitFor(() => expect(result.current.isTabExecuting('tab-2')).toBe(true));
    expect(result.current.isTabExecuting('tab-1')).toBe(true);

    act(() => result.current.handleStopQuery('tab-1'));
    expect(result.current.isTabExecuting('tab-1')).toBe(false);
    expect(result.current.isTabExecuting('tab-2')).toBe(true);
  });

  describe('renaming', () => {
    it('opens the editor seeded with the current title', () => {
      const { result } = setup();

      act(() => result.current.handleStartRename('tab-1', 'Orders'));
      expect(result.current.renamingTabId).toBe('tab-1');
      expect(result.current.renamingValue).toBe('Orders');
    });

    it('commits a trimmed title and closes the editor', () => {
      const { result } = setup();

      act(() => result.current.handleStartRename('tab-1', 'Orders'));
      act(() => result.current.setRenamingValue('  Recent orders  '));
      act(() => result.current.handleCommitRename());

      expect(mocks.writes.updateTabTitle).toHaveBeenCalledWith(mocks.client, {
        id: 'tab-1',
        title: 'Recent orders'
      });
      expect(result.current.renamingTabId).toBeNull();
      expect(result.current.renamingValue).toBe('');
    });

    it('abandons a rename left blank rather than clearing the title', () => {
      const { result } = setup();

      act(() => result.current.handleStartRename('tab-1', 'Orders'));
      act(() => result.current.setRenamingValue('   '));
      act(() => result.current.handleCommitRename());

      expect(mocks.writes.updateTabTitle).not.toHaveBeenCalled();
      expect(result.current.renamingTabId).toBeNull();
    });

    it('writes nothing when committing with no tab under edit', () => {
      const { result } = setup();

      act(() => result.current.handleCommitRename());
      expect(mocks.writes.updateTabTitle).not.toHaveBeenCalled();
    });

    it('cancels without writing', () => {
      const { result } = setup();

      act(() => result.current.handleStartRename('tab-1', 'Orders'));
      act(() => result.current.setRenamingValue('Something else'));
      act(() => result.current.handleCancelRename());

      expect(mocks.writes.updateTabTitle).not.toHaveBeenCalled();
      expect(result.current.renamingTabId).toBeNull();
      expect(result.current.renamingValue).toBe('');
    });
  });

  describe('placement', () => {
    it('moves a tab to another panel', () => {
      const { result } = setup();

      act(() => result.current.handleMoveToPanel('tab-1', 'panel-2'));
      expect(mocks.writes.moveTabToPanel).toHaveBeenCalledWith(mocks.client, {
        tabId: 'tab-1',
        targetPanelId: 'panel-2'
      });
    });

    it('splits its own panel and names the new one', () => {
      const { result } = setup('panel-7');

      act(() => result.current.splitAndMoveTab('tab-1', 'vertical'));
      expect(mocks.writes.splitAndMoveTab).toHaveBeenCalledWith(mocks.client, {
        panelId: 'panel-7',
        tabId: 'tab-1',
        direction: 'vertical',
        newPanelId: 'uuid-1'
      });
    });

    it('detaches a tab into its own window', () => {
      const { result } = setup();

      act(() => result.current.detachTab('tab-1'));
      // The root moves it after the tab's text is saved.
      expect(mocks.app.detachTab).toHaveBeenCalledWith('tab-1');
    });
  });

  describe('cloning', () => {
    it('clones through the server so the copy lands beside its source', () => {
      const onClose = vi.fn();
      const { result } = setup();

      act(() => result.current.handleCloneTab('tab-1', onClose));
      // The root's clone waits for the tab's code to save first.
      expect(mocks.app.cloneTab).toHaveBeenCalledWith('tab-1');
      expect(onClose).toHaveBeenCalled();
    });

    it('works without a menu to dismiss', () => {
      const { result } = setup();

      expect(() => act(() => result.current.handleCloneTab('tab-1'))).not.toThrow();
      expect(mocks.app.cloneTab).toHaveBeenCalled();
    });
  });

  it('keeps a stable action object while nothing has changed', () => {
    const { result, rerender } = setup();
    const first = result.current;

    rerender();
    expect(result.current).toBe(first);
  });

  it('hands out a new action object once something it depends on moves', async () => {
    mocks.execute.mockReturnValue(new Promise(() => {}));
    const { result } = setup();
    const first = result.current;

    act(() => result.current.handleExecuteQuery('tab-1'));
    await waitFor(() => expect(result.current).not.toBe(first));
  });
});
