/** Colour validation, conversion and modifier resolution. */

import {
  DARK_LUMINANCE,
  HEX_COLOR_RE,
  luminanceOf,
  parseCssColor,
  type RGBA
} from '@shared/theme/colorParse';
import type { ColorValue } from './types';

export type { RGBA };

// Validation

const HEX_RE = HEX_COLOR_RE;
const RGB_RE = /^rgba?\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*(,\s*[\d.]+\s*)?\)$/;
const HSL_RE = /^hsla?\(\s*\d+\s*,\s*\d+%\s*,\s*\d+%\s*(,\s*[\d.]+\s*)?\)$/;

let validationEl: HTMLOptionElement | null = null;

function getValidationElement(): HTMLOptionElement {
  if (!validationEl) {
    validationEl = document.createElement('option');
  }
  return validationEl;
}

export function isValidColor(color: string): boolean {
  if (!color || typeof color !== 'string') return false;
  if (color.startsWith('var(')) return true;
  if (HEX_RE.test(color) || RGB_RE.test(color) || HSL_RE.test(color)) return true;

  // Use the browser's built-in parsing for named colors and other formats
  try {
    const el = getValidationElement();
    el.style.color = '';
    el.style.color = color;
    return el.style.color !== '';
  } catch {
    return false;
  }
}

// RGBA conversion

let conversionEl: HTMLDivElement | null = null;

/**
 * The browser's own parser, for any CSS syntax the shared parser does not read, such as the
 * space-separated `rgb(255 255 255)`. Answers `null` rather than throwing
 * outside a DOM, which is why it is the LAST resort rather than the first: every stored colour is a
 * hex, rgb or hsl string, and routing those through `document.createElement` + `getComputedStyle`
 * makes the theme layer unusable headless and puts a DOM read on every palette derivation.
 */
function colorToRgbaViaDom(color: string): RGBA | null {
  try {
    if (!conversionEl) {
      conversionEl = document.createElement('div');
      conversionEl.style.display = 'none';
      document.body.appendChild(conversionEl);
    }

    conversionEl.style.color = color;
    const computed = window.getComputedStyle(conversionEl).color;
    const m = computed.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
    if (!m) return null;

    return {
      r: parseInt(m[1]!, 10),
      g: parseInt(m[2]!, 10),
      b: parseInt(m[3]!, 10),
      a: m[4] ? parseFloat(m[4]) : 1
    };
  } catch {
    return null;
  }
}

export function colorToRgba(color: string): RGBA | null {
  if (!color || typeof color !== 'string') return null;
  const value = color.trim();
  if (value.startsWith('var(')) return null;

  // The shared DOM-free parser first: hex, rgb, hsl and the CSS named colours, as the sidecar
  // reads them (`@shared/theme/colorParse`).
  const parsed = parseCssColor(value);
  if (parsed) return parsed;

  if (!isValidColor(value)) return null;
  return colorToRgbaViaDom(value);
}

export function rgbaToHex(r: number, g: number, b: number, a = 1): string {
  const hex = (n: number) => {
    const h = Math.round(Math.max(0, Math.min(255, n))).toString(16);
    return h.length === 1 ? `0${h}` : h;
  };
  return a < 1 ? `#${hex(r)}${hex(g)}${hex(b)}${hex(a * 255)}` : `#${hex(r)}${hex(g)}${hex(b)}`;
}

// Color manipulation

export function applyOpacity(color: string, opacity: number): string {
  const rgba = colorToRgba(color);
  if (!rgba) return color;
  const a = Math.max(0, Math.min(100, opacity)) / 100;
  return `rgba(${rgba.r}, ${rgba.g}, ${rgba.b}, ${a})`;
}

export function applyBrightness(color: string, brightness: number): string {
  const rgba = colorToRgba(color);
  if (!rgba) return color;
  const adj = Math.max(-100, Math.min(100, brightness)) / 100;
  const r = Math.round(Math.max(0, Math.min(255, rgba.r + 255 * adj)));
  const g = Math.round(Math.max(0, Math.min(255, rgba.g + 255 * adj)));
  const b = Math.round(Math.max(0, Math.min(255, rgba.b + 255 * adj)));
  return `rgba(${r}, ${g}, ${b}, ${rgba.a})`;
}

export function normalizeColor(color: string, fallback = '#000000'): string {
  if (!color || typeof color !== 'string') return fallback;
  if (color.startsWith('var(')) return color;
  return isValidColor(color) ? color : fallback;
}

export function safeParseColor(color: unknown, fallback = '#000000'): string {
  if (typeof color !== 'string') return fallback;
  return normalizeColor(color, fallback);
}

// Color modifier resolution

export function resolveColorModifier(
  modifier: ColorValue,
  resolveRef: (ref: string) => string | null,
  fallback = '#000000'
): string {
  if (typeof modifier === 'string') return normalizeColor(modifier, fallback);

  if (modifier.ref) {
    const base = resolveRef(modifier.ref);
    if (!base) return fallback;

    let result = base;
    if (modifier.opacity !== undefined) result = applyOpacity(result, modifier.opacity);
    if (modifier.brightness !== undefined) result = applyBrightness(result, modifier.brightness);
    return normalizeColor(result, fallback);
  }

  return fallback;
}

// Luminance & dark/light detection

export function relativeLuminance(color: string): number {
  const rgba = colorToRgba(color);
  return rgba ? luminanceOf(rgba) : 0;
}

export function isDarkColor(color: string): boolean {
  return relativeLuminance(color) < DARK_LUMINANCE;
}

/**
 * WCAG 2.1 contrast ratio, from 1 (identical) to 21 (black on white). The floors: 4.5 for text
 * (1.4.3 AA; no text here reaches the 24px large-text size) and 3 for non-text (1.4.11: a boundary
 * that alone identifies a control, a meaningful icon, a chart series). Alpha is ignored: pass
 * composited colours. `themeContrast.client.test.ts` measures every built-in theme with it.
 */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/**
 * The target a control's boundary is blended UP to, and no further.
 *
 * 1.4.11 asks 3:1 when the boundary is the only thing identifying a control, which an
 * unfocused text field's border is. 3.5 leaves a little room above the floor for rounding
 * and for a theme author nudging their border a shade.
 */
const CONTROL_BORDER_TARGET = 3.5;

/**
 * The target on a dark fill, which is softer on purpose.
 *
 * A light line on a dark ground glows: at 3.5:1 the boxes of the inputs and the secondary buttons
 * are the brightest lines on the screen. 2.3 is under 1.4.11's 3:1, and that is a decision, not a
 * slip. A field in a dark theme is also
 * identified by its fill, its label and its focus ring, which keeps the primary colour. A dark
 * line on a light ground does not glow, so a light theme keeps 3.5.
 */
export const CONTROL_BORDER_TARGET_DARK = 2.3;

/** The boundary target for a control with this fill: softer on a dark fill. */
const controlBorderTarget = (fill: string): number =>
  isDarkColor(fill) ? CONTROL_BORDER_TARGET_DARK : CONTROL_BORDER_TARGET;

/**
 * The softest blend of a theme's border toward its foreground that still reads as a boundary (3:1,
 * WCAG 1.4.11). A constant mix fails: the one that makes Monghoul Light clear 3:1 gives the
 * monochrome themes 8.33:1, a near-white hairline around every input. So the weight walks up from
 * the theme's border until the ratio against the control's fill clears the target. Returns the
 * border unchanged when it already clears, and the full foreground when nothing reaches it.
 */
export function controlBorderColor(
  border: string,
  foreground: string,
  fill: string,
  target = controlBorderTarget(fill)
): string {
  const b = colorToRgba(border);
  const f = colorToRgba(foreground);
  if (!b || !f) return border;

  if (contrastRatio(border, fill) >= target) return border;

  /* 2% steps. Finer buys nothing a screen can show — one step is well under a single 8-bit
     level for most border/foreground pairs — and it keeps the walk to 50 iterations. */
  for (let weight = 2; weight <= 100; weight += 2) {
    const t = weight / 100;
    const blended = rgbaToHex(b.r + (f.r - b.r) * t, b.g + (f.g - b.g) * t, b.b + (f.b - b.b) * t);
    if (contrastRatio(blended, fill) >= target) return blended;
  }
  return rgbaToHex(f.r, f.g, f.b);
}
