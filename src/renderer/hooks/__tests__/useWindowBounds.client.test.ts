/**
 * Restoring and persisting the main window's geometry.
 *
 * `windowBounds.client.test.ts` covers the pure read; this hook is everything around it, and the
 * branch that matters most is the off-screen guard. Bounds are saved per install, so a window
 * last closed on a second monitor is restored onto coordinates that no longer exist once that
 * monitor is unplugged — the app then launches invisibly, with no UI to fix it from. The guard is
 * deliberately generous (a secondary display is a legitimate position) and only rejects the
 * absurd, which makes both of its edges worth pinning.
 *
 * The other rule is an ORDERING one: the save listener is installed only after the restore
 * attempt finishes, because the `setSize`/`setPosition` calls it makes — and Tauri's own startup
 * resize burst — would otherwise be saved over the bounds just restored.
 */

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const saved = { calls: [] as unknown[] };
vi.mock('@renderer/platform/client', () => ({
  trpcClient: {
    uiState: {
      updateMainWindowBounds: {
        mutate: (input: unknown) => {
          saved.calls.push(input);
        }
      }
    }
  }
}));

/** What `readLogicalWindowBounds` reports — the pure read has its own test. */
const read = { next: null as unknown, throws: null as Error | null };
vi.mock('@renderer/utils/windowBounds', () => ({
  readLogicalWindowBounds: async () => {
    if (read.throws) throw read.throws;
    return read.next;
  }
}));

const win = {
  sizes: [] as Array<{ width: number; height: number }>,
  positions: [] as Array<{ x: number; y: number }>,
  maximized: 0,
  centered: 0,
  setThrows: null as Error | null,
  listenThrows: null as Error | null,
  onResized: null as null | (() => void),
  onMoved: null as null | (() => void),
  unlistened: 0
};

vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    setSize: async (size: { width: number; height: number }) => {
      if (win.setThrows) throw win.setThrows;
      win.sizes.push(size);
    },
    setPosition: async (position: { x: number; y: number }) => {
      win.positions.push(position);
    },
    maximize: async () => {
      win.maximized++;
    },
    center: async () => {
      win.centered++;
    },
    onResized: async (handler: () => void) => {
      if (win.listenThrows) throw win.listenThrows;
      win.onResized = handler;
      return () => {
        win.unlistened++;
      };
    },
    onMoved: async (handler: () => void) => {
      win.onMoved = handler;
      return () => {
        win.unlistened++;
      };
    }
  }),
  // Plain fields rather than constructor parameter properties: `erasableSyntaxOnly` is on.
  LogicalSize: class {
    width: number;
    height: number;
    constructor(width: number, height: number) {
      this.width = width;
      this.height = height;
    }
  },
  LogicalPosition: class {
    x: number;
    y: number;
    constructor(x: number, y: number) {
      this.x = x;
      this.y = y;
    }
  }
}));

import { useWindowBounds } from '@renderer/hooks/useWindowBounds';
import { pendingWritesService } from '@renderer/platform/services/pendingWrites';

const BOUNDS = { x: 100, y: 100, width: 1200, height: 800, isMaximized: false };

/** availWidth 1920 / availHeight 1080, so the guard's multiples are predictable. */
const setScreen = (availWidth = 1920, availHeight = 1080) => {
  Object.defineProperty(window, 'screen', {
    value: { availWidth, availHeight },
    configurable: true
  });
};

async function mount(bounds: unknown, queryReady = true) {
  const rendered = renderHook(() => useWindowBounds(bounds as never, queryReady));
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });
  return rendered;
}

beforeEach(() => {
  saved.calls = [];
  read.next = null;
  read.throws = null;
  Object.assign(win, {
    sizes: [],
    positions: [],
    maximized: 0,
    centered: 0,
    setThrows: null,
    listenThrows: null,
    onResized: null,
    onMoved: null,
    unlistened: 0
  });
  setScreen();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useWindowBounds — restore', () => {
  it('puts the window back where it was', async () => {
    await mount(BOUNDS);
    expect(win.sizes).toEqual([{ width: 1200, height: 800 }]);
    expect(win.positions).toEqual([{ x: 100, y: 100 }]);
    expect(win.maximized).toBe(0);
    expect(win.centered).toBe(0);
  });

  it('restores the geometry and THEN maximizes, so unmaximizing lands somewhere sensible', async () => {
    await mount({ ...BOUNDS, isMaximized: true });
    expect(win.sizes).toEqual([{ width: 1200, height: 800 }]);
    expect(win.maximized).toBe(1);
  });

  it('does nothing when there are no saved bounds', async () => {
    await mount(undefined);
    expect(win.sizes).toEqual([]);
    expect(win.positions).toEqual([]);
  });

  it('ignores bounds too small to be a usable window', async () => {
    // A stored 0×0 or a sliver is a bad write, not a preference.
    await mount({ ...BOUNDS, width: 199 });
    expect(win.sizes).toEqual([]);
    await mount({ ...BOUNDS, height: 149 });
    expect(win.sizes).toEqual([]);
  });

  it('accepts a position on a second monitor, to the right and below', async () => {
    // The guard has to be generous or a multi-monitor user loses their layout every launch.
    await mount({ ...BOUNDS, x: 3000, y: 1500 });
    expect(win.positions).toEqual([{ x: 3000, y: 1500 }]);
    expect(win.centered).toBe(0);
  });

  it('accepts a slightly negative position, which a maximized window on the left has', async () => {
    await mount({ ...BOUNDS, x: -8, y: -8 });
    expect(win.positions).toEqual([{ x: -8, y: -8 }]);
  });

  it('keeps the SIZE but centres the window when the position is absurd', async () => {
    // The monitor it was on is gone. Restoring the position would launch the app where nobody
    // can see it — and there is no UI to fix that from.
    const cases = [
      { ...BOUNDS, x: -2000 }, // x + width < 100
      { ...BOUNDS, x: 1920 * 3 + 1 },
      { ...BOUNDS, y: 1080 * 3 + 1 },
      { ...BOUNDS, y: -201 }
    ];
    for (const bounds of cases) {
      Object.assign(win, { sizes: [], positions: [], centered: 0 });
      await mount(bounds);
      expect(win.sizes).toEqual([{ width: 1200, height: 800 }]);
      expect(win.positions).toEqual([]);
      expect(win.centered).toBe(1);
    }
  });

  it('maximizes without moving when a maximized window’s position is absurd', async () => {
    await mount({ ...BOUNDS, x: -2000, isMaximized: true });
    expect(win.sizes).toEqual([]);
    expect(win.positions).toEqual([]);
    expect(win.maximized).toBe(1);
  });

  it('still installs the save listener when the restore itself fails', async () => {
    // Otherwise a single failed restore means this window never persists again.
    win.setThrows = new Error('window gone');
    await mount(BOUNDS);
    expect(win.onResized).not.toBeNull();
    expect(win.onMoved).not.toBeNull();
  });

  it('does nothing at all until the stored value has loaded', async () => {
    await mount(BOUNDS, false);
    expect(win.sizes).toEqual([]);
    expect(win.onResized).toBeNull();
  });
});

describe('useWindowBounds — saving', () => {
  it('installs the listeners only after the restore, and saves on a debounce', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await mount(BOUNDS);
    // The restore's own setSize/setPosition happened before any listener existed.
    expect(saved.calls).toEqual([]);

    read.next = { x: 5, y: 6, width: 800, height: 600, isMaximized: false };
    win.onResized!();
    expect(saved.calls).toEqual([]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(saved.calls).toEqual([{ bounds: read.next }]);
  });

  it('coalesces a burst of resize and move events into one write', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await mount(BOUNDS);
    read.next = { x: 5, y: 6, width: 800, height: 600, isMaximized: false };

    win.onResized!();
    win.onResized!();
    win.onMoved!();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });

    expect(saved.calls).toHaveLength(1);
  });

  it('does not re-save the value the restore just wrote', async () => {
    // The OS emits a resize for the restore itself; writing it back is a pointless round trip
    // on every launch.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await mount(BOUNDS);
    read.next = BOUNDS;

    win.onResized!();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(saved.calls).toEqual([]);
  });

  it('does not repeat an identical save', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await mount(undefined);
    read.next = { x: 1, y: 1, width: 900, height: 700, isMaximized: false };

    win.onResized!();
    await act(async () => vi.advanceTimersByTimeAsync(500));
    win.onResized!();
    await act(async () => vi.advanceTimersByTimeAsync(500));

    expect(saved.calls).toHaveLength(1);
  });

  it('skips a read that reports nothing, such as a minimised window', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await mount(undefined);
    read.next = null;

    win.onResized!();
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(saved.calls).toEqual([]);
  });

  it('swallows a failing read rather than surfacing it from a timer', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await mount(undefined);
    read.throws = new Error('window API unavailable');

    win.onResized!();
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(saved.calls).toEqual([]);
  });

  it('carries on when the window API cannot be listened to at all', async () => {
    // Standalone Vite dev, where there is no Tauri window.
    win.listenThrows = new Error('not in Tauri');
    await mount(BOUNDS);
    expect(win.onResized).toBeNull();
    expect(win.sizes).toEqual([{ width: 1200, height: 800 }]);
  });
});

describe('useWindowBounds — teardown', () => {
  it('detaches both listeners and drops a pending save', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { unmount } = await mount(BOUNDS);
    read.next = { x: 5, y: 6, width: 800, height: 600, isMaximized: false };

    win.onResized!();
    unmount();
    await act(async () => vi.advanceTimersByTimeAsync(1000));

    expect(win.unlistened).toBe(2);
    expect(saved.calls).toEqual([]);
  });

  it('does not restore into a window it has already left', async () => {
    // The async restore can still be mid-flight at unmount; installing listeners then would
    // leak them past the effect that owns them.
    const rendered = renderHook(() => useWindowBounds(BOUNDS as never, true));
    rendered.unmount();
    await act(async () => {
      for (let i = 0; i < 8; i++) await Promise.resolve();
    });
    expect(win.onResized).toBeNull();
  });
});

/**
 * Closing a window destroys the webview without unmounting React, so neither the 500 ms debounce
 * nor the effect cleanup above ever runs. `saveBounds` itself is registered with the pending-write
 * registry, which `useFlushOnClose` drains from `onCloseRequested`.
 */
describe('useWindowBounds — the close path', () => {
  it('writes the current window geometry when the registry drains', async () => {
    const { unmount } = await mount(BOUNDS);
    read.next = { x: 40, y: 50, width: 900, height: 700, isMaximized: false };

    await act(async () => {
      await pendingWritesService.drain();
    });

    expect(saved.calls).toEqual([{ bounds: read.next }]);
    unmount();
  });

  it('writes nothing when the geometry has not moved since the last save', async () => {
    // `saveBounds` dedupes against the key the restore wrote, so a drain after an untouched
    // session is free rather than a redundant write per window.
    const { unmount } = await mount(BOUNDS);
    read.next = BOUNDS;

    await act(async () => {
      await pendingWritesService.drain();
    });

    expect(saved.calls).toEqual([]);
    unmount();
  });

  it('stops being drained after unmount', async () => {
    const { unmount } = await mount(BOUNDS);
    unmount();
    read.next = { x: 1, y: 2, width: 800, height: 600, isMaximized: false };

    await act(async () => {
      await pendingWritesService.drain();
    });

    expect(saved.calls).toEqual([]);
  });
});
