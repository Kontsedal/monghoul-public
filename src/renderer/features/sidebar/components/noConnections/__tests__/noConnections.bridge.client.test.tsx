/**
 * The bridge test for the first-run empty state, which asks for consent only. Two seams matter:
 *
 * 1. The telemetry value reaches the `memo()`-wrapped view only because the bridge `use()`s the
 *    controller's computed and rebuilds the contract. Drop `use(api.telemetryEnabled)` and the row
 *    freezes at the default even after the optimistic toggle. The read is asynchronous, so the
 *    "stored value" case awaits.
 * 2. `onOpenSettings` reaches `openDrawer('app-menu')`, because the bridge reads `useDrawer`.
 *
 * The vanilla client is the root's `deps.trpc`. The hooks client is a no-op mock.
 */
import { getTelemetryEnabledQuery } from '@renderer/data/queries/uiState';
import { PREFERENCE_COPY } from '@renderer/workspace/settings/preferenceCopy';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { testHarness } from '@tests/helpers/client/testing';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** The drawer context the bridge reads to reach Settings. */
const { openDrawer } = vi.hoisted(() => ({ openDrawer: vi.fn() }));

vi.mock('@renderer/contexts/drawerContext', () => ({
  useDrawer: () => ({
    openDrawer,
    closeDrawer: vi.fn(),
    toggleDrawer: vi.fn(),
    isOpen: () => false,
    openDrawers: []
  })
}));

const { server, reads, writes } = vi.hoisted(() => {
  const server = {
    telemetry: undefined as boolean | undefined,
    tips: undefined as boolean | undefined,
    autoUpdate: undefined as boolean | undefined,
    autoSchema: undefined as boolean | undefined,
    sampleSize: undefined as number | undefined
  };
  const reads = {
    telemetry: vi.fn(async () => server.telemetry),
    autoSchema: vi.fn(async () => server.autoSchema),
    sampleSize: vi.fn(async () => server.sampleSize),
    autoUpdate: vi.fn(async () => server.autoUpdate),
    tips: vi.fn(async () => server.tips)
  };
  const writes = {
    telemetry: vi.fn(async (_input: { enabled: boolean }) => ({})),
    autoSchema: vi.fn(async (_input: { enabled: boolean }) => ({})),
    sampleSize: vi.fn(async (_input: { size: number }) => ({})),
    autoUpdate: vi.fn(async (_input: { enabled: boolean }) => ({})),
    tips: vi.fn(async (_input: { enabled: boolean }) => ({}))
  };
  return { server, reads, writes };
});

// The hooks client is a no-op mock, so the real lazy proxy is never reached. The vanilla client
// that `createAppRoot` injects as `deps.trpc` serves the reads through `query` and the writes
// through `mutate`. The root's other construction reads hit undefined slots; those fetchers throw
// and olas swallows the throw.
vi.mock('@renderer/platform/client', () => ({
  trpcClient: {
    uiState: {
      getTelemetryEnabled: { query: reads.telemetry },
      getAutoSchemaAnalysis: { query: reads.autoSchema },
      getSchemaSampleSize: { query: reads.sampleSize },
      getAutoUpdateEnabled: { query: reads.autoUpdate },
      getTipsEnabled: { query: reads.tips },
      setTelemetryEnabled: { mutate: writes.telemetry },
      setAutoSchemaAnalysis: { mutate: writes.autoSchema },
      setSchemaSampleSize: { mutate: writes.sampleSize },
      setAutoUpdateEnabled: { mutate: writes.autoUpdate },
      setTipsEnabled: { mutate: writes.tips }
    }
  }
}));

import { NoConnections } from '@renderer/features/sidebar/components/noConnections/index';
import { noConnectionsController } from '@renderer/features/sidebar/components/noConnections/noConnections.controller';
import { useSession } from '@tests/helpers/client/useSession';

/**
 * A plain wrapper so the callback swap case can `rerender` with a new `onAddConnection`. The panel
 * takes its `api` as a prop, so the harness stands in for the owner (`sidebarController`) with a
 * session of its own, as `resultViewer.bridge.client.test.tsx` does.
 */
function Harness({ onAddConnection }: { onAddConnection: () => void }) {
  const api = useSession(noConnectionsController, undefined);
  return <NoConnections api={api} onAddConnection={onAddConnection} />;
}

function renderPanel(onAddConnection: () => void = vi.fn()) {
  const { wrapper: HarnessWrapper } = testHarness();
  function Wrapper({ children }: { children: ReactNode }) {
    return <HarnessWrapper>{children}</HarnessWrapper>;
  }
  return render(<Harness onAddConnection={onAddConnection} />, { wrapper: Wrapper });
}

/**
 * The consent checkbox, reached through both `memo()` boundaries. It is matched by a regex name:
 * `Checkbox` puts the label and its description in one `<label>`, so the accessible name is both
 * sentences joined.
 */
const consentBox = () =>
  screen.getByRole('checkbox', { name: new RegExp(PREFERENCE_COPY.telemetry.label) });

describe('NoConnections bridge', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    server.telemetry = undefined;
  });

  /*
   * The telemetry read/write pair and the overlay that protects a just-clicked value. The other
   * preferences live in Settings (`appMenuDrawer`), whose own bridge and controller tests cover
   * them.
   */
  it('paints the default while the read is still undefined', () => {
    renderPanel();

    expect(consentBox()).not.toBeChecked();
  });

  it('renders what the sidecar stored once the read has resolved', async () => {
    // Red if the read seam is dropped: the row would keep its default, because neither the
    // controller's `createQuery` nor the bridge's `use()` would move the stored value.
    server.telemetry = true;

    renderPanel();

    await waitFor(() => expect(consentBox()).toBeChecked());
  });

  it('flips the checkbox the user clicked and writes through the vanilla client', () => {
    renderPanel();

    fireEvent.click(consentBox());

    expect(consentBox()).toBeChecked();
    expect(writes.telemetry).toHaveBeenCalledWith({ enabled: true });
  });

  it('does not let an olas refetch clobber the value the user just clicked', async () => {
    // The overlay, end to end: click, then let a stale read land via an explicit refetch (the
    // telemetry write does not invalidate). The optimistic `localTelemetry` must win —
    // `local ?? sub.data ?? default`.
    server.telemetry = true;
    renderPanel();
    await waitFor(() => expect(consentBox()).toBeChecked());

    fireEvent.click(consentBox());
    expect(consentBox()).not.toBeChecked();

    await act(async () => {
      await getTelemetryEnabledQuery.invalidate();
    });

    expect(consentBox()).not.toBeChecked();
  });

  it('refetches nothing after the write, which never did', async () => {
    // Telemetry has no `onSuccess`, so its write never invalidates the read.
    renderPanel();
    await waitFor(() => expect(reads.telemetry).toHaveBeenCalledTimes(1));

    fireEvent.click(consentBox());

    await waitFor(() => expect(writes.telemetry).toHaveBeenCalledTimes(1));
    expect(reads.telemetry).toHaveBeenCalledTimes(1);
  });

  it('opens the Settings drawer, where the other four preferences live', () => {
    renderPanel();

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));

    expect(openDrawer).toHaveBeenCalledWith('app-menu');
  });

  it('calls the Sidebar callback the button was rendered with, including after a swap', () => {
    // The Sidebar's callback can be re-minted while this panel is mounted; the pushed command
    // has to follow.
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = renderPanel(first);

    fireEvent.click(screen.getByTestId('empty-state-add-connection-btn'));
    expect(first).toHaveBeenCalledTimes(1);

    rerender(<Harness onAddConnection={second} />);
    fireEvent.click(screen.getByTestId('empty-state-add-connection-btn'));

    expect(second).toHaveBeenCalledTimes(1);
    expect(first).toHaveBeenCalledTimes(1);
  });
});
