/**
 * The React-published services, driven headlessly (`BRANCHES.md` → **P**).
 *
 * Four services — `features`, `drawer`, `keybindings`, `theme` — are mixed: the tree reads a
 * module signal a React provider publishes, and their commands are registered by that same
 * provider. Headless, nothing publishes and every command *drops with a warning*, so the
 * non-default side of every gate behind them is unreachable and a controller command that
 * writes one appears to work while changing nothing.
 *
 * `installPublishedServices()` supplies the missing half (`tests/helpers/client/publishedServices.ts`).
 * These cases prove the two that gate real branches, and prove them as CHAINS rather than as
 * flag reads — a controller command writes, the app's own signal carries it, another
 * controller's computed changes:
 *
 *  - **features (the debloater)** — `appMenuDrawer.setFeatureVisible(...)` moves what
 *    `resultViewer.showResultHeader` and the export-dropdown member see, in a different
 *    subtree. Plus `canHideFeature`'s last-non-chart-view guard, which is a rule no default
 *    state can reach.
 *  - **drawer** — the AppMenuDrawer's reset-on-close effect: an update check leaves a status
 *    behind (through the faked updater), and closing the drawer resets it.
 *
 * Needs `mongodb-plain` (docker/docker-compose.test.yml, 27025) and
 * `bun run test:client:integration`.
 */
import type { Update } from '@tauri-apps/plugin-updater';
import {
  arrangeConnection,
  type ConnectedCollection,
  executeQueryTab,
  openCollectionTab,
  queryTabMember
} from '@tests/clientIntegration/arrange';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor
} from '@tests/clientIntegration/harness';
import { type SeededCollection, seedCollection } from '@tests/clientIntegration/mongo';
import {
  installPublishedServices,
  type PublishedServices
} from '@tests/helpers/client/publishedServices';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

const COLLECTION = 'tickets';
const SEED = [{ _id: 't1', state: 'open' }];

let fixture: SeededCollection;
let harness: IntegrationHarness;
let published: PublishedServices;
let target: ConnectedCollection;
let tabId: string;

beforeAll(async () => {
  published = installPublishedServices();
  fixture = await seedCollection('published', COLLECTION, SEED);
  harness = await createIntegrationHarness();
  target = await arrangeConnection(harness, {
    label: 'published',
    dbName: fixture.dbName,
    collectionName: COLLECTION
  });
  tabId = await openCollectionTab(harness, target);
  await executeQueryTab(harness, tabId, {
    until: () => queryTabMember(harness, tabId).resultViewer.documentCount.peek() === SEED.length
  });
}, 90_000);

afterEach(() => {
  // Every case starts from "the debloater hides nothing / no drawer open", which is also the
  // headless default — so a leak between cases would be invisible without this.
  published.features.set({});
  published.drawer.setOpen([]);
});

afterAll(async () => {
  published?.dispose();
  await harness?.dispose();
  await stopSharedSidecar();
  await fixture?.drop();
});

describe('P — feature visibility, written by one controller and read by another', () => {
  it('hides the result header from the app menu, in a different subtree', () => {
    const drawer = harness.root.api.ensureAppMenuDrawer();
    const viewer = queryTabMember(harness, tabId).resultViewer;

    // Default: everything visible, which is the loading state of the real context too.
    expect(viewer.showResultHeader.peek()).toBe(true);

    // The whole header off — the outer conjunct of a six-read gate.
    drawer.setFeatureVisible('resultHeader', false);
    expect(viewer.showResultHeader.peek()).toBe(false);

    // Back on, then the five inner ones off one at a time: the gate needs the header AND at
    // least one of its parts, so it only goes false on the last of them.
    drawer.setFeatureVisible('resultHeader', true);
    const parts = [
      'resultHeader.stats',
      'resultHeader.viewSwitch',
      'resultHeader.export',
      'resultHeader.fullscreen',
      'resultHeader.loadMore'
    ];
    parts.forEach((id, index) => {
      drawer.setFeatureVisible(id, false);
      const isLast = index === parts.length - 1;
      expect(viewer.showResultHeader.peek()).toBe(!isLast);
    });

    // And the write went through the service, not around it.
    expect(published.features.calls.at(-1)).toEqual({
      featureId: 'resultHeader.loadMore',
      visible: false
    });
  });

  it('drops the export dropdown MEMBER when its feature is hidden', () => {
    const drawer = harness.root.api.ensureAppMenuDrawer();
    const viewer = queryTabMember(harness, tabId).resultViewer;

    // The dropdown is an `attachWhen` child gated on `resultHeader.export` among other
    // conjuncts, so this is a lifetime consequence of a published value — the strongest kind
    // of proof that the tree really reads it.
    expect(viewer.exportDropdown.peek()).not.toBeNull();

    drawer.setFeatureVisible('resultHeader.export', false);
    expect(viewer.exportDropdown.peek()).toBeNull();

    drawer.setFeatureVisible('resultHeader.export', true);
    expect(viewer.exportDropdown.peek()).not.toBeNull();
  });

  it('locks the last non-chart result view on — the guard no default state can reach', () => {
    const drawer = harness.root.api.ensureAppMenuDrawer();

    // With every view visible, any one of them may be hidden.
    expect(drawer.canHideFeature('result.view.table')).toBe(true);
    expect(drawer.canHideFeature('result.view.tree')).toBe(true);

    // Hide all but one, and the last one's toggle locks: the debloater must never leave a result
    // with no non-chart view (`.wiki/pitfalls/feature-visibility-guardrails.md`). There are FIVE
    // non-chart views, not three: `raw` and `visual` are in the group too (`featureRegistry.ts`).
    drawer.setFeatureVisible('result.view.table', false);
    drawer.setFeatureVisible('result.view.advanced_explain', false);
    drawer.setFeatureVisible('result.view.raw', false);
    expect(drawer.canHideFeature('result.view.tree')).toBe(true);
    drawer.setFeatureVisible('result.view.visual', false);
    expect(drawer.canHideFeature('result.view.tree')).toBe(false);
    // The chart view is exempt from the rule, so it stays hideable.
    expect(drawer.canHideFeature('result.view.chart')).toBe(true);
  });
});

describe('P — the drawer, and the effect that hangs off it', () => {
  it('resets the update-check status when the drawer closes', async () => {
    const drawer = harness.root.api.ensureAppMenuDrawer();

    // Arrange: the drawer open, and an update waiting (the fake updater is mechanism C).
    published.drawer.setOpen(['app-menu']);
    harness.fakes.updater.nextUpdate = { version: '9.9.9' } as Update;

    await drawer.onCheckForUpdates();
    await waitFor(() => drawer.updateCheckStatus.peek() === 'available', {
      label: 'update check resolves'
    });
    expect(drawer.foundVersion.peek()).toBe('9.9.9');
    expect(harness.fakes.updater.checks).toBeGreaterThan(0);

    // The branch under test: the controller outlives its drawer content, so its reset hangs
    // off `deps.drawer.isOpen` rather than disposal. Closing publishes, the effect re-runs.
    //
    // It resets the TRANSIENT half only: a waiting update survives the close, so the button cannot
    // forget an install the startup banner is still offering. Both halves are asserted.
    published.drawer.setOpen([]);
    await waitFor(() => drawer.updateCheckStatus.peek() === 'available', {
      label: 'the offer survives the close'
    });
    expect(drawer.foundVersion.peek()).toBe('9.9.9');

    // With nothing waiting, the same close does land on idle.
    harness.fakes.updater.nextUpdate = null;
    published.drawer.setOpen(['app-menu']);
    await drawer.onCheckForUpdates();
    published.drawer.setOpen([]);
    await waitFor(() => drawer.updateCheckStatus.peek() === 'idle', {
      label: 'reset-on-close effect'
    });
    expect(drawer.foundVersion.peek()).toBeNull();
  });

  it('carries a controller’s own close through the published stack', async () => {
    const panel = harness.root.api.ensureThemeEditorPanel();

    published.drawer.setOpen(['theme-editor']);
    expect(panel.isOpen.peek()).toBe(true);
    const openedOn = panel.currentThemeId.peek();

    // `deps.drawer.close` is a registered COMMAND: unregistered it drops with a warning and
    // nothing moves — the silent failure this stand-in removes. Here it publishes, so the
    // panel's own `isOpen` computed follows its own close, which is the round trip.
    await panel.handleClose();

    expect(published.drawer.closed).toEqual(['theme-editor']);
    expect(panel.isOpen.peek()).toBe(false);
    // The revert runs TWICE, and both are the app: `handleClose` reverts before it closes, then
    // the deactivate effect reverts again once the published stack says closed. That second one
    // is the path a *programmatic* close takes, and it only runs because the close round-tripped
    // through the published signal. Each revert previews the theme the panel opened on, then
    // ends preview mode, because `previewTheme(null)` alone restores nothing (0edbe01a). One
    // pair here would mean the stand-in never published.
    expect(published.theme.previews.map((theme) => theme?.id ?? null)).toEqual([
      openedOn,
      null,
      openedOn,
      null
    ]);
  });
});
