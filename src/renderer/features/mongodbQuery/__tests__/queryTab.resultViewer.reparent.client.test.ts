/**
 * The ResultViewer + QueryToolbar re-parenting.
 *
 * The query member (`queryTabController`) OWNS both the ResultViewer AND the QueryToolbar
 * controllers as `ctx.child`ren. This pins the four load-bearing properties the re-parenting buys:
 *
 * 1. **Ownership**: `member.resultViewer` / `member.queryToolbar` are the child apis the query
 *    member exposes. `QueryTab.view` attaches the ResultViewer VIEW to its child; `TabPanel.view`
 *    attaches the QueryToolbar VIEW to the active tab's child via
 *    `useTabMember(activeTabId)?.queryToolbar` (both view attaches are pinned in the respective
 *    `*.bridge.test.tsx`).
 *
 * 2. **Reactive record**: each child reads its record as a HANDED-DOWN SIGNAL (the member's
 *    `resultTabData` / `record`), never a frozen construction prop, so a `tabGetQuery` change (a
 *    doc edit, a new result, a connection change) propagates into both children. Snapshotting the
 *    record at construction makes the reactive assertions fail: the update is lost.
 *
 * 3. **ONE record**: a single `tabGetQuery.setData` moves BOTH children, because both read the
 *    query member's single `record` (the member owns the only `tab.get` subscription). Neither
 *    child owns its own `createQuery(ctx, tabGetQuery)`.
 *
 * 4. **Cross-panel-move survival**: a cross-panel move keeps the tabId in the collection, so the
 *    query member is NOT reconstructed; because both children are its `ctx.child`ren (lifetime =
 *    parent), neither is reconstructed. Each child's api reference is identical across the move
 *    (construction counter = 1 each) and its controller state (ResultViewer `currentPage`,
 *    QueryToolbar `editorMode`) survives.
 *
 * Modeled on `useTabMember.client.test.tsx`: a real `createAppRoot` driven by a mocked shell +
 * `tabGetQuery` fetch, reconciled with `writeShell` (exactly what `useMoveTabToPanel` does).
 */
import type { QueryTab, WorkspaceShell } from '@shared/types';
import { act } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { shellState } = vi.hoisted(() => ({
  shellState: { current: null as unknown as WorkspaceShell }
}));

/** The query-tab body `tab.get` returns — one document, so the default view is TABLE. */
const makeBody = (id: string): QueryTab =>
  ({
    id,
    type: 'query',
    title: `Body ${id}`,
    connectionId: 'c1',
    dbName: 'db',
    order: 0,
    active: false,
    code: 'db.users.find()',
    pageSize: 25,
    result: { value: [{ _id: 'a' }], collectionName: 'users' }
  }) as unknown as QueryTab;

// The root's `getShellQuery`, each member's `tabGetQuery`, the ResultViewer child's
// `getDefaultResultView`, and the QueryToolbar child's `getReplicaSetStatus` all resolve
// against the vanilla client.
vi.mock('@renderer/platform/client', () => ({
  trpcClient: {
    workspace: { getShell: { query: async () => shellState.current } },
    tab: {
      get: { query: async ({ id }: { id: string }) => makeBody(id) },
      setEditorMode: { mutate: async () => ({}) }
    },
    connectionTree: {
      getReplicaSetStatus: { query: async () => null },
      // The reparented query tab's controller subscribes to `getDbSchemas`.
      getDbSchemas: { query: async () => [] }
    },
    uiState: { getDefaultResultView: { query: async () => null } }
  }
}));

import { tabGetQuery } from '@renderer/data/queries/tab';
import { getShellQuery, writeShell } from '@renderer/data/queries/workspace';
import type { QueryTabApi } from '@renderer/features/mongodbQuery/queryTab.controller';
import {
  __resetServicesForTest,
  registerTipsService,
  registerToastService
} from '@renderer/platform/services';
import { createAppRoot } from '@renderer/root';

/**
 * `q1` (a query tab) lives in whichever panel is named and is that panel's active tab (so it
 * seeds `initialActive: true` → its `tabGetQuery` fetches). `q2` is the always-present filler.
 */
function makeShell(q1Panel: 'panel-1' | 'panel-2'): WorkspaceShell {
  return {
    version: 1,
    activePanelId: 'panel-1',
    windows: [
      {
        id: 'main',
        type: 'main',
        layout: {
          type: 'split',
          direction: 'horizontal',
          children: [
            { type: 'panel', panelId: 'panel-1' },
            { type: 'panel', panelId: 'panel-2' }
          ],
          sizes: [50, 50]
        }
      }
    ],
    panels: {
      'panel-1': {
        id: 'panel-1',
        tabIds: q1Panel === 'panel-1' ? ['q1'] : [],
        activeTabId: q1Panel === 'panel-1' ? 'q1' : undefined
      },
      'panel-2': {
        id: 'panel-2',
        tabIds: q1Panel === 'panel-2' ? ['q2', 'q1'] : ['q2'],
        activeTabId: 'q2'
      }
    },
    tabMeta: {
      q1: { type: 'query', title: 'Q1' },
      q2: { type: 'query', title: 'Q2' }
    }
  } as WorkspaceShell;
}

afterEach(() => {
  vi.clearAllMocks();
  __resetServicesForTest();
});

describe('Phase 4 stage 2c-1b — the query member owns ResultViewer + QueryToolbar as ctx.children', () => {
  it('exposes both children, reads ONE record reactively, and both survive a cross-panel move', async () => {
    registerToastService({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() });
    registerTipsService({ show: vi.fn() });
    shellState.current = makeShell('panel-1');
    const root = createAppRoot();
    try {
      await act(async () => {
        await root.waitForIdle();
      });

      // (1) Ownership — the query member exposes BOTH children.
      const member = root.api.tabs.get('q1') as QueryTabApi;
      expect(member).toBeDefined();
      const rv = member.resultViewer;
      const qt = member.queryToolbar;
      expect(rv).toBeDefined();
      expect(qt).toBeDefined();

      // (2) Reactive record — the body fetched via `tabGetQuery` reaches BOTH children (handed
      // down, not frozen props). ResultViewer: one document; QueryToolbar: the connection.
      expect(rv.tab.value.result?.value).toHaveLength(1);
      expect(qt.connectionId.value).toBe('c1');

      // (3) ONE record: a single `tabGetQuery.setData` moves BOTH children, the toolbar's
      // connection AND the result, because both read the query member's single `record`. Giving the
      // toolbar its own `createQuery(ctx, tabGetQuery)` would make this two subscriptions.
      act(() => {
        tabGetQuery.setData(
          'q1',
          (prev) =>
            ({
              ...(prev as QueryTab),
              connectionId: 'c2',
              result: { value: [{ _id: 'a' }, { _id: 'b' }], collectionName: 'users' }
            }) as never
        );
      });
      expect(rv.tab.value.result?.value).toHaveLength(2);
      expect(rv.documentCount.value).toBe(2);
      expect(qt.connectionId.value).toBe('c2'); // the SAME record change reached the toolbar
      expect(rv.tab.value.connectionId).toBe('c2'); // both agree — one source

      // Give each child controller state that a move must preserve.
      act(() => {
        rv.onPageChange(3);
        qt.onToggleEditorMode(); // 'code' → 'builder'
      });
      expect(rv.currentPage.value).toBe(3);
      expect(qt.editorMode.value).toBe('builder');

      // (4) Cross-panel move: q1 goes panel-1 → panel-2 (what `useMoveTabToPanel`'s
      // `writeShell` does). The tabId stays in the collection, so the query member and BOTH
      // its children survive (construction counter = 1 each) with their state.
      await act(async () => {
        writeShell(getShellQuery, () => makeShell('panel-2'));
        await root.waitForIdle();
      });

      const memberAfter = root.api.tabs.get('q1') as QueryTabApi;
      expect(memberAfter).toBe(member); // the query member survived
      expect(memberAfter.resultViewer).toBe(rv); // ResultViewer child survived (counter = 1)
      expect(memberAfter.queryToolbar).toBe(qt); // QueryToolbar child survived (counter = 1)
      expect(memberAfter.resultViewer.currentPage.value).toBe(3); // RV state survived
      expect(memberAfter.queryToolbar.editorMode.value).toBe('builder'); // toolbar state survived
      // The record is still live on both surviving children.
      expect(memberAfter.resultViewer.tab.value.result?.value).toHaveLength(2);
      expect(memberAfter.queryToolbar.connectionId.value).toBe('c2');
    } finally {
      root.dispose();
    }
  });
});
