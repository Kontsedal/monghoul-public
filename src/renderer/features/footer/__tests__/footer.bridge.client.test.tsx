/**
 * The footer bridge. `FooterView`, `TaskProgressView` and `AppInfoView` are all `memo()`-wrapped,
 * so every live value has to arrive as a *value* that moves. This bridge holds seams that nothing
 * else in the stack notices breaking.
 *
 * Three seams, each pinned by the case named after it:
 *
 * 1. **The `mcp.getSettings` read.** It is olas-owned, so the pill's `mcpEnabled` comes off the
 *    controller. Dropping `use(api.mcpEnabled)` (or its `useMemo` dep) freezes the pill at its
 *    construction-time value. `typecheck` and the controller test are both happy, because the
 *    controller test reads the signal directly.
 * 2. **`use(api.footerVisible)`.** Dropping it (or its `useMemo` dep) freezes the status bar's
 *    contents at whatever the debloater said when the Footer was constructed.
 * 3. **`onOpenMCP`'s clear-then-open, and the popover's click-outside listener.** Neither exists
 *    anywhere else: the controller owns `clearMcpUnread()` and `collapse()`, the composition and
 *    the DOM listener are here.
 *
 * `vi.mock` on the tRPC client is the call `appMenuDrawer.bridge.client.test.tsx` and
 * `themeEditorPanel.bridge.client.test.tsx` make: the root's `deps.trpc` is the module-level vanilla
 * client. The service side is **not** mocked: `publishFeatureVisibility` and the root's real event
 * bus carry everything, as `ServiceBridge` does in the app.
 *
 * `useModals` *is* mocked, deliberately: this file gates that the three opens pass their registry
 * ids and that the MCP one clears the dot first. Rendering the three real modals would drag Monaco
 * and six more query mocks in to assert on a string.
 */

import type { DrawerId } from '@renderer/contexts/drawerContext';
import { resetOperationsFeed } from '@renderer/data/operationsFeed';
import {
  __resetServicesForTest,
  publishFeatureVisibility,
  registerDrawerCommands
} from '@renderer/platform/services';
import type { MCPActivityEntry } from '@shared/mcp/mcpActivity';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { testHarness } from '@tests/helpers/client/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The dot ignores the payload, but `events.mcpActivity` carries the recorded row (the drawer's
 * feed reads it), so an emit has to hand one over.
 */
const anMcpActivity = (): MCPActivityEntry => ({
  id: 'act-1',
  type: 'tool_call',
  toolName: 'profile_list',
  outcome: 'success',
  createdAt: 0
});

vi.stubGlobal('__APP_VERSION__', '1.4.10');

const { state, openModal } = vi.hoisted(() => ({
  state: {
    mcpEnabled: undefined as boolean | undefined,
    mcpSessions: 0,
    mcpServer: undefined as { state: 'failed'; reason: string } | undefined,
    approvals: [] as Array<Record<string, unknown>>,
    operations: [] as Array<Record<string, unknown>>
  },
  openModal: vi.fn()
}));

// The vanilla client `createAppRoot` injects as `deps.trpc`: `currentOperations()` polls through
// it from construction (operations, and the connection tree it joins names from), and so do
// `mcp.getSettings` and the three `themes` reads. None may reach for a sidecar port.
vi.mock('@renderer/platform/client', async () => ({
  trpcClient: {
    operations: {
      listOperations: { query: async () => state.operations },
      cancelTask: { mutate: async () => ({ stopped: true }) }
    },
    // The names come from `profilesQuery`: no profile rows here.
    providerProfiles: (await import('@tests/helpers/client/fakeProfiles')).fakeProfileRoutes(
      () => []
    ),
    mcp: {
      getSettings: {
        query: async () =>
          state.mcpEnabled === undefined
            ? undefined
            : {
                enabled: state.mcpEnabled,
                activeSessions: state.mcpSessions,
                ...(state.mcpServer ? { server: state.mcpServer } : {})
              }
      },
      // The pending badge subscribes the same queue entry the approval spine does. It is gated
      // on `enabled`, so this is only reached once the settings say on.
      listPendingApprovals: { query: async () => state.approvals }
    },
    // ThemeSelector reads `themes.getAll` off the root; the two active reads settle too.
    themes: {
      getAll: { query: async () => [] },
      getActive: { query: async () => null },
      getActiveThemeId: { query: async () => null }
    }
  }
}));

vi.mock('@renderer/workspace/modals/modalSystem', () => ({ useModals: () => ({ openModal }) }));

// None of the three modal components is rendered here.
vi.mock('@renderer/features/modals/system/hotkeysModal', () => ({ HotkeysModal: () => null }));
vi.mock('@renderer/features/modals/system/logsModal', () => ({ LogsModal: () => null }));
vi.mock('@renderer/features/modals/system/mcpModal', () => ({ MCPModal: () => null }));

import { Footer } from '@renderer/features/footer/index';

/**
 * A row the poll reports. `createdAt` is deliberately in the past: the feed's 500ms display
 * gate is measured from it, and a row discovered by the poll is displayed at once anyway —
 * this just keeps the fixture honest about what the sidecar sends.
 */
const anOperation = (over: Record<string, unknown> = {}) => ({
  id: 'op-1',
  kind: 'export',
  title: 'Export orders',
  progress: 40,
  progressDescription: 'Writing rows…',
  status: 'running',
  createdAt: new Date(Date.now() - 60_000).toISOString(),
  connectionId: 'c1',
  cancellable: true,
  ...over
});

/**
 * Renders, then DRAINS the root's in-flight queries inside `act`.
 *
 * Without the drain, every query the footer's tree kicks off would resolve outside `act` and warn,
 * and assertions would race state that had not settled, passing only because `waitFor` retried.
 *
 * `waitForIdle()` returns as soon as nothing is fetching, so this costs nothing on a tree with no
 * pending work. Same idiom as `clusterMonitor.bridge.client.test.tsx`'s `renderMonitor`.
 */
async function renderFooter() {
  const harness = testHarness();
  render(<Footer />, { wrapper: harness.wrapper });
  await act(async () => {
    await harness.root.waitForIdle();
  });
  return harness;
}

const mcpButton = () => screen.getByTestId('footer-mcp-btn');

/** Drawer ids the pill asked for, and the unregister for the fake that records them. */
const drawerOpens: DrawerId[] = [];
const drawerCloses: DrawerId[] = [];
/** What the fake believes is open: `toggle` has to decide from something. */
let drawerStack: DrawerId[] = [];
let unregisterDrawer: (() => void) | undefined;

beforeEach(() => {
  // Module-level service slots and signals outlive a render. The operation feed is the same kind of
  // state: rows one case polled would otherwise still be on screen in the next.
  __resetServicesForTest();
  resetOperationsFeed();
  state.mcpEnabled = undefined;
  state.mcpSessions = 0;
  state.mcpServer = undefined;
  state.approvals = [];
  state.operations = [];
  openModal.mockClear();
  drawerOpens.length = 0;
  drawerCloses.length = 0;
  drawerStack = [];
  // The pill opens a DRAWER, and `deps.drawer` is a published service like `modals`: with nothing
  // registered every open is dropped, which is indistinguishable from a broken handler. It stands
  // in for `DrawerProvider`, so it keeps a stack: the pill TOGGLES, and a fake that forgets the
  // first click would report the second one as another open.
  unregisterDrawer = registerDrawerCommands({
    open: (id) => {
      drawerOpens.push(id);
      if (!drawerStack.includes(id)) drawerStack.push(id);
    },
    close: (id) => {
      drawerCloses.push(id);
      drawerStack = drawerStack.filter((open) => open !== id);
    },
    toggle: (id) => {
      if (drawerStack.includes(id)) {
        drawerCloses.push(id);
        drawerStack = drawerStack.filter((open) => open !== id);
        return;
      }
      drawerOpens.push(id);
      drawerStack.push(id);
    }
  });
});

afterEach(() => {
  // **Unmount BEFORE resetting the module-level signals.** `__resetServicesForTest()` writes
  // `featureVisibility`, `themeList`, `themeIsLoading` and `currentTheme`; `resetOperationsFeed()`
  // writes the feed's map. All five are read through `useSyncExternalStore`, so writing them with
  // the Footer still mounted schedules a real React update outside `act`. RTL's auto-cleanup would
  // unmount, but it is registered at import time and vitest runs `afterEach` hooks in reverse
  // registration order, so it fires *after* this one. Calling `cleanup()` here puts it back in
  // front; RTL's own hook then finds nothing left to do.
  cleanup();
  unregisterDrawer?.();
  unregisterDrawer = undefined;
  __resetServicesForTest();
  resetOperationsFeed();
});

describe('Footer bridge — the controller persists across the hasConnections branch flip', () => {
  it('reuses the same instance and keeps its MCP unread dot across the flip (Phase 4 stage 3)', async () => {
    const harness = testHarness();

    // First branch mounts <Footer/> → constructs the persistent controller.
    const footer1 = harness.root.api.ensureFooter();
    expect(footer1.mcpHasUnread.value).toBe(false);

    // An MCP tool call lights the unread dot.
    harness.events.mcpActivity.emit(anMcpActivity());
    expect(footer1.mcpHasUnread.value).toBe(true);

    // The `hasConnections` branch flips: App.view remounts <Footer/> in the OTHER branch.
    // `ensureFooter` returns the SAME persistent instance, so the dot survives. A controller
    // rebuilt on each mount would reset `mcpHasUnread` to false.
    const footer2 = harness.root.api.ensureFooter();
    expect(footer2).toBe(footer1); // not reconstructed across the flip
    expect(footer2.mcpHasUnread.value).toBe(true); // unread dot survived

    harness.root.dispose();
  });
});

describe('Footer bridge — the MCP pill reflects the olas read', () => {
  it('is inactive while the settings have not arrived', async () => {
    // The read resolves to `undefined`, so the pill stays unlit throughout, and `mcpEnabled` is
    // conservatively false before load, so it promises the setup route like a known-off pill.
    await renderFooter();
    expect(mcpButton()).toHaveAttribute('title', 'AI access is off — click to set it up');
  });

  it('is active when the server says the MCP server is enabled', async () => {
    // Fails with `use(api.mcpEnabled)` dropped: `memo()` bails out when the olas fetch
    // resolves, so the pill claims the server is off for the life of the render.
    state.mcpEnabled = true;

    await renderFooter();

    // The olas fetch resolves a microtask after mount, so the pill lights asynchronously.
    await waitFor(() => expect(mcpButton().className).toContain('footer-btn--active'));
  });

  it('names the connected clients in its tooltip', async () => {
    // The tooltip's middle rung: no approval waiting, but somebody is on the other end.
    state.mcpEnabled = true;
    state.mcpSessions = 2;

    await renderFooter();

    await waitFor(() =>
      expect(mcpButton()).toHaveAttribute('title', 'AI access on — 2 assistants connected over MCP')
    );
  });

  it('is inactive when the server says it is disabled', async () => {
    state.mcpEnabled = false;
    await renderFooter();
    // Both "unloaded" and "disabled" render inactive, so it stays inactive throughout.
    expect(mcpButton()).toHaveAttribute('title', 'AI access is off — click to set it up');
    expect(mcpButton().className).not.toContain('footer-btn--active');
  });
});

describe('Footer bridge — the unread dot', () => {
  it('appears on an mcpActivity event and clears when the drawer is opened', async () => {
    // Enabled, because that is the only state an activity event can arrive in, and it is what sends
    // the pill to the drawer rather than to the settings modal.
    state.mcpEnabled = true;
    const harness = await renderFooter();
    expect(screen.queryByLabelText('New activity')).not.toBeInTheDocument();

    // `act` because the emit starts outside React, which is where it comes from in the app
    // (`serverPush.controller.ts`, on a sidecar push).
    act(() => harness.events.mcpActivity.emit(anMcpActivity()));

    expect(screen.getByLabelText('New activity')).toBeInTheDocument();

    fireEvent.click(mcpButton());

    // Both halves of `onOpenMCP`, in order. The second half is the DRAWER while the server is
    // running; the settings modal is still reachable from the gear inside it.
    expect(screen.queryByLabelText('New activity')).not.toBeInTheDocument();
    expect(drawerOpens).toEqual(['mcp-activity']);
    expect(openModal).not.toHaveBeenCalledWith('mcp', {});
  });
});

describe('Footer bridge — where the pill goes', () => {
  it('opens the settings, not the drawer, while the server could not start', async () => {
    state.mcpEnabled = true;
    state.mcpServer = { state: 'failed', reason: 'Port 27320 is in use or blocked.' };
    await renderFooter();
    await waitFor(() =>
      expect(mcpButton()).toHaveAttribute(
        'title',
        'AI access could not start — click for the reason and Retry'
      )
    );

    fireEvent.click(mcpButton());

    expect(openModal).toHaveBeenCalledWith('mcp', {});
    expect(drawerOpens).toEqual([]);
  });

  it('opens the activity drawer while the server is on', async () => {
    state.mcpEnabled = true;
    await renderFooter();

    fireEvent.click(mcpButton());

    expect(drawerOpens).toEqual(['mcp-activity']);
    expect(openModal).not.toHaveBeenCalledWith('mcp', {});
  });

  it('closes it again on a second click, rather than opening it twice', async () => {
    state.mcpEnabled = true;
    await renderFooter();

    fireEvent.click(mcpButton());
    fireEvent.click(mcpButton());

    // The drawer is docked with no backdrop, so the pill is its only dismissal other than its own
    // header button.
    expect(drawerCloses).toEqual(['mcp-activity']);
    expect(drawerOpens).toEqual(['mcp-activity']);
    expect(openModal).not.toHaveBeenCalledWith('mcp', {});
  });

  /**
   * With the server off the drawer has nothing but a sentence saying so and a button that opens
   * this modal, so routing there would spend the click on a dead end. The only thing anyone can do
   * with MCP off is turn it on.
   */
  it('opens the settings modal while the server is off, not an empty drawer', async () => {
    state.mcpEnabled = false;
    await renderFooter();

    fireEvent.click(mcpButton());

    expect(openModal).toHaveBeenCalledWith('mcp', {});
    expect(drawerOpens).toEqual([]);
  });
});

describe('Footer bridge — the pending-approval badge', () => {
  it('replaces the unread dot with a count, and keeps it after the drawer opens', async () => {
    state.mcpEnabled = true;
    state.approvals = [
      { id: 'ap-1', risk: 'write' },
      { id: 'ap-2', risk: 'write' }
    ];

    const harness = await renderFooter();
    // An activity row would normally light the dot; the badge outranks it.
    act(() => harness.events.mcpActivity.emit(anMcpActivity()));

    await waitFor(() => expect(screen.getByTestId('footer-mcp-pending')).toHaveTextContent('2'));
    expect(screen.queryByLabelText('New activity')).not.toBeInTheDocument();
    expect(mcpButton()).toHaveAttribute('title', 'AI access — 2 waiting for your approval');

    // Opening the drawer clears the DOT, never the count: the approvals are still waiting.
    fireEvent.click(mcpButton());
    expect(screen.getByTestId('footer-mcp-pending')).toHaveTextContent('2');
  });

  it('turns the badge red when any waiting approval is destructive', async () => {
    state.mcpEnabled = true;
    state.approvals = [
      { id: 'ap-1', risk: 'write' },
      { id: 'ap-2', risk: 'destructive' }
    ];

    await renderFooter();

    // The style ATTRIBUTE, not `toHaveStyle`: happy-dom does not resolve a custom property, so
    // the matcher compares `var(--color-error)` against an empty computed value and passes for
    // the warning colour too.
    await waitFor(() =>
      expect(screen.getByTestId('footer-mcp-pending').getAttribute('style')).toContain(
        'background-color: var(--color-error)'
      )
    );
  });
});

/**
 * The footer's opens are REGISTRY opens, under the registry's own keys ('logs', not 'logs-modal').
 * The assertion is the id + props pair the registry resolves, not an element.
 */
describe('Footer bridge — the modal opens go through the registry', () => {
  it.each([
    { name: 'Logs', testId: 'footer-logs-btn', id: 'logs' },
    { name: 'Hotkeys', label: 'View keyboard shortcuts', id: 'hotkeys' }
  ])('$name opens $id', async ({ testId, label, id }) => {
    await renderFooter();

    fireEvent.click(testId ? screen.getByTestId(testId) : screen.getByTitle(label as string));

    expect(openModal).toHaveBeenCalledWith(id, {});
  });
});

describe('Footer bridge — the debloater is live', () => {
  it('drops an item the user hides, without a remount', async () => {
    // Fails with `use(api.footerVisible)` or its `useMemo` dep removed: the whole status
    // bar freezes at its construction-time visibility.
    await renderFooter();
    expect(screen.getByTestId('footer-logs-btn')).toBeInTheDocument();

    act(() => publishFeatureVisibility({ 'footer.logs': false }));

    expect(screen.queryByTestId('footer-logs-btn')).not.toBeInTheDocument();
    // …and back again, since the map is what moved rather than the component.
    act(() => publishFeatureVisibility({}));
    expect(screen.getByTestId('footer-logs-btn')).toBeInTheDocument();
  });

  it('draws no progress divider while no operation is listed', async () => {
    await renderFooter();
    expect(screen.getByRole('contentinfo').querySelectorAll('.w-px')).toHaveLength(0);
  });

  it('drops the progress divider with the middle group', async () => {
    // The divider rule has a truth table in the controller test; this one only proves the
    // derived boolean reaches the DOM. The divider needs a listed operation on its left.
    state.operations = [anOperation()];
    await renderFooter();
    await waitFor(() => screen.getByText('1 operation'));
    const dividers = () => screen.getByRole('contentinfo').querySelectorAll('.w-px');
    expect(dividers()).toHaveLength(1);

    act(() =>
      publishFeatureVisibility({
        'footer.hotkeys': false,
        'footer.themeSelector': false,
        'footer.zoom': false,
        'footer.logs': false,
        'footer.mcp': false
      })
    );

    expect(dividers()).toHaveLength(0);
  });
});

describe('Footer bridge — the operations popover', () => {
  it('opens on the indicator and closes on a click outside', async () => {
    state.operations = [anOperation()];
    await renderFooter();

    const indicator = await waitFor(() => screen.getByText('1 operation'));
    fireEvent.click(indicator);
    expect(screen.getByRole('dialog', { name: 'Current operations' })).toBeInTheDocument();

    // The listener the bridge attaches: `mousedown`, not `click`, and only while open.
    fireEvent.mouseDown(document.body);

    expect(screen.queryByRole('dialog', { name: 'Current operations' })).not.toBeInTheDocument();
  });

  it('ignores a mousedown inside the popover', async () => {
    state.operations = [anOperation(), anOperation({ id: 'op-2', title: 'Import users' })];
    await renderFooter();

    // Pluralised label, and the running count the popover header shows.
    const indicator = await waitFor(() => screen.getByText('2 operations'));
    fireEvent.click(indicator);
    const popover = screen.getByRole('dialog', { name: 'Current operations' });
    expect(popover).toHaveTextContent('2 running');

    fireEvent.mouseDown(popover);

    expect(screen.getByRole('dialog', { name: 'Current operations' })).toBeInTheDocument();
  });

  it('closes on Escape from the popover, and returns focus to the indicator', async () => {
    state.operations = [anOperation()];
    await renderFooter();

    const indicator = await waitFor(() => screen.getByText('1 operation'));
    fireEvent.click(indicator);
    const popover = screen.getByRole('dialog', { name: 'Current operations' });

    fireEvent.keyDown(popover, { key: 'Escape' });

    expect(screen.queryByRole('dialog', { name: 'Current operations' })).not.toBeInTheDocument();
    expect(document.activeElement).toBe(indicator.closest('button'));
  });

  it('leaves an Escape that belongs to something on top of it alone', async () => {
    // A modal or the command palette, opened by keyboard while the popover is still expanded:
    // its Escape must not dismiss both and drag focus down to the footer. The listener is on
    // `document`, so the only thing separating the two is where the keystroke came from.
    state.operations = [anOperation()];
    await renderFooter();

    const indicator = await waitFor(() => screen.getByText('1 operation'));
    fireEvent.click(indicator);

    const overlay = document.createElement('input');
    document.body.appendChild(overlay);
    overlay.focus();
    fireEvent.keyDown(overlay, { key: 'Escape' });

    expect(screen.getByRole('dialog', { name: 'Current operations' })).toBeInTheDocument();
    expect(document.activeElement).toBe(overlay);
    overlay.remove();
  });
});
