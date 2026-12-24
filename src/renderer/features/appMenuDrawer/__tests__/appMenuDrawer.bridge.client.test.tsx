/**
 * The bridge test for the app menu drawer's debloater.
 *
 * The debloater's contract is three **functions**, and `InterfaceDebloater` is `memo()`-wrapped,
 * so the switch only re-renders if the bridge hands it *new function identities* when the
 * visibility map moves. Nothing else in the stack notices if it stops doing that: types match
 * wrapped or unwrapped, the controller test is correct either way (what breaks is React's
 * re-render, three layers up), and lint cannot express "this function must be re-created".
 *
 * Two bridge defects would freeze the switch in the real UI and pass everything else:
 *
 * 1. deleting `use(api.featureVisibility)` and its `useMemo` dependency, so the bridge never
 *    re-renders;
 * 2. passing `api.isFeatureVisible` / `api.setFeatureVisible` / `api.canHideFeature` straight
 *    through instead of wrapping them: the bridge re-renders, `memo()` bails out, and the switch
 *    is just as frozen.
 *
 * This test fails on both. It renders the real view through the real bridge over the real
 * `featureVisibilityService`, and asserts on `aria-checked`, the only place the freeze is
 * observable. The `features` side is not mocked: it goes through
 * `registerFeatureVisibilityCommands` / `publishFeatureVisibility`, which is what `ServiceBridge`
 * does with the context's optimistic map.
 */
import { DrawerProvider, useDrawer } from '@renderer/contexts/drawerContext';
import {
  __resetServicesForTest,
  publishFeatureVisibility,
  publishOpenDrawers,
  registerFeatureVisibilityCommands
} from '@renderer/platform/services';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { testHarness } from '@tests/helpers/client/testing';
import type { ReactNode } from 'react';
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.stubGlobal('__APP_VERSION__', '1.4.10');

// The drawer's bridge does not touch react-query: all six prefs are olas, read off the (unmocked)
// vanilla client by the controller. This mock is a no-op kept only so the real lazy proxy is never
// reached; the debloater seam this file gates goes through the feature-visibility service, not
// tRPC.
import { AppMenuDrawer } from '@renderer/features/appMenuDrawer/index';

const TREE = 'result.view.tree';
const TABLE = 'result.view.table';

/** The `Drawer` shell reads the React context, so something has to open it. */
function OpenTheDrawer(): null {
  const { openDrawer } = useDrawer();
  useEffect(() => {
    openDrawer('app-menu');
  }, [openDrawer]);
  return null;
}

/**
 * The live half of `FeatureVisibilityService`, wired the way
 * `ServiceBridge` + `FeatureVisibilityContext` wire it together: the write
 * updates the optimistic map and republishes it.
 */
function wireFeatureVisibility() {
  const map: Record<string, boolean> = {};
  const setVisible = vi.fn((featureId: string, visible: boolean) => {
    if (visible) delete map[featureId];
    else map[featureId] = false;
    publishFeatureVisibility({ ...map });
  });
  registerFeatureVisibilityCommands({ setVisible });
  return { setVisible, publish: (next: Record<string, boolean>) => publishFeatureVisibility(next) };
}

/**
 * Mounts the drawer and DRAINS the root's in-flight queries inside `act`: `render` returns as soon
 * as React commits, but the root's construction fetches resolve later and would re-render
 * `AppMenuDrawerBound` outside `act`.
 */
async function renderDrawer() {
  const { wrapper: HarnessWrapper, root } = testHarness();
  publishOpenDrawers(['app-menu']);

  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <HarnessWrapper>
        <DrawerProvider>
          <OpenTheDrawer />
          {children}
        </DrawerProvider>
      </HarnessWrapper>
    );
  }

  render(<AppMenuDrawer />, { wrapper: Wrapper });
  await act(async () => {
    await root.waitForIdle();
  });
  // The debloater lives on the Interface tab.
  fireEvent.click(screen.getByRole('tab', { name: 'Interface' }));
}

/** The `aria-checked` the user actually sees, through `memo()` and all. */
const switchFor = (featureId: string) =>
  within(screen.getByTestId(`feature-toggle-${featureId}`)).getByRole('switch');

describe('AppMenuDrawer bridge — the debloater re-renders when visibility moves', () => {
  beforeEach(() => {
    __resetServicesForTest();
  });

  afterEach(() => {
    // The service signals are module-level, so they outlive a render — and writing them under
    // a mounted drawer is a React update outside `act`, so unmount first. RTL's auto-cleanup
    // runs after this hook, not before it (vitest stacks `afterEach` in reverse).
    cleanup();
    __resetServicesForTest();
  });

  it('flips the switch the user clicked', async () => {
    const { setVisible } = wireFeatureVisibility();
    await renderDrawer();

    expect(switchFor(TREE)).toHaveAttribute('aria-checked', 'true');

    fireEvent.click(switchFor(TREE));

    expect(setVisible).toHaveBeenCalledWith(TREE, false);
    // Fails if the api methods are passed through unwrapped, or the `featureVisibility`
    // subscription is removed: the switch stays 'true'.
    expect(switchFor(TREE)).toHaveAttribute('aria-checked', 'false');
  });

  it('re-renders on a map published from outside the drawer', async () => {
    // The server seed landing, or a write from another window.
    const { publish } = wireFeatureVisibility();
    await renderDrawer();

    expect(switchFor(TABLE)).toHaveAttribute('aria-checked', 'true');

    // `act` because this write starts outside React, where `fireEvent` wraps its
    // own — which is what `ServiceBridge`'s effect does in the app.
    act(() => publish({ [TABLE]: false }));

    expect(switchFor(TABLE)).toHaveAttribute('aria-checked', 'false');
  });

  it('locks the last visible non-chart result view, live', async () => {
    // `canHideFeature` goes stale in exactly the same way, and its symptom is the
    // `disabled` attribute rather than `aria-checked`.
    const { setVisible } = wireFeatureVisibility();
    await renderDrawer();

    expect(switchFor(TABLE)).not.toHaveAttribute('aria-disabled');

    for (const id of [TREE, 'result.view.advanced_explain', 'result.view.raw']) {
      fireEvent.click(switchFor(id));
    }
    expect(switchFor(TABLE)).not.toHaveAttribute('aria-disabled');

    fireEvent.click(switchFor('result.view.visual'));

    expect(setVisible).toHaveBeenCalledTimes(4);
    // Locked, but still in the tab order, and described by its reason.
    expect(switchFor(TABLE)).toHaveAttribute('aria-disabled', 'true');
    expect(switchFor(TABLE)).not.toBeDisabled();
    expect(switchFor(TABLE)).toHaveAttribute('aria-describedby', `feature-lock-${TABLE}`);
    expect(document.getElementById(`feature-lock-${TABLE}`)).toHaveTextContent('Kept on');
  });
});
