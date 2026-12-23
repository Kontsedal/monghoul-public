/**
 * The palette-preview strip, shared by the two places that draw one.
 *
 * One strip for the footer's theme selector and the theme editor, so the two cannot drift. A
 * caller that wants one colour names it (`previewColor`) rather than reading the array by
 * position.
 *
 * Lives under `theme/` rather than in either feature because it is a theme concern and
 * both callers already import from here.
 */
import { derivePaletteColors } from './palette';
import type { ThemeColors, ThemeConfig } from './types';

/** A stored theme's colour may be a token reference or missing; the strip needs a string. */
const asColor = (v: unknown, fallback: string): string => (typeof v === 'string' ? v : fallback);

type PreviewKey =
  'background' | 'backgroundSecondary' | 'primary' | 'secondary' | 'foreground' | 'error';
const PREVIEW_KEYS: readonly PreviewKey[] = [
  'background',
  'backgroundSecondary',
  'primary',
  'secondary',
  'foreground',
  'error'
];

const derivedFor = new WeakMap<ThemeConfig, Partial<ThemeColors>>();

/**
 * The stored colours, with each strip colour the theme does not name taken from its palette.
 *
 * A theme made from a palette alone (MCP `theme_create`, an import) stores no core colours, and
 * the app derives them (`validateTheme`). Reading the stored colours only, such a theme would show
 * the hard-coded fallbacks, the default theme's colours. A palette that does not derive
 * leaves the stored colours as they are.
 */
function previewColors(theme: ThemeConfig): Partial<ThemeColors> {
  const c = theme.colors ?? {};
  const palette = theme.palette;
  if (!palette || Object.keys(palette).length === 0) return c;
  if (PREVIEW_KEYS.every((key) => typeof c[key] === 'string')) return c;
  // A card asks for four colours of one theme, and the derive runs the contrast solvers.
  const cached = derivedFor.get(theme);
  if (cached) return cached;
  let colors: Partial<ThemeColors> = c;
  try {
    colors = { ...derivePaletteColors(palette), ...c };
  } catch {
    // A palette that does not derive leaves the stored colours and the fallbacks.
  }
  derivedFor.set(theme, colors);
  return colors;
}

/**
 * The six strip colours in order. Fallbacks are hard-coded rather than read from
 * `DEFAULT_THEME_VALUES` on purpose: this exists to survive a *malformed* stored theme,
 * and reaching back into the theme system for the repair would reintroduce the failure.
 */
export function extractPreviewColors(theme: ThemeConfig): string[] {
  const c = previewColors(theme);
  return [
    asColor(c.background, '#18181c'),
    asColor(c.backgroundSecondary, '#1f1f25'),
    asColor(c.primary, '#2cba7a'),
    asColor(c.secondary, '#259d67'),
    asColor(c.foreground, '#e1e4e8'),
    asColor(c.error, '#e45858')
  ];
}

/** One named colour off a theme, with the strip's fallback. For callers that want a specific one. */
export function previewColor(theme: ThemeConfig, key: PreviewKey): string {
  const fallbacks = {
    background: '#18181c',
    backgroundSecondary: '#1f1f25',
    primary: '#2cba7a',
    secondary: '#259d67',
    foreground: '#e1e4e8',
    error: '#e45858'
  } as const;
  return asColor(previewColors(theme)[key], fallbacks[key]);
}
