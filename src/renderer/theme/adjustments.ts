/**
 * Global theme adjustments: one pure transform over every colour a theme holds, always computed
 * from the caller's base snapshot, never from its own output, or colours would shift twice.
 *
 * A theme's colours live in `colors`, `colors.mongoTypes`, `colors.chartColors`,
 * `colors.sections.*`, the `palette` seed (the resolver derives every unset key from it) and
 * `monaco.custom` (read by `registerMonacoTheme` directly, as hash-less `RRGGBB`). `source:
 * 'preset'` Monaco colours come from a JSON file and are not transformed.
 *
 * A hue rotation changes perceived lightness and eats contrast
 * (`.wiki/pitfalls/a-hue-offset-cannot-know-the-hue-it-landed-on.md`). So after hue and saturation,
 * every ink token is re-fitted with `fitToContrast` to the ratio the original colour had. The
 * lightness and contrast sliders are not re-fitted, because they ask to move lightness; the editor
 * shows `textContrastWarning` instead.
 */

import { colorToHsl, compositeOver, fitToContrast, hslToHex } from './colorMath';
import { colorToRgba, contrastRatio, rgbaToHex } from './colors';
import { type ColorValue, PALETTE_WORD_KEYS, type ThemeColors, type ThemeConfig } from './types';

const isWordKey = (key: string): boolean => (PALETTE_WORD_KEYS as readonly string[]).includes(key);

export interface ThemeAdjustments {
  /** Degrees added to every hue. The editor offers -180..180. */
  hue: number;
  /** Percent change of saturation, -100..100. -100 is grayscale. */
  saturation: number;
  /** Points added to every lightness. The editor offers -30..30. */
  lightness: number;
  /**
   * Percent change of every colour's lightness distance from the background's lightness,
   * -50..50. The background is its own anchor, so it never moves under this term.
   */
  contrast: number;
}

export const ZERO_ADJUSTMENTS: ThemeAdjustments = {
  hue: 0,
  saturation: 0,
  lightness: 0,
  contrast: 0
};

export function hasAdjustments(adj: ThemeAdjustments): boolean {
  return adj.hue !== 0 || adj.saturation !== 0 || adj.lightness !== 0 || adj.contrast !== 0;
}

/** Monaco token rules store `RRGGBB` / `RRGGBBAA` with no `#`. */
const BARE_HEX_RE = /^[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/;

const clampChannel = (n: number, max: number): number => Math.max(0, Math.min(max, n));

type ColorFn = (value: string) => string;

/**
 * Transform one colour string, keeping its alpha and its written form where the form carries
 * meaning: a hash-less Monaco value stays hash-less. Anything unparseable (`var(...)`, a ref
 * object's target, garbage) is returned unchanged rather than replaced with a guess.
 */
function transformColor(
  value: string,
  fn: (h: number, s: number, l: number) => { h: number; s: number; l: number }
): string {
  if (BARE_HEX_RE.test(value)) {
    return transformColor(`#${value}`, fn).slice(1);
  }
  const rgba = colorToRgba(value);
  const hsl = colorToHsl(value);
  if (!rgba || !hsl) return value;

  const next = fn(hsl.h, hsl.s, hsl.l);
  const hex = hslToHex(next.h, clampChannel(next.s, 100), clampChannel(next.l, 100));
  if (rgba.a >= 1) return hex;
  const rgb = colorToRgba(hex);
  if (!rgb) return hex;
  return rgbaToHex(rgb.r, rgb.g, rgb.b, rgba.a);
}

/** A `ColorValue` that is a ref object re-resolves against its transformed target — pass it. */
function mapColorValue(value: ColorValue | undefined, fn: ColorFn): ColorValue | undefined {
  return typeof value === 'string' ? fn(value) : value;
}

function mapRecord<T extends Record<string, ColorValue | undefined>>(
  record: T | undefined,
  fn: ColorFn
): T | undefined {
  if (!record) return record;
  const out: Record<string, ColorValue | undefined> = {};
  for (const [key, value] of Object.entries(record)) {
    out[key] = mapColorValue(value, fn);
  }
  return out as T;
}

/** Every colour in the theme through `fn`; structure, fonts and identity untouched. */
function mapThemeColors(theme: ThemeConfig, fn: ColorFn): ThemeConfig {
  const colors: ThemeColors = { ...theme.colors };
  for (const key of Object.keys(colors) as (keyof ThemeColors)[]) {
    if (key === 'mongoTypes' || key === 'chartColors' || key === 'sections') continue;
    const value = colors[key];
    if (typeof value === 'string') {
      (colors as unknown as Record<string, ColorValue>)[key] = fn(value);
    }
  }
  if (theme.colors.mongoTypes) {
    colors.mongoTypes = mapRecord(theme.colors.mongoTypes, fn);
  }
  if (theme.colors.chartColors) {
    colors.chartColors = theme.colors.chartColors.map(fn);
  }
  if (theme.colors.sections) {
    colors.sections = {
      ...(theme.colors.sections.resultViewer && {
        resultViewer: mapRecord(theme.colors.sections.resultViewer, fn)
      }),
      ...(theme.colors.sections.indexes && {
        indexes: mapRecord(theme.colors.sections.indexes, fn)
      })
    };
  }

  const palette = theme.palette
    ? Object.fromEntries(
        Object.entries(theme.palette).map(([key, value]) => [
          key,
          // The word entries (`style`, `harmony`, …) are strings and not colours. `accent` is a
          // colour, so it is transformed like the others.
          !isWordKey(key) && typeof value === 'string' ? fn(value) : value
        ])
      )
    : undefined;

  let monaco = theme.monaco;
  if (monaco?.custom) {
    monaco = {
      ...monaco,
      custom: {
        ...monaco.custom,
        ...(monaco.custom.rules && {
          rules: monaco.custom.rules.map((rule) => ({
            ...rule,
            ...(rule.foreground && { foreground: fn(rule.foreground) }),
            ...(rule.background && { background: fn(rule.background) })
          }))
        }),
        ...(monaco.custom.colors && {
          colors: Object.fromEntries(
            Object.entries(monaco.custom.colors).map(([key, value]) => [key, fn(value)])
          )
        })
      }
    };
  }

  return { ...theme, ...(palette && { palette }), colors, monaco };
}

/**
 * The tokens read as INK on the theme's surfaces — the ones the re-fit protects. Selection,
 * hover and the surface tokens are grounds, not ink, and fitting a ground against itself
 * would push it to an extreme.
 */
const INK_KEYS: (keyof Omit<ThemeColors, 'mongoTypes' | 'chartColors' | 'sections'>)[] = [
  'foreground',
  'foregroundSecondary',
  'foregroundTertiary',
  'primary',
  'secondary',
  'accent',
  'error',
  'warning',
  'success',
  'info',
  'highlight'
];

/** The grounds ink is measured against — the same pair `derivePaletteColors` solves against. */
function surfacesOf(theme: ThemeConfig): string[] {
  const surfaces: string[] = [];
  if (typeof theme.colors.background === 'string') surfaces.push(theme.colors.background);
  if (typeof theme.colors.backgroundSecondary === 'string') {
    surfaces.push(theme.colors.backgroundSecondary);
  }
  return surfaces;
}

/** The result-viewer section tokens a person READS — refitted like any other ink. */
const SECTION_INK_KEYS = [
  'headerText',
  'jsonKeyColor',
  'jsonStringColor',
  'jsonNumberColor',
  'jsonBooleanColor',
  'jsonNullColor',
  'treeExpanderColor'
] as const;

/** Index badge text sits on its OWN fill, so that fill is the ground it is refitted against. */
const BADGE_TEXT_ON_FILL: Array<[string, string]> = [
  ['uniqueBadgeText', 'uniqueBadgeBackground'],
  ['sparseBadgeText', 'sparseBadgeBackground'],
  ['backgroundBadgeText', 'backgroundBadgeBackground'],
  ['partialBadgeText', 'partialBadgeBackground'],
  ['sizeBadgeText', 'sizeBadgeBackground']
];

/**
 * The opaque colour a badge fill shows on screen. `uniqueBadgeBackground` is the brand at 15%
 * alpha, and `contrastRatio` ignores alpha, so a translucent fill is composited over the theme
 * background first. Measured against the raw fill, the refit would never run.
 */
function seenFill(fill: string, theme: ThemeConfig): string {
  const alpha = colorToRgba(fill)?.a ?? 1;
  const background = theme.colors.background;
  if (alpha >= 1 || typeof background !== 'string') return fill;
  return compositeOver(fill, alpha, background);
}

/**
 * Give each ink token back the contrast the rotation ate, fitting the new colour to the original's
 * ratio. `fitToContrast` leaves a colour that clears the target untouched and moves lightness only,
 * so it can restore but never inflate; the input's alpha is kept. The walk covers everything a
 * person reads, including result-viewer text, badge text against its fill and custom Monaco rules
 * against the editor background.
 */
function refitInk(original: ThemeConfig, rotated: ThemeConfig): ThemeConfig {
  const originalSurfaces = surfacesOf(original);
  const rotatedSurfaces = surfacesOf(rotated);
  if (originalSurfaces.length === 0 || rotatedSurfaces.length === 0) return rotated;

  const keepAlpha = (source: string, fitted: string): string => {
    const alpha = colorToRgba(source)?.a ?? 1;
    if (alpha >= 1) return fitted;
    const rgb = colorToRgba(fitted);
    return rgb ? rgbaToHex(rgb.r, rgb.g, rgb.b, alpha) : fitted;
  };

  const fitAgainst = (
    originalValue: ColorValue | undefined,
    rotatedValue: ColorValue | undefined,
    originalGrounds: string[],
    rotatedGrounds: string[]
  ) => {
    if (typeof originalValue !== 'string' || typeof rotatedValue !== 'string') return rotatedValue;
    const target = Math.min(
      ...originalGrounds.map((surface) => contrastRatio(originalValue, surface))
    );
    return keepAlpha(rotatedValue, fitToContrast(rotatedValue, target, rotatedGrounds));
  };

  const fitInk = (originalValue: ColorValue | undefined, rotatedValue: ColorValue | undefined) =>
    fitAgainst(originalValue, rotatedValue, originalSurfaces, rotatedSurfaces);

  const colors: ThemeColors = { ...rotated.colors };
  for (const key of INK_KEYS) {
    const fitted = fitInk(original.colors[key], rotated.colors[key]);
    if (fitted !== undefined) (colors as unknown as Record<string, ColorValue>)[key] = fitted;
  }
  if (rotated.colors.mongoTypes && original.colors.mongoTypes) {
    const mongoTypes: NonNullable<ThemeColors['mongoTypes']> = {};
    for (const [type, value] of Object.entries(rotated.colors.mongoTypes)) {
      const fitted = fitInk(
        original.colors.mongoTypes[type as keyof typeof original.colors.mongoTypes],
        value
      );
      mongoTypes[type as keyof typeof mongoTypes] = fitted ?? value;
    }
    colors.mongoTypes = mongoTypes;
  }
  if (rotated.colors.chartColors && original.colors.chartColors) {
    colors.chartColors = rotated.colors.chartColors.map((value, i) => {
      const fitted = fitInk(original.colors.chartColors?.[i], value);
      return typeof fitted === 'string' ? fitted : value;
    });
  }

  if (rotated.colors.sections && original.colors.sections) {
    const sections = { ...rotated.colors.sections };
    if (sections.resultViewer && original.colors.sections.resultViewer) {
      const viewer = { ...sections.resultViewer } as Record<string, ColorValue>;
      const originalViewer = original.colors.sections.resultViewer as Record<string, ColorValue>;
      for (const key of SECTION_INK_KEYS) {
        const fitted = fitInk(originalViewer[key], viewer[key]);
        if (fitted !== undefined) viewer[key] = fitted;
      }
      sections.resultViewer = viewer;
    }
    if (sections.indexes && original.colors.sections.indexes) {
      const indexes = { ...sections.indexes } as Record<string, ColorValue>;
      const originalIndexes = original.colors.sections.indexes as Record<string, ColorValue>;
      for (const [text, fill] of BADGE_TEXT_ON_FILL) {
        const originalFill = originalIndexes[fill];
        const rotatedFill = indexes[fill];
        if (typeof originalFill !== 'string' || typeof rotatedFill !== 'string') continue;
        const fitted = fitAgainst(
          originalIndexes[text],
          indexes[text],
          [seenFill(originalFill, original)],
          [seenFill(rotatedFill, rotated)]
        );
        if (fitted !== undefined) indexes[text] = fitted;
      }
      sections.indexes = indexes;
    }
    colors.sections = sections;
  }

  let monaco = rotated.monaco;
  if (monaco?.custom?.rules && original.monaco?.custom?.rules) {
    const originalBg =
      original.monaco.custom.colors?.['editor.background'] ??
      (typeof original.colors.background === 'string' ? original.colors.background : null);
    const rotatedBg =
      monaco.custom.colors?.['editor.background'] ??
      (typeof rotated.colors.background === 'string' ? rotated.colors.background : null);
    if (originalBg && rotatedBg) {
      const originalRules = original.monaco.custom.rules;
      monaco = {
        ...monaco,
        custom: {
          ...monaco.custom,
          rules: monaco.custom.rules.map((rule, i) => {
            const originalFg = originalRules[i]?.foreground;
            if (!rule.foreground || !originalFg) return rule;
            // Monaco rules carry hash-less hex; borrow the '#' for the math and give it back.
            const fitted = fitAgainst(
              `#${originalFg}`,
              `#${rule.foreground}`,
              [originalBg],
              [rotatedBg]
            );
            return typeof fitted === 'string' ? { ...rule, foreground: fitted.slice(1) } : rule;
          })
        }
      };
    }
  }

  return { ...rotated, colors, monaco };
}

/**
 * Apply the four sliders to `theme` and return the adjusted copy. Identity at all-zero: the
 * same object comes back, which is also what makes "no adjustments" free on every render.
 */
export function applyThemeAdjustments(theme: ThemeConfig, adj: ThemeAdjustments): ThemeConfig {
  if (!hasAdjustments(adj)) return theme;

  let result = theme;

  if (adj.hue !== 0 || adj.saturation !== 0) {
    const saturationScale = 1 + adj.saturation / 100;
    const rotated = mapThemeColors(result, (value) =>
      transformColor(value, (h, s, l) => ({
        h: h + adj.hue,
        s: s * saturationScale,
        l
      }))
    );
    result = refitInk(result, rotated);
  }

  if (adj.lightness !== 0 || adj.contrast !== 0) {
    // The anchor is the background's OWN post-shift lightness, so the background's distance
    // from it is zero and the contrast term leaves it where the lightness term put it.
    const bg = typeof result.colors.background === 'string' ? result.colors.background : null;
    const bgLightness = clampChannel((bg ? (colorToHsl(bg)?.l ?? 50) : 50) + adj.lightness, 100);
    const spread = 1 + adj.contrast / 100;
    result = mapThemeColors(result, (value) =>
      transformColor(value, (h, s, l) => ({
        h,
        s,
        l: bgLightness + (clampChannel(l + adj.lightness, 100) - bgLightness) * spread
      }))
    );
  }

  return result;
}

// The live floor warning the contrast and lightness sliders get instead of a solver

export interface ContrastWarning {
  /** Which pair fell under the floor, in the user's words. */
  label: string;
  /** The measured ratio, rounded to two decimals. */
  ratio: number;
}

/** The 1.4.3 AA floor for the text sizes this app uses. See `contrastRatio`'s header. */
const TEXT_FLOOR = 4.5;

/**
 * The worst text pair under the 4.5:1 floor, or null when every pair clears it. Three pairs
 * cover the app's reading surfaces: body text on the background, secondary text on the
 * background, and body text on panels.
 */
export function textContrastWarning(theme: ThemeConfig): ContrastWarning | null {
  const { foreground, foregroundSecondary, background, backgroundSecondary } = theme.colors;
  const pairs: Array<[string, ColorValue | undefined, ColorValue | undefined]> = [
    ['Text', foreground, background],
    ['Secondary text', foregroundSecondary, background],
    ['Text on panels', foreground, backgroundSecondary]
  ];

  let worst: ContrastWarning | null = null;
  for (const [label, ink, ground] of pairs) {
    if (typeof ink !== 'string' || typeof ground !== 'string') continue;
    const ratio = contrastRatio(ink, ground);
    if (ratio < TEXT_FLOOR && (worst === null || ratio < worst.ratio)) {
      worst = { label, ratio: Math.round(ratio * 100) / 100 };
    }
  }
  return worst;
}
