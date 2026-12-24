/**
 * The mount of the startup failure screen: the screen follows the system's light or dark setting,
 * because the app theme lives in the store it cannot read, and it offers the data folder only
 * inside the desktop app.
 */
import { showStartupFailure } from '@renderer/features/startupFailure';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn(async (_cmd: string) => null as unknown);
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string) => invoke(cmd) }));

const FAILURE = {
  code: 'STORE_STAGE_FAILED',
  message: 'Migration stage m09-later failed and changed nothing.',
  backupFile: 'monghoul.db',
  appVersion: null,
  dataDir: '/data/monghoul'
};

/** A `matchMedia` whose light setting the case can change, and fire. */
function systemTheme(light: boolean) {
  const listeners: (() => void)[] = [];
  const query = {
    matches: light,
    addEventListener: (_type: string, listener: () => void) => listeners.push(listener)
  };
  window.matchMedia = vi.fn(() => query) as unknown as typeof window.matchMedia;
  return {
    set(next: boolean) {
      query.matches = next;
      for (const listener of listeners) listener();
    }
  };
}

const background = () => document.documentElement.style.getPropertyValue('--color-background');
let container: HTMLElement;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  invoke.mockReset();
  invoke.mockResolvedValue(null);
});

afterEach(() => {
  container.remove();
  delete (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'];
  document.documentElement.removeAttribute('style');
});

describe('showStartupFailure', () => {
  it('follows the system setting with the built-in light and dark themes', async () => {
    const system = systemTheme(true);
    act(() => showStartupFailure(container, FAILURE));

    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    expect(background()).toBe('#fafaf8');
    system.set(false);
    expect(background()).toBe('#18181c');
  });

  it('opens the data folder through the shell inside the desktop app', async () => {
    systemTheme(false);
    (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'] = {};
    act(() => showStartupFailure(container, FAILURE));

    fireEvent.click(await screen.findByRole('button', { name: 'Open data folder' }));

    await waitFor(() => expect(invoke).toHaveBeenCalledWith('open_data_folder'));
  });

  it('logs a folder that cannot be opened, and keeps the screen', async () => {
    systemTheme(false);
    (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'] = {};
    invoke.mockRejectedValue(new Error('no file manager'));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    act(() => showStartupFailure(container, FAILURE));

    fireEvent.click(await screen.findByRole('button', { name: 'Open data folder' }));

    await waitFor(() =>
      expect(error).toHaveBeenCalledWith('Could not open the data folder:', expect.any(Error))
    );
    expect(screen.getByRole('alert')).toBeTruthy();
    error.mockRestore();
  });

  it('offers no button outside the desktop app, or with no folder', async () => {
    systemTheme(false);
    act(() => showStartupFailure(container, FAILURE));
    await screen.findByRole('alert');
    expect(screen.queryByRole('button')).toBeNull();

    container.remove();
    container = document.createElement('div');
    document.body.appendChild(container);
    (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'] = {};
    act(() => showStartupFailure(container, { ...FAILURE, dataDir: null }));
    await waitFor(() => expect(container.querySelector('[role="alert"]')).not.toBeNull());
    expect(container.querySelector('button')).toBeNull();
  });
});
