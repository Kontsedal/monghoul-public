import { readLogicalWindowBounds } from '@renderer/utils/windowBounds';
import { describe, expect, it, vi } from 'vitest';

/**
 * The bounds read that the main window and every detached window share.
 *
 * It exists because they did NOT share it: both installed a debounced `onResized`/`onMoved` save,
 * but only the main window divided by the scale factor. `outerSize()`/`outerPosition()` return
 * PHYSICAL pixels and every consumer of a stored bound takes LOGICAL ones — `new LogicalSize` on
 * the main-window restore, `new WebviewWindow(id, {width, height, x, y})` on the detached one — so
 * a detached window on a 2x display was stored at twice its size and reopened that way.
 *
 * Each case below is a separate branch. Break the division, the minimised skip, or the floor, and
 * exactly one fails.
 */
const win = (over: Partial<Record<string, unknown>> = {}) => ({
  isMinimized: vi.fn(async () => false),
  isMaximized: vi.fn(async () => false),
  scaleFactor: vi.fn(async () => 1),
  outerSize: vi.fn(async () => ({ width: 1200, height: 800 })),
  outerPosition: vi.fn(async () => ({ x: 40, y: 60 })),
  ...over
});

describe('readLogicalWindowBounds', () => {
  it('passes physical values straight through at scale factor 1', async () => {
    expect(await readLogicalWindowBounds(win())).toEqual({
      x: 40,
      y: 60,
      width: 1200,
      height: 800,
      isMaximized: false
    });
  });

  it('divides size AND position by the scale factor', async () => {
    const bounds = await readLogicalWindowBounds(
      win({
        scaleFactor: vi.fn(async () => 2),
        outerSize: vi.fn(async () => ({ width: 2400, height: 1600 })),
        outerPosition: vi.fn(async () => ({ x: 80, y: 120 }))
      })
    );
    expect(bounds).toEqual({ x: 40, y: 60, width: 1200, height: 800, isMaximized: false });
  });

  it('rounds rather than truncating a fractional scale factor', async () => {
    const bounds = await readLogicalWindowBounds(
      win({
        scaleFactor: vi.fn(async () => 1.5),
        outerSize: vi.fn(async () => ({ width: 1201, height: 801 })),
        outerPosition: vi.fn(async () => ({ x: 61, y: 91 }))
      })
    );
    // 1201/1.5 = 800.67 -> 801, not 800.
    expect(bounds).toEqual({ x: 41, y: 61, width: 801, height: 534, isMaximized: false });
  });

  it('carries the maximized flag', async () => {
    const bounds = await readLogicalWindowBounds(win({ isMaximized: vi.fn(async () => true) }));
    expect(bounds?.isMaximized).toBe(true);
  });

  it('returns null for a minimized window, before reading anything else', async () => {
    const w = win({ isMinimized: vi.fn(async () => true) });
    expect(await readLogicalWindowBounds(w)).toBeNull();
    // A minimized window reports the dimensions of nothing, so the read must not even happen.
    expect(w.outerSize).not.toHaveBeenCalled();
  });

  it('returns null for a size under the persist floor', async () => {
    expect(
      await readLogicalWindowBounds(
        win({ outerSize: vi.fn(async () => ({ width: 199, height: 800 })) })
      )
    ).toBeNull();
    expect(
      await readLogicalWindowBounds(
        win({ outerSize: vi.fn(async () => ({ width: 1200, height: 149 })) })
      )
    ).toBeNull();
    // The floor is applied AFTER the division, which is the case that matters: 380 physical pixels
    // at scale factor 2 is 190 logical, under the floor, even though the physical number is over.
    expect(
      await readLogicalWindowBounds(
        win({
          scaleFactor: vi.fn(async () => 2),
          outerSize: vi.fn(async () => ({ width: 380, height: 800 }))
        })
      )
    ).toBeNull();
  });

  it('treats a zero scale factor as 1 rather than dividing to Infinity', async () => {
    const bounds = await readLogicalWindowBounds(win({ scaleFactor: vi.fn(async () => 0) }));
    expect(bounds).toEqual({ x: 40, y: 60, width: 1200, height: 800, isMaximized: false });
  });
});
