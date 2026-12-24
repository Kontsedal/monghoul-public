import type { WindowBounds } from '@shared/types';

/**
 * Below these a persisted size is the OS reporting a transient value (a 0×0 during a minimise, say)
 * rather than something a user chose, and writing it would reopen the window unusably small.
 */
const MIN_PERSISTED_WIDTH = 200;
const MIN_PERSISTED_HEIGHT = 150;

/** The slice of Tauri's `Window` this reads. Narrow so a test can hand in four functions. */
export interface BoundsReadableWindow {
  isMinimized(): Promise<boolean>;
  isMaximized(): Promise<boolean>;
  scaleFactor(): Promise<number>;
  outerSize(): Promise<{ width: number; height: number }>;
  outerPosition(): Promise<{ x: number; y: number }>;
}

/**
 * Read a window's bounds in logical units, or `null` when they should not be saved. `outerSize()`
 * and `outerPosition()` return physical pixels, while the restores (`LogicalSize`,
 * `LogicalPosition`, `new WebviewWindow(id, {…})`) take logical ones, so without the division a
 * window on a scaled display would reopen too large and shifted. Both windows use this one
 * function. `null` for a minimised window and for a size under the floor, which the OS corrects.
 */
export async function readLogicalWindowBounds(
  win: BoundsReadableWindow
): Promise<WindowBounds | null> {
  if (await win.isMinimized()) return null;

  const isMaximized = await win.isMaximized();
  const scaleFactor = await win.scaleFactor();
  const physicalSize = await win.outerSize();
  const physicalPos = await win.outerPosition();

  // A scale factor of 0 would be nonsense and would divide to Infinity; treat it as 1.
  const scale = scaleFactor > 0 ? scaleFactor : 1;

  const bounds: WindowBounds = {
    x: Math.round(physicalPos.x / scale),
    y: Math.round(physicalPos.y / scale),
    width: Math.round(physicalSize.width / scale),
    height: Math.round(physicalSize.height / scale),
    isMaximized
  };

  if (bounds.width < MIN_PERSISTED_WIDTH || bounds.height < MIN_PERSISTED_HEIGHT) return null;
  return bounds;
}
