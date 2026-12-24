/**
 * Narrow on purpose: it covers "Reveal in Sidebar" and nothing else. The sidebar's navigation
 * listeners are on the typed bus, so both branches of that item must emit there; a dispatch on
 * `window` would reach nothing. `useTabPanelController.client.test.ts` cannot catch that, because it
 * `vi.mock`s this hook wholesale.
 *
 * The reveal decision (collection or database) depends on the tab body, which the strip does not
 * carry, so the `onClick` is async: it fetches the body through the vanilla client
 * (`@renderer/platform/client`) before emitting. The test seeds that fetch per case and awaits the handler.
 *
 * `@renderer/components/menu/utils` is deliberately not mocked: the real menu builder must hand
 * back an item whose `onClick` reaches the bus.
 */

import type { useTabActions } from '@renderer/workspace/tabPanel/useTabActions';
import {
  type TabActionEnv,
  tabActionHandlers,
  useTabContextMenu
} from '@renderer/workspace/tabPanel/useTabContextMenu';
import {
  ONLY_TAB_IN_PANEL,
  TAB_ACTION_REGISTRY
} from '@renderer/workspace/tabStrip/tabStrip.actions';
import type { QueryTab, Tab, TabStripItem } from '@shared/types';
import { act, renderHook } from '@testing-library/react';
import { highlightEveryRow, mockCallsOf } from '@tests/helpers/client/menuInertness';
import { testHarness } from '@tests/helpers/client/testing';
import { describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  /** The tab body the vanilla `tab.get.query` returns for the reveal handler. */
  body: { current: null as Tab | null },
  /** The workspace shell, per case: the panel list and the layout order are both read off it. */
  shell: { current: null as unknown },
  /** Every `openModal(id, props)` made while a case ran, so a case can check that none opened. */
  opened: [] as Array<[string, unknown]>,
  /** Every vanilla client call, by its path. */
  calls: [] as string[]
}));

vi.mock('@renderer/workspace/modals/modalSystem', () => ({
  useModals: () => ({
    openModal: (id: string, props: unknown) => {
      hoisted.opened.push([id, props]);
    }
  })
}));

// The vanilla client: the root's `getShellQuery` fetches through it (a minimal shell so
// `allPanels`/`panelLayoutOrder` compute), and the reveal handler fetches the tab body.
vi.mock('@renderer/platform/client', () => ({
  trpcClient: {
    // A PostgreSQL profile's summary: its tab's color comes from it.
    providerProfiles: {
      list: {
        query: async () => [
          {
            id: 'pg1',
            providerId: 'postgresql',
            name: 'Analytics',
            color: '#3b82f6',
            sortOrder: 0,
            configRevision: 1,
            availability: 'available'
          }
        ]
      }
    },
    tab: {
      get: {
        query: async () => {
          hoisted.calls.push('tab.get');
          return hoisted.body.current;
        }
      }
    },
    workspace: {
      getShell: {
        query: async () => {
          hoisted.calls.push('workspace.getShell');
          return hoisted.shell.current;
        }
      }
    }
  }
}));

const queryTab = (over: Partial<QueryTab> = {}): Tab =>
  ({
    id: 'tab-1',
    type: 'query',
    title: 'users',
    panelId: 'panel-1',
    order: 0,
    active: true,
    connectionId: 'conn-1',
    dbName: 'shop',
    code: "db.collection('users').find({})",
    ...over
  }) as Tab;

/** The identity-only strip entry the hook receives (bodies come from `tab.get`). */
const stripItem = (tab: Tab): TabStripItem => ({
  id: tab.id,
  type: tab.type,
  title: tab.title,
  connectionId: (tab as QueryTab).connectionId
});

/** Only `isTabExecuting` is called while the menu is built; the rest sit in closures. */
const fakeActions = () =>
  ({
    isTabExecuting: () => false,
    handleStopQuery: vi.fn(),
    handleExplainQuery: vi.fn(),
    handleRunScript: vi.fn(),
    handleExecuteQuery: vi.fn(),
    handleCloneTab: vi.fn(),
    handleStartRename: vi.fn(),
    handleMoveToPanel: vi.fn(),
    // Plain actions: `panel.splitAndMoveTab` and `window.detachTab` are shared writes,
    // so the view is handed no mutation objects.
    splitAndMoveTab: vi.fn(),
    detachTab: vi.fn(),
    // A plain callback — `tab.remove` is a shared module write.
    closeTab: vi.fn(),
    closeManyTabs: vi.fn()
  }) as unknown as ReturnType<typeof useTabActions>;

/** A single-panel main window with nothing else in it — the default for most cases. */
const SOLO_SHELL = {
  version: 1,
  windows: [{ id: 'main', type: 'main', layout: { type: 'panel', panelId: 'panel-1' } }],
  panels: {},
  activePanelId: undefined,
  tabMeta: {}
};

interface SetupOptions {
  /** Extra strip entries beside the right-clicked tab — the split and close-others gates. */
  extraTabs?: Tab[];
  shell?: unknown;
  onRenamePanel?: () => void;
  actions?: ReturnType<typeof useTabActions>;
}

function setup(tab: Tab, options: SetupOptions = {}) {
  hoisted.body.current = tab; // the body the reveal handler will fetch
  hoisted.shell.current = options.shell ?? SOLO_SHELL;
  hoisted.opened.length = 0;
  const actions = options.actions ?? fakeActions();
  const harness = testHarness();
  const view = renderHook(
    () =>
      useTabContextMenu({
        panelId: 'panel-1',
        tabs: [stripItem(tab), ...(options.extraTabs ?? []).map(stripItem)],
        actions,
        onRenamePanel: options.onRenamePanel
      }),
    { wrapper: harness.wrapper }
  );
  // The menu is built for whichever tab was right-clicked, so open it first.
  const event = {
    preventDefault: () => {},
    stopPropagation: () => {},
    currentTarget: document.createElement('div')
  } as unknown as React.MouseEvent;
  act(() => view.result.current.handleContextMenu(event, tab.id));
  return { ...view, events: harness.events, actions };
}

/** The rendered item ids, in order. */
const itemIds = (sections: ReturnType<typeof setup>['result']['current']['contextMenuSections']) =>
  sections.flatMap((section) => section.items.map((item) => item.id));

/** One item of the open menu. */
const itemOf = (
  sections: ReturnType<typeof setup>['result']['current']['contextMenuSections'],
  id: string
) => sections.flatMap((section) => section.items).find((item) => item.id === id);

/** One item's label, as a string where it is one. */
const labelOf = (
  sections: ReturnType<typeof setup>['result']['current']['contextMenuSections'],
  id: string
) => sections.flatMap((section) => section.items).find((item) => item.id === id)?.label;

/**
 * Waits for the root's `getShell` subscription to land. The panel items are derived from it, so
 * a case that asserts on them has to yield first — before it resolves, `shell` is undefined and
 * `allPanels` is `[]`, which looks exactly like a workspace with one panel.
 */
const settleShell = async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

/** Clicks a synchronous item — no body fetch, so no promise ceremony. */
const click = (
  sections: ReturnType<typeof setup>['result']['current']['contextMenuSections'],
  id: string
) => {
  const item = sections.flatMap((section) => section.items).find((entry) => entry.id === id);
  if (!item?.onClick) throw new Error(`no menu item "${id}" with an onClick`);
  act(() => {
    item.onClick?.({} as React.MouseEvent);
  });
};

/** The real `buildMenuSections` output, flattened to find one item by id. */
async function clickItem(
  sections: ReturnType<typeof setup>['result']['current']['contextMenuSections'],
  id: string
) {
  const item = sections.flatMap((section) => section.items).find((entry) => entry.id === id);
  if (!item?.onClick) throw new Error(`no menu item "${id}" with an onClick`);
  // `onClick` closes the menu (a state write) then fetches the body and emits (async).
  await act(async () => {
    item.onClick?.({} as React.MouseEvent);
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('useTabContextMenu — Reveal in Sidebar', () => {
  it('emits navigateToCollection for a tab whose collection can be derived', async () => {
    const { result, events } = setup(queryTab());
    const seen: Array<{ connectionId: string; dbName: string; collectionName: string }> = [];
    events.navigateToCollection.on((payload) => seen.push(payload));

    await clickItem(result.current.contextMenuSections, 'reveal');

    // The exact payload `useNavigationListeners` destructures.
    expect(seen).toEqual([{ connectionId: 'conn-1', dbName: 'shop', collectionName: 'users' }]);
  });

  it('falls back to navigateToDatabase when no collection is in the code', async () => {
    const { result, events } = setup(queryTab({ code: 'db.getSiblingDB("other")' }));
    const seen: Array<{ connectionId: string; dbName: string }> = [];
    events.navigateToDatabase.on((payload) => seen.push(payload));

    await clickItem(result.current.contextMenuSections, 'reveal');

    expect(seen).toEqual([{ connectionId: 'conn-1', dbName: 'shop' }]);
  });

  it('closes the menu after revealing', async () => {
    const { result } = setup(queryTab());
    expect(result.current.contextMenuAnchor).not.toBeNull();

    await clickItem(result.current.contextMenuSections, 'reveal');
    // `handleContextMenuClose` runs synchronously in the onClick, before the async fetch.
    expect(result.current.contextMenuAnchor).toBeNull();
  });
});

/**
 * Where the collection name comes from. Reveal in Sidebar has to decide between a collection and
 * its database, and it answers from `queryTabRevealTarget` (`workspace/queryCollectionTarget.ts`): the
 * code first, then the last result, then the tab title. A spelling that stops matching does not
 * break Reveal; it silently downgrades it to revealing the database, which looks like the sidebar
 * ignoring the collection the user was looking at.
 *
 * The code is read through three patterns, and the last is the interesting one:
 * `db.<name>.<method>(` would also match `db.getCollection('x')` and `db.getSiblingDB('y')`, so it
 * carries an exclusion list. Without it, Reveal on a `getSiblingDB` query would look for a
 * collection called `getSiblingDB`.
 */
describe('useTabContextMenu — deriving the collection to reveal', () => {
  const revealed = async (tab: Tab) => {
    const view = setup(tab);
    const seen: unknown[] = [];
    view.events.navigateToCollection.on((payload) => seen.push(payload));
    view.events.navigateToDatabase.on((payload) => seen.push(payload));
    await clickItem(view.result.current.contextMenuSections, 'reveal');
    return seen[0] as Record<string, unknown> | undefined;
  };

  it('prefers the collection the CODE names over the one the last result came from', async () => {
    /*
     * The code beats `result.collectionName`. Reveal answers "show me what I am working on", and
     * the query in front of the user is what they are working on: editing it to another collection
     * and revealing before running it must not go to the collection they just navigated away from.
     * The opposite priority is right for the sidebar's own active-row highlight, which is about
     * what is on screen; that is why `queryCollectionTarget.ts` exports two functions.
     */
    const payload = await revealed(
      queryTab({
        code: "db.collection('written_in_code').find({})",
        result: { collectionName: 'what_it_ran_on' }
      } as never)
    );

    expect(payload?.['collectionName']).toBe('written_in_code');
  });

  /** With no collection in the code, the last result still answers. */
  it('falls back to the collection the last result came from', async () => {
    const payload = await revealed(
      queryTab({
        code: 'db.getSiblingDB("other")',
        result: { collectionName: 'what_it_ran_on' }
      } as never)
    );

    expect(payload?.['collectionName']).toBe('what_it_ran_on');
  });

  it('reads db.getCollection("name")', async () => {
    const payload = await revealed(queryTab({ code: "db.getCollection('orders').find({})" }));

    expect(payload?.['collectionName']).toBe('orders');
  });

  it('reads the shell’s dot shorthand', async () => {
    // `db.orders.find()` is the form the MCP tools' own documentation uses, so it has to work.
    const payload = await revealed(queryTab({ code: 'db.orders.aggregate([])' }));

    expect(payload?.['collectionName']).toBe('orders');
  });

  it('does not mistake a driver method for a collection name', async () => {
    // The exclusion list. `getSiblingDB` matches the dot-shorthand pattern perfectly, and
    // without the guard Reveal would hunt for a collection by that name and find nothing.
    const payload = await revealed(queryTab({ code: "db.getSiblingDB('other').stats()" }));

    expect(payload).toEqual({ connectionId: 'conn-1', dbName: 'shop' });
  });

  it('takes the first collection when a query names several', async () => {
    // `String.match` without `/g` returns the first hit, which is the collection the query is
    // built around — a `$lookup`'s `from` is a target, not the subject.
    const payload = await revealed(
      queryTab({ code: "db.collection('orders').aggregate([{ $lookup: { from: 'users' } }])" })
    );

    expect(payload?.['collectionName']).toBe('orders');
  });

  it('handles double quotes as well as single', async () => {
    const payload = await revealed(queryTab({ code: 'db.collection("orders").find({})' }));

    expect(payload?.['collectionName']).toBe('orders');
  });

  it('reveals only the database for a tab with no code at all', async () => {
    const payload = await revealed(queryTab({ code: undefined } as never));

    expect(payload).toEqual({ connectionId: 'conn-1', dbName: 'shop' });
  });
});

describe('useTabContextMenu — which items a tab type gets', () => {
  it('gives a query tab its query actions', () => {
    const view = setup(queryTab());

    expect(itemIds(view.result.current.contextMenuSections)).toEqual(
      expect.arrayContaining(['execute', 'clone', 'reveal', 'rename', 'close'])
    );
  });

  it('gives a markdown tab a clone and nothing query-shaped', () => {
    // A note has nothing to execute and no collection to reveal, so offering either would be
    // a menu entry that does nothing.
    const view = setup(queryTab({ type: 'markdown' } as never));
    const ids = itemIds(view.result.current.contextMenuSections);

    expect(ids).toContain('clone');
    expect(ids).not.toContain('execute');
    expect(ids).not.toContain('reveal');
  });

  it('offers no menu at all for a tab that is not in the strip', () => {
    // The `tabs.find` guard. A right-click can be delivered for a tab that closed in the same
    // frame, and building a menu against `undefined` would throw inside a render.
    const view = setup(queryTab());

    act(() => {
      view.result.current.handleContextMenu(
        {
          preventDefault: () => {},
          stopPropagation: () => {},
          currentTarget: document.createElement('div')
        } as unknown as React.MouseEvent,
        'a-tab-that-is-gone'
      );
    });

    expect(view.result.current.contextMenuSections).toEqual([]);
  });

  it('offers no menu before anything is right-clicked', () => {
    const harness = testHarness();
    hoisted.shell.current = SOLO_SHELL;
    const view = renderHook(
      () => useTabContextMenu({ panelId: 'panel-1', tabs: [], actions: fakeActions() }),
      { wrapper: harness.wrapper }
    );

    expect(view.result.current.contextMenuSections).toEqual([]);
  });
});

describe('useTabContextMenu — running and cloning', () => {
  it('offers Execute for an idle tab and runs it', () => {
    const view = setup(queryTab());

    expect(labelOf(view.result.current.contextMenuSections, 'execute')).toBe('Execute Query');
    click(view.result.current.contextMenuSections, 'execute');

    expect(view.actions.handleExecuteQuery).toHaveBeenCalledWith('tab-1');
    expect(view.actions.handleStopQuery).not.toHaveBeenCalled();
  });

  it('offers Stop for a running tab and stops it', () => {
    // One item, two meanings. Offering both would put a Stop beside an Execute for a tab that
    // can only be in one of those states, and the label is the only thing that says which.
    const actions = fakeActions();
    (actions as unknown as { isTabExecuting: () => boolean }).isTabExecuting = () => true;
    const view = setup(queryTab(), { actions });

    expect(labelOf(view.result.current.contextMenuSections, 'execute')).toBe('Stop Query');
    click(view.result.current.contextMenuSections, 'execute');

    expect(view.actions.handleStopQuery).toHaveBeenCalledWith('tab-1');
    expect(view.actions.handleExecuteQuery).not.toHaveBeenCalled();
  });

  it('clones a tab, handing over the close callback', () => {
    // The second argument is what dismisses the menu once the clone lands, so the new tab is
    // not created behind an open menu.
    const view = setup(queryTab());

    click(view.result.current.contextMenuSections, 'clone');

    expect(view.actions.handleCloneTab).toHaveBeenCalledWith('tab-1', expect.any(Function));
  });
});

describe('useTabContextMenu — panels', () => {
  const TWO_PANEL_SHELL = {
    version: 1,
    windows: [
      {
        id: 'main',
        type: 'main',
        layout: {
          type: 'split',
          direction: 'horizontal',
          children: [
            { type: 'panel', panelId: 'panel-1' },
            {
              type: 'split',
              direction: 'vertical',
              children: [
                { type: 'panel', panelId: 'panel-2' },
                { type: 'panel', panelId: 'panel-3' }
              ]
            }
          ]
        }
      }
    ],
    // `tabIds` is not optional on `Panel`: the root's own effect iterates it, and a panel
    // without one throws there, leaving `shell` unset and every panel item missing.
    panels: {
      'panel-1': { id: 'panel-1', tabIds: ['tab-1'] },
      'panel-2': { id: 'panel-2', tabIds: [] },
      'panel-3': { id: 'panel-3', name: 'Scratch', tabIds: [] }
    },
    activePanelId: undefined,
    tabMeta: {}
  };

  it('offers every panel except the one the tab is already in', async () => {
    // Moving a tab to its own panel is a no-op, and an entry for it reads as the move having
    // failed.
    const view = setup(queryTab(), { shell: TWO_PANEL_SHELL });
    await settleShell();
    const ids = itemIds(view.result.current.contextMenuSections);

    expect(ids).toContain('move-to-panel-panel-2');
    expect(ids).toContain('move-to-panel-panel-3');
    expect(ids).not.toContain('move-to-panel-panel-1');
  });

  it('numbers an unnamed panel by its position in the LAYOUT, not in the object', async () => {
    // `getPanelLayoutOrder` walks the split tree depth-first, so "Panel 2" is the second panel
    // left-to-right on screen. Numbering by insertion order instead would label the panels in
    // whatever sequence they were created, which is not the order the user sees.
    const view = setup(queryTab(), { shell: TWO_PANEL_SHELL });
    await settleShell();

    expect(labelOf(view.result.current.contextMenuSections, 'move-to-panel-panel-2')).toBe(
      'Move to Panel 2'
    );
  });

  it('prefers a panel’s own name over its number', async () => {
    const view = setup(queryTab(), { shell: TWO_PANEL_SHELL });
    await settleShell();

    expect(labelOf(view.result.current.contextMenuSections, 'move-to-panel-panel-3')).toBe(
      'Move to Scratch'
    );
  });

  it('falls back to a question mark for a panel that is not in the layout', async () => {
    // `Panel ${position || '?'}` — a panel present in `panels` but absent from the layout tree
    // gives `indexOf` -1, so the position is 0. It should not read "Panel 0".
    const view = setup(queryTab(), {
      shell: {
        ...TWO_PANEL_SHELL,
        panels: { ...TWO_PANEL_SHELL.panels, orphan: { id: 'orphan', tabIds: [] } }
      }
    });
    await settleShell();

    expect(labelOf(view.result.current.contextMenuSections, 'move-to-panel-orphan')).toBe(
      'Move to Panel ?'
    );
  });

  it('moves the tab to the panel that was picked', async () => {
    const view = setup(queryTab(), { shell: TWO_PANEL_SHELL });
    await settleShell();

    click(view.result.current.contextMenuSections, 'move-to-panel-panel-3');

    expect(view.actions.handleMoveToPanel).toHaveBeenCalledWith('tab-1', 'panel-3');
  });

  it('shows the splits disabled with the reason while the panel holds a single tab', () => {
    // Splitting a one-tab panel would leave the original empty, so the panel it split from
    // disappears: the gesture reads as "my tab moved for no reason". The rows stay, off.
    const view = setup(queryTab());
    for (const id of ['split-right', 'split-down']) {
      expect(itemOf(view.result.current.contextMenuSections, id)).toMatchObject({
        disabled: true,
        disabledReason: ONLY_TAB_IN_PANEL
      });
    }
    // A click on a disabled row runs nothing.
    itemOf(view.result.current.contextMenuSections, 'split-right')?.onClick?.({} as never);
    expect(view.actions.splitAndMoveTab).not.toHaveBeenCalled();
  });

  it('splits in the direction the item names', () => {
    // The two directions are one word apart in the source and the icons are swapped between
    // them by design (`SplitHorizontalIcon` for "right"), so this pins which is which.
    const view = setup(queryTab(), { extraTabs: [queryTab({ id: 'tab-2' })] });

    click(view.result.current.contextMenuSections, 'split-right');
    click(view.result.current.contextMenuSections, 'split-down');

    expect(view.actions.splitAndMoveTab).toHaveBeenNthCalledWith(1, 'tab-1', 'horizontal');
    expect(view.actions.splitAndMoveTab).toHaveBeenNthCalledWith(2, 'tab-1', 'vertical');
  });

  it('renames the panel through the caller and closes the menu', () => {
    const onRenamePanel = vi.fn();
    const view = setup(queryTab(), { onRenamePanel });

    click(view.result.current.contextMenuSections, 'rename-panel');

    expect(onRenamePanel).toHaveBeenCalled();
    expect(view.result.current.contextMenuSections).toEqual([]);
  });

  it('does not throw when no rename handler was supplied', () => {
    // `onRenamePanel?.()` — the item is offered unconditionally, so the optional call is what
    // keeps a consumer that does not support renaming from crashing on it.
    const view = setup(queryTab());

    expect(() => click(view.result.current.contextMenuSections, 'rename-panel')).not.toThrow();
  });
});

describe('useTabContextMenu — detaching and closing', () => {
  it('detaches the tab', () => {
    const view = setup(queryTab());

    click(view.result.current.contextMenuSections, 'detach');

    expect(view.actions.detachTab).toHaveBeenCalledWith('tab-1');
  });

  it('closes the tab that was right-clicked', () => {
    const view = setup(queryTab(), { extraTabs: [queryTab({ id: 'tab-2' })] });

    click(view.result.current.contextMenuSections, 'close');

    expect(view.actions.closeTab).toHaveBeenCalledWith('tab-1');
  });

  it('closes the others in ONE batch, not one call each', () => {
    // N optimistic writes each re-render the strip, and the intermediate states are visible as the
    // tabs disappearing one at a time.
    const view = setup(queryTab(), {
      extraTabs: [queryTab({ id: 'tab-2' }), queryTab({ id: 'tab-3' })]
    });

    click(view.result.current.contextMenuSections, 'close-others');

    expect(view.actions.closeManyTabs).toHaveBeenCalledTimes(1);
    expect(view.actions.closeManyTabs).toHaveBeenCalledWith(['tab-2', 'tab-3']);
  });

  it('shows Close Other Tabs disabled with the reason when there are none', () => {
    const view = setup(queryTab());

    expect(itemOf(view.result.current.contextMenuSections, 'close-others')).toMatchObject({
      disabled: true,
      disabledReason: ONLY_TAB_IN_PANEL,
      danger: true
    });
  });
});

describe('useTabContextMenu — Close AI Tabs', () => {
  /** A main window whose two panels between them hold whatever `tabMeta` says. */
  const shellWith = (tabMeta: Record<string, unknown>) => ({
    version: 1,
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
          ]
        }
      }
    ],
    panels: {
      'panel-1': { id: 'panel-1', tabIds: ['tab-1'] },
      'panel-2': { id: 'panel-2', tabIds: [] }
    },
    activePanelId: undefined,
    tabMeta
  });

  const meta = (over: Record<string, unknown> = {}) => ({
    type: 'query',
    title: 'users',
    connectionId: 'conn-1',
    ...over
  });

  it('is absent when no MCP client has opened anything', async () => {
    const view = setup(queryTab(), {
      extraTabs: [queryTab({ id: 'tab-2' })],
      shell: shellWith({ 'tab-1': meta(), 'tab-2': meta() })
    });
    await settleShell();

    expect(itemIds(view.result.current.contextMenuSections)).not.toContain('close-ai');
  });

  it('closes every AI tab in ONE batch, and names the count', async () => {
    const view = setup(queryTab(), {
      extraTabs: [queryTab({ id: 'tab-2' })],
      shell: shellWith({
        'tab-1': meta(),
        'tab-2': meta({ origin: 'mcp' }),
        'tab-3': meta({ origin: 'mcp' })
      })
    });
    await settleShell();

    expect(labelOf(view.result.current.contextMenuSections, 'close-ai')).toBe('Close 2 AI Tabs');

    click(view.result.current.contextMenuSections, 'close-ai');

    expect(view.actions.closeManyTabs).toHaveBeenCalledTimes(1);
    expect(view.actions.closeManyTabs).toHaveBeenCalledWith(['tab-2', 'tab-3']);
  });

  it('reaches an AI tab in a panel the menu was not opened from', async () => {
    // The whole reason the set is read off the shell rather than the `tabs` prop: `tab-9` is not
    // in this panel's strip, and a panel-scoped sweep would leave it behind with nothing on
    // screen to say it had.
    const view = setup(queryTab(), {
      shell: shellWith({ 'tab-1': meta(), 'tab-9': meta({ origin: 'mcp' }) })
    });
    await settleShell();

    expect(labelOf(view.result.current.contextMenuSections, 'close-ai')).toBe('Close 1 AI Tab');

    click(view.result.current.contextMenuSections, 'close-ai');

    expect(view.actions.closeManyTabs).toHaveBeenCalledWith(['tab-9']);
  });

  it('is absent when the only AI tab is the one right-clicked', async () => {
    // "Close Tab" directly above already does exactly this, and two items that close the same
    // single tab read as one of them doing something else.
    const view = setup(queryTab(), {
      extraTabs: [queryTab({ id: 'tab-2' })],
      shell: shellWith({ 'tab-1': meta({ origin: 'mcp' }), 'tab-2': meta() })
    });
    await settleShell();

    expect(itemIds(view.result.current.contextMenuSections)).not.toContain('close-ai');
  });

  it('is offered on a user tab when an AI tab sits beside it', async () => {
    const view = setup(queryTab(), {
      extraTabs: [queryTab({ id: 'tab-2' })],
      shell: shellWith({ 'tab-1': meta(), 'tab-2': meta({ origin: 'mcp' }) })
    });
    await settleShell();

    expect(itemIds(view.result.current.contextMenuSections)).toContain('close-ai');
  });

  it('still closes the AI tab the menu was opened on, alongside the rest', async () => {
    const view = setup(queryTab(), {
      extraTabs: [queryTab({ id: 'tab-2' })],
      shell: shellWith({
        'tab-1': meta({ origin: 'mcp' }),
        'tab-2': meta({ origin: 'mcp' })
      })
    });
    await settleShell();

    click(view.result.current.contextMenuSections, 'close-ai');

    expect(view.actions.closeManyTabs).toHaveBeenCalledWith(['tab-1', 'tab-2']);
  });
});

describe('useTabContextMenu — the menu’s own open state', () => {
  it('anchors the menu on the element that was right-clicked', () => {
    // The anchor is what `Menu` positions against; without it the menu opens at the origin.
    const harness = testHarness();
    hoisted.shell.current = SOLO_SHELL;
    const tab = queryTab();
    hoisted.body.current = tab;
    const view = renderHook(
      () =>
        useTabContextMenu({ panelId: 'panel-1', tabs: [stripItem(tab)], actions: fakeActions() }),
      { wrapper: harness.wrapper }
    );
    const target = document.createElement('div');

    act(() =>
      view.result.current.handleContextMenu(
        {
          preventDefault: () => {},
          stopPropagation: () => {},
          currentTarget: target
        } as unknown as React.MouseEvent,
        tab.id
      )
    );

    expect(view.result.current.contextMenuAnchor).toBe(target);
  });

  it('drops the anchor and the sections together on close', () => {
    // Leaving the anchor set keeps `Menu` open against a tab that may already be gone.
    const view = setup(queryTab());

    act(() => view.result.current.handleContextMenuClose());

    expect(view.result.current.contextMenuAnchor).toBeNull();
    expect(view.result.current.contextMenuSections).toEqual([]);
  });
});

describe('useTabContextMenu — the registered actions', () => {
  const env = (): TabActionEnv & { calls: string[] } => {
    const calls: string[] = [];
    const actions = new Proxy({} as TabActionEnv['actions'], {
      get:
        (_, name) =>
        (...args: unknown[]) => {
          calls.push(`${String(name)}(${args.filter((a) => typeof a === 'string').join(',')})`);
        }
    });
    return {
      calls,
      actions,
      tabs: () => [{ id: 't1' }, { id: 't2' }] as never,
      aiTabIds: () => ['a1'],
      closeMenu: () => calls.push('close'),
      onRenamePanel: () => calls.push('renamePanel'),
      reveal: (id) => calls.push(`reveal(${id})`)
    };
  };

  it('registers a handler for every tab-strip action ID', () => {
    expect(Object.keys(tabActionHandlers(env())).sort()).toEqual(
      [...TAB_ACTION_REGISTRY.ids].sort()
    );
  });

  it.each([
    ['query.execute', 'handleExecuteQuery(t1)'],
    ['query.stop', 'handleStopQuery(t1)'],
    ['tab.clone', 'handleCloneTab(t1)'],
    ['tab.revealInSidebar', 'close reveal(t1)'],
    ['panel.splitRight', 'splitAndMoveTab(t1,horizontal)'],
    ['panel.splitDown', 'splitAndMoveTab(t1,vertical)'],
    ['tab.moveToPanel', 'handleMoveToPanel(t1,p2)'],
    ['panel.rename', 'renamePanel close'],
    ['tab.detach', 'detachTab(t1)'],
    ['tab.close', 'closeTab(t1)'],
    ['tab.closeOthers', 'closeManyTabs()'],
    ['tab.closeAiTabs', 'closeManyTabs()']
  ])('dispatches %s to its own handler', (id, expected) => {
    const e = env();
    tabActionHandlers(e)[id]!({ tabId: 't1', type: 'query', panelTabCount: 2 }, 'p2');
    expect(e.calls.join(' ')).toBe(expected);
  });

  it('closes the menu when its tab leaves the panel, and a row taken before runs nothing', () => {
    const first = queryTab();
    const second = queryTab({ id: 'tab-2' });
    hoisted.body.current = first;
    hoisted.shell.current = SOLO_SHELL;
    const actions = fakeActions();
    const harness = testHarness();
    const view = renderHook(
      (props: { tabs: TabStripItem[] }) =>
        useTabContextMenu({ panelId: 'panel-1', tabs: props.tabs, actions }),
      { wrapper: harness.wrapper, initialProps: { tabs: [stripItem(first), stripItem(second)] } }
    );
    const event = {
      preventDefault: () => {},
      stopPropagation: () => {},
      currentTarget: document.createElement('div')
    } as unknown as React.MouseEvent;
    act(() => view.result.current.handleContextMenu(event, first.id));
    const close = itemOf(view.result.current.contextMenuSections, 'close');
    expect(close).toBeDefined();

    view.rerender({ tabs: [stripItem(second)] });
    expect(view.result.current.contextMenuSections).toEqual([]);
    expect(view.result.current.contextMenuAnchor).toBeNull();
    act(() => {
      close?.onClick?.({} as never);
    });
    expect(actions.closeTab).not.toHaveBeenCalled();
  });
});

describe('useTabContextMenu — Rename Tab', () => {
  it('starts the rename with the tab’s own title', () => {
    const view = setup(queryTab({ title: 'Orders by day' }));
    click(view.result.current.contextMenuSections, 'rename');
    expect(view.actions.handleStartRename).toHaveBeenCalledWith('tab-1', 'Orders by day');
  });
});

describe('useTabContextMenu — opening the menu is inert', () => {
  /** Two panels, so the move rows are there; two tabs, so the split and close rows are on. */
  const TWO_PANELS = {
    version: 1,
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
          ]
        }
      }
    ],
    panels: {
      'panel-1': { id: 'panel-1', tabIds: ['tab-1', 'tab-2'] },
      'panel-2': { id: 'panel-2', name: 'Scratch', tabIds: [] }
    },
    activePanelId: undefined,
    tabMeta: {}
  };

  /**
   * The tab strip's menu opens on a right-click, and the highlight reads every row. No tab body
   * fetch, no tab action, no write and no modal may follow.
   */
  it.each([
    ['a query tab', queryTab()],
    ['a markdown tab', queryTab({ type: 'markdown' } as never)]
  ])(
    'opens the menu on %s and reads every row with no fetch, action or modal',
    async (_label, tab) => {
      const actions = fakeActions();
      hoisted.calls.length = 0;
      // `setup` builds the root and right-clicks the tab, which opens the menu.
      const view = setup(tab, {
        extraTabs: [queryTab({ id: 'tab-2', title: 'orders' })],
        shell: TWO_PANELS,
        actions,
        onRenamePanel: vi.fn()
      });
      await settleShell();

      const sections = view.result.current.contextMenuSections;
      expect(sections.length).toBeGreaterThan(0);
      expect(highlightEveryRow(sections)).toBeGreaterThan(5);
      await settleShell();

      // The root reads the shell one time. The menu fetches no tab body.
      expect(hoisted.calls).toEqual(['workspace.getShell']);
      expect(mockCallsOf(actions)).toEqual({});
      expect(hoisted.opened).toEqual([]);
      expect(view.result.current.contextMenuAnchor).not.toBeNull();
    }
  );
});

describe('a PostgreSQL draft in the strip', () => {
  const draft = {
    id: 'tab-pg',
    type: 'provider-query',
    title: 'orders',
    panelId: 'panel-1',
    order: 0,
    active: true,
    connectionId: 'pg1'
  } as unknown as Tab;

  it('offers Clone, as a query and a note do', () => {
    const { result } = setup(draft);
    expect(itemIds(result.current.contextMenuSections)).toContain('clone');
  });

  it('its Clone row clones it', () => {
    const view = setup(draft);
    click(view.result.current.contextMenuSections, 'clone');
    expect(view.actions.handleCloneTab).toHaveBeenCalledWith('tab-pg', expect.any(Function));
  });

  it('offers Execute and Explain', () => {
    const view = setup(draft);
    expect(itemIds(view.result.current.contextMenuSections)).toEqual(
      expect.arrayContaining(['execute', 'explain', 'clone'])
    );
    expect(labelOf(view.result.current.contextMenuSections, 'execute')).toBe('Execute Query');
    click(view.result.current.contextMenuSections, 'execute');
    expect(view.actions.handleExecuteQuery).toHaveBeenCalledWith('tab-pg');
    expect(labelOf(view.result.current.contextMenuSections, 'explain')).toBe('Explain Query');
    click(view.result.current.contextMenuSections, 'explain');
    expect(view.actions.handleExplainQuery).toHaveBeenCalledWith('tab-pg');
  });

  it('a SQL draft offers Reveal in Sidebar', () => {
    const view = setup(draft);
    expect(labelOf(view.result.current.contextMenuSections, 'reveal')).toBe('Reveal in Sidebar');
  });

  it('offers Run All Statements', () => {
    const view = setup(draft);
    expect(labelOf(view.result.current.contextMenuSections, 'runScript')).toBe(
      'Run All Statements'
    );
    click(view.result.current.contextMenuSections, 'runScript');
    expect(view.actions.handleRunScript).toHaveBeenCalledWith('tab-pg');
  });

  it('offers no Run All Statements while a run is on', () => {
    const actions = fakeActions();
    (actions as unknown as { isTabExecuting: () => boolean }).isTabExecuting = () => true;
    const running = setup(draft, { actions });
    expect(itemIds(running.result.current.contextMenuSections)).not.toContain('runScript');
  });

  it('a running draft offers Stop', () => {
    const actions = fakeActions();
    (actions as unknown as { isTabExecuting: () => boolean }).isTabExecuting = () => true;
    const running = setup(draft, { actions });
    expect(labelOf(running.result.current.contextMenuSections, 'execute')).toBe('Stop Query');
    // No Explain while a run is on.
    expect(itemIds(running.result.current.contextMenuSections)).not.toContain('explain');
    click(running.result.current.contextMenuSections, 'execute');
    expect(running.actions.handleStopQuery).toHaveBeenCalledWith('tab-pg');
  });

  it("takes its connection's color from the profile summaries", async () => {
    const { result } = setup(draft);
    await settleShell();
    await settleShell();
    expect(result.current.getConnection('pg1')).toMatchObject({
      name: 'Analytics',
      color: '#3b82f6'
    });
    expect(result.current.getConnection('nope')).toBeUndefined();
  });
});
