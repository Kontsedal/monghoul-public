import { useColorHighlight } from '@renderer/features/themeEditor/hooks/useColorHighlight';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@renderer/theme', () => ({
  MONGO_TYPES: ['objectId', 'date', 'string', 'number']
}));

const root = () => document.documentElement;
const readVar = (name: string) => root().style.getPropertyValue(name);
/** One animation frame at the usual cadence. The pulse advances per frame, not per timeout. */
const FRAME = 16;

/**
 * Start a hover and let a few frames run.
 *
 * The pulse EASES IN FROM REST — its phase is `(1 - cos)/2`, which is 0 at t=0 — so the resting
 * colour is still on the element for the first frame by design, and asserting immediately after
 * `startFlash` would be asserting that the effect jumps.
 */
function hover(start: () => void, frames = 12): void {
  act(start);
  act(() => vi.advanceTimersByTime(FRAME * frames));
}

let reducedMotion = false;

describe('useColorHighlight', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    reducedMotion = false;
    root().style.cssText = '';
    window.matchMedia = ((query: string) => ({
      matches: query.includes('reduced-motion') ? reducedMotion : false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
      onchange: null
    })) as unknown as typeof window.matchMedia;
  });

  afterEach(() => {
    vi.useRealTimers();
    root().style.cssText = '';
  });

  it('pulses the variable behind a standard colour key', () => {
    root().style.setProperty('--color-primary', '#00d474');
    const { result } = renderHook(() => useColorHighlight());

    hover(() => result.current.startFlash('primary', '#00d474'));
    expect(readVar('--color-primary')).toMatch(/^rgba\(/);

    act(() => result.current.cancelFlash());
    expect(readVar('--color-primary')).toBe('#00d474');
  });

  it('camelCases the key into its kebab-case variable', () => {
    root().style.setProperty('--color-background-secondary', '#111');
    const { result } = renderHook(() => useColorHighlight());

    hover(() => result.current.startFlash('backgroundSecondary', '#111'));
    expect(readVar('--color-background-secondary')).toMatch(/^rgba\(/);
  });

  it('pulses both variables of a Mongo type colour, and keeps the bg one a wash', () => {
    root().style.setProperty('--color-mongo-type-objectId', '#c792ea');
    root().style.setProperty('--color-mongo-type-objectId-bg', 'rgba(199,146,234,0.2)');
    const { result } = renderHook(() => useColorHighlight());

    hover(() => result.current.startFlash('objectId', '#c792ea'));
    expect(readVar('--color-mongo-type-objectId')).toMatch(/^rgba\(/);
    // The `-bg` twin is a 20% wash in every theme, and `applyBrightness` preserves alpha, so it
    // stays a wash rather than becoming a solid block where the app draws a tint.
    expect(readVar('--color-mongo-type-objectId-bg')).toMatch(/,\s*0\.2\)$/);
  });

  /**
   * The colour moves, which is why it can stay its own colour. A static swap gives the eye one cue,
   * so that cue would have to be extreme, and while an element is magenta you can see where the
   * token is used but not what it looks like. Motion carries the identification instead.
   */
  it('moves the colour frame by frame', () => {
    root().style.setProperty('--color-primary', '#00d474');
    const { result } = renderHook(() => useColorHighlight());

    hover(() => result.current.startFlash('primary', '#00d474'), 2);
    const first = readVar('--color-primary');

    act(() => vi.advanceTimersByTime(FRAME * 30));
    const later = readVar('--color-primary');

    expect(later).toMatch(/^rgba\(/);
    expect(later).not.toBe(first);
  });

  it('restores immediately when the pointer leaves mid-pulse', () => {
    root().style.setProperty('--color-primary', '#00d474');
    const { result } = renderHook(() => useColorHighlight());

    act(() => result.current.startFlash('primary', '#00d474'));
    act(() => vi.advanceTimersByTime(FRAME * 5));
    act(() => result.current.cancelFlash());

    expect(readVar('--color-primary')).toBe('#00d474');
    // And it stays restored: the frame loop is cancelled, not merely overwritten once.
    act(() => vi.advanceTimersByTime(FRAME * 30));
    expect(readVar('--color-primary')).toBe('#00d474');
  });

  it('restores the first colour before starting on a second swatch', () => {
    root().style.setProperty('--color-primary', '#00d474');
    root().style.setProperty('--color-error', '#ff5555');
    const { result } = renderHook(() => useColorHighlight());

    hover(() => result.current.startFlash('primary', '#00d474'));
    hover(() => result.current.startFlash('error', '#ff5555'));

    expect(readVar('--color-primary')).toBe('#00d474');
    expect(readVar('--color-error')).toMatch(/^rgba\(/);
  });

  /**
   * A variable with no inline value is restored by removal, not by writing back an empty string.
   *
   * Writing `''` leaves a declaration on the element that shadows the stylesheet with nothing, so
   * the token would resolve to nothing once the pointer left. Writing the swatch's own value would
   * pin an inline override that was not there before, so the next theme change could not move that
   * token.
   */
  it('removes the override when the variable was not set inline', () => {
    const { result } = renderHook(() => useColorHighlight());

    hover(() => result.current.startFlash('primary', '#00d474'));
    expect(readVar('--color-primary')).toMatch(/^rgba\(/);

    act(() => result.current.cancelFlash());
    expect(root().style.getPropertyValue('--color-primary')).toBe('');
  });

  /**
   * Reduced motion gets a still highlight. Returning early would make the swatch do nothing, with
   * no way to tell that from a token the theme does not use anywhere. Identification is the point,
   * and it does not need movement.
   */
  it('holds one shifted value, without moving, when the user asked for reduced motion', () => {
    reducedMotion = true;
    root().style.setProperty('--color-primary', '#00d474');
    const { result } = renderHook(() => useColorHighlight());

    act(() => result.current.startFlash('primary', '#00d474'));
    const held = readVar('--color-primary');
    expect(held).toMatch(/^rgba\(/);

    act(() => vi.advanceTimersByTime(FRAME * 60));
    expect(readVar('--color-primary')).toBe(held);

    act(() => result.current.cancelFlash());
    expect(readVar('--color-primary')).toBe('#00d474');
  });

  /** A swatch unmounting mid-hover must not leave the document wearing a highlight. */
  it('restores on unmount', () => {
    root().style.setProperty('--color-primary', '#00d474');
    const { result, unmount } = renderHook(() => useColorHighlight());

    hover(() => result.current.startFlash('primary', '#00d474'));
    expect(readVar('--color-primary')).toMatch(/^rgba\(/);

    unmount();
    expect(readVar('--color-primary')).toBe('#00d474');
  });

  it('is safe to cancel when nothing is pulsing', () => {
    const { result } = renderHook(() => useColorHighlight());
    expect(() => act(() => result.current.cancelFlash())).not.toThrow();
  });

  /**
   * A mid-range colour swings both ways. The band must not give mid-luminance colours less swing
   * than the clamped edge bands: the colours with the most headroom would move least, and
   * `--color-primary` is mid-range in every built-in theme.
   *
   * Asserted as "goes both above and below the resting value" rather than against exact channel
   * numbers, so the amplitude can be tuned without rewriting the claim.
   */
  it('swings a mid-range colour both brighter and dimmer than it started', () => {
    // `#2cba7a` is the default theme's primary: luminance ~0.37, squarely in the middle band.
    root().style.setProperty('--color-primary', '#2cba7a');
    const { result } = renderHook(() => useColorHighlight());

    const greens: number[] = [];
    act(() => result.current.startFlash('primary', '#2cba7a'));
    for (let i = 0; i < 80; i++) {
      act(() => vi.advanceTimersByTime(FRAME));
      const m = /rgba?\((\d+),\s*(\d+),/.exec(readVar('--color-primary'));
      if (m?.[2]) greens.push(Number(m[2]));
    }

    // 0xba is the resting green channel.
    expect(Math.max(...greens)).toBeGreaterThan(0xba);
    expect(Math.min(...greens)).toBeLessThan(0xba);

    act(() => result.current.cancelFlash());
  });

  /**
   * The pulse reaches its target for every colour, including the ones with no room.
   *
   * `ink` and `paper` set `--color-primary` to pure white and pure black. A fixed amplitude cannot
   * serve them and a mid-range colour at once, so the amplitude is solved per colour, against WCAG
   * 1.4.11's 3:1 non-text threshold: the difference at which two things read as distinct.
   *
   * Asserted end to end rather than by unit-testing the solver, because the claim that matters is
   * what lands on the element.
   */
  it.each([
    ['a mid-range colour', '#2cba7a'],
    ['pure white, which can only dim', '#ffffff'],
    ['pure black, which can only brighten', '#000000']
  ])('travels a perceivable distance for %s', (_label, base) => {
    root().style.setProperty('--color-primary', base);
    const { result } = renderHook(() => useColorHighlight());

    const seen: [number, number, number][] = [];
    act(() => result.current.startFlash('primary', base));
    for (let i = 0; i < 90; i++) {
      act(() => vi.advanceTimersByTime(FRAME));
      const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(readVar('--color-primary'));
      if (m) seen.push([Number(m[1]), Number(m[2]), Number(m[3])]);
    }
    act(() => result.current.cancelFlash());

    // Relative luminance of the dimmest and brightest frames, then WCAG's ratio between them.
    const lin = (c: number) => {
      const v = c / 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    };
    const lum = ([r, g, b]: [number, number, number]) =>
      0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
    const lums = seen.map(lum);
    const ratio = (Math.max(...lums) + 0.05) / (Math.min(...lums) + 0.05);

    // A little under 3 because the frames sampled are not exactly the ends of the swing.
    expect(ratio).toBeGreaterThan(2.7);
  });

  it('keeps stable handler identities across renders', () => {
    const { result, rerender } = renderHook(() => useColorHighlight());
    const first = result.current;
    rerender();
    expect(result.current.startFlash).toBe(first.startFlash);
    expect(result.current.cancelFlash).toBe(first.cancelFlash);
  });
});
