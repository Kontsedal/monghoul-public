/**
 * Controller tests on the olas harness: the fakes are a plain object, with no `vi.mock` of
 * contexts, the tRPC proxy or plugins.
 *
 * Three mechanics worth knowing before changing anything here:
 *
 * 1. **olas effects are synchronous.** A signal write re-runs the effects that read it before the
 *    `set` returns, and the previous run's cleanup runs first, the same order React gives. So no
 *    `flush()` is needed for either the 4s reset or the reset-on-close.
 * 2. **The fakes read signals**, as the two mixed services do, so flipping `openDrawers` or
 *    `visibility` *after* construction is what proves the controller tracks them rather than
 *    snapshotting.
 * 3. **All six prefs are olas-owned:** the controller `createQuery`s each read (driven by
 *    `deps.trpc.uiState.get*` fetchers here) and writes through `deps.trpc.uiState.set*`. So every
 *    `writes.*` is a `mutate` fake, and a "server value" lands via `await c.waitForIdle()`.
 *
 * Two things the fakes deliberately do not represent: the telemetry write's *server-side* effects
 * (it tracks TELEMETRY_DISABLED and toggles the telemetry client), and the autoSchema /
 * sampleSize / dateFormat `invalidate` on success (fire-and-forget in the handler; the refetch it
 * triggers is an integration concern).
 */
import { signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import type { DrawerId } from '@renderer/contexts/drawerContext';
import { appMenuDrawerController } from '@renderer/features/appMenuDrawer/appMenuDrawer.controller';
import { __resetUpdaterForTest } from '@renderer/platform/updater';
import {
  type DateDisplayFormat,
  formatDateAbsolute,
  setCurrentDateDisplayFormat
} from '@renderer/utils/dateDisplayFormat';
import type { InstallChannel } from '@shared/installChannel';
import type { Update } from '@tauri-apps/plugin-updater';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// `copySupportInfo` has its own module and is mocked whole: what belongs here is that the drawer
// hands it the controller's own deps, which carry the clipboard and the toast it reports through.

vi.stubGlobal('__APP_VERSION__', '1.4.10');

const NOW = Date.UTC(2026, 6, 30, 12, 0, 0);

const GITHUB = 'https://github.com/Kontsedal/monghoul-public';
const FEEDBACK = 'https://github.com/Kontsedal/monghoul-public/discussions/2';

/** The five result views that are not the chart — the `canHideFeature` domain. */
const TREE = 'result.view.tree';
const TABLE = 'result.view.table';
const EXPLAIN = 'result.view.advanced_explain';
const RAW = 'result.view.raw';
const VISUAL = 'result.view.visual';
const CHART = 'result.view.chart';

const anUpdate = (version: string): Update => ({ version }) as unknown as Update;

interface SetupOptions {
  /** Which drawers are open at construction. Defaults to this one. */
  openDrawers?: DrawerId[];
  /** The persisted hidden-feature map. */
  visibility?: Record<string, boolean>;
  /** olas-owned server reads; resolve via `await c.waitForIdle()`. */
  server?: {
    telemetry?: boolean;
    autoSchema?: boolean;
    sampleSize?: number;
    autoUpdate?: boolean;
    dateFormat?: string;
    tips?: boolean;
    /** `databaseMap.offersOff`. */
    offersOff?: boolean;
    /** `system.getSecretsStatus`. Omitted means the query never answers, which is `unknown`. */
    secrets?: {
      state: 'keychain' | 'legacy' | 'degraded' | 'mismatch';
      source: 'keychain' | 'devfile' | 'env' | 'none';
      unreadableSecrets: number;
      pendingSecrets?: number;
      migratedAt: string | null;
    };
  };
  /** The channel `updater.managedBy()` answers. Omitted means a website install. */
  channel?: InstallChannel;
}

function setup(opts: SetupOptions = {}) {
  const openDrawers = signal<DrawerId[]>(opts.openDrawers ?? ['app-menu']);
  const visibility = signal<Record<string, boolean>>(opts.visibility ?? {});
  const now = NOW;

  const setVisible = vi.fn((featureId: string, visible: boolean) => {
    // Mirrors `FeatureVisibilityContext`: visible drops the override to keep the
    // map compact, hidden stores an explicit `false`.
    const next = { ...visibility.value };
    if (visible) delete next[featureId];
    else next[featureId] = false;
    visibility.set(next);
  });

  const drawer = {
    isOpen: (id: DrawerId) => openDrawers.value.includes(id),
    openDrawers: () => openDrawers.value,
    open: vi.fn((_id: DrawerId) => {}),
    close: vi.fn((_id: DrawerId) => {})
  };

  const features = {
    isVisible: (featureId: string) => visibility.value[featureId] !== false,
    setVisible
  };

  const opener = { openUrl: vi.fn(async (_url: string) => {}) };

  const updater = {
    // Unmanaged by default, which is every install except a Flatpak and the Store package. The
    // managed cases are in `updater.client.test.ts`, where the guard lives.
    managedBy: vi.fn(async (): Promise<InstallChannel | null> => opts.channel ?? null),
    check: vi.fn(async (): Promise<Update | null> => null),
    downloadAndInstall: vi.fn(async (_update: Update) => {}),
    openDownloadPage: vi.fn(async (_version: string) => {}),
    relaunch: vi.fn(async () => {})
  };

  // All six prefs write through the vanilla client (mutate fakes).
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };

  const writes = {
    telemetry: vi.fn(async (_input: { enabled: boolean }) => ({})),
    autoSchema: vi.fn(async (_input: { enabled: boolean }) => ({})),
    sampleSize: vi.fn(async (_input: { size: number }) => ({})),
    autoUpdate: vi.fn(async (_input: { enabled: boolean }) => ({})),
    dateFormat: vi.fn(async (_input: { format: DateDisplayFormat }) => ({})),
    tips: vi.fn(async (_input: { enabled: boolean }) => ({})),
    scanOffers: vi.fn(async (_input: { off: boolean }) => ({ ok: true }))
  };

  const trpc = {
    system: {
      getSecretsStatus: {
        query: vi.fn(async () => {
          if (!opts.server?.secrets) throw new Error('no status');
          return opts.server.secrets;
        })
      }
    },
    uiState: {
      getTelemetryEnabled: { query: vi.fn(async () => opts.server?.telemetry) },
      getAutoSchemaAnalysis: { query: vi.fn(async () => opts.server?.autoSchema) },
      getSchemaSampleSize: { query: vi.fn(async () => opts.server?.sampleSize) },
      getAutoUpdateEnabled: { query: vi.fn(async () => opts.server?.autoUpdate) },
      getDateDisplayFormat: { query: vi.fn(async () => opts.server?.dateFormat) },
      getTipsEnabled: { query: vi.fn(async () => opts.server?.tips) },
      setTelemetryEnabled: { mutate: writes.telemetry },
      setAutoSchemaAnalysis: { mutate: writes.autoSchema },
      setSchemaSampleSize: { mutate: writes.sampleSize },
      setAutoUpdateEnabled: { mutate: writes.autoUpdate },
      setDateDisplayFormat: { mutate: writes.dateFormat },
      setTipsEnabled: { mutate: writes.tips }
    },
    databaseMap: {
      offersOff: {
        query: vi.fn(async () => {
          if (opts.server?.offersOff === undefined) throw new Error('not read');
          return { off: opts.server.offersOff };
        })
      },
      setOffersOff: { mutate: writes.scanOffers }
    }
  };

  const deps = {
    trpc: trpc as never,
    queryClient: {} as never,
    events: {} as never,
    toast,
    modals: { close: vi.fn(), closeAll: vi.fn() },
    confirm: { ask: vi.fn(async () => true) },
    keybindings: {} as never,
    drawer,
    features,
    diagnostics: {} as never,
    clipboard: {} as never,
    dialog: {} as never,
    formatter: {} as never,
    opener,
    updater,
    platform: { isMac: () => true, reload: vi.fn() },
    health: {} as never,
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => now
  } as unknown as Record<string, unknown>;

  const c = createTestController(appMenuDrawerController, {
    deps: deps as never,
    props: undefined as never
  });
  // Disposed for you. The update state is module-scoped (`platform/updater.ts`), so an instance a test
  // forgot to dispose, or one whose assertion threw before it got there, goes on reacting to the
  // NEXT test's writes and arming its own reset timers. Individual `c.dispose()` calls stay where
  // they are; a second dispose is a no-op.
  live.push(c);

  return {
    c,
    toast,
    openDrawers,
    visibility,
    drawer,
    features,
    opener,
    updater,
    writes
  };
  // Nothing in this controller reads `ctx.deps.now`, so the harness offers no way to move it; `now`
  // stays in `deps` only because the contract has it.
}

/** Every controller `setup()` built, so none outlives its test — see `setup`. */
const live: { dispose: () => void }[] = [];
afterEach(() => {
  for (const c of live.splice(0)) c.dispose();
});

/**
 * The update state is module-scoped and shared with the startup banner's background check
 * (`platform/updater.ts`). It outlives a controller, so every test starts it clean.
 */
beforeEach(() => {
  __resetUpdaterForTest();
});

describe('appMenuDrawerController — initial state', () => {
  it('starts idle, on the General tab, with every preference at its default', () => {
    const { c } = setup();

    expect(c.api.version).toBe('1.4.10');
    expect(c.api.activeTab.value).toBe('general');
    expect(c.api.updateCheckStatus.value).toBe('idle');
    expect(c.api.foundVersion.value).toBeNull();
    expect(c.api.updateButtonLabel.value).toBe('Check for Updates');
    expect(c.api.updateButtonColor.value).toBeUndefined();
    expect(c.api.telemetryEnabled.value).toBe(false);
    expect(c.api.tipsEnabled.value).toBe(true);
    expect(c.api.autoUpdateEnabled.value).toBe(true);

    c.dispose();
  });

  it('falls back to its defaults while the server values are still undefined', () => {
    // The bridge has not pushed anything yet — the state every drawer sees for the
    // first round trip. `?? true` / `?? 50` / `?? 'iso'` are the hook's own. Telemetry is opt-in: `?? false`.
    const { c } = setup();

    expect(c.api.telemetryEnabled.value).toBe(false);
    expect(c.api.tipsEnabled.value).toBe(true);
    expect(c.api.autoUpdateEnabled.value).toBe(true);
    expect(c.api.autoSchemaEnabled.value).toBe(true);
    expect(c.api.schemaSampleSize.value).toBe(50);
    expect(c.api.dateDisplayFormat.value).toBe('iso');

    c.dispose();
  });

  it('switches tabs', () => {
    const { c } = setup();
    c.api.activeTab.set('interface');
    expect(c.api.activeTab.value).toBe('interface');
    c.dispose();
  });
});

describe('appMenuDrawerController — server values', () => {
  it('shows the server values, for all six', async () => {
    const { c } = setup({
      server: {
        telemetry: false,
        autoSchema: false,
        sampleSize: 500,
        autoUpdate: false,
        dateFormat: 'relative',
        tips: false
      }
    });
    await c.waitForIdle();

    expect(c.api.telemetryEnabled.value).toBe(false);
    expect(c.api.tipsEnabled.value).toBe(false);
    expect(c.api.autoUpdateEnabled.value).toBe(false);
    expect(c.api.autoSchemaEnabled.value).toBe(false);
    expect(c.api.schemaSampleSize.value).toBe(500);
    expect(c.api.dateDisplayFormat.value).toBe('relative');

    c.dispose();
  });

  it('keeps the local override when the server value disagrees', async () => {
    // Override-over-seed: the optimistic `local` value wins over the olas read, as in
    // `local ?? sub.data ?? default`.
    const { c } = setup({ server: { telemetry: true } });
    await c.waitForIdle();
    expect(c.api.telemetryEnabled.value).toBe(true);

    c.api.onToggleTelemetry();
    expect(c.api.telemetryEnabled.value).toBe(false);

    // A later settle of the same server value must not clobber the optimistic override.
    await c.waitForIdle();
    expect(c.api.telemetryEnabled.value).toBe(false);

    c.dispose();
  });

  it('falls back to iso when the stored format is not one it knows', async () => {
    // The procedure returns a bare `string`, so the union is re-checked.
    const { c } = setup({ server: { dateFormat: 'rfc-2822' } });
    await c.waitForIdle();
    expect(c.api.dateDisplayFormat.value).toBe('iso');
    c.dispose();
  });
});

/**
 * The optimistic local signal is what the drawer RENDERS, so a write that never landed would leave
 * the switch showing a preference the sidecar does not have, silently, until the next restart
 * flipped it back. A failed write must report itself.
 */
/**
 * The Security line's five answers.
 *
 * The state alone cannot decide this: it would collapse three cases that need opposite sentences.
 * `degraded` and `mismatch` both mean "cannot read", and only one of them can still save a new
 * credential; the release note promises the user of the other one that they "enter them once on
 * the new machine". And a database can be in the HEALTHY state and still hold rows written under
 * another key: carry a profile back to the machine that stamped it and the stamp matches, yet the
 * rows saved elsewhere stay unreadable.
 */
describe('appMenuDrawerController — how the credentials are protected', () => {
  const cases = [
    ['keychain', { state: 'keychain', source: 'keychain', unreadableSecrets: 0 }, 'keychain'],
    ['a device key', { state: 'legacy', source: 'none', unreadableSecrets: 0 }, 'device'],
    [
      'a developer key file',
      { state: 'keychain', source: 'devfile', unreadableSecrets: 0 },
      'device'
    ],
    ['an exported variable', { state: 'keychain', source: 'env', unreadableSecrets: 0 }, 'device'],
    ['no key at all', { state: 'degraded', source: 'none', unreadableSecrets: 4 }, 'unreadable'],
    [
      'another machine key',
      { state: 'mismatch', source: 'keychain', unreadableSecrets: 4 },
      'foreign'
    ],
    [
      'a healthy key over rows written elsewhere',
      { state: 'keychain', source: 'keychain', unreadableSecrets: 3 },
      'partial'
    ],
    // `partial` is gated on the SOURCE, not only on the count. Its sentence says the key here is
    // the right one for most of what is stored, which is untrue of a device-derived key — and
    // reporting it suppressed the reduced-protection warning, the more actionable fact of the two.
    [
      'a weak key that also meets unreadable rows',
      { state: 'legacy', source: 'none', unreadableSecrets: 2 },
      'device'
    ],
    [
      'a developer key file that also meets unreadable rows',
      { state: 'keychain', source: 'devfile', unreadableSecrets: 2 },
      'device'
    ],
    // A sweep that threw left values under the device key and passwords in URIs.
    [
      'a keychain key with rows a sweep did not move',
      { state: 'keychain', source: 'keychain', unreadableSecrets: 0, pendingSecrets: 2 },
      'unswept'
    ],
    [
      'a keychain key with rows a sweep did not move, and unreadable rows',
      { state: 'keychain', source: 'keychain', unreadableSecrets: 3, pendingSecrets: 1 },
      'unswept'
    ],
    // A device key is the weaker fact, so its row stays.
    [
      'a device key with rows a sweep did not move',
      { state: 'legacy', source: 'none', unreadableSecrets: 0, pendingSecrets: 2 },
      'device'
    ]
  ] as const;

  for (const [name, status, expected] of cases) {
    it(`reports ${expected} for ${name}`, async () => {
      const { c } = setup({ server: { secrets: { ...status, migratedAt: null } } });
      await c.waitForIdle();

      expect(c.api.secretsProtection.value).toBe(expected);
      c.dispose();
    });
  }

  it('says unknown until the status arrives, so the line does not flash a wrong answer', () => {
    const { c } = setup();
    expect(c.api.secretsProtection.value).toBe('unknown');
    c.dispose();
  });
});

describe('appMenuDrawerController — a preference that could not be saved', () => {
  const drain = () => new Promise((resolve) => setTimeout(resolve, 0));

  it('puts the switch back and says why', async () => {
    const { c, writes, toast } = setup();
    writes.telemetry.mockRejectedValueOnce(new Error('disk full'));
    expect(c.api.telemetryEnabled.value).toBe(false);

    c.api.onToggleTelemetry();
    expect(c.api.telemetryEnabled.value).toBe(true);
    await drain();

    expect(c.api.telemetryEnabled.value).toBe(false);
    expect(toast.error).toHaveBeenCalledWith('Failed to save the telemetry setting', {
      detail: 'disk full'
    });
    c.dispose();
  });

  it('does the same for the three other switches', async () => {
    const { c, writes, toast } = setup();
    writes.tips.mockRejectedValueOnce(new Error('disk full'));
    writes.autoUpdate.mockRejectedValueOnce(new Error('disk full'));
    writes.autoSchema.mockRejectedValueOnce(new Error('disk full'));

    c.api.onToggleTips();
    c.api.onToggleAutoUpdate();
    c.api.onToggleAutoSchema();
    await drain();

    expect(c.api.tipsEnabled.value).toBe(true);
    expect(c.api.autoUpdateEnabled.value).toBe(true);
    expect(c.api.autoSchemaEnabled.value).toBe(true);
    expect(toast.error).toHaveBeenCalledTimes(3);
    c.dispose();
  });

  it('puts the sample size back where it was', async () => {
    const { c, writes, toast } = setup({ server: { sampleSize: 50 } });
    await c.waitForIdle();
    writes.sampleSize.mockRejectedValueOnce(new Error('disk full'));

    c.api.onSchemaSampleSizeChange(500);
    expect(c.api.schemaSampleSize.value).toBe(500);
    await drain();

    expect(c.api.schemaSampleSize.value).toBe(50);
    expect(toast.error).toHaveBeenCalledWith('Failed to save the schema sample size', {
      detail: 'disk full'
    });
    c.dispose();
  });

  it('puts the date format back, in the module store as well as the drawer', async () => {
    const { c, writes, toast } = setup({ server: { dateFormat: 'iso' } });
    await c.waitForIdle();
    writes.dateFormat.mockRejectedValueOnce(new Error('disk full'));

    c.api.onDateDisplayFormatChange('relative');
    expect(c.api.dateDisplayFormat.value).toBe('relative');
    await drain();

    // The controller also rolls the module store back — it had fanned the change out to every
    // viewer — which is not observable from here, since it exports no getter.
    expect(c.api.dateDisplayFormat.value).toBe('iso');
    expect(toast.error).toHaveBeenCalledWith('Failed to save the date format', {
      detail: 'disk full'
    });
    c.dispose();
  });
});

describe('appMenuDrawerController — preference toggles', () => {
  it('toggles telemetry optimistically and tells the sidecar', () => {
    const { c, writes } = setup();

    expect(c.api.telemetryEnabled.value).toBe(false);
    c.api.onToggleTelemetry();

    expect(c.api.telemetryEnabled.value).toBe(true);
    expect(writes.telemetry).toHaveBeenCalledWith({ enabled: true });

    c.dispose();
  });

  it('toggles tips optimistically and tells the sidecar', () => {
    const { c, writes } = setup();

    c.api.onToggleTips();

    expect(c.api.tipsEnabled.value).toBe(false);
    expect(writes.tips).toHaveBeenCalledWith({ enabled: false });

    c.dispose();
  });

  it('toggles auto-update optimistically and tells the sidecar', () => {
    const { c, writes } = setup();

    c.api.onToggleAutoUpdate();

    expect(c.api.autoUpdateEnabled.value).toBe(false);
    expect(writes.autoUpdate).toHaveBeenCalledWith({ enabled: false });

    c.dispose();
  });

  it('toggles auto schema analysis optimistically and tells the sidecar', () => {
    const { c, writes } = setup();

    c.api.onToggleAutoSchema();

    expect(c.api.autoSchemaEnabled.value).toBe(false);
    expect(writes.autoSchema).toHaveBeenCalledWith({ enabled: false });

    c.dispose();
  });

  it('toggles back on, reading the current value rather than the seed', () => {
    const { c, writes } = setup();

    c.api.onToggleTips();
    c.api.onToggleTips();

    expect(c.api.tipsEnabled.value).toBe(true);
    expect(writes.tips).toHaveBeenNthCalledWith(1, { enabled: false });
    expect(writes.tips).toHaveBeenNthCalledWith(2, { enabled: true });

    c.dispose();
  });

  it('sets the schema sample size', () => {
    const { c, writes } = setup();

    c.api.onSchemaSampleSizeChange(500);

    expect(c.api.schemaSampleSize.value).toBe(500);
    expect(writes.sampleSize).toHaveBeenCalledWith({ size: 500 });

    c.dispose();
  });

  it('lands the optimistic value even when the sidecar write rejects', () => {
    // Every write goes straight through `ctx.deps.trpc` with a `.catch()`, so the optimistic
    // `localTips` must land regardless of whether the persist succeeds.
    const { c, writes } = setup();
    writes.tips.mockRejectedValueOnce(new Error('sidecar down'));

    expect(() => c.api.onToggleTips()).not.toThrow();
    expect(c.api.tipsEnabled.value).toBe(false);

    c.dispose();
  });
});

describe('appMenuDrawerController — the date format fan-out', () => {
  afterEach(() => {
    // The module store is a global; leave it as the app starts it.
    setCurrentDateDisplayFormat('iso');
  });

  it('writes the local override, the module store and the sidecar — in that order', () => {
    const { c, writes } = setup();

    // The module store is observable through the formatter the result viewers use,
    // which is why it needs no dep and no `vi.mock`.
    expect(formatDateAbsolute(0)).toBe('1970-01-01T00:00:00.000Z');

    const seenByTheWrite: { local: DateDisplayFormat; store: string }[] = [];
    // `async` so the write still returns the promise the controller `.then()`s (its
    // `getDateDisplayFormatQuery.invalidate()` on success).
    writes.dateFormat.mockImplementation(async () => {
      seenByTheWrite.push({ local: c.api.dateDisplayFormat.value, store: formatDateAbsolute(0) });
      return {};
    });

    c.api.onDateDisplayFormatChange('unix');

    expect(c.api.dateDisplayFormat.value).toBe('unix');
    expect(formatDateAbsolute(0)).toBe('0');
    expect(writes.dateFormat).toHaveBeenCalledWith({ format: 'unix' });
    // Both earlier channels had already landed when the write fired.
    expect(seenByTheWrite).toEqual([{ local: 'unix', store: '0' }]);

    c.dispose();
  });

  it('still reaches the module store when the persist rejects', () => {
    // The result viewers must not be left on a format the drawer no longer shows, even if the
    // sidecar write fails — the olas write is fire-and-forget (`.catch(() => {})`).
    const { c, writes } = setup();
    writes.dateFormat.mockRejectedValueOnce(new Error('sidecar down'));

    c.api.onDateDisplayFormatChange('unix');

    expect(c.api.dateDisplayFormat.value).toBe('unix');
    expect(formatDateAbsolute(0)).toBe('0');

    c.dispose();
  });
});

describe('appMenuDrawerController — checking for updates', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('reports up-to-date when the updater finds nothing', async () => {
    const { c } = setup();

    await c.api.onCheckForUpdates();

    expect(c.api.updateCheckStatus.value).toBe('up-to-date');
    // The button says what pressing it DOES; the finding is a separate readout beside it.
    expect(c.api.updateButtonLabel.value).toBe('Check Again');
    expect(c.api.updateStatusLabel.value).toBe('Up to date');
    expect(c.api.updateButtonColor.value).toBe('var(--color-success)');

    c.dispose();
  });

  it('reports the version it found and offers to install it', async () => {
    const { c, updater } = setup();
    updater.check.mockResolvedValueOnce(anUpdate('2.0.0'));

    await c.api.onCheckForUpdates();

    expect(c.api.updateCheckStatus.value).toBe('available');
    expect(c.api.foundVersion.value).toBe('2.0.0');
    expect(c.api.updateButtonLabel.value).toBe('Install v2.0.0');
    expect(c.api.updateButtonColor.value).toBe('var(--color-info)');

    c.dispose();
  });

  it('offers the download page to a package the updater cannot replace', async () => {
    const { c, updater } = setup({ channel: 'system' });
    updater.check.mockResolvedValueOnce(anUpdate('2.0.0'));

    await c.api.onCheckForUpdates();
    expect(c.api.updateButtonLabel.value).toBe('Download v2.0.0');

    await c.api.onInstallUpdate();
    expect(updater.openDownloadPage).toHaveBeenCalledWith('2.0.0');
    expect(updater.downloadAndInstall).not.toHaveBeenCalled();

    c.dispose();
  });

  it('knows a store build when it opens, with no check (2.1.0)', async () => {
    const { c, updater } = setup({ channel: 'msstore' });
    await vi.waitFor(() => expect(c.api.updatesFromStore.value).toBe(true));
    expect(updater.check).not.toHaveBeenCalled();
  });

  it('keeps the update row for Flatpak (2.1.0)', async () => {
    const { c, updater } = setup({ channel: 'flatpak' });
    await vi.waitFor(() => expect(updater.managedBy).toHaveBeenCalled());
    await c.waitForIdle();
    expect(c.api.updatesFromStore.value).toBe(false);
  });

  it('names the channel that owns the updates of a managed install', async () => {
    const { c, updater } = setup();
    updater.managedBy.mockResolvedValueOnce('msstore');

    await c.api.onCheckForUpdates();

    expect(c.api.updateCheckStatus.value).toBe('managed');
    expect(c.api.updateStatusLabel.value).toBe('Updates come from the Microsoft Store');
    expect(updater.check).not.toHaveBeenCalled();

    c.dispose();
  });

  it('reports a failed check rather than letting the rejection escape', async () => {
    const { c, updater } = setup();
    updater.check.mockRejectedValueOnce(new Error('network'));

    await c.api.onCheckForUpdates();

    expect(c.api.updateCheckStatus.value).toBe('error');
    expect(c.api.updateButtonLabel.value).toBe('Check Again');
    expect(c.api.updateStatusLabel.value).toBe('Check failed');
    expect(c.api.updateButtonColor.value).toBe('var(--color-error)');

    c.dispose();
  });

  it('shows the spinner label while the check is in flight', async () => {
    const { c, updater } = setup();
    let release!: (update: Update | null) => void;
    updater.check.mockReturnValueOnce(
      new Promise<Update | null>((resolve) => {
        release = resolve;
      })
    );

    const pending = c.api.onCheckForUpdates();

    expect(c.api.updateCheckStatus.value).toBe('checking');
    expect(c.api.updateButtonLabel.value).toBe('Checking...');
    expect(c.api.updateButtonColor.value).toBeUndefined();

    release(null);
    await pending;

    c.dispose();
  });

  it('keeps the offer up while a re-check runs, and replaces it with the answer', async () => {
    // The offer is cleared only by an ANSWER, never the moment a new check starts, so the drawer
    // never shows nothing about an update that is still available. Unreachable from the drawer
    // itself (the button installs rather than re-checks while an update is offered), but the
    // background check reaches it.
    const { c, updater } = setup();
    updater.check.mockResolvedValueOnce(anUpdate('2.0.0'));
    await c.api.onCheckForUpdates();
    expect(c.api.foundVersion.value).toBe('2.0.0');

    let release!: (update: Update | null) => void;
    updater.check.mockReturnValueOnce(
      new Promise<Update | null>((resolve) => {
        release = resolve;
      })
    );
    const pending = c.api.onCheckForUpdates();

    expect(c.api.foundVersion.value).toBe('2.0.0');

    release(null);
    await pending;

    expect(c.api.foundVersion.value).toBeNull();
    expect(c.api.updateCheckStatus.value).toBe('up-to-date');

    c.dispose();
  });

  /**
   * One checker for the whole app: the background check behind the startup banner and this button
   * share one `Update`, so pressing the button inside the first five seconds must not run a
   * concurrent `check()`.
   */
  it('joins a check already in flight instead of starting a second', async () => {
    const { c, updater } = setup();
    let release!: (update: Update | null) => void;
    updater.check.mockReturnValueOnce(
      new Promise<Update | null>((resolve) => {
        release = resolve;
      })
    );

    const first = c.api.onCheckForUpdates();
    const second = c.api.onCheckForUpdates();

    // `checkForUpdates` asks `managedBy()` before it checks, so `check()` lands a few microtasks
    // later.
    for (let i = 0; i < 3; i += 1) await Promise.resolve();
    expect(updater.check).toHaveBeenCalledTimes(1);

    release(anUpdate('2.0.0'));
    await Promise.all([first, second]);

    expect(c.api.foundVersion.value).toBe('2.0.0');
    c.dispose();
  });
});

describe('appMenuDrawerController — installing an update', () => {
  it('downloads, installs and relaunches', async () => {
    const { c, updater } = setup();
    const update = anUpdate('2.0.0');
    updater.check.mockResolvedValueOnce(update);
    await c.api.onCheckForUpdates();

    await c.api.onInstallUpdate();

    expect(updater.downloadAndInstall).toHaveBeenCalledWith(update);
    expect(updater.relaunch).toHaveBeenCalledTimes(1);

    c.dispose();
  });

  it('does nothing at all with no update pending', async () => {
    const { c, updater } = setup();

    await c.api.onInstallUpdate();

    expect(updater.downloadAndInstall).not.toHaveBeenCalled();
    expect(updater.relaunch).not.toHaveBeenCalled();
    expect(c.api.updateCheckStatus.value).toBe('idle');

    c.dispose();
  });

  it('reports an error and does not relaunch when the download fails', async () => {
    const { c, updater } = setup();
    updater.check.mockResolvedValueOnce(anUpdate('2.0.0'));
    await c.api.onCheckForUpdates();
    updater.downloadAndInstall.mockRejectedValueOnce(new Error('disk full'));

    await c.api.onInstallUpdate();

    // An install that failed, not a check: "Check failed" and "Check Again" named the wrong step.
    expect(c.api.updateCheckStatus.value).toBe('install-failed');
    expect(c.api.updateStatusLabel.value).toBe('Install failed');
    expect(c.api.updateButtonLabel.value).toBe('Retry v2.0.0');
    expect(updater.relaunch).not.toHaveBeenCalled();

    c.dispose();
  });

  /**
   * A failed install is not a transient verdict. It stays until the user tries again, so the
   * 4s reset leaves it, and the next press installs rather than checks.
   */
  it('keeps the failed install through the reset, and retries it', async () => {
    vi.useFakeTimers();
    const { c, updater } = setup();
    const update = anUpdate('2.0.0');
    updater.check.mockResolvedValueOnce(update);
    await c.api.onCheckForUpdates();
    updater.downloadAndInstall.mockRejectedValueOnce(new Error('disk full'));

    await c.api.onInstallUpdate();
    await vi.advanceTimersByTimeAsync(4000);
    expect(c.api.updateCheckStatus.value).toBe('install-failed');

    await c.api.onInstallUpdate();

    expect(updater.downloadAndInstall).toHaveBeenCalledTimes(2);
    expect(updater.relaunch).toHaveBeenCalledTimes(1);

    c.dispose();
    vi.useRealTimers();
  });

  it('shows the install while it runs, whoever started it', async () => {
    const { c, updater } = setup();
    updater.check.mockResolvedValueOnce(anUpdate('2.0.0'));
    await c.api.onCheckForUpdates();
    let release!: () => void;
    updater.downloadAndInstall.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        release = resolve;
      })
    );

    const install = c.api.onInstallUpdate();

    expect(c.api.updateCheckStatus.value).toBe('installing');
    expect(c.api.updateButtonLabel.value).toBe('Installing...');
    release();
    await install;

    c.dispose();
  });

  it('keeps the pending update across the transient status reset', async () => {
    // The 4s reset only touches the *status*; `pendingUpdate` is a plain `let` outside the reactive
    // graph.
    vi.useFakeTimers();
    const { c, updater } = setup();
    const update = anUpdate('2.0.0');
    updater.check.mockResolvedValueOnce(update);
    await c.api.onCheckForUpdates();

    // 'available' is not one of the transient statuses, so nothing is scheduled.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(c.api.updateCheckStatus.value).toBe('available');

    await c.api.onInstallUpdate();
    expect(updater.downloadAndInstall).toHaveBeenCalledWith(update);

    c.dispose();
    vi.useRealTimers();
  });
});

describe('appMenuDrawerController — the transient status reset', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('drops up-to-date back to idle after 4s, and not before', async () => {
    const { c } = setup();

    await c.api.onCheckForUpdates();
    expect(c.api.updateCheckStatus.value).toBe('up-to-date');

    await vi.advanceTimersByTimeAsync(3999);
    expect(c.api.updateCheckStatus.value).toBe('up-to-date');

    await vi.advanceTimersByTimeAsync(1);
    expect(c.api.updateCheckStatus.value).toBe('idle');
    expect(c.api.updateButtonLabel.value).toBe('Check for Updates');

    c.dispose();
  });

  it('drops error back to idle after 4s too', async () => {
    const { c, updater } = setup();
    updater.check.mockRejectedValueOnce(new Error('network'));

    await c.api.onCheckForUpdates();
    await vi.advanceTimersByTimeAsync(4000);

    expect(c.api.updateCheckStatus.value).toBe('idle');

    c.dispose();
  });

  it('cancels the pending reset when the status changes under it', async () => {
    // An olas effect re-run does not clear the previous timer unless its cleanup says so. Without
    // that cleanup the first check's timer would fire mid-way through the second one's verdict.
    const { c, updater } = setup();

    await c.api.onCheckForUpdates();
    expect(c.api.updateCheckStatus.value).toBe('up-to-date');

    await vi.advanceTimersByTimeAsync(2000);
    updater.check.mockRejectedValueOnce(new Error('network'));
    await c.api.onCheckForUpdates();
    expect(c.api.updateCheckStatus.value).toBe('error');

    // t+4000 from the *first* verdict. The stale timer must not have survived.
    await vi.advanceTimersByTimeAsync(2000);
    expect(c.api.updateCheckStatus.value).toBe('error');

    // t+4000 from the second verdict.
    await vi.advanceTimersByTimeAsync(2000);
    expect(c.api.updateCheckStatus.value).toBe('idle');

    c.dispose();
  });

  it('leaves no timer behind on dispose', async () => {
    const { c } = setup();

    await c.api.onCheckForUpdates();
    expect(c.api.updateCheckStatus.value).toBe('up-to-date');

    c.dispose();

    expect(vi.getTimerCount()).toBe(0);
  });

  it('nothing is scheduled while idle, checking or available', async () => {
    const { c, updater } = setup();
    expect(vi.getTimerCount()).toBe(0);

    updater.check.mockResolvedValueOnce(anUpdate('2.0.0'));
    await c.api.onCheckForUpdates();
    expect(c.api.updateCheckStatus.value).toBe('available');
    expect(vi.getTimerCount()).toBe(0);

    c.dispose();
  });
});

describe('appMenuDrawerController — closing the drawer', () => {
  it('resets the transient verdict when this drawer closes', async () => {
    const { c, openDrawers } = setup();
    await c.api.onCheckForUpdates();
    expect(c.api.updateCheckStatus.value).toBe('up-to-date');

    openDrawers.set([]);

    expect(c.api.updateCheckStatus.value).toBe('idle');

    c.dispose();
  });

  /**
   * An update that is WAITING is not a verdict from last time: it is still true when the drawer
   * reopens, and the startup banner is offering it either way. Clearing it here would let the
   * button forget an install the banner still has in hand.
   */
  it('keeps an available update across a close and reopen', async () => {
    const { c, updater, openDrawers } = setup();
    updater.check.mockResolvedValueOnce(anUpdate('2.0.0'));
    await c.api.onCheckForUpdates();
    expect(c.api.foundVersion.value).toBe('2.0.0');

    openDrawers.set([]);
    openDrawers.set(['app-menu']);

    expect(c.api.updateCheckStatus.value).toBe('available');
    expect(c.api.foundVersion.value).toBe('2.0.0');

    c.dispose();
  });

  it('tracks the open state after construction rather than snapshotting it', async () => {
    // Built while the drawer was closed — the state it is *always* built in, since
    // `App.view` mounts it once per session with every drawer shut.
    const { c, openDrawers } = setup({ openDrawers: [] });

    openDrawers.set(['app-menu']);
    await c.api.onCheckForUpdates();
    expect(c.api.updateCheckStatus.value).toBe('up-to-date');

    openDrawers.set([]);
    expect(c.api.updateCheckStatus.value).toBe('idle');

    c.dispose();
  });

  it('cancels a pending 4s reset when the drawer closes under it', async () => {
    // The two halves are pinned separately above; this is their interaction, and
    // it is the one an always-mounted controller can get wrong for the life of the
    // window. Closing the drawer writes 'idle', which re-runs the transient-reset
    // effect — whose cleanup has to clear the timer the *previous* run armed.
    vi.useFakeTimers();
    const { c, openDrawers } = setup();

    await c.api.onCheckForUpdates();
    expect(c.api.updateCheckStatus.value).toBe('up-to-date');
    expect(vi.getTimerCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(2000);
    openDrawers.set([]);

    expect(c.api.updateCheckStatus.value).toBe('idle');
    expect(vi.getTimerCount()).toBe(0);

    // Nothing fires at the original t+4000 either.
    await vi.advanceTimersByTimeAsync(2000);
    expect(c.api.updateCheckStatus.value).toBe('idle');

    c.dispose();
    vi.useRealTimers();
  });

  it('is unmoved by another drawer opening or closing', async () => {
    const { c, updater, openDrawers } = setup();
    updater.check.mockResolvedValueOnce(anUpdate('2.0.0'));
    await c.api.onCheckForUpdates();

    openDrawers.set(['app-menu', 'theme-editor']);
    expect(c.api.updateCheckStatus.value).toBe('available');

    openDrawers.set(['app-menu']);
    expect(c.api.updateCheckStatus.value).toBe('available');

    c.dispose();
  });

  it('does not open or close the drawer itself', () => {
    // It only reads the open state: `AppInfo` opens this drawer and the shell's
    // own close button closes it.
    const { c, drawer } = setup();
    c.dispose();

    expect(drawer.open).not.toHaveBeenCalled();
    expect(drawer.close).not.toHaveBeenCalled();
  });
});

describe('appMenuDrawerController — external links', () => {
  it('opens the GitHub repo', async () => {
    const { c, opener } = setup();

    await c.api.onOpenGitHub();

    expect(opener.openUrl).toHaveBeenCalledWith(GITHUB);

    c.dispose();
  });

  it('opens the one review thread, not a compose box', async () => {
    const { c, opener } = setup();

    await c.api.onOpenFeedback();

    // The thread, because its body is what tells the writer the site may quote them. A
    // `new?category=` compose link carried no such notice.
    expect(opener.openUrl).toHaveBeenCalledWith(FEEDBACK);

    c.dispose();
  });
});

describe('appMenuDrawerController — the debloater', () => {
  it('reads visibility through the service, default-visible', () => {
    const { c } = setup({ visibility: { [TREE]: false } });

    expect(c.api.isFeatureVisible(TREE)).toBe(false);
    expect(c.api.isFeatureVisible(TABLE)).toBe(true);
    expect(c.api.isFeatureVisible('footer.hotkeys')).toBe(true);

    c.dispose();
  });

  it('forwards a toggle to the service', () => {
    const { c, features } = setup();

    c.api.setFeatureVisible('footer.hotkeys', false);

    expect(features.setVisible).toHaveBeenCalledWith('footer.hotkeys', false);
    expect(c.api.isFeatureVisible('footer.hotkeys')).toBe(false);

    c.dispose();
  });

  it('publishes a snapshot of every registry feature for the bridge to re-render on', () => {
    const { c } = setup({ visibility: { [TREE]: false } });

    const before = c.api.featureVisibility.value;
    expect(before[TREE]).toBe(false);
    expect(before[TABLE]).toBe(true);

    c.api.setFeatureVisible(TABLE, false);

    const after = c.api.featureVisibility.value;
    expect(after).not.toBe(before);
    expect(after[TABLE]).toBe(false);

    c.dispose();
  });

  it('lets anything outside the result views be hidden', () => {
    const { c } = setup();

    expect(c.api.canHideFeature('footer.hotkeys')).toBe(true);
    expect(c.api.canHideFeature('sidebar.favorites')).toBe(true);
    expect(c.api.canHideFeature(CHART)).toBe(true);

    c.dispose();
  });

  it('locks the last visible non-chart result view on', () => {
    const { c } = setup({
      visibility: { [TREE]: false, [EXPLAIN]: false, [RAW]: false, [VISUAL]: false }
    });

    expect(c.api.canHideFeature(TABLE)).toBe(false);
    // The already-hidden ones are not the one being protected.
    expect(c.api.canHideFeature(TREE)).toBe(true);
    // Chart is never the sole survivor, so it is never locked.
    expect(c.api.canHideFeature(CHART)).toBe(true);

    c.dispose();
  });

  it('re-derives the lock after a toggle, rather than freezing at construction', () => {
    const { c } = setup();

    // Everything visible at construction, so nothing is the sole survivor.
    expect(c.api.canHideFeature(TABLE)).toBe(true);

    c.api.setFeatureVisible(TREE, false);
    c.api.setFeatureVisible(EXPLAIN, false);
    c.api.setFeatureVisible(RAW, false);
    // One set over every engine: Table is not locked while Visual is on.
    expect(c.api.canHideFeature(TABLE)).toBe(true);

    c.api.setFeatureVisible(VISUAL, false);
    expect(c.api.canHideFeature(TABLE)).toBe(false);

    // And it unlocks again when another view comes back.
    c.api.setFeatureVisible(RAW, true);
    expect(c.api.canHideFeature(TABLE)).toBe(true);

    c.dispose();
  });

  it('re-derives when the map changes under it from somewhere else', () => {
    // A write from another window, or the context's own server seed landing.
    const { c, visibility } = setup();

    expect(c.api.canHideFeature(TABLE)).toBe(true);

    visibility.set({ [TREE]: false, [EXPLAIN]: false, [RAW]: false, [VISUAL]: false });

    expect(c.api.canHideFeature(TABLE)).toBe(false);

    c.dispose();
  });
});

describe('appMenuDrawerController — lifecycle', () => {
  it('construct → dispose → construct leaves nothing behind (StrictMode)', async () => {
    // `useSession` does this on every dev mount, and this controller is never
    // disposed after that — so a leaked timer would outlive the window.
    vi.useFakeTimers();

    const first = setup();
    await first.c.api.onCheckForUpdates();
    expect(first.c.api.updateCheckStatus.value).toBe('up-to-date');
    first.c.dispose();
    expect(vi.getTimerCount()).toBe(0);

    // The verdict is the APP's, not the controller's (`platform/updater.ts`), so a rebuilt controller
    // reads what the last check found rather than starting blank. What must not survive is the
    // timer.
    const second = setup();
    expect(second.c.api.updateCheckStatus.value).toBe('up-to-date');
    await second.c.api.onCheckForUpdates();
    expect(second.c.api.updateCheckStatus.value).toBe('up-to-date');

    await vi.advanceTimersByTimeAsync(4000);
    expect(second.c.api.updateCheckStatus.value).toBe('idle');

    second.c.dispose();
    vi.useRealTimers();
  });
});

describe('the Offer to scan databases switch', () => {
  const drain = () => new Promise((resolve) => setTimeout(resolve, 0));
  it('is on until switched off; a toggle writes off, and a failed write reverts it', async () => {
    const { c, writes, toast } = setup({ server: { offersOff: false } });
    await drain();
    expect(c.api.scanOffersEnabled.value).toBe(true);
    c.api.onToggleScanOffers();
    expect(c.api.scanOffersEnabled.value).toBe(false);
    await drain();
    expect(writes.scanOffers).toHaveBeenCalledWith({ off: true });

    writes.scanOffers.mockRejectedValueOnce(new Error('disk full'));
    c.api.onToggleScanOffers();
    await drain();
    expect(c.api.scanOffersEnabled.value).toBe(false);
    expect(toast.error).toHaveBeenCalledWith('Failed to save the scan offer setting', {
      detail: 'disk full'
    });
    c.dispose();
  });

  it('reads a stored off', async () => {
    const { c } = setup({ server: { offersOff: true } });
    await drain();
    expect(c.api.scanOffersEnabled.value).toBe(false);
    c.dispose();
  });
});
