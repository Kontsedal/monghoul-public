/** The theme resolver: a `ThemeConfig` to CSS variables, applied to the document. */

import {
  applyOpacity,
  controlBorderColor,
  isDarkColor,
  normalizeColor,
  resolveColorModifier,
  safeParseColor
} from './colors';
import { DEFAULT_THEME_VALUES } from './defaults';
import { derivePaletteColors } from './palette';
import type { ColorValue, ThemeColors, ThemeConfig } from './types';
import { MONGO_TYPES, RESULT_VIEWER_FALLBACKS, storedTypeColor } from './types';

// Internal helpers

function resolveColorReference(
  ref: string,
  theme: ThemeConfig,
  fallback = '#000000'
): string | null {
  if (!ref.startsWith('$')) return null;

  const parts = ref.slice(1).split('.');
  if (parts.length === 0) return null;

  try {
    if (parts[0] === 'root' && parts.length === 2) {
      const key = parts[1] as keyof ThemeColors;
      const val = theme.colors[key];
      if (val && typeof val === 'string') return normalizeColor(val, fallback);
    } else if (parts[0] === 'section' && parts.length === 3) {
      const section = parts[1] as keyof NonNullable<ThemeColors['sections']>;
      const colorName = parts[2]!;
      const sectionObj = theme.colors.sections?.[section];
      if (sectionObj && typeof sectionObj === 'object' && colorName in sectionObj) {
        const val = (sectionObj as Record<string, ColorValue>)[colorName!];
        if (val && typeof val === 'string') return normalizeColor(val, fallback);
      }
    }
  } catch {
    // Silently fail
  }

  return null;
}

function resolveColor(value: ColorValue | undefined, theme: ThemeConfig, fallback: string): string {
  if (!value) return fallback;
  if (typeof value === 'string') return safeParseColor(value, fallback);
  if (typeof value === 'object' && value.ref) {
    return resolveColorModifier(
      value,
      (ref) => resolveColorReference(ref, theme, fallback) || fallback,
      fallback
    );
  }
  return fallback;
}

// Merge palette-derived defaults with explicit colors

function resolveThemeColors(theme: ThemeConfig): ThemeConfig {
  if (!theme.palette || Object.keys(theme.palette).length === 0) return theme;

  const derived = derivePaletteColors(theme.palette);
  const merged: ThemeColors = { ...derived, ...stripUndefined(theme.colors) } as ThemeColors;

  return { ...theme, colors: merged };
}

function stripUndefined<T extends object>(obj: T): Partial<T> {
  const result: Partial<T> = {};
  for (const key of Object.keys(obj) as (keyof T)[]) {
    if (obj[key] !== undefined) {
      result[key] = obj[key];
    }
  }
  return result;
}

// CSS variable generation

export function themeToCSSVariables(theme: ThemeConfig): Record<string, string> {
  const resolved = resolveThemeColors(theme);
  const vars: Record<string, string> = {};
  const defaults = DEFAULT_THEME_VALUES;

  const color = (val: ColorValue | undefined, fallback: string): string =>
    resolveColor(val, resolved, fallback);

  vars['--color-primary'] = color(resolved.colors.primary, defaults.colors.primary as string);
  vars['--color-secondary'] = color(resolved.colors.secondary, defaults.colors.secondary as string);
  vars['--color-background'] = color(
    resolved.colors.background,
    defaults.colors.background as string
  );
  vars['--color-foreground'] = color(
    resolved.colors.foreground,
    defaults.colors.foreground as string
  );
  vars['--color-background-secondary'] = color(
    resolved.colors.backgroundSecondary,
    defaults.colors.backgroundSecondary as string
  );
  vars['--color-background-tertiary'] = color(
    resolved.colors.backgroundTertiary,
    defaults.colors.backgroundTertiary as string
  );
  vars['--color-foreground-secondary'] = color(
    resolved.colors.foregroundSecondary,
    defaults.colors.foregroundSecondary as string
  );
  vars['--color-foreground-tertiary'] = color(
    resolved.colors.foregroundTertiary,
    defaults.colors.foregroundTertiary as string
  );
  vars['--color-border'] = color(resolved.colors.border, defaults.colors.border as string);
  vars['--color-border-hover'] = color(
    resolved.colors.borderHover,
    defaults.colors.borderHover as string
  );
  vars['--color-border-focus'] = color(
    resolved.colors.borderFocus,
    defaults.colors.borderFocus as string
  );
  /*
   * Solved per theme rather than mixed at a fixed ratio in CSS.
   *
   * `base.css` carries a `color-mix` fallback for the moment before a theme is applied, but this
   * is the value that ships: `controlBorderColor` walks the theme's own border toward its
   * foreground only as far as 1.4.11's boundary contrast needs. One constant cannot serve a theme
   * whose border is `#32323c` and one whose border is `#b0b0b0`. See the helper.
   */
  vars['--color-border-control'] = controlBorderColor(
    vars['--color-border'] ?? (defaults.colors.border as string),
    vars['--color-foreground'] ?? (defaults.colors.foreground as string),
    vars['--color-background-secondary'] ?? (defaults.colors.backgroundSecondary as string)
  );
  vars['--color-error'] = color(resolved.colors.error, defaults.colors.error as string);
  vars['--color-warning'] = color(resolved.colors.warning, defaults.colors.warning as string);
  vars['--color-success'] = color(resolved.colors.success, defaults.colors.success as string);
  vars['--color-info'] = color(resolved.colors.info, defaults.colors.info as string);
  vars['--color-accent'] = color(
    resolved.colors.accent,
    (defaults.colors.accent ?? defaults.colors.secondary) as string
  );
  vars['--color-action'] = color(resolved.colors.action, defaults.colors.action as string);
  vars['--color-action-text'] = color(
    resolved.colors.actionText,
    defaults.colors.actionText as string
  );
  vars['--color-selection'] = color(resolved.colors.selection, defaults.colors.selection as string);
  /**
   * Search matches. Falls back to the theme's OWN `warning` before the global default, so a theme
   * that names no `highlight` draws matches in its own warning gold.
   */
  vars['--color-highlight'] = color(
    resolved.colors.highlight ?? resolved.colors.warning,
    (defaults.colors.highlight ?? defaults.colors.warning) as string
  );
  vars['--color-hover'] = color(resolved.colors.hover, defaults.colors.hover as string);
  vars['--color-active'] = color(resolved.colors.active, defaults.colors.active as string);
  vars['--color-disabled'] = color(resolved.colors.disabled, defaults.colors.disabled as string);

  // Type colors
  const mongoDefaults = DEFAULT_THEME_VALUES.colors.mongoTypes || {};
  for (const type of MONGO_TYPES) {
    const val = storedTypeColor(resolved.colors, type);
    const fb = (mongoDefaults[type] as string) || '#6b7280';
    const resolvedColor = color(val, fb);
    vars[`--color-mongo-type-${type}`] = resolvedColor;
    // Generate background variant (20% opacity for badge backgrounds)
    vars[`--color-mongo-type-${type}-bg`] = applyOpacity(resolvedColor, 20);
  }

  const chartColors = resolved.colors.chartColors;
  if (chartColors) {
    for (let i = 0; i < chartColors.length; i++) {
      vars[`--color-chart-${i + 1}`] = safeParseColor(chartColors[i], '#6b7280');
    }
  }

  if (resolved.colors.sections) {
    for (const [sectionName, sectionColors] of Object.entries(resolved.colors.sections)) {
      if (!sectionColors || typeof sectionColors !== 'object') continue;

      for (const [colorName, colorValue] of Object.entries(sectionColors)) {
        // Use typed fallback if available, otherwise fall back to a global color
        let fallbackVar = '#000000';
        if (sectionName === 'resultViewer') {
          const fallbackKey =
            RESULT_VIEWER_FALLBACKS[colorName as keyof typeof RESULT_VIEWER_FALLBACKS];
          if (fallbackKey) {
            fallbackVar = vars[`--color-${camelToKebab(fallbackKey)}`] || fallbackVar;
          }
        }
        vars[`--color-section-${sectionName}-${colorName}`] = color(
          colorValue as ColorValue,
          fallbackVar
        );
      }
    }
  }

  const fonts = resolved.fonts;
  const fontDefaults = defaults.fonts;

  vars['--font-family'] = fonts.family || fontDefaults.family;

  const sizeXs = fonts.sizes.xs || fontDefaults.sizes.xs;
  const sizeSm = fonts.sizes.sm || fontDefaults.sizes.sm;
  const sizeBase = fonts.sizes.base || fontDefaults.sizes.base;
  const sizeLg = fonts.sizes.lg || fontDefaults.sizes.lg;
  const sizeXl = fonts.sizes.xl || fontDefaults.sizes.xl;
  const size2xl = fonts.sizes['2xl'] || fontDefaults.sizes['2xl'] || '20px';
  const size3xl = fonts.sizes['3xl'] || fontDefaults.sizes['3xl'] || '24px';

  // Compute in-between sizes proportional to the base (default 14px)
  const basePx = parseInt(sizeBase, 10) || 14;
  const px = (ratio: number) => `${Math.round(basePx * ratio)}px`;
  const size9 = px(9 / 14);
  const size10 = px(10 / 14);
  const size11 = px(11 / 14);
  const size12 = px(12 / 14);
  const size13 = px(13 / 14);

  // Custom font-size vars
  vars['--font-size-xs'] = sizeXs;
  vars['--font-size-sm'] = sizeSm;
  vars['--font-size-base'] = sizeBase;
  vars['--font-size-lg'] = sizeLg;
  vars['--font-size-xl'] = sizeXl;
  vars['--font-size-2xl'] = size2xl;
  vars['--font-size-3xl'] = size3xl;

  // Override Tailwind v4 text-* utilities so all text scales with the theme
  vars['--text-xs'] = sizeXs;
  vars['--text-xs--line-height'] = '1.35';
  vars['--text-sm'] = sizeSm;
  vars['--text-sm--line-height'] = '1.4';
  vars['--text-base'] = sizeBase;
  vars['--text-base--line-height'] = '1.5';
  vars['--text-lg'] = sizeLg;
  vars['--text-lg--line-height'] = '1.5';
  vars['--text-xl'] = sizeXl;
  vars['--text-xl--line-height'] = '1.5';
  vars['--text-2xl'] = size2xl;
  vars['--text-2xl--line-height'] = '1.4';
  vars['--text-3xl'] = size3xl;
  vars['--text-3xl--line-height'] = '1.35';

  // In-between sizes for hardcoded text-[Npx] → text-Npx classes
  vars['--text-9px'] = size9;
  vars['--text-10px'] = size10;
  vars['--text-11px'] = size11;
  vars['--text-12px'] = size12;
  vars['--text-13px'] = size13;

  if (fonts.weights) {
    vars['--font-weight-normal'] = String(
      fonts.weights.normal ?? fontDefaults.weights?.normal ?? 400
    );
    vars['--font-weight-medium'] = String(
      fonts.weights.medium ?? fontDefaults.weights?.medium ?? 500
    );
    vars['--font-weight-semibold'] = String(
      fonts.weights.semibold ?? fontDefaults.weights?.semibold ?? 600
    );
    vars['--font-weight-bold'] = String(fonts.weights.bold ?? fontDefaults.weights?.bold ?? 700);
  }

  if (fonts.lineHeights) {
    vars['--line-height-tight'] =
      fonts.lineHeights.tight || fontDefaults.lineHeights?.tight || '1.25';
    vars['--line-height-normal'] =
      fonts.lineHeights.normal || fontDefaults.lineHeights?.normal || '1.5';
    vars['--line-height-relaxed'] =
      fonts.lineHeights.relaxed || fontDefaults.lineHeights?.relaxed || '1.75';
  }

  // Section-specific fonts
  if (fonts.sections) {
    for (const [sectionName, sectionFonts] of Object.entries(fonts.sections)) {
      if (!sectionFonts) continue;
      if (sectionFonts.family) vars[`--font-section-${sectionName}-family`] = sectionFonts.family;
      if (sectionFonts.size) vars[`--font-section-${sectionName}-size`] = sectionFonts.size;
      if (sectionFonts.weight !== undefined)
        vars[`--font-section-${sectionName}-weight`] = String(sectionFonts.weight);
      if (sectionFonts.lineHeight)
        vars[`--font-section-${sectionName}-line-height`] = sectionFonts.lineHeight;
    }
  }

  return vars;
}

function camelToKebab(str: string): string {
  return str.replace(/([A-Z])/g, '-$1').toLowerCase();
}

// Apply to document

function writeThemeVariables(theme: ThemeConfig): void {
  const variables = themeToCSSVariables(theme);
  const root = document.documentElement;
  for (const [name, value] of Object.entries(variables)) {
    try {
      root.style.setProperty(name, value);
    } catch (error) {
      console.warn(`Failed to set CSS variable ${name}:`, error);
    }
  }

  // Set color-scheme so native controls (number spinners, scrollbars, etc.) match the theme
  const bg = variables['--color-background'] || '#18181c';
  root.style.setProperty('color-scheme', isDarkColor(bg) ? 'dark' : 'light');
}

/**
 * Write a theme's CSS variables, falling back to the built-in default ONCE.
 *
 * The retry goes straight to `writeThemeVariables`, which cannot recurse. A fallback that called
 * this function again — whose own catch called it again — would turn anything that makes the body
 * throw for EVERY theme (rather than for this one) into a stack overflow, and the RangeError is
 * swallowed with no variables written at all.
 */
export function applyThemeToDocument(theme: ThemeConfig): unknown {
  // No document, nothing to apply — and that is not a failure. `themeEditorPanel.controller.ts`
  // calls this from a CONTROLLER, so it runs in the headless integration harness too, where the
  // catch below would report `document is not defined` as an error. In the app there is always a
  // document, so this arm is unreachable there.
  if (typeof document === 'undefined') return null;
  let failure: unknown;
  try {
    writeThemeVariables(theme);
    return null;
  } catch (error) {
    console.error('Failed to apply theme to document:', error);
    failure = error;
  }

  if (theme === DEFAULT_THEME_VALUES) return failure;
  try {
    writeThemeVariables(DEFAULT_THEME_VALUES);
  } catch (error) {
    console.error('Failed to apply the default theme either:', error);
  }
  return failure;
}

// Validation

const CORE_COLOR_KEYS = ['primary', 'secondary', 'background', 'foreground'] as const;

export function validateTheme(theme: Partial<ThemeConfig>): ThemeConfig {
  /*
   * A core colour the theme does not name comes from its palette, like every other colour, not
   * from the default theme: `resolveThemeColors` lets an explicit colour beat a derived one, so a
   * theme with a palette and no core colours (an import, or `theme_create` from an AI client)
   * would wear the default theme's four. The derive runs only when one is missing, because a theme
   * the editor saved names all four.
   */
  const palette = theme.palette;
  const derived =
    palette &&
    Object.keys(palette).length > 0 &&
    CORE_COLOR_KEYS.some((key) => typeof theme.colors?.[key] !== 'string')
      ? derivePaletteColors(palette)
      : undefined;
  const core = (key: (typeof CORE_COLOR_KEYS)[number]): string =>
    safeParseColor(
      theme.colors?.[key],
      safeParseColor(derived?.[key], DEFAULT_THEME_VALUES.colors[key] as string)
    );

  return {
    id: theme.id || DEFAULT_THEME_VALUES.id,
    name: theme.name || DEFAULT_THEME_VALUES.name,
    isBuiltIn: theme.isBuiltIn ?? DEFAULT_THEME_VALUES.isBuiltIn,
    version: theme.version ?? 2,
    palette: theme.palette,
    colors: {
      primary: core('primary'),
      secondary: core('secondary'),
      background: core('background'),
      foreground: core('foreground'),
      ...(theme.colors?.backgroundSecondary && {
        backgroundSecondary: theme.colors.backgroundSecondary
      }),
      ...(theme.colors?.backgroundTertiary && {
        backgroundTertiary: theme.colors.backgroundTertiary
      }),
      ...(theme.colors?.foregroundSecondary && {
        foregroundSecondary: theme.colors.foregroundSecondary
      }),
      ...(theme.colors?.foregroundTertiary && {
        foregroundTertiary: theme.colors.foregroundTertiary
      }),
      ...(theme.colors?.border && { border: theme.colors.border }),
      ...(theme.colors?.borderHover && { borderHover: theme.colors.borderHover }),
      ...(theme.colors?.borderFocus && { borderFocus: theme.colors.borderFocus }),
      ...(theme.colors?.error && { error: theme.colors.error }),
      ...(theme.colors?.warning && { warning: theme.colors.warning }),
      ...(theme.colors?.success && { success: theme.colors.success }),
      ...(theme.colors?.info && { info: theme.colors.info }),
      ...(theme.colors?.accent && { accent: theme.colors.accent }),
      ...(theme.colors?.action && { action: theme.colors.action }),
      ...(theme.colors?.actionText && { actionText: theme.colors.actionText }),
      ...(theme.colors?.selection && { selection: theme.colors.selection }),
      ...(theme.colors?.highlight && { highlight: theme.colors.highlight }),
      ...(theme.colors?.hover && { hover: theme.colors.hover }),
      ...(theme.colors?.active && { active: theme.colors.active }),
      ...(theme.colors?.disabled && { disabled: theme.colors.disabled }),
      ...(theme.colors?.mongoTypes && { mongoTypes: theme.colors.mongoTypes }),
      // Whitelisted like its siblings, or an imported theme would lose its chart series silently
      // and the palette fallback would repaint them from the brand.
      ...(theme.colors?.chartColors && { chartColors: theme.colors.chartColors }),
      ...(theme.colors?.sections && { sections: theme.colors.sections })
    },
    fonts: {
      family: theme.fonts?.family || DEFAULT_THEME_VALUES.fonts.family,
      sizes: {
        xs: theme.fonts?.sizes?.xs || DEFAULT_THEME_VALUES.fonts.sizes.xs,
        sm: theme.fonts?.sizes?.sm || DEFAULT_THEME_VALUES.fonts.sizes.sm,
        base: theme.fonts?.sizes?.base || DEFAULT_THEME_VALUES.fonts.sizes.base,
        lg: theme.fonts?.sizes?.lg || DEFAULT_THEME_VALUES.fonts.sizes.lg,
        xl: theme.fonts?.sizes?.xl || DEFAULT_THEME_VALUES.fonts.sizes.xl,
        ...(theme.fonts?.sizes?.['2xl'] && { '2xl': theme.fonts.sizes['2xl'] }),
        ...(theme.fonts?.sizes?.['3xl'] && { '3xl': theme.fonts.sizes['3xl'] })
      },
      ...(theme.fonts?.weights && { weights: theme.fonts.weights }),
      ...(theme.fonts?.lineHeights && { lineHeights: theme.fonts.lineHeights }),
      ...(theme.fonts?.sections && { sections: theme.fonts.sections })
    },
    monaco: theme.monaco || DEFAULT_THEME_VALUES.monaco
  };
}
