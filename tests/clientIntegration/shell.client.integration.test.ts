/**
 * The app shell: the Footer and its three children, the App Menu drawer, the theme dropdown and
 * the sidecar-liveness banner. Six features that share one property and therefore one file:
 * **every one of them reads state a React provider publishes**, so headless each sits at its
 * default and the whole non-default half is unreachable until `installPublishedServices()`
 * supplies the command halves (`BRANCHES.md` → **P**).
 *
 * What each mechanism buys here:
 *
 *  - **P**: the debloater decides which footer items and which dividers exist, the drawer stack
 *    decides whether the App Menu's reset effect fires, and the published theme is what the
 *    dropdown lists.
 *  - **S**: the six preferences are real `uiState` rows: each one is read off the sidecar,
 *    flipped through the controller, and read back over the wire. The Footer's task indicator is
 *    a **real export**: the sidecar registers a long task, the poll finds it, and
 *    `operations.cancelTask` really cancels it (the sidecar answers with its own broadcast toast).
 *  - **C**: the updater, the opener and the health probe.
 *
 * **Two mechanics that shape the file.**
 *
 *  1. **`uiState.getDateDisplayFormat` is subscribed by the ROOT** (`uiReads`), and a root's
 *     query cache lives as long as the root, so the "nothing stored yet" arm of the drawer's
 *     format computed exists for exactly one moment per ROOT: between `createAppRoot()` and
 *     the first fetch landing. `beforeAll` captures it synchronously; no later case on THIS
 *     root can. (A second root would be cold again.)
 *  2. **The health banner's loop is on a 10s bootstrap and 30s/5s cadences**, so that case runs
 *     on fake timers over its own root, with a `ping` this file controls (including one that
 *     hangs, which is the only way to reach the dispose-mid-probe guard).
 *
 * Needs `mongodb-plain` (docker/docker-compose.test.yml, 27025) and
 * `bun run test:client:integration`.
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetOperationsFeed } from '@renderer/data/operationsFeed';
import {
  getAutoSchemaAnalysisQuery,
  getAutoUpdateEnabledQuery,
  getDateDisplayFormatQuery,
  getSchemaSampleSizeQuery,
  getTelemetryEnabledQuery,
  getTipsEnabledQuery
} from '@renderer/data/queries/uiState';
import type { AppDeps } from '@renderer/platform/deps';
import { __resetUpdaterForTest } from '@renderer/platform/updater';
import { getBuiltInThemes } from '@renderer/theme/defaults';
import { formatDateAbsolute } from '@renderer/utils/dateDisplayFormat';
import type { Update } from '@tauri-apps/plugin-updater';
import { arrangeConnection, type ConnectedCollection } from '@tests/clientIntegration/arrange';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor,
  waitForServer
} from '@tests/clientIntegration/harness';
import { type SeededCollection, seedBulk, seedDatabase } from '@tests/clientIntegration/mongo';
import {
  installPublishedServices,
  type PublishedServices
} from '@tests/helpers/client/publishedServices';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const COLLECTION = 'orders';
/** Enough documents that the export is a task with a progress figure, not an instant. */
const SEED = Array.from({ length: 4000 }, (_, i) => ({
  _id: `o${i}`,
  region: ['eu', 'us', 'apac'][i % 3] as string,
  amount: i
}));

/**
 * A second, much larger collection, exported by the cancel case below and by nothing else.
 *
 * That case needs an export operation that is still running 500ms after it starts, because
 * `operationsFeed` only shows a row once it has been running that long (`operationsFeed.ts`) and
 * silently drops one that settles before it was ever displayed. Measured on Bun 1.4.0, the
 * operation settles at about 469ms for 60,000 documents, 931ms for 200,000 and 1894ms for
 * 500,000, so 600,000 documents put it around 2.3s, roughly 4.5x the gate, and cost about 1.7s to
 * seed (in chunks, see `seedBulk`).
 *
 * The operation's duration is not the export's duration: the export reports `completed` when
 * Bun's `node:fs` write stream emits `finish`, long before the bytes reach the file (a
 * 200,000-document export settles at 931ms with 0.07 MB on disk and is still growing 14s later).
 * If the operation ever lasts as long as the write, a far smaller fixture will do.
 */
const EXPORT_COLLECTION = 'orders_bulk';
/** See `EXPORT_COLLECTION` for the measurement behind the count. */
const EXPORT_DOC_COUNT = 600_000;
const exportDoc = (i: number): Record<string, unknown> => ({
  _id: `b${i}`,
  region: ['eu', 'us', 'apac'][i % 3] as string,
  amount: i
});

let fixture: SeededCollection;
let harness: IntegrationHarness;
let published: PublishedServices;
let target: ConnectedCollection;
let tempDir: string;
/** See the header: the one observation of the format computed's "nothing stored" arm. */
let dateFormatBeforeLoad: string;

function menu() {
  return harness.root.api.ensureAppMenuDrawer();
}

function footer() {
  return harness.root.api.ensureFooter();
}

beforeAll(async () => {
  published = installPublishedServices();
  // `COLLECTION` stays first: `seedDatabase` reports that key as `fixture.collectionName`.
  fixture = await seedDatabase('shell', { [COLLECTION]: SEED });
  await seedBulk(fixture.dbName, EXPORT_COLLECTION, EXPORT_DOC_COUNT, exportDoc);
  tempDir = mkdtempSync(join(tmpdir(), 'monghoul-shell-'));
  harness = await createIntegrationHarness();

  // Synchronous, and it has to be: `uiReads` fired `getDateDisplayFormat` when the root was
  // built one statement ago, and the drawer's computed falls back to 'iso' only while
  // `sub.data` is still undefined. An `await` here would lose the arm for the whole process.
  dateFormatBeforeLoad = menu().dateDisplayFormat.peek();

  target = await arrangeConnection(harness, {
    label: 'shell',
    dbName: fixture.dbName,
    collectionName: COLLECTION
  });
}, 90_000);

afterEach(() => {
  // `platform/updater.ts` holds the app's ONE update checker, module-scoped so a React hook and an
  // olas controller can share it for the life of the process. That means it survives a case:
  // without this, the version found here is still on offer in the next one.
  __resetUpdaterForTest();
  // Both defaults are also the headless defaults, so a leak between cases would be invisible.
  published.features.set({});
  published.drawer.setOpen([]);
  published.theme.activateError = null;
  harness.fakes.reset();
});

afterAll(async () => {
  published?.dispose();
  await harness?.dispose();
  await stopSharedSidecar();
  await fixture?.drop();
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

describe('the app menu drawer — the six preferences (S)', () => {
  it('reads each one off the sidecar, flips it optimistically, and persists it', async () => {
    const drawer = menu();

    // Arrange the five through the wire, then refresh through the app's own handles: nothing
    // broadcasts a `uiState` write (trap 1), so this is `arrange.ts`'s refetch move.
    await harness.trpc.uiState.setTelemetryEnabled.mutate({ enabled: true });
    await harness.trpc.uiState.setTipsEnabled.mutate({ enabled: false });
    await harness.trpc.uiState.setAutoUpdateEnabled.mutate({ enabled: false });
    await harness.trpc.uiState.setAutoSchemaAnalysis.mutate({ enabled: false });
    await harness.trpc.uiState.setSchemaSampleSize.mutate({ size: 137 });
    await Promise.all([
      getTelemetryEnabledQuery.invalidate(),
      getTipsEnabledQuery.invalidate(),
      getAutoUpdateEnabledQuery.invalidate(),
      getAutoSchemaAnalysisQuery.invalidate(),
      getSchemaSampleSizeQuery.invalidate()
    ]);

    // Each computed is `local ?? server ?? default`, and no local override has been written
    // yet — so these values prove the server half is live rather than the default.
    await waitFor(
      () =>
        drawer.telemetryEnabled.peek() === true &&
        drawer.tipsEnabled.peek() === false &&
        drawer.autoUpdateEnabled.peek() === false &&
        drawer.autoSchemaEnabled.peek() === false &&
        drawer.schemaSampleSize.peek() === 137,
      { label: 'the five preference subscriptions carry the sidecar’s values' }
    );

    // Each toggle is optimistic FIRST — no await between the call and the read.
    drawer.onToggleTelemetry();
    expect(drawer.telemetryEnabled.peek()).toBe(false);
    drawer.onToggleTips();
    expect(drawer.tipsEnabled.peek()).toBe(true);
    drawer.onToggleAutoUpdate();
    expect(drawer.autoUpdateEnabled.peek()).toBe(true);
    drawer.onToggleAutoSchema();
    expect(drawer.autoSchemaEnabled.peek()).toBe(true);
    drawer.onSchemaSampleSizeChange(250);
    expect(drawer.schemaSampleSize.peek()).toBe(250);

    // …and every one of them reached the row. The writes are fire-and-forget (`void … .catch`),
    // so this waits rather than asserting straight after the call.
    await waitForServer(
      async () =>
        (await harness.trpc.uiState.getTelemetryEnabled.query()) === false &&
        (await harness.trpc.uiState.getTipsEnabled.query()) === true &&
        (await harness.trpc.uiState.getAutoUpdateEnabled.query()) === true &&
        (await harness.trpc.uiState.getAutoSchemaAnalysis.query()) === true &&
        (await harness.trpc.uiState.getSchemaSampleSize.query()) === 250,
      { label: 'the five writes land on the row' }
    );
  });

  it('resolves the date format from the row, and fans a change out to three places', async () => {
    const drawer = menu();

    // The arm that only exists before the first fetch: `isDateDisplayFormat(undefined)` is
    // false, so the computed answers 'iso' without a stored value behind it.
    expect(dateFormatBeforeLoad).toBe('iso');

    // The other arm — a stored value the union recognises, read with no local override.
    await harness.trpc.uiState.setDateDisplayFormat.mutate({ format: 'relative' });
    await getDateDisplayFormatQuery.invalidate();
    await waitFor(() => drawer.dateDisplayFormat.peek() === 'relative', {
      label: 'the stored format reaches the computed'
    });

    // The change writes three channels in the hook's order: the local override, the module
    // store every result view formats through, and the row.
    drawer.onDateDisplayFormatChange('unix');
    expect(drawer.dateDisplayFormat.peek()).toBe('unix');
    const when = new Date('2026-08-14T10:00:00.000Z');
    expect(formatDateAbsolute(when)).toBe(String(when.getTime()));
    await waitForServer(
      async () => (await harness.trpc.uiState.getDateDisplayFormat.query()) === 'unix',
      { label: 'the format lands on the row' }
    );

    // Left as the app's default for anything later in the process.
    drawer.onDateDisplayFormatChange('iso');
    expect(formatDateAbsolute(when)).toBe(when.toISOString());
  });
});

describe('the app menu drawer — the manual update check (C · F)', () => {
  it('reports "up to date", then resets itself four seconds later', async () => {
    const drawer = menu();
    published.drawer.setOpen(['app-menu']);
    harness.fakes.updater.nextUpdate = null;

    await drawer.onCheckForUpdates();
    expect(drawer.updateCheckStatus.peek()).toBe('up-to-date');
    expect(drawer.updateStatusLabel.peek()).toBe('Up to date');
    expect(drawer.updateButtonColor.peek()).toBe('var(--color-success)');
    expect(harness.fakes.updater.checks).toBe(1);

    // The transient-reset effect, cleanup and all: it is the only thing that clears this
    // status while the drawer stays open.
    await waitFor(() => drawer.updateCheckStatus.peek() === 'idle', {
      timeoutMs: 8000,
      label: 'the 4s transient reset'
    });
    expect(drawer.updateButtonLabel.peek()).toBe('Check for Updates');
    expect(drawer.updateButtonColor.peek()).toBeUndefined();
  }, 20_000);

  it('installs the update it found, and does nothing when there is none pending', async () => {
    const drawer = menu();
    published.drawer.setOpen(['app-menu']);
    harness.fakes.updater.nextUpdate = { version: '9.9.9' } as Update;

    await drawer.onCheckForUpdates();
    expect(drawer.updateCheckStatus.peek()).toBe('available');
    expect(drawer.foundVersion.peek()).toBe('9.9.9');
    expect(drawer.updateButtonLabel.peek()).toBe('Install v9.9.9');
    expect(drawer.updateButtonColor.peek()).toBe('var(--color-info)');

    await drawer.onInstallUpdate();
    expect(harness.fakes.updater.installed).toBe(1);
    expect(harness.fakes.updater.relaunched).toBe(1);
    // The offer stands: `availableUpdate` is the DURABLE half of the updater state and only
    // another check clears it, so the button still reads Install while the relaunch happens
    // under it.
    expect(drawer.updateCheckStatus.peek()).toBe('available');
    expect(drawer.updateButtonLabel.peek()).toBe('Install v9.9.9');

    // A second check with nothing on offer clears the pending update, so Install is a no-op.
    harness.fakes.updater.nextUpdate = null;
    await drawer.onCheckForUpdates();
    await drawer.onInstallUpdate();
    expect(harness.fakes.updater.installed).toBe(1);
    expect(harness.fakes.updater.relaunched).toBe(1);
  });

  it('says "Check failed" for a failed check, and "Install failed" with a retry for a failed install', async () => {
    const drawer = menu();
    published.drawer.setOpen(['app-menu']);

    harness.fakes.updater.failWith = new Error('no network');
    await drawer.onCheckForUpdates();
    expect(drawer.updateCheckStatus.peek()).toBe('error');
    expect(drawer.updateStatusLabel.peek()).toBe('Check failed');
    expect(drawer.updateButtonColor.peek()).toBe('var(--color-error)');
    expect(drawer.foundVersion.peek()).toBeNull();

    // Find an update, then fail the download. The CHECK did not fail, so the drawer names the
    // install and its button installs again rather than checking.
    harness.fakes.updater.failWith = null;
    harness.fakes.updater.nextUpdate = { version: '9.9.9' } as Update;
    await drawer.onCheckForUpdates();
    harness.fakes.updater.failWith = new Error('download failed');
    await drawer.onInstallUpdate();
    expect(harness.fakes.updater.installed).toBe(1);
    expect(harness.fakes.updater.relaunched).toBe(0);
    expect(drawer.updateCheckStatus.peek()).toBe('install-failed');
    expect(drawer.updateStatusLabel.peek()).toBe('Install failed');
    expect(drawer.updateButtonLabel.peek()).toBe('Retry v9.9.9');
    expect(drawer.updateButtonColor.peek()).toBe('var(--color-error)');
  });
});

describe('the footer (P · S)', () => {
  it('follows the debloater, the divider included', () => {
    // The connect of `beforeAll` is an operation, and under load it runs past the footer's 500 ms
    // gate, so the feed shows it and keeps it for its linger after it ends. That is the app's
    // behaviour, not this case's subject, so the case starts from an empty feed.
    resetOperationsFeed();
    const bar = footer();

    // Nothing published is "everything visible", which is also the app's loading state.
    expect(bar.footerVisible.peek()).toEqual({
      currentOperations: true,
      hotkeys: true,
      themeSelector: true,
      // The zoom segment is in the middle group (`features/footer/components/zoom/`), so it counts towards
      // `middleVisible` and has to be hidden with the rest below.
      zoom: true,
      logs: true,
      mcp: true
    });
    // This sidecar runs no operation, so the indicator draws nothing and has no divider.
    // `footer.controller.client.test.ts` covers the divider with an operation listed.
    expect(bar.currentOperations.operations.peek()).toEqual([]);
    expect(bar.showProgressDivider.peek()).toBe(false);

    for (const id of [
      'footer.hotkeys',
      'footer.themeSelector',
      'footer.zoom',
      'footer.logs',
      'footer.mcp'
    ]) {
      published.features.hide(id);
    }
    expect(bar.footerVisible.peek()).toEqual({
      currentOperations: true,
      hotkeys: false,
      themeSelector: false,
      zoom: false,
      logs: false,
      mcp: false
    });

    published.features.show('footer.hotkeys');
    expect(bar.footerVisible.peek().hotkeys).toBe(true);

    published.features.hide('footer.taskProgress');
    expect(bar.showProgressDivider.peek()).toBe(false);
    expect(bar.footerVisible.peek().currentOperations).toBe(false);
  });

  it('shows the MCP pill unlit until the sidecar says otherwise, and clears its own dot', () => {
    const bar = footer();

    // `?? false` is conservative on purpose: a cold boot must not claim a server is running,
    // and this sidecar's MCP server is off.
    expect(bar.mcpEnabled.peek()).toBe(false);

    // The unread dot is the bus, not a query — `mcpPush.client.integration.test.ts` drives the real emission;
    // here it is the clear half that matters, since the bridge calls it before opening.
    expect(bar.mcpHasUnread.peek()).toBe(false);
    harness.root.api.events.mcpActivity.emit({
      id: 'act-1',
      type: 'tool_call',
      outcome: 'success',
      createdAt: 0
    });
    expect(bar.mcpHasUnread.peek()).toBe(true);
    bar.clearMcpUnread();
    expect(bar.mcpHasUnread.peek()).toBe(false);
  });

  it('toggles the activity drawer from the pill, and the dot lights again once it is shut', () => {
    const bar = footer();

    bar.toggleActivityDrawer();
    expect(published.drawer.opened.at(-1)).toBe('mcp-activity');

    // Activity arriving while the drawer is open is activity the user is watching go by, so it
    // lights nothing — the assertion that makes the close below more than cosmetic.
    harness.root.api.events.mcpActivity.emit({
      id: 'act-2',
      type: 'tool_call',
      outcome: 'success',
      createdAt: 0
    });
    expect(bar.mcpHasUnread.peek()).toBe(false);

    bar.toggleActivityDrawer();
    expect(published.drawer.closed.at(-1)).toBe('mcp-activity');

    harness.root.api.events.mcpActivity.emit({
      id: 'act-3',
      type: 'tool_call',
      outcome: 'success',
      createdAt: 0
    });
    expect(bar.mcpHasUnread.peek()).toBe(true);
    bar.clearMcpUnread();
  });

  it('opens the app menu from the version pill, and closes it again', () => {
    const info = footer().appInfo;

    // `__APP_VERSION__` is a compile-time define the test runner does not set, so the fallback
    // is what a headless root can ever see — the other arm belongs to a built bundle.
    expect(info.version).toBe('dev');

    info.onToggle();
    expect(published.drawer.opened.at(-1)).toBe('app-menu');

    // The second click is a CLOSE, through the whole published-service seam: the pill is the
    // only dismissal a docked, backdrop-less drawer has besides its own header button.
    info.onToggle();
    expect(published.drawer.closed.at(-1)).toBe('app-menu');
    expect(published.drawer.opened.filter((id) => id === 'app-menu')).toHaveLength(1);
  });

  it('cancels a real running export, refuses a second cancel, and collapses the popover', async () => {
    const operations = footer().currentOperations;

    // An empty panel is the `null` arm — there is no determinate row to average, which is
    // what puts the trigger bar in its indeterminate state rather than at 0%.
    expect(operations.runningCount.peek()).toBe(0);
    expect(operations.overallProgress.peek()).toBe(null);

    const operationId = `shell-export-${process.pid}`;
    await harness.trpc.export.exportToJSON.mutate({
      connectionId: target.connectionId,
      dbName: target.dbName,
      collectionName: EXPORT_COLLECTION,
      grant: await harness.sidecar.grant(join(tempDir, 'orders.json'), 'write'),
      operationId
    });

    operations.onToggleExpanded();
    expect(operations.isExpanded.peek()).toBe(true);

    // The row appears only once the export has been running ~500ms: the feed's display gate,
    // which is what keeps sub-second operations from flashing in the footer. Waiting for it is
    // therefore also the assertion that the gate opens, and it guarantees the cancel below hits a
    // genuinely running operation rather than racing the discovery poll.
    //
    // This is why the export targets `EXPORT_COLLECTION` and not `COLLECTION`: see that constant
    // for the measurement. A small fixture's export can finish inside the gate on a fast machine,
    // and the feed then drops the never-displayed row, as designed, and this wait times out.
    await waitFor(() => operations.operations.peek().some((op) => op.id === operationId), {
      label: 'the export row clearing the 500ms display gate'
    });

    await operations.onCancel(operationId);
    // The sidecar's own answer to a cancel, over the bus: it broadcasts a toast naming the
    // task, which is what proves the cancel reached the operation registry while it ran.
    await waitFor(() => harness.fakes.toasts.some((toast) => toast.message.endsWith('cancelled')), {
      label: 'the sidecar’s cancellation toast'
    });

    // `onCancel` refetched the list itself (and the sidecar pushed `operation:settled`), so
    // the verdict row is already here: it lingers as `cancelled`, and the running-only count
    // says nothing is active — the row list and the count deliberately disagree during the
    // verdict window.
    const row = operations.operations.peek()[0];
    expect(row?.id).toBe(operationId);
    expect(row?.title).toContain(EXPORT_COLLECTION);
    expect(row?.status).toBe('cancelled');
    expect(operations.runningCount.peek()).toBe(0);
    // The mean is over the RUNNING determinate rows, and there are none left.
    expect(operations.overallProgress.peek()).toBe(null);

    // A second cancel of the SAME row is refused: the task has settled, so the registry
    // answers `stopped: false` and broadcasts nothing rather than re-announcing the cancel.
    const cancelToasts = () =>
      harness.fakes.toasts.filter((toast) => toast.message.endsWith('cancelled')).length;
    const announced = cancelToasts();
    await operations.onCancel(operationId);
    expect(cancelToasts()).toBe(announced);
    expect(operations.operations.peek()[0]?.status).toBe('cancelled');

    // A cancelled operation lingers five seconds so the UI can show the verdict, then goes
    // — `operation:removed` drops the row on this side — and the popover closes itself on
    // the transition to zero rows.
    await waitFor(() => operations.operations.peek().length === 0, {
      timeoutMs: 20_000,
      label: 'the cancelled operation is evicted'
    });
    await waitFor(() => operations.isExpanded.peek() === false, {
      label: 'the auto-collapse effect'
    });

    // The cancel STOPPED the export; it did not only mute the row. The worker is terminated and the
    // partial file removed, so after the eviction window there is nothing at the path, and the
    // termination is not re-reported as a failure: no "failed" toast lands for a task the user
    // cancelled.
    expect(existsSync(join(tempDir, 'orders.json'))).toBe(false);
    expect(harness.fakes.toasts.some((toast) => toast.message.includes('failed'))).toBe(false);

    // `collapse()` is not `onToggleExpanded()` — it means close, and says so.
    operations.onToggleExpanded();
    expect(operations.isExpanded.peek()).toBe(true);
    operations.collapse();
    expect(operations.isExpanded.peek()).toBe(false);
  }, 60_000);
});

describe('the theme dropdown (P)', () => {
  it('lists what the provider published, and closes only when the activation succeeds', async () => {
    const selector = footer().ensureThemeSelector();
    const builtIns = getBuiltInThemes();
    const first = builtIns[0]!;
    const second = builtIns[1] ?? first;

    // The value half: three published signals, read inside computeds so they stay live.
    published.theme.setLoading(true);
    expect(selector.isLoading.peek()).toBe(true);
    published.theme.setLoading(false);
    expect(selector.isLoading.peek()).toBe(false);

    published.theme.setCurrent(first);
    expect(selector.currentThemeId.peek()).toBe(first.id);
    expect(selector.currentThemeName.peek()).toBe(first.name);

    published.theme.setList([
      { id: first.id, name: first.name, isBuiltIn: true },
      { id: 'custom-fixture', name: 'Mine', isBuiltIn: false }
    ]);
    expect(selector.builtIn.peek().map((t) => t.id)).toEqual([first.id]);
    expect(selector.custom.peek().map((t) => t.id)).toEqual(['custom-fixture']);

    // A built-in's swatches come from the bundled definitions, so the strip is populated
    // before `themeConfigs` has ever been pushed — the `rows` guard's other arm.
    expect(selector.getPreviewColors(first.id)).toHaveLength(6);
    // An id the map has never heard of falls through to the defaults rather than to nothing.
    expect(selector.getPreviewColors('no-such-theme')).toHaveLength(6);

    selector.openMenu();
    expect(selector.isOpen.peek()).toBe(true);
    await selector.handleThemeSelect(second.id);
    expect(published.theme.activated.at(-1)).toBe(second.id);
    expect(selector.isOpen.peek()).toBe(false);

    // A rejected activation leaves the menu open on the theme the user picked — logged, not
    // toasted, which is the behaviour the migration preserved.
    published.theme.activateError = new Error('write failed');
    selector.openMenu();
    await selector.handleThemeSelect(first.id);
    expect(published.theme.activated.at(-1)).toBe(first.id);
    expect(selector.isOpen.peek()).toBe(true);
    expect(harness.fakes.toasts.some((toast) => /theme/i.test(toast.message))).toBe(false);

    // "Customize Themes…" closes the menu and hands over to the drawer.
    selector.handleOpenEditor();
    expect(selector.isOpen.peek()).toBe(false);
    expect(published.drawer.opened.at(-1)).toBe('theme-editor');
  });

  it('takes the theme configs the bridge pushes from the root’s own subscription', async () => {
    const selector = footer().ensureThemeSelector();
    await waitFor(() => (harness.root.api.theme.all.data.peek()?.length ?? 0) > 0, {
      label: 'themes.getAll resolves on the root'
    });

    // What `themeSelector.bridge.ts` does in an effect, with the same source: the root's
    // `themes.getAll` subscription. This sidecar holds no custom theme, so every row is
    // built-in. The custom branch inside the walk is in `themeEditorPanel.client.integration.test.ts`.
    const rows = harness.root.api.theme.all.data.peek()!;
    selector.themeConfigs.set(rows);
    expect(rows.every((row) => row.isBuiltIn)).toBe(true);
    expect(selector.previewMap.peek().size).toBe(getBuiltInThemes().length);
    expect(selector.getPreviewColors(getBuiltInThemes()[0]!.id)).toHaveLength(6);
  });
});

describe('the server health banner (C)', () => {
  it('raises the banner on the third failure, clears it on a live probe, and stops at dispose', async () => {
    // Fake timers: the loop is 10s of bootstrap and then 30s or 5s per probe, which is a
    // minute of wall clock for four probes. `shouldAdvanceTime` keeps the real clock moving
    // underneath, so the sidecar's HTTP and SSE are unaffected.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let alive = true;
    let hold: Promise<void> | null = null;
    let pings = 0;
    const health: AppDeps['health'] = {
      ping: async () => {
        pings += 1;
        if (hold) await hold;
        return alive;
      },
      onServerStopped: () => () => {}
    };
    const local = await createIntegrationHarness({ deps: { health } });
    try {
      const banner = local.root.api.ensureServerHealthBanner();
      expect(banner.isDead.peek()).toBe(false);
      expect(pings).toBe(0);

      // The bootstrap delay applies to the first probe only.
      await vi.advanceTimersByTimeAsync(10_000);
      expect(pings).toBe(1);
      expect(banner.isDead.peek()).toBe(false);

      // A healthy probe schedules the next one 30s out, so nothing happens at 29.
      await vi.advanceTimersByTimeAsync(29_000);
      expect(pings).toBe(1);

      alive = false;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(pings).toBe(2);
      // One failure is not the banner — but it does switch the cadence to 5s.
      expect(banner.isDead.peek()).toBe(false);

      await vi.advanceTimersByTimeAsync(5_000);
      expect(pings).toBe(3);
      expect(banner.isDead.peek()).toBe(false);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(pings).toBe(4);
      expect(banner.isDead.peek()).toBe(true);

      // One live answer clears it and resets the count — and the next probe is 30s out again,
      // which is the delta the migration took deliberately (the hook restarted the loop, and
      // with it the 10s bootstrap, on every transition).
      alive = true;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(pings).toBe(5);
      expect(banner.isDead.peek()).toBe(false);
      await vi.advanceTimersByTimeAsync(29_000);
      expect(pings).toBe(5);

      // The guard the timer handle cannot cover: dispose lands while a probe is in flight.
      let release!: () => void;
      hold = new Promise<void>((resolve) => {
        release = resolve;
      });
      alive = false;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(pings).toBe(6);

      await local.dispose();
      hold = null;
      release();
      await vi.advanceTimersByTimeAsync(60_000);
      // The resolved probe neither counted its failure nor scheduled a successor.
      expect(pings).toBe(6);
      expect(banner.isDead.peek()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  }, 60_000);

  it('paints the restarting state before handing the webview over', () => {
    const banner = harness.root.api.ensureServerHealthBanner();

    banner.onReload();
    expect(banner.isReloading.peek()).toBe(true);
    expect(harness.fakes.platform.reloads).toBe(1);
  });
});
