import { MONGO_TYPES } from '@renderer/theme';
import { applyBrightness, contrastRatio, relativeLuminance } from '@renderer/theme/colors';
import { useCallback, useEffect, useRef } from 'react';

/**
 * Maps a theme color key (e.g., "primary", "backgroundSecondary", "string")
 * to its CSS variable name(s) on document.documentElement.
 */
function colorKeyToCSSVars(key: string): string[] {
  // MongoDB type colors
  if ((MONGO_TYPES as readonly string[]).includes(key)) {
    return [`--color-mongo-type-${key}`, `--color-mongo-type-${key}-bg`];
  }

  // Standard colors: camelCase → kebab-case
  const kebab = key.replace(/([A-Z])/g, '-$1').toLowerCase();
  return [`--color-${kebab}`];
}

/*
 * The colour pulses itself. Hovering a swatch shows which things use the token by brightening and
 * dimming the real value, so both where it is used and what it looks like stay visible, and no
 * meaningful colour is spent (`guides/ui-guide.md`, principle 2).
 *
 * The swing is solved per colour: RGB steps are not perceptual, and `applyBrightness` clamps at 0
 * and 255 (pure white and black primaries can move one way only). The amplitude grows until the two
 * ends are `TARGET_RATIO` apart, as `controlBorderColor` solves its contrast. 3:1 is WCAG 1.4.11's
 * non-text threshold; the solved amplitudes range from 20 to 42 across the built-in themes.
 */
const TARGET_RATIO = 3;
/**
 * How far the walk may go before giving up, in `applyBrightness`'s percent-of-255.
 *
 * A colour can be unreachable: pure white against a target it cannot meet one-sidedly would walk
 * forever. 45 is past every built-in's requirement (the largest is 42) and lands well short of the
 * clamp, so the cap is a guard rather than a limit anything currently hits.
 */
const MAX_AMPLITUDE = 45;
/** Coarse enough to keep the walk under 23 steps, fine enough that the result is not visibly off. */
const AMPLITUDE_STEP = 2;
/** One there-and-back, in ms. A heartbeat rather than a strobe. */
const PULSE_MS = 1100;
/** Below this luminance a colour can only brighten; above `1 - this`, only dim. */
const EDGE = 0.22;

/** Where a colour is allowed to travel, before deciding how far. */
function directionFor(color: string, amplitude: number): [number, number] {
  const lum = relativeLuminance(color);
  // A colour at an extreme has room on one side only — `applyBrightness` clamps, so a swing that
  // ran the other way would sit still for half its cycle and read as a stutter.
  if (lum < EDGE) return [0, amplitude];
  if (lum > 1 - EDGE) return [0, -amplitude];
  return [-amplitude, amplitude];
}

/** The `[from, to]` brightness offsets whose ends are `TARGET_RATIO` apart, or as close as it gets. */
function swingFor(color: string): [number, number] {
  for (let a = AMPLITUDE_STEP; a <= MAX_AMPLITUDE; a += AMPLITUDE_STEP) {
    const [from, to] = directionFor(color, a);
    if (contrastRatio(applyBrightness(color, from), applyBrightness(color, to)) >= TARGET_RATIO) {
      return [from, to];
    }
  }
  // Unreachable for this colour: spend everything the cap allows rather than nothing.
  return directionFor(color, MAX_AMPLITUDE);
}

/**
 * Hook that provides onMouseEnter/onMouseLeave handlers for color swatches.
 * While hovering, the corresponding CSS variable(s) pulse brighter and dimmer so the user can see
 * exactly which UI elements use that color — without losing sight of the colour itself.
 */
export function useColorHighlight() {
  const frame = useRef<number | null>(null);
  /** What was set INLINE before we touched it, so the restore puts back exactly that. */
  const savedValues = useRef<Map<string, string>>(new Map());

  const cancelFlash = useCallback(() => {
    if (frame.current !== null) {
      cancelAnimationFrame(frame.current);
      frame.current = null;
    }

    const root = document.documentElement;
    for (const [varName, value] of savedValues.current) {
      // An empty saved value means the variable was not set inline before this ran, so the right
      // restore is to REMOVE the override rather than write an empty string — writing one leaves a
      // declaration that shadows the stylesheet with nothing, and the token resolves to nothing.
      if (value) root.style.setProperty(varName, value);
      else root.style.removeProperty(varName);
    }
    savedValues.current.clear();
  }, []);

  const startFlash = useCallback(
    (colorKey: string, currentValue: string) => {
      cancelFlash();

      const root = document.documentElement;
      const computed = getComputedStyle(root);
      /*
       * Two different reads, and the difference matters.
       *
       * The BASE to pulse comes from the computed style, because a theme's variables are written
       * to the element by the resolver but a token can also arrive from a stylesheet — computed is
       * what is actually on screen. The RESTORE comes from the inline value, because that is the
       * only thing this hook is allowed to put back.
       */
      const targets = colorKeyToCSSVars(colorKey).map((name) => ({
        name,
        base: computed.getPropertyValue(name).trim() || currentValue
      }));

      for (const t of targets) savedValues.current.set(t.name, root.style.getPropertyValue(t.name));

      const swings = targets.map((t) => swingFor(t.base));
      const paint = (phase: number) => {
        targets.forEach((t, i) => {
          const [from, to] = swings[i] ?? [0, MAX_AMPLITUDE];
          root.style.setProperty(t.name, applyBrightness(t.base, from + (to - from) * phase));
        });
      };

      /*
       * Reduced motion gets a STILL shift rather than nothing.
       *
       * Returning early would make the swatch do nothing, which a user cannot tell from a token
       * nothing uses. Holding the far end of the swing identifies the same elements without
       * moving, which is what the setting asks for.
       */
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        paint(1);
        return;
      }

      const started = performance.now();
      const tick = (now: number) => {
        // `(1 - cos) / 2` rather than a sine: it starts AT the resting colour and eases into the
        // swing, so the first frame is not a jump.
        const phase = (1 - Math.cos(((now - started) / PULSE_MS) * 2 * Math.PI)) / 2;
        paint(phase);
        frame.current = requestAnimationFrame(tick);
      };
      frame.current = requestAnimationFrame(tick);
    },
    [cancelFlash]
  );

  // A swatch unmounting mid-hover — closing the panel, switching the theme — must not leave the
  // document wearing a highlight.
  useEffect(() => cancelFlash, [cancelFlash]);

  return { startFlash, cancelFlash };
}
