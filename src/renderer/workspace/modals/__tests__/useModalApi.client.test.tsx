/**
 * `useModalApi()` must answer for the modal that is rendering, or not at all.
 *
 * The hazard is an ordering one and it only shows on a modal-over-modal open. `ModalProvider`
 * publishes its stack top from a **layout** effect, so on the turn a second modal is pushed React
 * has already rendered the new component while the tree still holds the covered modal's
 * controller. A mount point that takes whatever `root.modal.api` holds therefore hands modal B's
 * bridge modal A's controller: every field B's bridge reads is `undefined`, and the `TypeError`
 * lands in `ModalProvider`, which sits above the app's `ErrorBoundary` in `trpc.tsx`. React
 * unmounts the root and the window goes blank.
 *
 * Live path: the MCP settings modal's "Full history in Logs" opens `logs` on top of `mcp`.
 *
 * The registry is mocked so a probe can stand in for a real modal: the case is about which
 * controller reaches which component, not about any modal's dependency surface.
 */
import { defineController } from '@kontsedal/olas-core';
import { __resetServicesForTest } from '@renderer/platform/services';
import {
  __resetModalControllersForTest,
  installModalControllers
} from '@renderer/workspace/modals/controllerRegistry';
import { __resetModalStackForTest } from '@renderer/workspace/modals/modalStack';
import { ModalProvider, useModals } from '@renderer/workspace/modals/modalSystem';
import { useModalApi } from '@renderer/workspace/modals/useModalApi';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { testHarness } from '@tests/helpers/client/testing';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@renderer/platform/client', () => ({ trpcClient: {} }));

/** Every api carries the id of the modal it belongs to, so a mismatch is directly observable. */
const belongsToItsOwnModal = defineController(((_ctx: any, props: { modalId: string }) => ({
  belongsTo: props.modalId
})) as never);
const CONTROLLERS = { mcp: belongsToItsOwnModal, logs: belongsToItsOwnModal };

/** What each probe render saw: which modal it IS, and which modal's api it was handed. */
const seen: Array<{ renderedFor: string; belongsTo: string | null }> = [];

function Probe({ id }: { id: string }) {
  const api = useModalApi<{ belongsTo: string }>();
  seen.push({ renderedFor: id, belongsTo: api?.belongsTo ?? null });
  return api ? <div data-testid={`probe-${id}`}>{api.belongsTo}</div> : null;
}

function renderModalLayer() {
  const harness = testHarness();
  let modals: ReturnType<typeof useModals> | null = null;

  function Trigger() {
    modals = useModals();
    return null;
  }

  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <harness.wrapper>
        <ModalProvider resolveModal={(id) => <Probe id={id} />}>
          <Trigger />
          {children}
        </ModalProvider>
      </harness.wrapper>
    );
  }

  render(<div />, { wrapper: Wrapper });
  return { harness, getModals: () => modals! };
}

beforeEach(() => {
  seen.length = 0;
  installModalControllers(CONTROLLERS as never);
  __resetModalStackForTest();
  __resetServicesForTest();
});
afterEach(() => {
  cleanup();
  __resetModalControllersForTest();
  __resetModalStackForTest();
  __resetServicesForTest();
});

describe('useModalApi', () => {
  it('answers with the rendering modal’s own controller', async () => {
    const { getModals } = renderModalLayer();

    await act(async () => {
      getModals().openModal('mcp', {});
    });

    await waitFor(() => expect(seen.at(-1)?.belongsTo).toBe('mcp'));
  });

  it('never hands a modal the controller of the one it covered', async () => {
    const { getModals } = renderModalLayer();

    await act(async () => {
      getModals().openModal('mcp', {});
    });
    await waitFor(() => expect(seen.at(-1)?.belongsTo).toBe('mcp'));

    // The live crash, with the real two ids: `logs` opening on top of `mcp`.
    await act(async () => {
      getModals().openModal('logs', {});
    });
    await waitFor(() => expect(seen.at(-1)?.belongsTo).toBe('logs'));

    // EVERY render, including the one between the push and the layout effect that publishes it.
    // A single frame of `beta` holding `alpha`'s api is a `TypeError` in the real bridge.
    const foreign = seen.filter((s) => s.belongsTo !== null && s.belongsTo !== s.renderedFor);
    expect(foreign).toEqual([]);
  });

  it('answers null rather than a foreign controller while nothing matches', async () => {
    const { getModals } = renderModalLayer();

    await act(async () => {
      getModals().openModal('mcp', {});
    });
    await act(async () => {
      getModals().openModal('logs', {});
    });
    await act(async () => {
      getModals().closeModal('logs');
    });

    await waitFor(() => expect(seen.at(-1)?.belongsTo).toBe('mcp'));
    expect(seen.filter((s) => s.belongsTo !== null && s.belongsTo !== s.renderedFor)).toEqual([]);
  });
});
