import {
  DEFAULT_DETACHED_WINDOW_BOUNDS,
  DETACHED_ROUTE,
  detachedWindowOptions,
  restoredWindowOptions
} from '@shared/detachedWindow';
import { describe, expect, it } from 'vitest';

/** A detached window's options live once. */
describe('the detached window options', () => {
  it('open a new window at the default size, placed by the system, on the tab route', () => {
    expect(detachedWindowOptions('t1')).toEqual({
      title: 'Monghoul',
      width: DEFAULT_DETACHED_WINDOW_BOUNDS.width,
      height: DEFAULT_DETACHED_WINDOW_BOUNDS.height,
      titleBarStyle: 'overlay',
      hiddenTitle: true,
      url: `index.html${DETACHED_ROUTE}t1`
    });
  });

  it('restore a window at its saved bounds, and at the defaults with none', () => {
    expect(
      restoredWindowOptions('t1', { x: 5, y: 6, width: 700, height: 500, isMaximized: true })
    ).toMatchObject({ x: 5, y: 6, width: 700, height: 500, maximized: true });
    expect(restoredWindowOptions('t1', undefined)).toMatchObject({
      width: 800,
      height: 600,
      maximized: false
    });
  });
});
