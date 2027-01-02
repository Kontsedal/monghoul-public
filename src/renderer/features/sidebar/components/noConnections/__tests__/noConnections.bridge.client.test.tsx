/**
 * The bridge test for the first-run empty state. `onOpenSettings` reaches `openDrawer('app-menu')`,
 * because the bridge reads `useDrawer`, and the Sidebar's callback reaches the controller.
 */
import { fireEvent, render, screen } from '@testing-library/react';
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

describe('NoConnections bridge', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('opens the Settings drawer, where the preferences live', () => {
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
