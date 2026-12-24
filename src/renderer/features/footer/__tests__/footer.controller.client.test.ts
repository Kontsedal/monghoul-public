/**
 * Controller tests on the olas harness: the fakes are a plain object, with no `vi.mock` of
 * sub-controllers, the modal system, the tRPC proxy or the modal components.
 *
 * Three things to know before changing anything here:
 *
 * 1. **The fakes read signals**, so flipping `visibility` *after* construction is what proves the
 *    controller tracks them rather than snapshotting. Half of these cases exist only for that.
 * 2. **`currentOperations()` subscribes to `operationsQuery` and the connection tree at
 *    construction**, so every `setup()` needs fake timers plus an `operations.listOperations` and
 *    the profile routes. The poll's own behavior lives in
 *    `currentOperations.controller.client.test.ts`.
 * 3. **The three modal opens are not here.** They are the bridge's (eager JSX and a verbatim id
 *    each) and are covered by `footer.bridge.client.test.tsx` through the real `ModalProvider`. What the
 *    controller owns of that flow is `clearMcpUnread()` and `toggleActivityDrawer()`, which is a
 *    `deps.drawer` command rather than a modal.
 */
import { createEmitter, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { resetOperationsFeed } from '@renderer/data/operationsFeed';
import {
  type MCPSettings,
  mcpPendingApprovalsQuery,
  mcpSettingsQuery
} from '@renderer/data/queries/mcp';
import { footerController } from '@renderer/features/footer/footer.controller';
import type { OperationInfo } from '@shared/operations';
import { fakeProfileRoutes } from '@tests/helpers/client/fakeProfiles';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.stubGlobal('__APP_VERSION__', '1.4.10');

const FOOTER_FEATURES = [
  'footer.taskProgress',
  'footer.hotkeys',
  'footer.themeSelector',
  'footer.zoom',
  'footer.logs',
  'footer.mcp'
] as const;

type FooterFeature = (typeof FOOTER_FEATURES)[number];

interface SetupOptions {
  /** Hidden features, as `FeatureVisibilityContext` stores them: an explicit `false`. */
  visibility?: Partial<Record<FooterFeature, boolean>>;
  /** What `operations.listOperations` answers. None when absent. */
  operations?: OperationInfo[];
}

function setup(opts: SetupOptions = {}) {
  const visibility = signal<Record<string, boolean>>({ ...(opts.visibility ?? {}) });
  const mcpActivity = createEmitter();
  /** The open drawer stack, as `DrawerService` exposes it — reactive, so an open re-runs. */
  const openDrawers = signal<string[]>([]);
  const approvalFetches: number[] = [];

  const deps = {
    trpc: {
      operations: {
        listOperations: { query: async () => opts.operations ?? [] },
        cancelTask: { mutate: async () => ({ stopped: true }) }
      },
      // `currentOperations()` joins each row with its connection's name.
      providerProfiles: fakeProfileRoutes(() => []),
      // The pill's olas `mcp.getSettings` read; tests drive it via
      // `mcpSettingsQuery.setData`, so the construction fetcher just resolves to "unloaded".
      mcp: {
        getSettings: { query: async () => undefined },
        // The pending badge's read. Driven through the cache like the settings one; the
        // fetcher only records that the gate let it through.
        listPendingApprovals: {
          query: async () => {
            approvalFetches.push(1);
            return [];
          }
        }
      }
    },
    events: { mcpActivity },
    features: {
      // `!== false` rather than `=== true`: only an explicit `false` hides.
      isVisible: (id: string) => visibility.value[id] !== false,
      setVisible: vi.fn()
    },
    drawer: {
      // Reactive, as the real service is: the unread-clear effect reads `isOpen` through a
      // `computed`, and a static `false` would make that effect untestable.
      isOpen: (id: string) => openDrawers.value.includes(id),
      openDrawers: () => openDrawers.value,
      open: (id: string) => openDrawers.set([...openDrawers.value, id]),
      close: (id: string) => openDrawers.set(openDrawers.value.filter((d) => d !== id)),
      toggle: (id: string) =>
        openDrawers.set(
          openDrawers.value.includes(id)
            ? openDrawers.value.filter((d) => d !== id)
            : [...openDrawers.value, id]
        )
    },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => 0
  } as unknown as Record<string, unknown>;

  const c = createTestController(footerController, { deps: deps as never, props: undefined });

  return {
    c,
    mcpActivity,
    openDrawers,
    approvalFetches,
    hide: (id: FooterFeature) => visibility.set({ ...visibility.value, [id]: false }),
    show: (id: FooterFeature) => {
      const next = { ...visibility.value };
      delete next[id];
      visibility.set(next);
    }
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  resetOperationsFeed();
});

describe('footerController — initial state', () => {
  it('exposes both composables and the cold-boot defaults', () => {
    const { c } = setup();

    // `currentOperations` and `appInfo` are plain composables over the same ctx, so their
    // apis are simply present rather than mocked in.
    expect(c.api.currentOperations.runningCount.value).toBe(0);
    expect(c.api.appInfo.version).toBe('1.4.10');

    expect(c.api.mcpEnabled.value).toBe(false);
    expect(c.api.mcpHasUnread.value).toBe(false);

    c.dispose();
  });

  it('shows every footer item when nothing is hidden', () => {
    const { c } = setup();

    expect(c.api.footerVisible.value).toEqual({
      currentOperations: true,
      hotkeys: true,
      themeSelector: true,
      zoom: true,
      logs: true,
      mcp: true
    });

    c.dispose();
  });
});

describe('footerController — the MCP pill', () => {
  it('is off until the settings arrive', () => {
    // The conservative default: a cold boot never claims a server is running, so an
    // unresolved `mcp.getSettings` read leaves the pill unlit.
    const { c } = setup();
    expect(c.api.mcpEnabled.value).toBe(false);

    c.dispose();
  });

  it('tracks the olas settings read', () => {
    const { c } = setup();

    mcpSettingsQuery.setData(() => ({ enabled: true }) as MCPSettings);
    expect(c.api.mcpEnabled.value).toBe(true);

    mcpSettingsQuery.setData(() => ({ enabled: false }) as MCPSettings);
    expect(c.api.mcpEnabled.value).toBe(false);

    c.dispose();
  });

  it('says failed while on with a server that could not start, and only then', () => {
    const { c } = setup();

    mcpSettingsQuery.setData(() => ({ enabled: true }) as MCPSettings);
    expect(c.api.mcpFailed.value).toBe(false);
    mcpSettingsQuery.setData(
      () => ({ enabled: true, server: { state: 'failed', reason: 'No port.' } }) as MCPSettings
    );
    expect(c.api.mcpFailed.value).toBe(true);
    mcpSettingsQuery.setData(
      () => ({ enabled: true, server: { state: 'running', port: 1 } }) as MCPSettings
    );
    expect(c.api.mcpFailed.value).toBe(false);

    c.dispose();
  });

  it('lights the unread dot on an mcpActivity event', () => {
    const { c, mcpActivity } = setup();
    expect(c.api.mcpHasUnread.value).toBe(false);

    mcpActivity.emit();

    expect(c.api.mcpHasUnread.value).toBe(true);
    c.dispose();
  });

  it('stays lit across repeat activity, and clears on request', () => {
    const { c, mcpActivity } = setup();

    mcpActivity.emit();
    mcpActivity.emit();
    expect(c.api.mcpHasUnread.value).toBe(true);

    // What the bridge's `onOpenMCP` calls before opening the modal.
    c.api.clearMcpUnread();

    expect(c.api.mcpHasUnread.value).toBe(false);
    c.dispose();
  });

  /**
   * An event that arrives while the panel it belongs to is OPEN is one the user is watching go
   * by. Lighting the dot for it would leave a marker that can only be cleared by closing and
   * reopening the drawer it is already in.
   */
  it('does not light the dot for activity that arrives with the drawer open', () => {
    const { c, mcpActivity, openDrawers } = setup();
    openDrawers.set(['mcp-activity']);

    mcpActivity.emit();
    expect(c.api.mcpHasUnread.value).toBe(false);

    // Closed again, the next event marks as before.
    openDrawers.set([]);
    mcpActivity.emit();
    expect(c.api.mcpHasUnread.value).toBe(true);

    c.dispose();
  });

  it('stops listening once disposed', () => {
    // The Footer is rebuilt when `app.view.tsx` flips layout branches, so a leaked
    // subscription would light the dot on a controller nothing renders.
    const { c, mcpActivity } = setup();
    c.dispose();

    mcpActivity.emit();

    expect(c.api.mcpHasUnread.value).toBe(false);
  });
});

describe('footerController — the pending-approval badge', () => {
  it('counts the queue and reports whether any of it is destructive', () => {
    const { c } = setup();
    expect(c.api.mcpPendingCount.value).toBe(0);
    expect(c.api.mcpPendingDestructive.value).toBe(false);

    // The gate first: a DETACHED subscription reads nothing, cache or not, which is what makes
    // "MCP off ⇒ no badge" true rather than merely unfetched.
    mcpSettingsQuery.setData(() => ({ enabled: true }) as MCPSettings);
    mcpPendingApprovalsQuery.setData(
      () =>
        [
          { id: 'a', risk: 'write' },
          { id: 'b', risk: 'write' }
        ] as never
    );
    expect(c.api.mcpPendingCount.value).toBe(2);
    expect(c.api.mcpPendingDestructive.value).toBe(false);

    mcpPendingApprovalsQuery.setData(
      () =>
        [
          { id: 'a', risk: 'write' },
          { id: 'b', risk: 'destructive' }
        ] as never
    );
    expect(c.api.mcpPendingDestructive.value).toBe(true);

    c.dispose();
  });

  it('holds no approvals subscription while MCP is off', async () => {
    // A Footer with the server off must not poll a queue every 15s for a surface that cannot
    // exist.
    const off = setup();
    await vi.advanceTimersByTimeAsync(0);
    expect(off.approvalFetches).toHaveLength(0);
    off.c.dispose();
  });
});

describe('footerController — the activity drawer', () => {
  it('opens the drawer on request, and the open clears the unread dot', () => {
    // The dot is cleared by an EFFECT on the drawer's open state rather than by the pill's
    // handler, so every way in clears it — the pill, a card's Details, the overflow row.
    const { c, mcpActivity, openDrawers } = setup();
    mcpActivity.emit();
    expect(c.api.mcpHasUnread.value).toBe(true);

    c.api.toggleActivityDrawer();

    expect(openDrawers.value).toEqual(['mcp-activity']);
    expect(c.api.mcpHasUnread.value).toBe(false);

    c.dispose();
  });

  it('closes it on a second call, and the dot can light again afterwards', () => {
    const { c, mcpActivity, openDrawers } = setup();

    c.api.toggleActivityDrawer();
    c.api.toggleActivityDrawer();

    expect(openDrawers.value).toEqual([]);

    // The half that makes closing more than cosmetic: activity arriving while the drawer is
    // open is activity the user is watching, so it lights nothing. Once closed, it must again.
    mcpActivity.emit();
    expect(c.api.mcpHasUnread.value).toBe(true);

    c.dispose();
  });

  it('clears the dot when the drawer is opened by something else', () => {
    const { c, mcpActivity, openDrawers } = setup();
    mcpActivity.emit();

    // A corner card's Details button, in effect.
    openDrawers.set(['mcp-activity']);

    expect(c.api.mcpHasUnread.value).toBe(false);

    // And a DIFFERENT drawer opening must not: the effect reads its own id through a
    // `computed`, which is what keeps the theme editor out of this.
    openDrawers.set([]);
    mcpActivity.emit();
    openDrawers.set(['theme-editor']);
    expect(c.api.mcpHasUnread.value).toBe(true);

    c.dispose();
  });
});

describe('footerController — debloater visibility', () => {
  it('hides only what is explicitly hidden', () => {
    const { c } = setup({ visibility: { 'footer.logs': false, 'footer.mcp': false } });

    expect(c.api.footerVisible.value.logs).toBe(false);
    expect(c.api.footerVisible.value.mcp).toBe(false);
    expect(c.api.footerVisible.value.hotkeys).toBe(true);

    c.dispose();
  });

  it('tracks a toggle made after construction', () => {
    const { c, hide, show } = setup();
    expect(c.api.footerVisible.value.themeSelector).toBe(true);

    hide('footer.themeSelector');
    expect(c.api.footerVisible.value.themeSelector).toBe(false);

    show('footer.themeSelector');
    expect(c.api.footerVisible.value.themeSelector).toBe(true);

    c.dispose();
  });

  /**
   * `footer.zoom` hides the SEGMENT only. The zoom controller is a child of the ROOT
   * (`app.ensureZoom()`), so hiding this cannot take the keyboard or ctrl+scroll path with
   * it — which is the whole reason it is not a Footer child. Nothing here can observe the
   * root's tree; what it pins is that this controller's involvement stops at the flag.
   */
  it('hides the zoom segment without owning the zoom controller', () => {
    const { c, hide } = setup();
    expect(c.api.footerVisible.value.zoom).toBe(true);

    hide('footer.zoom');

    expect(c.api.footerVisible.value.zoom).toBe(false);
    expect(Object.keys(c)).not.toContain('ensureZoom');

    c.dispose();
  });
});

/**
 * The progress divider needs a visible item on BOTH sides: the progress group and the MIDDLE
 * group (hotkeys / theme / zoom / logs / MCP). Every row below fails if that reverts to a rule
 * that reads only one side. The progress group draws nothing with no operation listed, so the
 * table runs with one operation, and the cases after it run with none.
 */
describe('footerController — the progress divider', () => {
  const only = (...visible: FooterFeature[]) => {
    const map: Partial<Record<FooterFeature, boolean>> = {};
    for (const id of FOOTER_FEATURES) if (!visible.includes(id)) map[id] = false;
    return map;
  };

  /** A running export, old enough at `now() === 0` to pass the feed's 500ms display gate. */
  const RUNNING: OperationInfo = {
    id: 'op-1',
    kind: 'export',
    status: 'running',
    progress: 40,
    title: 'Export orders',
    progressDescription: 'Writing rows',
    createdAt: new Date(-1000).toISOString(),
    cancellable: true
  };

  /** Let the operations read resolve and reach the feed. */
  const listed = () => vi.advanceTimersByTimeAsync(0);

  it.each([
    { name: 'everything visible', visible: [...FOOTER_FEATURES], progress: true },
    { name: 'nothing visible', visible: [], progress: false },
    {
      name: 'progress + middle only',
      visible: ['footer.taskProgress', 'footer.logs'] as FooterFeature[],
      progress: true
    },
    {
      name: 'progress alone',
      visible: ['footer.taskProgress'] as FooterFeature[],
      progress: false
    },
    {
      name: 'middle alone',
      visible: ['footer.hotkeys'] as FooterFeature[],
      progress: false
    },
    {
      // The zoom control is in the middle group, so it counts towards the divider the same way the
      // four before it do: a row that fails if it is left out of `middleVisible`.
      name: 'progress + zoom only',
      visible: ['footer.taskProgress', 'footer.zoom'] as FooterFeature[],
      progress: true
    }
  ])('$name → progress $progress', async ({ visible, progress }) => {
    const { c } = setup({ visibility: only(...visible), operations: [RUNNING] });
    await listed();

    expect(c.api.showProgressDivider.value).toBe(progress);

    c.dispose();
  });

  it('re-derives when a toggle empties the middle group', async () => {
    const { c, hide } = setup({
      visibility: only('footer.taskProgress', 'footer.logs'),
      operations: [RUNNING]
    });
    await listed();
    expect(c.api.showProgressDivider.value).toBe(true);

    hide('footer.logs');

    expect(c.api.showProgressDivider.value).toBe(false);
    c.dispose();
  });

  it('draws no divider while no operation is listed', async () => {
    const { c } = setup();
    await listed();

    expect(c.api.footerVisible.value.currentOperations).toBe(true);
    expect(c.api.showProgressDivider.value).toBe(false);
    c.dispose();
  });

  it('draws the divider once an operation is listed', async () => {
    const { c } = setup({ operations: [RUNNING] });
    await listed();

    expect(c.api.currentOperations.operations.value).toHaveLength(1);
    expect(c.api.showProgressDivider.value).toBe(true);
    c.dispose();
  });

  it('draws no divider when the user hides the operations area', async () => {
    const { c, hide } = setup({ operations: [RUNNING] });
    await listed();
    expect(c.api.showProgressDivider.value).toBe(true);

    hide('footer.taskProgress');

    expect(c.api.showProgressDivider.value).toBe(false);
    c.dispose();
  });
});

/**
 * The Footer owns the theme dropdown. The view reaches the accessor through `useRoot()`, so its
 * JSX stays a bare `<ThemeSelector />` and the Footer owns the lifetime.
 *
 * The view still unmounts with the `footer.themeSelector` debloater toggle; the controller does
 * not, which is the case below.
 */
describe('footerController — the ThemeSelector child (Phase 7a)', () => {
  it('constructs it lazily, and only once', () => {
    const { c } = setup();

    expect(c.api.ensureThemeSelector.peek()).toBeNull();

    const first = c.api.ensureThemeSelector();
    const second = c.api.ensureThemeSelector();

    expect(second).toBe(first);
    c.dispose();
  });

  it('survives the debloater hiding and re-showing the selector', () => {
    const { c, hide, show } = setup();
    const before = c.api.ensureThemeSelector();
    before.isOpen.set(true);

    // The toggle unmounts the VIEW; the controller is the Footer's and stays put.
    hide('footer.themeSelector');
    expect(c.api.footerVisible.value.themeSelector).toBe(false);
    show('footer.themeSelector');

    expect(c.api.ensureThemeSelector()).toBe(before);
    c.dispose();
  });
});
