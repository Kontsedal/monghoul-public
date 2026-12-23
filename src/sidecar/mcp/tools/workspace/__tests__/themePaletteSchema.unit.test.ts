import { describe, expect, it } from 'bun:test';
import { THEME_HARMONIES, THEME_STYLES, THEME_TEMPERATURES } from '@shared/theme/types';
import {
  mergePalette,
  paletteSchema,
  paletteUpdateSchema
} from '@sidecar/mcp/tools/workspace/themeTools';

/**
 * The palette `theme_create` and `theme_update` take, checked against the schema itself. Zod
 * strips every key an object does not name, so the palette must name `style`, `harmony`,
 * `accent`, `temperature` and `highContrast`, or a theme an AI client makes silently ignores
 * them. `theme_update` must also accept `highContrast: true`, not only strings.
 *
 * The end-to-end half, over a real MCP client and the real `ThemesModel`, is in
 * `tests/integration/mcp/tools/themeTools.integration.test.ts`.
 */

const SEED = { brand: '#2cba7a', background: '#18181c', foreground: '#e1e4e8' };

const WORDS = {
  style: 'vibrant',
  harmony: 'complementary',
  accent: '#ff8800',
  temperature: 'cool',
  highContrast: true
} as const;

describe('theme_create palette', () => {
  it('keeps every palette word the theme editor writes', () => {
    expect(paletteSchema.parse({ ...SEED, ...WORDS })).toEqual({ ...SEED, ...WORDS });
  });

  it('takes every value the derivation knows', () => {
    for (const style of THEME_STYLES) {
      expect(paletteSchema.parse({ ...SEED, style }).style).toBe(style);
    }
    for (const harmony of THEME_HARMONIES) {
      expect(paletteSchema.parse({ ...SEED, harmony }).harmony).toBe(harmony);
    }
    for (const temperature of THEME_TEMPERATURES) {
      expect(paletteSchema.parse({ ...SEED, temperature }).temperature).toBe(temperature);
    }
  });

  it('refuses a word the derivation does not know, instead of storing it', () => {
    expect(paletteSchema.safeParse({ ...SEED, style: 'neon' }).success).toBe(false);
    expect(paletteSchema.safeParse({ ...SEED, harmony: 'split' }).success).toBe(false);
    expect(paletteSchema.safeParse({ ...SEED, temperature: 'hot' }).success).toBe(false);
    expect(paletteSchema.safeParse({ ...SEED, highContrast: 'yes' }).success).toBe(false);
  });

  it('still needs the three seed colours', () => {
    expect(paletteSchema.safeParse({ brand: '#2cba7a', style: 'soft' }).success).toBe(false);
  });
});

describe('theme_update palette', () => {
  it('takes highContrast: true on its own', () => {
    expect(paletteUpdateSchema.parse({ highContrast: true })).toEqual({ highContrast: true });
  });

  it('takes a single word on its own', () => {
    expect(paletteUpdateSchema.parse({ style: 'mono' })).toEqual({ style: 'mono' });
  });
});

describe('mergePalette', () => {
  it('merges an update into the stored palette', () => {
    expect(mergePalette(SEED, { style: 'tonal', brand: '#ff00ff' })).toEqual({
      ...SEED,
      brand: '#ff00ff',
      style: 'tonal'
    });
  });

  it('stores highContrast only as true, as the editor does', () => {
    expect(mergePalette(undefined, { ...SEED, highContrast: true })).toEqual({
      ...SEED,
      highContrast: true
    });
    expect(mergePalette(undefined, { ...SEED, highContrast: false })).toEqual(SEED);
  });

  it('turns high contrast off with highContrast: false', () => {
    const stored = { ...SEED, highContrast: true };
    expect(mergePalette(stored, { highContrast: false })).toEqual(SEED);
  });

  it('keeps a stored high contrast that the update does not name', () => {
    const stored = { ...SEED, highContrast: true };
    expect(mergePalette(stored, { style: 'soft' })).toEqual({ ...stored, style: 'soft' });
  });
});
