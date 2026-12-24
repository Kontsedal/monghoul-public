/**
 * The hook that connects Tauri's close event to the pending-write registry.
 *
 * The property worth pinning is not "drain was called" but **that the close waits for it**.
 * `onCloseRequested` awaits its handler and only then destroys the window, so a handler that
 * started the drain without awaiting would look identical here and lose every write in the real
 * app. The fake window below therefore records whether the returned promise had settled before it
 * would have destroyed the window.
 */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const registry = {
  drainCalls: 0,
  /** Resolves the in-flight drain. Left pending until a case settles it. */
  settle: undefined as (() => void) | undefined
};

vi.mock('@renderer/platform/services/pendingWrites', () => ({
  pendingWritesService: {
    drain: () => {
      registry.drainCalls++;
      return new Promise<void>((resolve) => {
        registry.settle = resolve;
      });
    }
  }
}));

const win = {
  handler: null as null | (() => Promise<void>),
  listenThrows: null as Error | null,
  unlistened: 0
};

vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    onCloseRequested: async (handler: () => Promise<void>) => {
      if (win.listenThrows) throw win.listenThrows;
      win.handler = handler;
      return () => {
        win.unlistened++;
      };
    }
  })
}));

import { useFlushOnClose } from '@renderer/hooks/useFlushOnClose';

async function mount() {
  const rendered = renderHook(() => useFlushOnClose());
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });
  return rendered;
}

beforeEach(() => {
  registry.drainCalls = 0;
  registry.settle = undefined;
  Object.assign(win, { handler: null, listenThrows: null, unlistened: 0 });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('useFlushOnClose', () => {
  it('drains the registry when the window asks to close', async () => {
    await mount();
    expect(registry.drainCalls).toBe(0);

    const closing = win.handler!();
    registry.settle?.();
    await closing;

    expect(registry.drainCalls).toBe(1);
  });

  it('does not resolve the close handler until the drain finishes', async () => {
    // The whole point: Tauri destroys the window when this promise settles.
    await mount();

    let closed = false;
    const closing = win.handler!().then(() => {
      closed = true;
    });
    await Promise.resolve();
    expect(closed).toBe(false);

    registry.settle?.();
    await closing;
    expect(closed).toBe(true);
  });

  it('detaches the listener on unmount', async () => {
    const { unmount } = await mount();
    unmount();
    expect(win.unlistened).toBe(1);
  });

  it('carries on when there is no Tauri window to listen to', async () => {
    // Standalone Vite dev, and every test that renders the app tree headlessly.
    win.listenThrows = new Error('not in Tauri');
    const { unmount } = await mount();

    expect(win.handler).toBeNull();
    expect(() => unmount()).not.toThrow();
  });

  it('does not leave a listener behind when it unmounts mid-subscribe', async () => {
    // The `onCloseRequested` await can still be in flight at unmount; keeping the handle then
    // would outlive the effect that owns it.
    const rendered = renderHook(() => useFlushOnClose());
    rendered.unmount();
    await act(async () => {
      for (let i = 0; i < 8; i++) await Promise.resolve();
    });

    expect(win.unlistened).toBe(1);
  });
});
