/**
 * The attach mechanism: `ctx.collection(tabs)` on the root OWNS each tab controller's lifetime,
 * and a React view ATTACHES to a member by identity through `useTabMember(tabId)`, with no
 * view-owned construction.
 *
 * Two things are pinned. A member is constructed once per shell tab, survives a cross-panel move
 * (the same instance, so the construction counter stays 1), and is disposed when the tab leaves
 * the shell. A view rendered through `useTabMember` reads the collection-owned member's live
 * signals.
 *
 * Only the `tabRecordController` (markdown) branch is exercised. The factory-by-type shape across
 * all three controllers is checked by `bun run typecheck`.
 */
import { OlasProvider, useValue } from '@kontsedal/olas-react';
import type { WorkspaceShell } from '@shared/types';
import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { shellState, tabGetSpy } = vi.hoisted(() => ({
  shellState: { current: null as unknown as WorkspaceShell },
  // Spied so a test can assert which tabs the collection enabled a `tabGetQuery` subscription for.
  tabGetSpy: vi.fn(async ({ id }: { id: string }) => ({
    id,
    type: 'markdown',
    title: `Body ${id}`,
    content: '# hi',
    order: 0,
    active: false
  }))
}));

// The root's `getShellQuery` + `snippetsQuery` fetches and each member's `tabGetQuery` fetch
// resolve against the vanilla client (`@renderer/platform/client`). Only these are exercised by a
// markdown-only shell; the mock stays minimal, matching `useTabPanelController.client.test.ts`.
vi.mock('@renderer/platform/client', () => ({
  trpcClient: {
    workspace: { getShell: { query: async () => shellState.current } },
    // The root subscribes to `snippets.getAll` via `createQuery` at construction.
    snippets: { getAll: { query: async () => [] } },
    // The root subscribes to the three `themes` reads via `createQuery`.
    themes: {
      getAll: { query: async () => [] },
      getActive: { query: async () => null },
      getActiveThemeId: { query: async () => null }
    },
    tab: { get: { query: tabGetSpy } }
  }
}));

import { getShellQuery, writeShell } from '@renderer/data/queries/workspace';
import { useTabMember } from '@renderer/hooks/useTabMember';
import { createAppRoot } from '@renderer/root';

/** Two markdown tabs; `m1` lives in whichever panel is named, `m2` always in panel-2. */
function makeShell(m1Panel: 'panel-1' | 'panel-2'): WorkspaceShell {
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
        tabIds: m1Panel === 'panel-1' ? ['m1'] : [],
        activeTabId: m1Panel === 'panel-1' ? 'm1' : undefined
      },
      'panel-2': {
        id: 'panel-2',
        tabIds: m1Panel === 'panel-2' ? ['m2', 'm1'] : ['m2'],
        activeTabId: 'm2'
      }
    },
    tabMeta: {
      m1: { type: 'markdown', title: 'M1' },
      m2: { type: 'markdown', title: 'M2' }
    }
  };
}

function makeShellWithoutM1(): WorkspaceShell {
  const s = makeShell('panel-2');
  s.panels['panel-2']!.tabIds = s.panels['panel-2']!.tabIds.filter((id) => id !== 'm1');
  delete s.tabMeta['m1'];
  return s;
}

/** One panel, two markdown tabs, `m1` is the active tab and `m2` is not. */
function makeSinglePanelShell(): WorkspaceShell {
  return {
    version: 1,
    activePanelId: 'p1',
    windows: [{ id: 'main', type: 'main', layout: { type: 'panel', panelId: 'p1' } }],
    panels: { p1: { id: 'p1', tabIds: ['m1', 'm2'], activeTabId: 'm1' } },
    tabMeta: {
      m1: { type: 'markdown', title: 'M1' },
      m2: { type: 'markdown', title: 'M2' }
    }
  };
}

afterEach(() => {
  vi.clearAllMocks();
});

describe('Phase 4 stage 2c — the collection owns tab-controller lifetime', () => {
  it('constructs a member per tab, survives a cross-panel move, disposes on close', async () => {
    shellState.current = makeShell('panel-1');
    const root = createAppRoot();
    try {
      await act(async () => {
        await root.waitForIdle();
      });

      // One member per shell tab (bodies reach them via `tabGetQuery`, not the source).
      expect(root.api.tabs.has('m1')).toBe(true);
      expect(root.api.tabs.has('m2')).toBe(true);
      expect(root.api.tabs.size.peek()).toBe(2);

      const before = root.api.tabs.get('m1');
      expect(before).toBeDefined();

      // Cross-panel move: m1 goes panel-1 → panel-2 (exactly what `useMoveTabToPanel`'s
      // `writeShell` does). The tabId stays in the source, so the primitive must NOT reconstruct:
      // the same reference means the construction counter still reads 1.
      await act(async () => {
        writeShell(getShellQuery, () => makeShell('panel-2'));
        await root.waitForIdle();
      });
      expect(root.api.tabs.get('m1')).toBe(before);
      expect(root.api.tabs.size.peek()).toBe(2);

      // Close m1: the tabId leaves the source → the collection disposes the member.
      await act(async () => {
        writeShell(getShellQuery, () => makeShellWithoutM1());
        await root.waitForIdle();
      });
      expect(root.api.tabs.has('m1')).toBe(false);
      expect(root.api.tabs.size.peek()).toBe(1);
    } finally {
      root.dispose();
    }
  });

  it('useTabMember attaches a React view to the collection-owned member', async () => {
    shellState.current = makeShell('panel-1');
    const root = createAppRoot();
    try {
      render(
        <OlasProvider root={root}>
          <MemberProbe tabId="m1" />
        </OlasProvider>
      );
      await act(async () => {
        await root.waitForIdle();
      });
      // The probe reads a live signal off the member the collection owns — proving the
      // view is attached by identity, not constructing its own controller.
      expect(screen.getByTestId('member').textContent).toMatch(/^attached:/);
      expect(root.api.tabs.get('m1')).toBeDefined();
    } finally {
      root.dispose();
    }
  });

  it('seeds the initially-active tab enabled (fetches its body), the inactive tab not', async () => {
    // The seed guards the no-flash first paint: the active tab's `tabGetQuery` subscription is
    // enabled from construction, so the view renders a loader then content, never the disabled "Tab
    // not found" frame (`QueryTabView` shows that whenever the record is null and not loading,
    // which is what a disabled subscription looks like). "Enabled, so it fetches" is the observable
    // proxy.
    shellState.current = makeSinglePanelShell();
    const root = createAppRoot();
    try {
      await act(async () => {
        await root.waitForIdle();
      });
      const fetchedIds = tabGetSpy.mock.calls.map((c) => c[0].id);
      expect(fetchedIds).toContain('m1'); // active → seeded enabled → fetched
      expect(fetchedIds).not.toContain('m2'); // inactive → disabled → never fetched
    } finally {
      root.dispose();
    }
  });
});

function MemberProbe({ tabId }: { tabId: string }) {
  const member = useTabMember(tabId);
  if (!member) return <span data-testid="member">none</span>;
  return <AttachedView member={member} />;
}

function AttachedView({ member }: { member: NonNullable<ReturnType<typeof useTabMember>> }) {
  // `isLoading` is common to all three factory branches' apis — the union the view reads.
  const isLoading = useValue(member.isLoading);
  return <span data-testid="member">attached:{String(isLoading)}</span>;
}
