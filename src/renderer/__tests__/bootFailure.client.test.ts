/**
 * The boot's last screen: a startup failure gets the failure screen, and anything else, or a
 * failure screen that cannot load, gets the plain one with the message as text.
 */
import { showBootFailure } from '@renderer/bootFailure';
import { StartupFailedError } from '@renderer/platform/bridge';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const FAILURE = {
  code: 'STORE_SHAPE_CONFLICT',
  message: 'The table <img src=x onerror=alert(1)> has another type.',
  backupFile: null,
  appVersion: null,
  dataDir: '/data'
};

let root: HTMLElement;
beforeEach(() => {
  root = document.createElement('div');
  document.body.appendChild(root);
});
afterEach(() => root.remove());

describe('showBootFailure', () => {
  it('shows a startup failure on the failure screen', async () => {
    const showStartupFailure = vi.fn();

    await showBootFailure(root, new StartupFailedError(FAILURE), async () => ({
      showStartupFailure
    }));

    expect(showStartupFailure).toHaveBeenCalledWith(root, FAILURE);
  });

  it('falls back to the plain screen when the failure screen cannot load', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    await showBootFailure(root, new StartupFailedError(FAILURE), async () => {
      throw new Error('chunk failed');
    });

    expect(root.textContent).toContain('Failed to connect to server');
    expect(root.textContent).toContain(FAILURE.message);
    expect(error).toHaveBeenCalledWith('Failed to show the startup failure:', expect.any(Error));
    error.mockRestore();
  });

  it('shows any other error on the plain screen, its message as text and never as markup', async () => {
    const load = vi.fn();

    await showBootFailure(root, new Error('<img src=x onerror=alert(1)>'), load);

    expect(load).not.toHaveBeenCalled();
    expect(root.querySelector('img')).toBeNull();
    expect(root.querySelector('[data-failure-message]')?.textContent).toBe(
      '<img src=x onerror=alert(1)>'
    );
  });

  it('says "Unknown error" for a thrown value with no message', async () => {
    await showBootFailure(root, undefined);
    expect(root.querySelector('[data-failure-message]')?.textContent).toBe('Unknown error');
  });
});
