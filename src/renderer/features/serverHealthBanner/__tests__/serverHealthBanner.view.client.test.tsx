import { ServerHealthBannerView } from '@renderer/features/serverHealthBanner/serverHealthBanner.view';
import type { ServerHealthBannerController } from '@renderer/features/serverHealthBanner/serverHealthBanner.view.types';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

function makeController(
  overrides: Partial<ServerHealthBannerController> = {}
): ServerHealthBannerController {
  return {
    isDead: false,
    isStopped: false,
    isReloading: false,
    onReload: vi.fn(),
    onRestart: vi.fn(),
    ...overrides
  };
}

describe('ServerHealthBannerView', () => {
  it('stays hidden while the backend is healthy', () => {
    const { container } = render(<ServerHealthBannerView controller={makeController()} />);

    expect(container).toBeEmptyDOMElement();
  });

  it('explains the failure and lets the user restart the app', () => {
    const onReload = vi.fn();
    render(<ServerHealthBannerView controller={makeController({ isDead: true, onReload })} />);

    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByText(/Server connection lost/)).toBeInTheDocument();
    const restart = screen.getByRole('button', { name: 'Restart App' });
    expect(restart).toBeEnabled();

    fireEvent.click(restart);

    expect(onReload).toHaveBeenCalledOnce();
  });

  it('prevents duplicate restarts while the app is shutting down', () => {
    const onReload = vi.fn();
    render(
      <ServerHealthBannerView
        controller={makeController({ isDead: true, isReloading: true, onReload })}
      />
    );

    const restart = screen.getByRole('button', { name: 'Restarting...' });
    expect(restart).toBeDisabled();
    expect(restart.querySelector('svg')).toHaveClass('animate-spin');

    fireEvent.click(restart);

    expect(onReload).not.toHaveBeenCalled();
  });
});

describe('ServerHealthBannerView — the background service stopped', () => {
  it('says what stopped, what is lost, and restarts the whole app', () => {
    const onReload = vi.fn();
    const onRestart = vi.fn();
    render(
      <ServerHealthBannerView
        controller={makeController({ isDead: true, isStopped: true, onReload, onRestart })}
      />
    );

    expect(screen.getByRole('alert')).toHaveTextContent(
      "Monghoul's background service stopped. Queries, saves and connections do not work until Monghoul restarts. Text you typed since then is not saved, so copy what you need first."
    );
    expect(screen.queryByText(/Server connection lost/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Restart Monghoul' }));

    expect(onRestart).toHaveBeenCalledOnce();
    expect(onReload).not.toHaveBeenCalled();
  });

  it('shows the restart under way and refuses a second one', () => {
    const onRestart = vi.fn();
    render(
      <ServerHealthBannerView
        controller={makeController({ isStopped: true, isReloading: true, onRestart })}
      />
    );

    const restart = screen.getByRole('button', { name: 'Restarting...' });
    expect(restart).toBeDisabled();
    fireEvent.click(restart);
    expect(onRestart).not.toHaveBeenCalled();
  });
});
