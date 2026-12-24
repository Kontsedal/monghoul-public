/**
 * `extractPreviewColors` and `previewColor`: the one six-colour preview that the theme selector
 * and `chooseBase.tsx` share. `previewColor` reads a colour by name, not by position in the array.
 *
 * The fallback cases matter: this exists to survive a *malformed* stored theme, so every
 * hard-coded `#…` in it is a real path.
 */
import { DEFAULT_THEME_VALUES, getDefaultTheme } from '@renderer/theme/defaults';
import { derivePaletteColors } from '@renderer/theme/palette';
import { extractPreviewColors, previewColor } from '@renderer/theme/preview';
import type { ThemeConfig } from '@renderer/theme/types';
import { describe, expect, it } from 'vitest';

const malformed = {
  ...DEFAULT_THEME_VALUES,
  colors: { primary: { ref: 'brand' }, foreground: null }
} as unknown as ThemeConfig;

describe('extractPreviewColors', () => {
  it('takes the six strip colours in order', () => {
    const dark = getDefaultTheme('monghoul-dark');

    expect(extractPreviewColors(dark)).toEqual([
      dark.colors.background,
      dark.colors.backgroundSecondary,
      dark.colors.primary,
      dark.colors.secondary,
      dark.colors.foreground,
      dark.colors.error
    ]);
  });

  it('substitutes a hard-coded colour for anything that is not a string', () => {
    // A stored theme whose colours are objects (a token reference) or missing entirely —
    // the strip must still render six swatches rather than `undefined` widths.
    const malformed = {
      ...DEFAULT_THEME_VALUES,
      colors: { primary: { ref: 'brand' }, foreground: null }
    } as unknown as ThemeConfig;

    expect(extractPreviewColors(malformed)).toEqual([
      '#18181c',
      '#1f1f25',
      '#2cba7a',
      '#259d67',
      '#e1e4e8',
      '#e45858'
    ]);
  });
});

describe('previewColor', () => {
  it('reads one named colour off a well-formed theme', () => {
    const dark = getDefaultTheme('monghoul-dark');

    expect(previewColor(dark, 'primary')).toBe(dark.colors.primary);
    expect(previewColor(dark, 'foreground')).toBe(dark.colors.foreground);
    expect(previewColor(dark, 'background')).toBe(dark.colors.background);
  });

  it('falls back per key, not to one shared colour', () => {
    expect(previewColor(malformed, 'primary')).toBe('#2cba7a');
    expect(previewColor(malformed, 'foreground')).toBe('#e1e4e8');
    expect(previewColor(malformed, 'backgroundSecondary')).toBe('#1f1f25');
  });

  it('agrees with the strip at every index', () => {
    // The invariant `chooseBase` relies on, checked on purpose.
    const dark = getDefaultTheme('monghoul-dark');
    const keys = [
      'background',
      'backgroundSecondary',
      'primary',
      'secondary',
      'foreground',
      'error'
    ] as const;

    expect(keys.map((k) => previewColor(dark, k))).toEqual(extractPreviewColors(dark));
    expect(keys.map((k) => previewColor(malformed, k))).toEqual(extractPreviewColors(malformed));
  });
});

describe('a theme made from a palette alone', () => {
  // MCP `theme_create` with a palette stores no core colours, and the app derives them. The
  // card read the stored colours only, so a light palette drew the dark default's strip.
  const palette = { brand: '#7c3aed', background: '#f7f7fb', foreground: '#1a1a2e' };
  const paletteOnly = {
    id: 'custom-palette',
    name: 'Palette',
    isBuiltIn: false,
    version: 2,
    palette,
    colors: {},
    fonts: DEFAULT_THEME_VALUES.fonts,
    monaco: { source: 'custom', custom: { base: 'vs', inherit: true, rules: [], colors: {} } }
  } as unknown as ThemeConfig;

  it('draws the strip from the colours the palette derives', () => {
    const derived = derivePaletteColors(palette);

    expect(extractPreviewColors(paletteOnly)).toEqual([
      derived.background,
      derived.backgroundSecondary,
      derived.primary,
      derived.secondary,
      derived.foreground,
      derived.error
    ]);
    expect(previewColor(paletteOnly, 'background')).toBe(derived.background);
    expect(previewColor(paletteOnly, 'background')).not.toBe('#18181c');
  });

  it('keeps a colour the theme names beside its palette', () => {
    const named = { ...paletteOnly, colors: { primary: '#ff0000' } } as unknown as ThemeConfig;

    expect(previewColor(named, 'primary')).toBe('#ff0000');
    expect(previewColor(named, 'foreground')).toBe(derivePaletteColors(palette).foreground);
  });
});
