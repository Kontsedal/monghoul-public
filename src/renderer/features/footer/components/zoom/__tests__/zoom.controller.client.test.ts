/**
 * The zoom controller. Behind `deps.platform`, the Tauri webview zoom is a recorded array.
 *
 * Three things every case below leans on:
 *
 * 1. **`deps.kv` is the seed AND the sink.** The map starts empty for "first run" and is
 *    pre-seeded for "returning user"; after any write the same map is what gets asserted.
 * 2. **`platform.zooms` is the whole output.** One entry per `level` write, construction
 *    included: that first entry is the startup apply.
 * 3. **`keybindings.overrides()` is read through a signal**, so flipping it after construction is
 *    what proves `resetShortcut` tracks a rebind rather than snapshotting the chord at
 *    construction.
 */
import { signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { ZOOM_KEY } from '@renderer/features/footer/components/zoom/zoom.constants';
import { zoomController } from '@renderer/features/footer/components/zoom/zoom.controller';
import type { KeybindingOverrides } from '@renderer/keybindings/types';
import { describe, expect, it } from 'vitest';

interface SetupOptions {
  /** What `localStorage` already holds under `ZOOM_KEY`. `undefined` is a first run. */
  stored?: string;
  overrides?: KeybindingOverrides;
  isMac?: boolean;
}

function setup(opts: SetupOptions = {}) {
  const store = new Map<string, string>();
  if (opts.stored !== undefined) store.set(ZOOM_KEY, opts.stored);
  const zooms: number[] = [];
  const overrides = signal<KeybindingOverrides>(opts.overrides ?? {});

  const deps = {
    kv: {
      get: (key: string) => store.get(key) ?? null,
      set: (key: string, value: string | null) => {
        if (value === null) store.delete(key);
        else store.set(key, value);
      }
    },
    platform: {
      isMac: () => opts.isMac ?? false,
      setZoom: async (level: number) => {
        zooms.push(level);
      }
    },
    keybindings: { overrides: () => overrides.value }
  } as unknown as Record<string, unknown>;

  const c = createTestController(zoomController, { deps: deps as never, props: undefined });
  return { c, store, zooms, overrides };
}

describe('zoomController — the seed', () => {
  it('starts at 100% with nothing stored', () => {
    const { c, zooms } = setup();

    expect(c.api.level.value).toBe(1);
    expect(c.api.isDefault.value).toBe(true);
    // Construction applies: the hook this replaces did it from a mount effect, and a user
    // who never touches zoom must still get 100% pushed at the webview.
    expect(zooms).toEqual([1]);

    c.dispose();
  });

  it('restores a stored level and re-applies it', () => {
    const { c, zooms } = setup({ stored: '1.25' });

    expect(c.api.level.value).toBe(1.25);
    expect(c.api.isDefault.value).toBe(false);
    expect(zooms).toEqual([1.25]);

    c.dispose();
  });

  /**
   * The hook did an exact `ZOOM_STEPS.includes()` check and fell back to 100% on a miss, so
   * a value written by an older ladder silently reset the user's zoom. `snapToStep` keeps
   * them as close as the current ladder allows — 1.23 is nearer 1.25 than 1.2.
   */
  it('snaps an off-ladder stored level to the nearest rung instead of resetting', () => {
    const { c } = setup({ stored: '1.23' });

    expect(c.api.level.value).toBe(1.25);

    c.dispose();
  });

  it('falls back to 100% on an unparseable stored value', () => {
    const { c } = setup({ stored: 'not-a-number' });

    expect(c.api.level.value).toBe(1);

    c.dispose();
  });

  it('clamps a stored level past either end of the ladder', () => {
    const low = setup({ stored: '0.1' });
    expect(low.c.api.level.value).toBe(0.5);
    low.c.dispose();

    const high = setup({ stored: '9' });
    expect(high.c.api.level.value).toBe(2);
    high.c.dispose();
  });
});

describe('zoomController — walking the ladder', () => {
  it('steps up and down one rung per call, and persists each stop', () => {
    const { c, store, zooms } = setup();

    c.api.zoomIn();
    expect(c.api.level.value).toBe(1.05);

    c.api.zoomIn();
    expect(c.api.level.value).toBe(1.1);

    c.api.zoomOut();
    expect(c.api.level.value).toBe(1.05);

    // Construction + three writes, in order — one webview call each, and the stored value
    // always matches the last one.
    expect(zooms).toEqual([1, 1.05, 1.1, 1.05]);
    expect(store.get(ZOOM_KEY)).toBe('1.05');

    c.dispose();
  });

  it('stops at the top of the ladder rather than wrapping', () => {
    const { c, zooms } = setup({ stored: '2' });

    expect(c.api.canZoomIn.value).toBe(false);
    expect(c.api.canZoomOut.value).toBe(true);

    c.api.zoomIn();

    expect(c.api.level.value).toBe(2);
    // No write, so no second webview call: a disabled `+` must not repaint anything.
    expect(zooms).toEqual([2]);

    c.dispose();
  });

  it('stops at the bottom of the ladder rather than wrapping', () => {
    const { c, zooms } = setup({ stored: '0.5' });

    expect(c.api.canZoomOut.value).toBe(false);
    expect(c.api.canZoomIn.value).toBe(true);

    c.api.zoomOut();

    expect(c.api.level.value).toBe(0.5);
    expect(zooms).toEqual([0.5]);

    c.dispose();
  });
});

describe('zoomController — reset and presets', () => {
  it('resets to 100% and says so', () => {
    const { c, store } = setup({ stored: '1.5' });

    c.api.reset();

    expect(c.api.level.value).toBe(1);
    expect(c.api.isDefault.value).toBe(true);
    expect(store.get(ZOOM_KEY)).toBe('1');

    c.dispose();
  });

  it('jumps to a preset, snapping it, and closes the popover', () => {
    const { c, zooms } = setup();
    c.api.openMenu();

    c.api.setLevel(1.5);

    expect(c.api.level.value).toBe(1.5);
    expect(c.api.isOpen.value).toBe(false);
    expect(zooms).toEqual([1, 1.5]);

    c.dispose();
  });

  it('snaps an arbitrary level onto the ladder so ± can still step from it', () => {
    const { c } = setup();

    c.api.setLevel(1.37);

    expect(c.api.level.value).toBe(1.4);
    // The point of snapping: the next `+` lands on a real rung.
    c.api.zoomIn();
    expect(c.api.level.value).toBe(1.5);

    c.dispose();
  });

  /** ± is a repeated action, so unlike a preset it deliberately leaves the popover open. */
  it('keeps the popover open while stepping', () => {
    const { c } = setup();
    c.api.openMenu();

    c.api.zoomIn();
    c.api.zoomOut();

    expect(c.api.isOpen.value).toBe(true);

    c.api.closeMenu();
    expect(c.api.isOpen.value).toBe(false);

    c.dispose();
  });
});

describe('zoomController — the popover hints', () => {
  it('shows the default reset chord for the platform', () => {
    const win = setup();
    expect(win.c.api.resetShortcut.value).toBe('Ctrl+0');
    win.c.dispose();

    const mac = setup({ isMac: true });
    expect(mac.c.api.resetShortcut.value).toBe('⌘0');
    mac.c.dispose();
  });

  it('tracks a rebind made after construction', () => {
    const { c, overrides } = setup();
    expect(c.api.resetShortcut.value).toBe('Ctrl+0');

    overrides.set({ 'view.zoomReset': ['mod+alt+KeyZ'] });

    expect(c.api.resetShortcut.value).toBe('Ctrl+Alt+Z');

    c.dispose();
  });

  it('reports no chord when the command has been unbound', () => {
    // `resolveKeys` answers `[]` for an explicit `null`, and the view hides the chip on ''
    // rather than printing an empty box.
    const { c } = setup({ overrides: { 'view.zoomReset': null } });

    expect(c.api.resetShortcut.value).toBe('');

    c.dispose();
  });

  it('names the wheel modifier the host actually uses', () => {
    const win = setup();
    expect(win.c.api.wheelHint.value).toBe('Ctrl + scroll to zoom anywhere');
    win.c.dispose();

    const mac = setup({ isMac: true });
    expect(mac.c.api.wheelHint.value).toBe('⌘ + scroll to zoom anywhere');
    mac.c.dispose();
  });
});

/**
 * `adoptLevel` — a level that arrived from ANOTHER window of the app. Zoom is app-wide and
 * every window writes the same `localStorage` key, so `useZoom`'s `storage` listener calls this
 * when a sibling window changes the level.
 *
 * The interesting cases are both about what it must NOT do: it must not close a popover nobody
 * opened, and it must not turn into a change when the level already matches — two windows
 * trading `storage` events would be the failure that mattered.
 */
describe('zoomController — adopting a level from another window', () => {
  it('applies it to the webview and to storage', () => {
    const { c, zooms, store } = setup({ stored: '1' });
    expect(zooms).toEqual([1]);

    c.api.adoptLevel(1.25);

    expect(c.api.level.value).toBe(1.25);
    expect(zooms).toEqual([1, 1.25]);
    expect(store.get(ZOOM_KEY)).toBe('1.25');

    c.dispose();
  });

  it('snaps an off-ladder value, like every other entry point', () => {
    const { c } = setup({ stored: '1' });

    c.api.adoptLevel(1.23);

    expect(c.api.canZoomIn.value || c.api.canZoomOut.value).toBe(true);
    expect(c.api.level.value).not.toBe(1.23);

    c.dispose();
  });

  it('does nothing at all when the level already matches', () => {
    const { c, zooms } = setup({ stored: '1.25' });
    expect(zooms).toEqual([1.25]);

    c.api.adoptLevel(1.25);

    // No second apply. This is what keeps the write-back from being a change, and therefore
    // what stops two windows echoing `storage` events at each other.
    expect(zooms).toEqual([1.25]);

    c.dispose();
  });

  it('leaves the popover alone, unlike setLevel', () => {
    const { c } = setup({ stored: '1' });
    c.api.openMenu();

    c.api.adoptLevel(1.5);
    expect(c.api.isOpen.value).toBe(true);

    // The contrast is the point: a preset chip IS a terminal choice and closes the popover.
    c.api.setLevel(1.25);
    expect(c.api.isOpen.value).toBe(false);

    c.dispose();
  });
});
