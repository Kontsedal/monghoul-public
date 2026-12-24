/**
 * The modal layer end to end: `openModal(id, props)`, the provider publishes, the tree builds
 * the controller, the mount point attaches, the modal paints.
 *
 * The modal controller tests never render a mount point, so "the component gets a controller"
 * would otherwise be verified only by the running app. `modalChild.client.test.ts` pins the tree half
 * against a mocked registry; this file pins the whole chain against the real registry, with a
 * real root, a real `ModalProvider` and a real modal.
 *
 * `report-issue` is the modal under test because it is the lightest one that has a controller:
 * no props, and its dependency surface is `deps.diagnostics` / `deps.clipboard`, which are
 * unregistered no-ops here (they warn and drop, by design).
 */

import { __resetServicesForTest } from '@renderer/platform/services';
import { MODAL_CONTROLLERS } from '@renderer/workspace/modals/controllerCatalog';
import {
  __resetModalControllersForTest,
  installModalControllers
} from '@renderer/workspace/modals/controllerRegistry';
import { __resetModalStackForTest } from '@renderer/workspace/modals/modalStack';
import {
  __resetModalResolverForTest,
  installModalLoader,
  ModalProvider,
  useModals
} from '@renderer/workspace/modals/modalSystem';
import { loadRegistryModal, resolveRegistryModal } from '@renderer/workspace/modals/registry';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { testHarness } from '@tests/helpers/client/testing';
import type { ReactNode } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The vanilla client the root injects as `deps.trpc`. The root's own construction reads fire
 * against it; nothing here asserts on them, and an unmocked slot's throw is swallowed by olas
 * (as in `footer.bridge.client.test.tsx`).
 *
 * `panel.rename` is present because a modal controller reads it at construction, and a member
 * whose construction throws is skipped by the collection (routed to `onError`), so the modal
 * would never appear, with the reason only in the log.
 */
vi.mock('@renderer/platform/client', () => ({
  trpcClient: { panel: { rename: { mutate: async () => ({}) } } }
}));

/** Opens / closes on command, the way a real trigger does. */
function Trigger({ onReady }: { onReady: (api: ReturnType<typeof useModals>) => void }) {
  const modals = useModals();
  onReady(modals);
  return null;
}

function renderModalLayer() {
  const harness = testHarness();
  let modals: ReturnType<typeof useModals> | null = null;

  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <harness.wrapper>
        <ModalProvider resolveModal={resolveRegistryModal}>
          <Trigger
            onReady={(m) => {
              modals = m;
            }}
          />
          {children}
        </ModalProvider>
      </harness.wrapper>
    );
  }

  const view = render(<div />, { wrapper: Wrapper });
  return { view, harness, getModals: () => modals! };
}

/**
 * The two modals' code, loaded and transformed once before the cases. A case's `waitFor` waits 1 s
 * for the modal to paint, and the first transform of a modal's module took longer than that on a
 * loaded machine. The cases still open each modal through the loader; it answers from its cache.
 */
beforeAll(async () => {
  await Promise.all([loadRegistryModal('report-issue'), loadRegistryModal('rename-panel')]);
}, 60_000);

beforeEach(() => {
  // The catalogs are named by the app's entry (`trpc.tsx`), not by the modal system, so a test that
  // drives the real chain installs them itself. A test that never opens a registry modal then pays
  // for neither catalog.
  installModalControllers(MODAL_CONTROLLERS);
  // Both modals here load on their first open, as in the app.
  installModalLoader(loadRegistryModal);
  __resetModalStackForTest();
  __resetServicesForTest();
});
afterEach(() => {
  // Unmount first: the three resets write module-level signals the mounted layer subscribes
  // to, which is a React update outside `act`. RTL's auto-cleanup runs after this hook.
  cleanup();
  __resetModalControllersForTest();
  __resetModalResolverForTest();
  __resetModalStackForTest();
  __resetServicesForTest();
});

describe('the modal layer — open, attach, close', () => {
  it('paints a modal whose controller the TREE built', async () => {
    const { getModals, harness } = renderModalLayer();

    await act(async () => {
      getModals().openModal('report-issue', {});
    });

    // The modal's own heading — reached only if `useModalApi()` answered, which it can only do
    // if the provider published, the collection built the host, and the host's dynamic import
    // resolved. Red if any of those three is broken.
    await waitFor(() => expect(screen.getByText('Report Issue')).toBeInTheDocument());
    expect(harness.root.api.modal.api.peek()).not.toBeNull();

    // `waitFor` returns the moment the heading paints, but the controller the tree just built
    // has its own reads in flight — drain them inside the case rather than letting them land
    // outside `act` after it.
    await act(async () => {
      await harness.root.waitForIdle();
    });
  });

  it('drops the controller when the modal closes', async () => {
    const { getModals, harness } = renderModalLayer();
    await act(async () => {
      getModals().openModal('report-issue', {});
    });
    await waitFor(() => expect(harness.root.api.modal.api.peek()).not.toBeNull());

    await act(async () => {
      getModals().closeModal('report-issue');
    });

    expect(screen.queryByText('Report Issue')).not.toBeInTheDocument();
    await waitFor(() => expect(harness.root.api.modal.api.peek()).toBeNull());
  });

  it('carries the open props into the controller the modal attaches to', async () => {
    // The cheapest proof that the second argument of `openModal(id, props)` reaches the
    // controller. `rename-panel` seeds its name field from `currentName`, so the value in the input
    // is the prop, and it needs no server data to show it.
    const { getModals, harness } = renderModalLayer();

    await act(async () => {
      getModals().openModal('rename-panel', { panelId: 'p1', currentName: 'Left panel' });
    });

    await waitFor(() => expect(screen.getByDisplayValue('Left panel')).toBeInTheDocument());

    // As above: the input paints before the controller's own reads settle.
    await act(async () => {
      await harness.root.waitForIdle();
    });
  });

  it('builds nothing while no modal is open', () => {
    const { harness } = renderModalLayer();

    expect(harness.root.api.modal.api.peek()).toBeNull();
  });
});
