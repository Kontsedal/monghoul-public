/**
 * A bridge test for `logsModal`, by far the largest of them and the one whose bridge owns real
 * behaviour rather than a plain unwrap. Its docblock names three things as genuinely React's, and
 * those are what this file targets:
 *
 * 1. **The splitter percentage and the two DOM refs.** A drag percentage and a ref cannot live in
 *    a controller, so they are `useState` / `useRef` here.
 * 2. **The global keydown listener.** The DOM guards are the bridge's; the selection arithmetic
 *    is the controller's. Each controller method reports whether it consumed the key, and that
 *    return value decides `preventDefault` / `stopPropagation`, so a bridge that ignored it would
 *    swallow keys the modal never handled. The cases pin the observable half of that: an
 *    unhandled key is not prevented, and an Escape claim with nothing selected declines.
 * 3. **The void-wrapping**, which also keeps the React event out of `handleDeleteLog`.
 */
import { createEmitter, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { profilesQuery } from '@renderer/data/queries/connections/providerProfiles';
import { useLogsModalBridge } from '@renderer/features/modals/system/logsModal/logsModal.bridge';
import { logsModalController } from '@renderer/features/modals/system/logsModal/logsModal.controller';
import type { ActivityRow } from '@renderer/features/modals/system/logsModal/logsModal.types';
import {
  __resetEscapeClaimsForTest,
  type EscapeClaimAnswer,
  runEscapeClaims
} from '@renderer/keybindings/escapeClaims';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const NOW = 1_700_000_000_000;

/** A list row with what the bridge reads: its ID, target and state. */
const logRow = (over: { id: string; collectionName?: string; state?: ActivityRow['state'] }) =>
  ({
    version: 1,
    logId: over.id,
    operationId: over.id,
    parentOperationId: null,
    providerId: 'mongodb',
    category: 'query',
    action: 'execute',
    origin: 'user',
    source: 'editor',
    connectionId: 'conn-1',
    targetSnapshot: {
      kind: 'saved',
      version: 1,
      profileId: 'conn-1',
      label: 'Local',
      native: { providerId: 'mongodb', database: 'testdb', collection: over.collectionName }
    },
    state: over.state ?? 'success',
    startedAt: new Date(NOW - 60_000).toISOString(),
    finishedAt: new Date(NOW - 60_000).toISOString(),
    durationMs: 10,
    summary: 'query.execute',
    capture: { request: 'unavailable', response: 'stored' }
  }) as ActivityRow;

const LOGS: ActivityRow[] = [
  logRow({ id: 'log-1', collectionName: 'users' }),
  logRow({ id: 'log-2', collectionName: 'orders', state: 'error' }),
  logRow({ id: 'log-3', collectionName: 'products' })
];

function makeDeps() {
  const logs = signal<ActivityRow[]>(LOGS);
  const count = signal(3);
  const calls: string[] = [];
  const record = (name: string) => ({
    mutate: vi.fn(async () => {
      calls.push(name);
      return { success: true };
    })
  });

  const trpc = {
    operationLogs: {
      listActivities: {
        query: vi.fn(async () => ({ rows: logs.value, nextCursor: null, boundary: 'b-1' }))
      },
      countActivities: { query: vi.fn(async () => count.value) },
      activityFacets: {
        query: vi.fn(async () => ({
          providers: [],
          categories: [],
          connections: [],
          databases: [],
          collections: []
        }))
      },
      storageSize: { query: vi.fn(async () => 1024) },
      getRetentionLimit: { query: vi.fn(async () => 500) },
      getResponseStorageConfig: { query: vi.fn(async () => ({ mode: 'stripped', maxSizeKb: 10 })) },
      getActivity: {
        query: vi.fn(async ({ logId }: { logId: string }) => ({
          activity: logs.value.find((log) => log.logId === logId),
          response: { rows: [logId] }
        }))
      },
      clear: record('clear'),
      delete: record('delete'),
      bulkDelete: record('bulkDelete'),
      setRetentionLimit: record('setRetentionLimit'),
      setResponseStorageConfig: record('setResponseStorageConfig')
    },
    tab: { addQuery: { mutate: vi.fn(async () => ({ id: 'tab-1' })) } },
    system: {
      getLogs: { query: vi.fn(async () => ({ content: 'log', totalSize: 3, readFrom: 0 })) },
      writeFile: { mutate: vi.fn(async () => ({ success: true })) }
    }
  };

  const deps = {
    trpc,
    queryClient: {} as never,
    events: { operationLogsChanged: createEmitter<{ operationIds: string[] }>() } as never,
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
    modals: { close: vi.fn(), closeAll: vi.fn(), openRegistry: vi.fn() },
    confirm: { ask: vi.fn(async () => true) },
    keybindings: {} as never,
    diagnostics: {} as never,
    clipboard: { writeText: vi.fn(async () => {}) },
    dialog: {
      openFile: vi.fn(),
      openDirectory: vi.fn(),
      saveFileGrant: vi.fn(async () => ({ path: '/tmp/x.json', grant: 'g-write' }))
    },
    formatter: {} as never,
    opener: {} as never,
    platform: { isMac: () => false },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => NOW
  } as unknown as Record<string, unknown>;

  return { deps, calls, trpc };
}

const seedTree = () =>
  profilesQuery.setData(
    () =>
      [
        { id: 'conn-1', name: 'Local', color: '#3ba7c4' },
        { id: 'conn-2', name: 'Remote', color: '#f87171' }
      ] as never
  );

/**
 * Mounts the bridge and drains the controller's in-flight queries inside `act`.
 *
 * `createTestController` starts the controller's reads at construction (`getLogs`, the log list,
 * the retention config) and `renderHook` returns as soon as React commits, so on a case that does
 * not await, those promises resolve after the test body returns and re-render the hook outside
 * `act`. `waitForIdle()` is the drain.
 */
const mountBridge = async () => {
  const { deps, calls, trpc } = makeDeps();
  const ctrl = createTestController(logsModalController, {
    deps: deps as never,
    props: { modalId: 'logs-modal' } as never
  });
  built.push(ctrl as unknown as { dispose: () => void });
  seedTree();
  const view = renderHook(() => useLogsModalBridge(ctrl.api));
  await act(async () => {
    await ctrl.waitForIdle();
  });
  return { ...view, ctrl, calls, trpc };
};

/** Dispatch a real keydown so the bridge's window listener sees it. */
const pressKey = (key: string, target?: HTMLElement) => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  (target ?? document.body).dispatchEvent(event);
  return event;
};

const escapeEvent = () => new KeyboardEvent('keydown', { key: 'Escape' });

afterEach(() => {
  document.body.innerHTML = '';
  __resetEscapeClaimsForTest();
});

/**
 * Every controller this file builds, disposed after each case. `createTestController` starts the
 * controller's reads at construction, so an undisposed one keeps its subscriptions and refetches
 * on any invalidate a later case triggers, which leaks its fixture into that case's failures.
 */
const built: Array<{ dispose: () => void }> = [];

afterEach(() => {
  // Inside `act`: this runs while the hook is still mounted (a file-local `afterEach` runs before
  // the global RTL cleanup), and disposing tears down subscriptions, which re-renders it.
  act(() => {
    for (const controller of built.splice(0)) controller.dispose();
  });
});

describe('useLogsModalBridge', () => {
  describe('the splitter, which cannot live in a controller', () => {
    it('starts at the default split and moves on drag', async () => {
      const { result } = await mountBridge();
      expect(result.current.split.splitPercent).toBe(42);

      await act(async () => result.current.split.setSplitPercent(65));
      await waitFor(() => expect(result.current.split.splitPercent).toBe(65));
    });

    it('hands the view both DOM refs it needs', async () => {
      const { result } = await mountBridge();

      expect(result.current.split.splitContainerRef).toHaveProperty('current');
      expect(result.current.list.listContainerRef).toHaveProperty('current');
    });

    it('keeps the ref identities stable across a re-render', async () => {
      const { result, rerender } = await mountBridge();
      const before = result.current.split.splitContainerRef;

      rerender();
      // `useVirtualizer` in the view keys off this — a fresh ref would remount it.
      expect(result.current.split.splitContainerRef).toBe(before);
    });
  });

  describe('the global keydown listener, whose DOM guards are the bridge’s', () => {
    it('navigates the list with the arrow keys', async () => {
      const { result } = await mountBridge();
      // The list opens its first row, so navigation starts from there.
      await waitFor(() => expect(result.current.selectedLog.logId).toBe('log-1'));

      await act(async () => {
        pressKey('ArrowDown');
      });
      await waitFor(() => expect(result.current.selectedLog.logId).toBe('log-2'));

      await act(async () => {
        pressKey('ArrowDown');
      });
      await waitFor(() => expect(result.current.selectedLog.logId).toBe('log-3'));

      await act(async () => {
        pressKey('ArrowUp');
      });
      await waitFor(() => expect(result.current.selectedLog.logId).toBe('log-2'));
    });

    it('clears the selection on Escape, taking the key before the modal does', async () => {
      const { result } = await mountBridge();
      await waitFor(() => expect(result.current.selectedLog.logId).toBe('log-1'));

      // Escape is an Escape claim, which the global `app.closeDialog` offers before the modal's
      // own claim (`keybindings/escapeClaims.ts`). Taking it is what keeps the window open.
      let taken: EscapeClaimAnswer = false;
      await act(async () => {
        taken = runEscapeClaims(escapeEvent());
      });
      expect(taken).toBe(true);
      await waitFor(() => expect(result.current.selectedLog.logId).toBeFalsy());
    });

    it('prevents the default only for a key the controller consumed', async () => {
      const { result } = await mountBridge();
      await waitFor(() => expect(result.current.list.logs).toHaveLength(3));

      let consumed!: KeyboardEvent;
      await act(async () => {
        consumed = pressKey('ArrowDown');
      });
      expect(consumed.defaultPrevented).toBe(true);
    });

    it('leaves a key the controller did not consume alone', async () => {
      const { result } = await mountBridge();
      await waitFor(() => expect(result.current.selectedLog.logId).toBe('log-1'));

      // A key the modal has no opinion on at all.
      let untouched!: KeyboardEvent;
      await act(async () => {
        untouched = pressKey('KeyQ');
      });
      expect(untouched.defaultPrevented).toBe(false);
      expect(result.current.selectedLog.logId).toBe('log-1');

      // Escape with nothing selected is declined, so the modal's claim below closes the window.
      await act(async () => {
        runEscapeClaims(escapeEvent());
      });
      await waitFor(() => expect(result.current.selectedLog.logId).toBeFalsy());
      let taken: EscapeClaimAnswer = true;
      await act(async () => {
        taken = runEscapeClaims(escapeEvent());
      });
      expect(taken).toBe(false);
    });

    it.each(['INPUT', 'TEXTAREA', 'SELECT'])(
      'ignores arrow keys while the user is typing in a %s',
      async (tag) => {
        const { result } = await mountBridge();
        await waitFor(() => expect(result.current.selectedLog.logId).toBe('log-1'));

        const field = document.createElement(tag);
        document.body.appendChild(field);
        await act(async () => {
          pressKey('ArrowDown', field as HTMLElement);
        });

        // The caret belongs to the field, not the log list — the selection stays put.
        expect(result.current.selectedLog.logId).toBe('log-1');
      }
    );

    it('ignores arrow keys inside the Monaco editor', async () => {
      const { result } = await mountBridge();
      await waitFor(() => expect(result.current.selectedLog.logId).toBe('log-1'));

      const editor = document.createElement('div');
      editor.className = 'monaco-editor';
      const inner = document.createElement('span');
      editor.appendChild(inner);
      document.body.appendChild(editor);

      await act(async () => {
        pressKey('ArrowDown', inner);
      });
      expect(result.current.selectedLog.logId).toBe('log-1');
    });

    it('stops listening once the modal unmounts', async () => {
      const remove = vi.spyOn(window, 'removeEventListener');
      const { unmount } = await mountBridge();

      unmount();
      expect(remove).toHaveBeenCalledWith('keydown', expect.any(Function));
      remove.mockRestore();
    });
  });

  describe('the void-wrapped handlers', () => {
    // The delete lives in the detail pane, not on the row, so there is no row click to stop. What
    // the case holds is that it reaches the sidecar, after the confirm.
    it('deletes one log by id', async () => {
      const { result, calls } = await mountBridge();
      await waitFor(() => expect(result.current.list.logs).toHaveLength(3));

      await act(async () => {
        expect(result.current.actions.handleDeleteLog('log-1')).toBeUndefined();
      });

      await waitFor(() => expect(calls).toContain('delete'));
    });

    it('returns void from every handler the view wires to onClick', async () => {
      const { result } = await mountBridge();
      await waitFor(() => expect(result.current.list.logs).toHaveLength(3));

      expect(result.current.actions.handleCopyCode('db.find()')).toBeUndefined();
      expect(result.current.actions.handleExport('json')).toBeUndefined();
      expect(result.current.actions.handleExportServerLogs()).toBeUndefined();
      expect(result.current.multiSelect.handleBulkDelete()).toBeUndefined();
    });
  });

  describe('the unwrapped groups', () => {
    it('surfaces the log list and its total once the queries land', async () => {
      const { result } = await mountBridge();

      await waitFor(() => expect(result.current.list.logs).toHaveLength(3));
      expect(result.current.list.totalCount).toBe(3);
      expect(result.current.list.isLoading).toBe(false);
    });

    it('offers the static filter options alongside the derived ones', async () => {
      const { result } = await mountBridge();
      await waitFor(() => expect(result.current.list.logs).toHaveLength(3));

      expect(result.current.options.statusOptions.length).toBeGreaterThan(0);
      expect(result.current.options.timeRangeOptions.length).toBeGreaterThan(0);
      // Derived from the connection tree the controller subscribes.
      expect(result.current.options.connectionOptions.length).toBeGreaterThan(0);
    });

    it('types into the search box through the wrapped setter', async () => {
      const { result } = await mountBridge();
      // Pulled off the object: a raw olas setter throws detached.
      const { setSearchInput } = result.current.filters;

      await act(async () => setSearchInput('timeout'));
      await waitFor(() => expect(result.current.filters.searchInput).toBe('timeout'));
    });

    it('counts the active filters as they are applied', async () => {
      const { result } = await mountBridge();
      await waitFor(() => expect(result.current.list.logs).toHaveLength(3));
      expect(result.current.filters.hasActiveFilters).toBe(false);

      await act(async () => result.current.filters.handleStatusChange('error'));
      await waitFor(() => expect(result.current.filters.hasActiveFilters).toBe(true));
      expect(result.current.filters.activeFilterCount).toBe(1);

      await act(async () => result.current.filters.resetFilters());
      await waitFor(() => expect(result.current.filters.hasActiveFilters).toBe(false));
    });

    it('rebuilds the filters group when one of its values moves', async () => {
      const { result } = await mountBridge();
      await waitFor(() => expect(result.current.list.logs).toHaveLength(3));
      const before = result.current.filters;

      await act(async () => result.current.filters.handleStatusChange('error'));
      // A stale memo here would leave the filter chips showing the old selection.
      await waitFor(() => expect(result.current.filters).not.toBe(before));
    });

    it('keeps the option group stable while nothing it derives from moves', async () => {
      const { result, rerender } = await mountBridge();
      await waitFor(() =>
        expect(result.current.options.connectionOptions.length).toBeGreaterThan(0)
      );
      const before = result.current.options;

      rerender();
      expect(result.current.options).toBe(before);
    });
  });
});
