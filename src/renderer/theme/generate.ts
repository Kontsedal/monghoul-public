/**
 * Seed to theme for the New theme form. One pure derivation serves Generate, the live preview and
 * the style tiles; `derivePaletteColors` still solves every colour against the contrast floors.
 */

import { colorToHsl, fitToContrast, hslToHex, isAchromatic } from './colorMath';
import { isDarkColor, relativeLuminance } from './colors';
import { derivePaletteColors, fitGround } from './palette';
import { styleRecipe } from './styles';
import type {
  ThemeBase,
  ThemeColors,
  ThemeConfig,
  ThemeHarmony,
  ThemePalette,
  ThemeStyle,
  ThemeTemperature
} from './types';

/** What the New theme form collects, resolved to plain values. */
export interface ThemeSeed {
  brand: string;
  /** How deep the background goes. A hand-picked background decides it instead. */
  base: ThemeBase;
  style: ThemeStyle;
  harmony: ThemeHarmony;
  temperature: ThemeTemperature;
  highContrast: boolean;
  /** `''` while the form derives it; a hex once the user picks one. */
  background: string;
  /** `''` while the form solves it against the background; a hex once the user picks one. */
  foreground: string;
  /** `''` while the harmony decides it; a hex once the user picks one. */
  accent: string;
}

/** What a generated theme inherits from the theme in use: its type, never its colours. */
export type SeedInheritance = Pick<ThemeConfig, 'fonts' | 'monaco'>;

/** The name a generated theme arrives under, before the user renames it in the refine step. */
const GENERATED_THEME_NAME = 'My Theme';

/**
 * Each base's background luminance, calibrated on the built-ins; luminance, since HSL depth varies
 * by hue.
 */
export const BASE_LUMINANCE: Record<ThemeBase, number> = {
  light: 0.94,
  dim: 0.03,
  dark: 0.0093,
  black: 0.0015
};

/** The hue a warm or cool surface leans toward. */
const TEMPERATURE_HUE = { warm: 35, cool: 220 } as const;

/** The least saturation of a warm or cool surface; light needs far more to show at all. */
const TEMPERATURE_MIN_SAT = { dark: 8, light: 40 };

/** The contrast an auto text colour is solved to against the background. Best effort. */
const AUTO_TEXT_TARGET = {
  standard: { dark: 12, light: 13.5 },
  high: { dark: 15.5, light: 15.5 }
};

/** The saturation an auto text colour keeps, so it stays in the family of its surface. */
const AUTO_TEXT_SAT = { dark: 5, light: 8 };

/** The brands the form offers as one-click starts. The first one is the product's own. */
export const BRAND_SWATCHES = [
  '#2cba7a',
  '#14b8a6',
  '#0ea5e9',
  '#3b82f6',
  '#6366f1',
  '#8b5cf6',
  '#ec4899',
  '#ef4444',
  '#f97316',
  '#eab308'
] as const;

/** Binary search: luminance grows with lightness at a fixed hue and saturation. */
function lightnessForLuminance(hue: number, saturation: number, target: number): number {
  let low = 0;
  let high = 100;
  for (let i = 0; i < 30; i++) {
    const middle = (low + high) / 2;
    if (relativeLuminance(hslToHex(hue, saturation, middle)) < target) low = middle;
    else high = middle;
  }
  return (low + high) / 2;
}

/** A grey brand has no hue (HSL calls it 0), so its surfaces stay neutral. */
const brandTinted = (seed: ThemeSeed) => seed.temperature === 'brand' && !isAchromatic(seed.brand);

/** The hue and saturation the seed's surfaces take, from the temperature and the style. */
function surfaceTone(seed: ThemeSeed, dark: boolean): { hue: number; sat: number } {
  const styleSat = styleRecipe(seed.style).seedSurfaceSat[dark ? 'dark' : 'light'];
  if (seed.temperature === 'neutral') return { hue: 0, sat: 0 };
  if (seed.temperature === 'brand') {
    const hsl = colorToHsl(seed.brand);
    return hsl && brandTinted(seed) ? { hue: hsl.h, sat: styleSat } : { hue: 0, sat: 0 };
  }
  return {
    hue: TEMPERATURE_HUE[seed.temperature],
    sat: Math.max(styleSat, TEMPERATURE_MIN_SAT[dark ? 'dark' : 'light'])
  };
}

/** The seed's palette choices; defaults are left out, and `fitGround` tests exactly these. */
function seedChoices(seed: ThemeSeed): Omit<ThemePalette, 'background' | 'foreground'> {
  return {
    brand: seed.brand,
    style: seed.style,
    ...(seed.harmony !== 'auto' && { harmony: seed.harmony }),
    ...(seed.accent && { accent: seed.accent }),
    ...(seed.temperature !== 'brand' && { temperature: seed.temperature }),
    ...(seed.highContrast && { highContrast: true as const })
  };
}

/**
 * Hand-picked surfaces where given, else derived. A picked background is fitted first
 * (`fitGround`), and auto text is solved against the fitted ground.
 */
export function resolveSeedSurface(seed: ThemeSeed): { background: string; foreground: string } {
  let background = seed.background;
  if (background) {
    background = fitGround(background, seedChoices(seed));
  } else {
    const tone = surfaceTone(seed, seed.base !== 'light');
    const target = BASE_LUMINANCE[seed.base];
    background = hslToHex(tone.hue, tone.sat, lightnessForLuminance(tone.hue, tone.sat, target));
  }
  if (seed.foreground) return { background, foreground: seed.foreground };

  // Light or dark is read off the background, not off `base`: a hand-picked background can
  // disagree with the base it was picked under, and the palette reads the background.
  const dark = isDarkColor(background);
  const bgHsl = colorToHsl(background);
  const hue = brandTinted(seed) ? (colorToHsl(seed.brand)?.h ?? 0) : (bgHsl?.h ?? 0);
  const neutralText =
    seed.temperature === 'neutral' || (seed.temperature === 'brand' && !brandTinted(seed));
  const sat = neutralText ? 0 : AUTO_TEXT_SAT[dark ? 'dark' : 'light'];
  const target = AUTO_TEXT_TARGET[seed.highContrast ? 'high' : 'standard'][dark ? 'dark' : 'light'];
  // `fitToContrast` walks the whole 0-100 range away from the surface; `fitLightness` stops at
  // 15-94, which is short of 15.5:1 on a light ground.
  const start = hslToHex(hue, sat, bgHsl?.l ?? (dark ? 10 : 97));
  return { background, foreground: fitToContrast(start, target, [background]) };
}

/** The base a background belongs to, per `isDarkColor`; dark bases match in log luminance. */
export function nearestBase(background: string): ThemeBase {
  if (!isDarkColor(background)) return 'light';
  const log = (luminance: number) => Math.log(luminance + 0.0005);
  const measured = log(relativeLuminance(background));
  const dark: ThemeBase[] = ['dim', 'dark', 'black'];
  return dark.reduce((best, base) =>
    Math.abs(log(BASE_LUMINANCE[base]) - measured) < Math.abs(log(BASE_LUMINANCE[best]) - measured)
      ? base
      : best
  );
}

/**
 * The seed's palette and derived colours. The temperature is always written, or a picked background
 * turns brand tints back on. The fitted surfaces are stored, so Regenerate returns this theme.
 */
export function deriveSeedTheme(seed: ThemeSeed): {
  palette: ThemePalette;
  colors: Partial<ThemeColors>;
} {
  const { background, foreground } = resolveSeedSurface(seed);
  const raw: ThemePalette = { ...seedChoices(seed), background, foreground };
  const colors = derivePaletteColors(raw);
  const fittedBackground =
    typeof colors.background === 'string' ? colors.background : raw.background;
  const fittedForeground =
    typeof colors.foreground === 'string' ? colors.foreground : raw.foreground;
  if (fittedBackground === raw.background && fittedForeground === raw.foreground) {
    return { palette: raw, colors };
  }
  const palette = { ...raw, background: fittedBackground, foreground: fittedForeground };
  return { palette, colors: derivePaletteColors(palette) };
}

type MonacoCustom = NonNullable<ThemeConfig['monaco']['custom']>;
type MonacoRule = NonNullable<MonacoCustom['rules']>[number];

/** Monaco token colours from the fitted theme colours, so the editor meets the same floors. */
export function deriveMonacoRules(colors: Partial<ThemeColors>): MonacoRule[] {
  const viewer = colors.sections?.resultViewer;
  const rules: MonacoRule[] = [];
  const rule = (token: string, color: unknown, fontStyle?: string) => {
    if (typeof color !== 'string' || !color.startsWith('#')) return;
    rules.push({ token, foreground: color.slice(1, 7), ...(fontStyle && { fontStyle }) });
  };
  rule('comment', colors.foregroundTertiary, 'italic');
  rule('keyword', colors.primary);
  rule('operator', colors.primary);
  rule('string', viewer?.jsonStringColor);
  rule('string.value.json', viewer?.jsonStringColor);
  rule('number', viewer?.jsonNumberColor);
  rule('number.json', viewer?.jsonNumberColor);
  rule('type', viewer?.jsonKeyColor);
  rule('function', viewer?.jsonKeyColor);
  rule('string.key.json', viewer?.jsonKeyColor);
  rule('constant', viewer?.jsonBooleanColor);
  rule('keyword.json', viewer?.jsonBooleanColor);
  rule('regexp', colors.mongoTypes?.regexp);
  rule('class', colors.mongoTypes?.object);
  rule('variable', colors.foreground);
  return rules;
}

/**
 * The Monaco half of a theme. Light or dark comes from the background, not the toggle. The current
 * line is left to `registerMonacoTheme`, so it never equals `backgroundSecondary`.
 */
export function deriveMonacoCustom(
  colors: Partial<ThemeColors>,
  font: MonacoCustom['font']
): MonacoCustom {
  const text = (value: unknown, fallback: string) => (typeof value === 'string' ? value : fallback);
  const background = text(colors.background, '#18181c');
  const selection = text(colors.selection, '#2cba7a2e');
  return {
    base: isDarkColor(background) ? 'vs-dark' : 'vs',
    inherit: true,
    rules: deriveMonacoRules(colors),
    colors: {
      'editor.background': background,
      'editor.foreground': text(colors.foreground, '#e1e4e8'),
      'editor.selectionBackground': selection,
      'editor.selectionHighlightBackground': selection
    },
    font
  };
}

/** The whole theme, without an id: only the controller mints one. `palette` feeds Regenerate. */
export function buildThemeFromSeed(
  seed: ThemeSeed,
  inherit: SeedInheritance
): Omit<ThemeConfig, 'id'> {
  const { palette, colors } = deriveSeedTheme(seed);
  return {
    name: GENERATED_THEME_NAME,
    isBuiltIn: false,
    palette,
    colors: { ...colors } as ThemeColors,
    fonts: { ...inherit.fonts },
    monaco: { source: 'custom', custom: deriveMonacoCustom(colors, inherit.monaco.custom?.font) }
  };
}

/** A random readable seed that keeps `base` and `highContrast` and clears picked colours. */
export function surpriseSeed(current: ThemeSeed, random: () => number = Math.random): ThemeSeed {
  const pick = <T>(items: readonly T[]): T =>
    items[Math.floor(random() * items.length) % items.length] as T;
  const brand = hslToHex(random() * 360, 55 + random() * 25, 45 + random() * 15);
  return {
    ...current,
    brand,
    style: pick<ThemeStyle>(['balanced', 'vibrant', 'soft', 'tonal', 'mono']),
    harmony: pick<ThemeHarmony>(['auto', 'analogous', 'complementary', 'triadic']),
    temperature: pick<ThemeTemperature>(['brand', 'brand', 'warm', 'cool', 'neutral']),
    background: '',
    foreground: '',
    accent: ''
  };
}
