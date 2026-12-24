/**
 * Enter on a log command row: the Logs window with the bound scope, and nothing else. The deps are
 * a proxy that fails on any service but the two it may touch.
 */
import { runLogCommand } from '@renderer/features/commandPalette/commandPalette.operationLogCommands';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const PROFILES = [{ id: 'c1', name: 'Orders', providerId: 'postgresql' }];

function onlyModalsAndToast() {
  const openRegistry = vi.fn();
  const info = vi.fn();
  const touched: string[] = [];
  const deps = new Proxy({ modals: { openRegistry }, toast: { info } } as Record<string, unknown>, {
    get(target, key) {
      if (key !== 'modals' && key !== 'toast') touched.push(String(key));
      return target[key as string];
    }
  });
  return { deps: deps as never, openRegistry, info, touched };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('runLogCommand', () => {
  it('opens the Logs window on the bound connection, and calls nothing else', () => {
    const { deps, openRegistry, touched } = onlyModalsAndToast();
    runLogCommand(deps, { scopeConnectionId: 'c1' }, 'logs.attemptsForConnection', PROFILES);
    vi.runAllTimers();
    expect(openRegistry.mock.calls).toEqual([
      ['logs', { initialFilter: { viewId: 'connections', connectionId: 'c1' } }]
    ]);
    // No trpc, no connect, no retry: no other service was read.
    expect(touched).toEqual([]);
  });

  it('runs nothing for a profile deleted while the palette was open, and says why', () => {
    const { deps, openRegistry, info } = onlyModalsAndToast();
    runLogCommand(deps, { scopeConnectionId: 'c-gone' }, 'logs.forConnection', PROFILES);
    vi.runAllTimers();
    expect(openRegistry).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledWith(expect.stringMatching(/deleted/));
  });

  it('runs nothing for a row that was unavailable when the palette opened', () => {
    const { deps, openRegistry } = onlyModalsAndToast();
    runLogCommand(
      deps,
      { scopeConnectionId: 'c1', unavailableReason: 'gone' },
      'logs.forConnection',
      PROFILES
    );
    vi.runAllTimers();
    expect(openRegistry).not.toHaveBeenCalled();
  });

  it('opens Failed connections for every connection, with no scope to check', () => {
    const { deps, openRegistry } = onlyModalsAndToast();
    runLogCommand(deps, {}, 'logs.failedAttempts', []);
    vi.runAllTimers();
    expect(openRegistry).toHaveBeenCalledWith('logs', {
      initialFilter: { viewId: 'failed-connections' }
    });
  });
});
