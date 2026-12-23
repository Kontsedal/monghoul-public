/**
 * Colour math for the theme pipeline: HSL, lightness moves, the perceptual wheel and the contrast
 * solvers.
 */

import { colorToRgba, contrastRatio, isDarkColor, relativeLuminance, rgbaToHex } from './colors';

// HSL helpers — perceptually better than raw RGB manipulation

interface HSL {
  h: number; // 0-360
  s: number; // 0-100
  l: number; // 0-100
}

function rgbToHsl(r: number, g: number, b: number): HSL {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l: l * 100 };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
  else if (max === g) h = ((b - r) / d + 2) / 6;
  else h = ((r - g) / d + 4) / 6;
  return { h: h * 360, s: s * 100, l: l * 100 };
}

/** An HSL colour's three channel bytes, rounded the way `hslToHex` writes them. */
function hslBytes(h: number, s: number, l: number): [number, number, number] {
  h = ((h % 360) + 360) % 360;
  s = Math.max(0, Math.min(100, s)) / 100;
  l = Math.max(0, Math.min(100, l)) / 100;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    const val = l - a * Math.max(Math.min(k - 3, 9 - k, 1), -1);
    return Math.round(val * 255);
  };
  return [f(0), f(8), f(4)];
}

export function hslToHex(h: number, s: number, l: number): string {
  const [r, g, b] = hslBytes(h, s, l);
  return rgbaToHex(r, g, b);
}

/*
 * The solvers' byte-level fast path, built with the same formula and order, so answers are
 * identical.
 */
const LINEAR = Array.from({ length: 256 }, (_, byte) => {
  const c = byte / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});

const luminanceOfBytes = ([r, g, b]: [number, number, number]): number =>
  0.2126 * (LINEAR[r] as number) + 0.7152 * (LINEAR[g] as number) + 0.0722 * (LINEAR[b] as number);

const ratioOfLuminance = (a: number, b: number): number =>
  (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

export function colorToHsl(color: string): HSL | null {
  const rgba = colorToRgba(color);
  if (!rgba) return null;
  return rgbToHsl(rgba.r, rgba.g, rgba.b);
}

// Color manipulation in HSL space

/** Shift lightness while preserving hue and saturation */
export function shiftLightness(color: string, delta: number): string {
  const hsl = colorToHsl(color);
  if (!hsl) return color;
  return hslToHex(hsl.h, hsl.s, hsl.l + delta);
}

/** Tint a base color by blending in a hint of another hue */
export function tintWithHue(base: string, hueSource: string, amount: number): string {
  const baseHsl = colorToHsl(base);
  const sourceHsl = colorToHsl(hueSource);
  if (!baseHsl || !sourceHsl) return base;
  // Blend a fraction of the source hue's saturation into the base
  const tintedS = baseHsl.s + (sourceHsl.s - baseHsl.s) * amount;
  // Nudge hue toward source
  let hDiff = sourceHsl.h - baseHsl.h;
  if (hDiff > 180) hDiff -= 360;
  if (hDiff < -180) hDiff += 360;
  const tintedH = baseHsl.h + hDiff * amount;
  return hslToHex(tintedH, tintedS, baseHsl.l);
}

/**
 * The lowest lightness at which `hue` at `saturation` reaches `target` on every surface: the only
 * free variable once meaning and register fix the rest.
 */
export function fitLightness(
  hue: number,
  saturation: number,
  target: number,
  surfaces: string[]
): string {
  /*
   * Walk away from the surface, so the first passing colour wins on either ground; stop at 98 or 3.
   */
  const onDark = surfaces.length > 0 && isDarkColor(surfaces[0] as string);
  const from = onDark ? 15 : 94;
  const to = onDark ? 98 : 3;
  const step = onDark ? 0.5 : -0.5;

  const grounds = surfaces.map(relativeLuminance);
  for (let lightness = from; onDark ? lightness <= to : lightness >= to; lightness += step) {
    const bytes = hslBytes(hue, saturation, lightness);
    const luminance = luminanceOfBytes(bytes);
    if (grounds.every((ground) => ratioOfLuminance(luminance, ground) >= target)) {
      return rgbaToHex(...bytes);
    }
  }
  // Nothing at this hue and saturation clears the floor. The end of the walk is the best of a bad
  // set: the furthest from the surfaces, which is what the caller was reaching for.
  return hslToHex(hue, saturation, to);
}

/** The nearest lightness to `color`'s own that clears `target`; a passing colour is untouched. */
export function fitToContrast(color: string, target: number, surfaces: string[]): string {
  const hsl = colorToHsl(color);
  if (!hsl) return color;
  const clears = (candidate: string) =>
    surfaces.every((surface) => contrastRatio(candidate, surface) >= target);
  if (clears(color)) return color;

  // Away from the surfaces: lighter on a dark ground, darker on a light one.
  const step = surfaces.length > 0 && isDarkColor(surfaces[0] as string) ? 0.5 : -0.5;
  const grounds = surfaces.map(relativeLuminance);
  for (let lightness = hsl.l + step; lightness >= 0 && lightness <= 100; lightness += step) {
    const bytes = hslBytes(hsl.h, hsl.s, lightness);
    const luminance = luminanceOfBytes(bytes);
    if (grounds.every((ground) => ratioOfLuminance(luminance, ground) >= target)) {
      return rgbaToHex(...bytes);
    }
  }
  return hslToHex(hsl.h, hsl.s, step > 0 ? 100 : 0);
}

/** One contrast requirement: a surface, and the ratio a colour owes it. */
export type ContrastFloor = readonly [surface: string, target: number];

/**
 * One walk away from `ground` that clears every floor, or the best worst case. Two separate fits
 * can walk opposite ways near the threshold.
 */
export function fitToFloors(
  color: string,
  floors: ReadonlyArray<ContrastFloor>,
  ground: string
): string {
  const hsl = colorToHsl(color);
  if (!hsl || floors.length === 0) return color;
  const score = (candidate: string) =>
    Math.min(...floors.map(([surface, target]) => contrastRatio(candidate, surface) / target));
  if (score(color) >= 1) return color;

  const step = isDarkColor(ground) ? 0.5 : -0.5;
  const grounds = floors.map(([surface, target]) => [relativeLuminance(surface), target] as const);
  const scoreOf = (luminance: number) =>
    Math.min(...grounds.map(([surface, target]) => ratioOfLuminance(luminance, surface) / target));
  let best = color;
  let bestScore = score(color);
  for (let lightness = hsl.l + step; ; lightness += step) {
    const bytes = hslBytes(hsl.h, hsl.s, Math.max(0, Math.min(100, lightness)));
    const candidateScore = scoreOf(luminanceOfBytes(bytes));
    if (candidateScore >= 1) return rgbaToHex(...bytes);
    if (candidateScore > bestScore) {
      best = rgbaToHex(...bytes);
      bestScore = candidateScore;
    }
    if (lightness <= 0 || lightness >= 100) return best;
  }
}

/** What a translucent colour looks like over `ground`, for measuring contrast. */
export function compositeOver(color: string, alpha: number, ground: string): string {
  const top = colorToRgba(color);
  const bottom = colorToRgba(ground);
  if (!top || !bottom) return ground;
  const mix = (a: number, b: number) => a * alpha + b * (1 - alpha);
  return rgbaToHex(mix(top.r, bottom.r), mix(top.g, bottom.g), mix(top.b, bottom.b));
}

/** A grey, by its channels: HSL calls every grey hue 0, and saturation misleads near black. */
export function isAchromatic(color: string): boolean {
  const rgba = colorToRgba(color);
  if (!rgba) return true;
  return Math.max(rgba.r, rgba.g, rgba.b) - Math.min(rgba.r, rgba.g, rgba.b) < 12;
}

/** Create a color at a specific hue with given saturation and lightness */
export function colorAtHue(hue: number, saturation: number, lightness: number): string {
  return hslToHex(hue, saturation, lightness);
}

export function withAlpha(color: string, alpha: number): string {
  const rgba = colorToRgba(color);
  if (!rgba) return color;
  return rgbaToHex(rgba.r, rgba.g, rgba.b, alpha);
}

export function midpoint(c1: string, c2: string, ratio = 0.5): string {
  const a = colorToHsl(c1);
  const b = colorToHsl(c2);
  if (!a || !b) return c1;
  // Interpolate in HSL for more pleasing midpoints
  let hDiff = b.h - a.h;
  if (hDiff > 180) hDiff -= 360;
  if (hDiff < -180) hDiff += 360;
  return hslToHex(a.h + hDiff * ratio, a.s + (b.s - a.s) * ratio, a.l + (b.l - a.l) * ratio);
}

/** Black or white by the WCAG ratio; one of them always clears 4.5. */
export function contrastText(bgColor: string): string {
  if (!colorToRgba(bgColor)) return '#000000';
  return contrastRatio(bgColor, '#000000') >= contrastRatio(bgColor, '#ffffff')
    ? '#000000'
    : '#ffffff';
}

// Perceptual hue — the wheel as the eye reads it, not as HSL indexes it

/** The OKLab hue of an HSL hue, so equal steps look equal. */
export function perceivedHue(hslHue: number): number {
  const hex = hslToHex(hslHue, 55, 55);
  const toLinear = (channel: number): number =>
    channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  const r = toLinear(parseInt(hex.slice(1, 3), 16) / 255);
  const g = toLinear(parseInt(hex.slice(3, 5), 16) / 255);
  const b = toLinear(parseInt(hex.slice(5, 7), 16) / 255);

  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);

  const okA = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const okB = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;

  return ((Math.atan2(okB, okA) * 180) / Math.PI + 360) % 360;
}

/** Built once, so the inverse is a scan. */
let perceivedHues: number[] | null = null;

export function hslHueForPerceivedHue(target: number): number {
  if (!perceivedHues) {
    perceivedHues = [];
    for (let hue = 0; hue < 360; hue++) perceivedHues.push(perceivedHue(hue));
  }

  let best = 0;
  let bestDistance = Infinity;
  for (let hue = 0; hue < 360; hue++) {
    // Circular distance: 359 and 1 are two degrees apart, not 358.
    const distance = Math.abs((((perceivedHues[hue] as number) - target + 540) % 360) - 180);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = hue;
    }
  }
  return best;
}
