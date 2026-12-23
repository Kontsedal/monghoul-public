/**
 * A detached window's options, in one place. The renderer opens the
 * window with them, on a detach and on a restore at start, and the sidecar stores the default
 * bounds of a new detached window from them.
 */
import type { WindowBounds } from './types';

export const DEFAULT_DETACHED_WINDOW_BOUNDS: WindowBounds = {
  x: 100,
  y: 100,
  width: 800,
  height: 600
};

/** The hash route a detached window's page reads its tab id from. */
export const DETACHED_ROUTE = '#/detached/';

/** The options `new WebviewWindow(windowId, options)` takes for a detached window. */
export interface DetachedWindowOptions {
  title: string;
  width: number;
  height: number;
  x?: number;
  y?: number;
  maximized?: boolean;
  titleBarStyle: 'overlay';
  hiddenTitle: true;
  url: string;
}

const BASE = { title: 'Monghoul', titleBarStyle: 'overlay', hiddenTitle: true } as const;

/** A new detached window: the default size, and the system places it. */
export function detachedWindowOptions(tabId: string): DetachedWindowOptions {
  return {
    ...BASE,
    width: DEFAULT_DETACHED_WINDOW_BOUNDS.width,
    height: DEFAULT_DETACHED_WINDOW_BOUNDS.height,
    url: `index.html${DETACHED_ROUTE}${tabId}`
  };
}

/** A detached window restored at start, at the bounds it was saved with. */
export function restoredWindowOptions(
  tabId: string,
  bounds: WindowBounds | undefined
): DetachedWindowOptions {
  return {
    ...detachedWindowOptions(tabId),
    width: bounds?.width ?? DEFAULT_DETACHED_WINDOW_BOUNDS.width,
    height: bounds?.height ?? DEFAULT_DETACHED_WINDOW_BOUNDS.height,
    x: bounds?.x,
    y: bounds?.y,
    maximized: bounds?.isMaximized ?? false
  };
}
