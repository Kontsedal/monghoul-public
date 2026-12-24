/**
 * `AppInfo`'s two fields each have a failure mode worth a line: `__APP_VERSION__` is a
 * compile-time define that is simply absent in some builds, and `onToggle` is the app's only
 * `deps.drawer.toggle` caller.
 */
import { defineController } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { appInfo } from '@renderer/features/footer/components/appInfo/appInfo.controller';
import { describe, expect, it, vi } from 'vitest';

const hostController = defineController((ctx) => appInfo(ctx));

function setup() {
  // A stack behind the fake rather than a bare `vi.fn()`: the claim worth testing is what the
  // SECOND click does, and a mock that forgets the first one cannot show it.
  let stack: string[] = [];
  const toggle = vi.fn((id: string) => {
    stack = stack.includes(id) ? stack.filter((open) => open !== id) : [...stack, id];
  });
  const isOpen = (id: string) => stack.includes(id);
  const deps = {
    drawer: { isOpen, openDrawers: () => stack, open: vi.fn(), close: vi.fn(), toggle }
  } as unknown as Record<string, unknown>;
  const c = createTestController(hostController, { deps: deps as never, props: undefined });
  return { c, toggle, isOpen };
}

describe('appInfo', () => {
  it('reads the build version', () => {
    vi.stubGlobal('__APP_VERSION__', '1.4.10');
    const { c } = setup();

    expect(c.api.version).toBe('1.4.10');

    c.dispose();
    vi.unstubAllGlobals();
  });

  it('falls back to "dev" when the define is absent', () => {
    // The `typeof` guard: without it this throws a ReferenceError and takes the whole
    // status bar down, which is why it is not a plain `__APP_VERSION__ ?? 'dev'`.
    vi.unstubAllGlobals();
    const { c } = setup();

    expect(c.api.version).toBe('dev');

    c.dispose();
  });

  it('opens the app-menu drawer, and closes it on a second click', () => {
    const { c, toggle, isOpen } = setup();

    c.api.onToggle();

    expect(toggle).toHaveBeenCalledWith('app-menu');
    expect(isOpen('app-menu')).toBe(true);

    // The drawer is docked with no backdrop, so nothing outside it dismisses it: without the toggle
    // the second click would re-open what was already open and the trigger would be a one-way door.
    c.api.onToggle();

    expect(isOpen('app-menu')).toBe(false);
    c.dispose();
  });
});

/**
 * The seven-click gesture, and the two rules that make it a gesture rather than a tripwire.
 *
 * `copySupportInfo` is mocked whole: what belongs here is the COUNTING, and the copying has its
 * own seam (the tRPC query, the clipboard and the toast) that this controller does not own.
 */
vi.mock('@renderer/platform/supportInfo', () => ({ copySupportInfo: vi.fn(async () => {}) }));

describe('appInfo — the version gesture', () => {
  it('copies on the seventh quick click, and not before', async () => {
    const { copySupportInfo } = await import('@renderer/platform/supportInfo');
    const { c } = setup();

    for (let i = 0; i < 6; i++) c.api.onVersionClick();
    expect(copySupportInfo).not.toHaveBeenCalled();

    c.api.onVersionClick();
    expect(copySupportInfo).toHaveBeenCalledOnce();

    c.dispose();
    vi.mocked(copySupportInfo).mockClear();
  });

  /**
   * A run is quick clicks. A stray double-click an hour ago must not combine with five now, so a
   * slow click starts a new run at 1 instead of extending an old one.
   */
  it('starts a new run when the clicks are not quick', async () => {
    const { copySupportInfo } = await import('@renderer/platform/supportInfo');
    const { c } = setup();

    vi.useFakeTimers();
    try {
      for (let i = 0; i < 6; i++) c.api.onVersionClick();
      // A gap past 500ms: the run so far is abandoned, not extended.
      vi.advanceTimersByTime(600);
      for (let i = 0; i < 6; i++) c.api.onVersionClick();
      expect(copySupportInfo).not.toHaveBeenCalled();

      c.api.onVersionClick();
      expect(copySupportInfo).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
      c.dispose();
      vi.mocked(copySupportInfo).mockClear();
    }
  });

  /**
   * The version is part of the settings button, so a lone click on it opens Settings, as the gear
   * and the wordmark do.
   */
  it('opens and closes the drawer on a lone click, as the rest of the button does', () => {
    const { c, isOpen } = setup();

    vi.useFakeTimers();
    try {
      c.api.onVersionClick();
      expect(isOpen('app-menu')).toBe(true);

      // A deliberate second click, well after a double-click's time, closes it again.
      vi.advanceTimersByTime(1_000);
      c.api.onVersionClick();
      expect(isOpen('app-menu')).toBe(false);
    } finally {
      vi.useRealTimers();
      c.dispose();
    }
  });

  /** The gesture toggles once, on its first click, and never flaps the drawer on the way. */
  it('toggles only on the first click of a run', async () => {
    const { copySupportInfo } = await import('@renderer/platform/supportInfo');
    const { c, toggle, isOpen } = setup();

    for (let i = 0; i < 7; i++) c.api.onVersionClick();
    expect(toggle).toHaveBeenCalledOnce();
    expect(isOpen('app-menu')).toBe(true);
    expect(copySupportInfo).toHaveBeenCalledOnce();

    c.dispose();
    vi.mocked(copySupportInfo).mockClear();
  });

  /** A second run works: the counter resets after it fires rather than latching. */
  it('can fire twice', async () => {
    const { copySupportInfo } = await import('@renderer/platform/supportInfo');
    const { c } = setup();

    for (let i = 0; i < 14; i++) c.api.onVersionClick();
    expect(copySupportInfo).toHaveBeenCalledTimes(2);

    c.dispose();
    vi.mocked(copySupportInfo).mockClear();
  });
});
