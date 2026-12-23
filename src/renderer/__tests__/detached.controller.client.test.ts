/**
 * Controller tests for `detachedController` — the minimal root a
 * detached window builds instead of the full `appController`. Same
 * `createTestController` + plain-fake-deps harness as `app.controller.client.test.ts`.
 *
 * What this file gates:
 *  - a null `deps.detachedTabId` throws at construction (a wiring mistake is loud);
 *  - the owned tab's record is read via `tabGetQuery` and exposed on `record`;
 *  - the single-member `tabs` collection is keyed by the tab id and dispatched by the
 *    record's `type` — so `useTabMember` attaches to it exactly as under the main root;
 *  - `detachedWindowId` derives from `getShell().windows` (a detached tab has no
 *    `tabMeta`, so the id comes from `windows[]`, not the panel projection).
 *
 * A `markdown` tab is used deliberately: its member is the light `tabRecordController`
 * (one `createQuery(ctx, tabGetQuery)`), so the collection can be exercised without the full
 * `queryTabController` dependency surface.
 */

import { createTestController } from '@kontsedal/olas-core/testing';
import { detachedController } from '@renderer/detached.controller';
import { ZOOM_KEY } from '@renderer/features/footer/components/zoom/zoom.constants';
import { createAppEvents } from '@renderer/platform/events';
import { createCommandPort } from '@renderer/workspace/providers/commandPort';
import type { Tab, WorkspaceShell } from '@shared/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const RECORD: Tab = {
  id: 'md',
  type: 'markdown',
  title: 'Notes',
  content: '# hello',
  order: 0,
  active: false
} as Tab;

const SHELL: WorkspaceShell = {
  windows: [
    { id: 'main', type: 'main', layout: { type: 'panel', panelId: 'p1' } },
    { id: 'win-md', type: 'detached', tabId: 'md' }
  ],
  panels: {},
  activePanelId: 'p1',
  version: 1,
  tabMeta: {}
};

/** Flush the microtask(s) the async `tab.get` / `getShell` fetches settle on. */
const flush = () => new Promise((r) => setTimeout(r, 0));

/**
 * Each tRPC procedure a detached window with a markdown tab reaches: the tab, the shell, the
 * profiles, the theme and `uiState` reads, the MCP settings of the activity child, and the one SSE
 * stream. No `monitoring.*` read and no sidebar read is in the list.
 */
const DETACHED_READS = [
  'mcp.getSettings.query',
  'providerProfiles.list.query',
  'system.onTaskEvent.subscribe',
  'tab.get.query',
  'themes.getActive.query',
  'themes.getActiveThemeId.query',
  'themes.getAll.query',
  'uiState.getAutoUpdateEnabled.query',
  'uiState.getDateDisplayFormat.query',
  'uiState.getDismissedTips.query',
  'uiState.getFeatureVisibility.query',
  'uiState.getKeybindingOverrides.query',
  'uiState.getTipsEnabled.query',
  'workspace.getShell.query'
];

/**
 * A tRPC client that records the path of each call, and answers it from `known` when `known` has
 * the procedure. A call with no fake records its path too: a subscription answers a handle, and a
 * query or a mutation fails. So the record names each procedure the window reaches, the SSE
 * stream (`system.onTaskEvent.subscribe`) and a monitor's `monitoring.*` reads included.
 */
function recordingTrpc(known: unknown, calls: string[]): unknown {
  const node = (path: string[], target: unknown): unknown =>
    new Proxy(() => {}, {
      get: (_fn, key) => {
        if (typeof key !== 'string' || key === 'then') return undefined;
        const next =
          target !== null && (typeof target === 'object' || typeof target === 'function')
            ? (target as Record<string, unknown>)[key]
            : undefined;
        return node([...path, key], next);
      },
      apply: (_fn, _this, args: unknown[]) => {
        calls.push(path.join('.'));
        if (typeof target === 'function') return target(...args);
        if (path.at(-1) === 'subscribe') return { unsubscribe: () => {} };
        return Promise.reject(new Error(`no fake for ${path.join('.')}`));
      }
    });
  return node([], known);
}

function setup(
  detachedTabId: string | null,
  opts: {
    record?: Tab;
    shell?: WorkspaceShell;
    /** What `localStorage` already holds for the interface zoom level. */
    storedZoom?: string;
    /** When set, every tRPC call is recorded here by its path. */
    calls?: string[];
  } = {}
) {
  /**
   * `main.tsx` mounts `ServerHealthBanner` in EVERY window, so this root owns one
   * too and its probe loop reads `deps.health.ping`.
   */
  const ping = vi.fn(async (_timeoutMs: number) => true);

  /**
   * The zoom child reads all three of these at construction, and `setZoom` is the whole of its
   * observable output — one entry per level write, the first being the apply of the stored level
   * as the window opens.
   */
  const zooms: number[] = [];
  // The leave guard: the markdown lane saves through `setContent`.
  const setContent = vi.fn(async (_vars: unknown): Promise<unknown> => undefined);
  const reattachTab = vi.fn(
    async (_vars: unknown): Promise<unknown> => ({
      closedWindowId: 'win-md'
    })
  );
  const toast = { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() };
  const kvStore = new Map<string, string>(opts.storedZoom ? [[ZOOM_KEY, opts.storedZoom]] : []);

  /** The pending grid edits' question: what it answers next. */
  const confirm = { ask: vi.fn(async (_o: unknown) => true) };
  const deps = {
    commands: createCommandPort(),
    confirm,
    detachedTabId,
    events: createAppEvents(),
    health: { ping, onServerStopped: () => () => {} },
    kv: {
      get: (key: string) => kvStore.get(key) ?? null,
      set: (key: string, value: string | null) => {
        if (value === null) kvStore.delete(key);
        else kvStore.set(key, value);
      }
    },
    platform: {
      isMac: () => false,
      setZoom: async (level: number) => {
        zooms.push(level);
      },
      requestAttention: async () => {}
    },
    // The MCP activity child reads whether its drawer is open.
    drawer: { isOpen: () => false, openDrawers: () => [], open: vi.fn(), close: vi.fn() },
    now: () => 1_700_000_000_000,
    keybindings: { overrides: () => ({}) },
    toast,
    // The command owner registers its lanes with the close path.
    pendingWrites: { register: () => () => {} },
    trpc: {
      tab: {
        get: { query: vi.fn(async () => opts.record) },
        setContent: { mutate: setContent },
        setCode: { mutate: vi.fn(async () => ({ status: 'missing' })) }
      },
      window: { reattachTab: { mutate: reattachTab } },
      workspace: { getShell: { query: vi.fn(async () => opts.shell) } }
    }
  } as unknown as Record<string, unknown>;

  if (opts.calls) deps['trpc'] = recordingTrpc(deps['trpc'], opts.calls);

  // The olas 1.x root handle is frozen, so the test spies travel beside it, not on it.
  const c = createTestController(detachedController, { deps: deps as never, props: undefined });
  return {
    api: c.api,
    dispose: () => c.dispose(),
    ping,
    zooms,
    deps,
    toast,
    confirm,
    setContent,
    reattachTab
  };
}

describe('detachedController — construction guard', () => {
  it('throws when deps.detachedTabId is null', () => {
    expect(() => setup(null)).toThrow(/detachedTabId is required/);
  });
});

describe('detachedController — the owned tab', () => {
  it('exposes the tab record read via tabGetQuery', async () => {
    const c = setup('md', { record: RECORD, shell: SHELL });
    expect(c.api.record.value).toBeUndefined();
    expect(c.api.isRecordLoading.value).toBe(true);

    await flush();

    expect(c.api.record.value).toEqual(RECORD);
    expect(c.api.isRecordLoading.value).toBe(false);
    c.dispose();
  });

  it('builds a single collection member keyed by the tab id and dispatched by type', async () => {
    const c = setup('md', { record: RECORD, shell: SHELL });
    expect(c.api.tabs.items.value).toHaveLength(0);

    await flush();
    await flush();

    const items = c.api.tabs.items.value;
    expect(items).toHaveLength(1);
    expect(items[0]?.key).toBe('md');
    // markdown ⇒ the shared tabRecordController member, which exposes `.tab`.
    expect(items[0]?.api).toHaveProperty('tab');
    c.dispose();
  });

  it("installs this window's command port before its member, so the member saves through it", async () => {
    const c = setup('md', { record: RECORD, shell: SHELL });
    await flush();
    await flush();
    const member = c.api.tabs.items.value[0]?.api as { saveContent: (text: string) => void };
    member.saveContent('# new');
    await (c.deps['commands'] as ReturnType<typeof createCommandPort>).saveLanes().flush('md');
    const trpc = c.deps['trpc'] as { tab: { setContent: { mutate: ReturnType<typeof vi.fn> } } };
    expect(trpc.tab.setContent.mutate).toHaveBeenCalledWith({ id: 'md', content: '# new' });
    c.dispose();
  });

  it('moves the tab back only after its text is saved; a failed save keeps it here', async () => {
    const c = setup('md', { record: RECORD, shell: SHELL });
    await flush();
    await flush();
    const member = c.api.tabs.items.value[0]?.api as { saveContent: (text: string) => void };
    c.setContent.mockRejectedValue(new Error('disk full'));
    member.saveContent('# edited here');
    expect(await c.api.reattach()).toBeNull();
    expect(c.toast.error).toHaveBeenCalledWith('The tab was not moved back', {
      detail: 'The text could not be saved'
    });
    expect(c.reattachTab).not.toHaveBeenCalled();
    expect(await c.api.beforeClose()).toBe(false);
    expect(c.toast.error).toHaveBeenCalledWith('The window was not closed', {
      detail: 'The text could not be saved'
    });

    c.setContent.mockResolvedValue(undefined);
    expect(await c.api.beforeClose()).toBe(true);
    expect(await c.api.reattach()).toBe('win-md');
    expect(c.reattachTab).toHaveBeenCalledWith({ tabId: 'md' });
    c.dispose();
  });

  it('a reattach and a window close ask with pending grid edits', async () => {
    const c = setup('md', { record: RECORD, shell: SHELL });
    await flush();
    const commands = c.deps['commands'] as ReturnType<typeof createCommandPort>;
    const discard = vi.fn();
    commands.pendingEdits().register('md', { count: () => 1, busy: () => false, discard });
    c.confirm.ask.mockResolvedValueOnce(false);
    expect(await c.api.reattach()).toBeNull();
    expect(c.reattachTab).not.toHaveBeenCalled();
    c.confirm.ask.mockResolvedValueOnce(false);
    expect(await c.api.beforeClose()).toBe(false);
    expect(c.confirm.ask).toHaveBeenCalledTimes(2);
    expect(discard).not.toHaveBeenCalled();
    expect(await c.api.beforeClose()).toBe(true);
    expect(discard).toHaveBeenCalledTimes(1);
    c.dispose();
  });

  it('a reattach the sidecar refuses keeps the tab here and answers null', async () => {
    const c = setup('md', { record: RECORD, shell: SHELL });
    await flush();
    c.reattachTab.mockRejectedValueOnce(new Error('refused'));
    await expect(c.api.reattach()).resolves.toBeNull();
    c.dispose();
  });

  it('Ctrl+K builds one palette child of this window, and nothing of the main window', async () => {
    const c = setup('md', { record: RECORD, shell: SHELL });
    await flush();
    const palette = c.api.ensureCommandPalette();
    expect(c.api.ensureCommandPalette()).toBe(palette);
    expect(c.api).not.toHaveProperty('sidebar');
    expect(c.api).not.toHaveProperty('ensureSidebar');
    expect(c.api.tabs.items.value).toHaveLength(1);
    // Its Run action is this window's own.
    expect(c.api.runs()).toBe(c.api.runs());
    c.dispose();
  });

  /**
   * The detached root builds one tab, one SSE stream and the services its window needs, and no
   * sidebar or monitor. The window's views attach each child, some more than one time, and the
   * recorded tRPC calls must name only the listed reads.
   */
  it('builds one tab, one SSE stream and the listed reads, and no sidebar or monitor', async () => {
    const calls: string[] = [];
    const c = setup('md', { record: RECORD, shell: SHELL, calls });
    await flush();
    // What `DetachedWindow` and the views it mounts attach, each one two times.
    for (let i = 0; i < 2; i += 1) {
      c.api.ensureServerPush();
      c.api.ensureServerHealthBanner();
      c.api.ensureMcpActivity();
      c.api.ensureZoom();
    }
    await flush();
    await flush();

    expect(c.api.tabs.items.value).toHaveLength(1);
    expect(calls.filter((path) => path === 'system.onTaskEvent.subscribe')).toHaveLength(1);
    expect(calls.filter((path) => /^(monitoring|sidebar|connectionTree)\./.test(path))).toEqual([]);
    expect([...new Set(calls)].sort()).toEqual(DETACHED_READS);
    c.dispose();
  });

  // `serverPush.controller.ts`'s poisoning gate reads `tabGetQuery.peek(tabId)`, so the root
  // carries no `hasBeenActive` shim.
});

describe('detachedController — this window id', () => {
  it('derives detachedWindowId from getShell().windows', async () => {
    const c = setup('md', { record: RECORD, shell: SHELL });
    expect(c.api.detachedWindowId.value).toBeNull();

    await flush();

    expect(c.api.detachedWindowId.value).toBe('win-md');
    c.dispose();
  });

  it('is null when no detached window matches the owned tab', async () => {
    const shellNoMatch: WorkspaceShell = { ...SHELL, windows: [SHELL.windows[0]!] };
    const c = setup('md', { record: RECORD, shell: shellNoMatch });

    await flush();

    expect(c.api.detachedWindowId.value).toBeNull();
    c.dispose();
  });

  it('reads the window as closed only once a loaded shell lacks it', async () => {
    const open = setup('md', { record: RECORD, shell: SHELL });
    // Not loaded yet: not closed.
    expect(open.api.windowClosed.value).toBe(false);
    await flush();
    expect(open.api.windowClosed.value).toBe(false);
    open.dispose();

    const shellNoMatch: WorkspaceShell = { ...SHELL, windows: [SHELL.windows[0]!] };
    const gone = setup('md', { record: RECORD, shell: shellNoMatch });
    await flush();
    expect(gone.api.windowClosed.value).toBe(true);
    gone.dispose();
  });
});

/**
 * A detached window owns its own health banner.
 *
 * `ServerHealthBanner` is mounted by `main.tsx`, outside `App`, so it exists in every webview;
 * each window has its own root and its own probe loop. That is why the accessor is on BOTH roots
 * under the same name: `serverHealthBanner` does `useRoot<AppApi>()` and must find it
 * whichever root its window built.
 */
describe('detachedController — the health banner child (Phase 7a)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('exposes the same accessor the main root does, lazily', async () => {
    const c = setup('md', { record: RECORD, shell: SHELL });

    expect(typeof c.api.ensureServerHealthBanner).toBe('function');
    expect(c.api.ensureServerHealthBanner.peek()).toBeNull();

    // Nothing probes until the banner's view attaches.
    await vi.advanceTimersByTimeAsync(20_000);
    expect(c.ping).not.toHaveBeenCalled();
    c.dispose();
  });

  it('runs its own probe loop once attached', async () => {
    const c = setup('md', { record: RECORD, shell: SHELL });

    c.api.ensureServerHealthBanner();
    await vi.advanceTimersByTimeAsync(10_000);

    expect(c.ping).toHaveBeenCalledTimes(1);
    c.dispose();
  });
});

/**
 * Interface zoom in a detached window. `setZoom` is per-webview, and the only caller of
 * `useZoom()` is `useAppController.tsx`, which a detached window never loads. So the detached root
 * must own the zoom child, or a user at 125% would detach a tab and get a window at 100% with no
 * way to change it.
 */
describe('detachedController — the zoom child', () => {
  it('exposes the same accessor the main root does, lazily', () => {
    const c = setup('md', { record: RECORD, shell: SHELL, storedZoom: '1.25' });

    expect(typeof c.api.ensureZoom).toBe('function');
    expect(c.api.ensureZoom.peek()).toBeNull();
    // Lazy matters here specifically: constructing it APPLIES the zoom, so an eager child would
    // scale the webview in every test that builds this root.
    expect(c.zooms).toEqual([]);

    c.dispose();
  });

  it('applies the level the user last chose when the window opens', () => {
    const c = setup('md', { record: RECORD, shell: SHELL, storedZoom: '1.25' });

    const zoom = c.api.ensureZoom();

    expect(zoom.level.value).toBe(1.25);
    expect(c.zooms).toEqual([1.25]);

    c.dispose();
  });

  it('hands out one instance, so the window has a single level', () => {
    const c = setup('md', { record: RECORD, shell: SHELL });

    expect(c.api.ensureZoom()).toBe(c.api.ensureZoom());
    expect(c.zooms).toEqual([1]);

    c.dispose();
  });
});
