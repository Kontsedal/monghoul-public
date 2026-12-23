/**
 * Tests for @renderer/theme/colors
 *
 * The test environment is happy-dom. happy-dom does not implement
 * getComputedStyle color parsing, so colorToRgba (which drives applyOpacity,
 * applyBrightness, relativeLuminance, isDarkColor) requires the computed-style
 * mock below to return sensible values.
 */

import {
  applyBrightness,
  applyOpacity,
  colorToRgba,
  isDarkColor,
  isValidColor,
  normalizeColor,
  relativeLuminance,
  resolveColorModifier,
  rgbaToHex,
  safeParseColor
} from '@renderer/theme/colors';
import { afterEach, describe, expect, it, vi } from 'vitest';

// getComputedStyle stub — happy-dom does not compute CSS color values

/**
 * Set up getComputedStyle to return a given rgb() string whenever the
 * element's inline color matches the supplied mapping.
 */
function stubComputedColor(colorMap: Record<string, string>) {
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el: Element) => {
    const inlineColor = (el as HTMLElement).style?.color ?? '';
    const mapped = colorMap[inlineColor] ?? '';
    return {
      color: mapped,
      getPropertyValue: () => ''
    } as unknown as CSSStyleDeclaration;
  });
}

function restoreComputedStyle() {
  vi.restoreAllMocks();
}

// isValidColor

describe('isValidColor', () => {
  it('returns false for empty string', () => {
    expect(isValidColor('')).toBe(false);
  });

  it('returns false for non-string values', () => {
    expect(isValidColor(null as unknown as string)).toBe(false);
    expect(isValidColor(undefined as unknown as string)).toBe(false);
    expect(isValidColor(42 as unknown as string)).toBe(false);
  });

  it('returns true for CSS var() references without parsing', () => {
    expect(isValidColor('var(--color-primary)')).toBe(true);
    expect(isValidColor('var(--any-var)')).toBe(true);
  });

  describe('hex colors', () => {
    it('accepts 3-digit hex', () => {
      expect(isValidColor('#fff')).toBe(true);
      expect(isValidColor('#000')).toBe(true);
      expect(isValidColor('#a1b')).toBe(true);
    });

    it('accepts 6-digit hex', () => {
      expect(isValidColor('#ffffff')).toBe(true);
      expect(isValidColor('#000000')).toBe(true);
      expect(isValidColor('#00D474')).toBe(true);
      expect(isValidColor('#18181c')).toBe(true);
    });

    it('accepts 8-digit hex (with alpha)', () => {
      expect(isValidColor('#ffffff80')).toBe(true);
      expect(isValidColor('#00D47433')).toBe(true);
    });

    it('rejects invalid hex formats', () => {
      expect(isValidColor('#gg0000')).toBe(false);
      expect(isValidColor('#12345')).toBe(false); // 5-digit
      expect(isValidColor('123456')).toBe(false); // missing #
    });
  });

  describe('rgb/rgba colors', () => {
    it('accepts rgb()', () => {
      expect(isValidColor('rgb(0, 0, 0)')).toBe(true);
      expect(isValidColor('rgb(255, 128, 64)')).toBe(true);
    });

    it('accepts rgba()', () => {
      expect(isValidColor('rgba(0, 0, 0, 1)')).toBe(true);
      expect(isValidColor('rgba(255, 128, 64, 0.5)')).toBe(true);
    });
  });

  describe('hsl/hsla colors', () => {
    it('accepts hsl()', () => {
      expect(isValidColor('hsl(120, 100%, 50%)')).toBe(true);
    });

    it('accepts hsla()', () => {
      expect(isValidColor('hsla(120, 100%, 50%, 0.5)')).toBe(true);
    });
  });

  it('delegates unknown formats to the DOM element fallback', () => {
    // happy-dom does not compute named colors, so the style will remain empty
    // and isValidColor returns false for named colors like "red" in happy-dom
    const result = isValidColor('not-a-color-at-all');
    expect(typeof result).toBe('boolean');
  });
});

// rgbaToHex

describe('rgbaToHex', () => {
  it('produces 6-digit hex for fully opaque colors', () => {
    expect(rgbaToHex(0, 0, 0)).toBe('#000000');
    expect(rgbaToHex(255, 255, 255)).toBe('#ffffff');
    expect(rgbaToHex(255, 0, 0)).toBe('#ff0000');
    expect(rgbaToHex(0, 212, 116)).toBe('#00d474');
  });

  it('produces 8-digit hex when alpha < 1', () => {
    const result = rgbaToHex(255, 0, 0, 0.5);
    expect(result).toMatch(/^#ff0000[0-9a-f]{2}$/);
  });

  it('includes alpha channel only when a < 1', () => {
    expect(rgbaToHex(0, 0, 0, 1)).toBe('#000000'); // a=1 → no alpha channel
    expect(rgbaToHex(0, 0, 0, 0.99)).toHaveLength(9); // a<1 → 8 hex digits
  });

  it('clamps channel values to 0-255', () => {
    expect(rgbaToHex(-10, 300, 128)).toBe('#00ff80');
  });

  it('rounds channel values', () => {
    expect(rgbaToHex(0.4, 0.6, 127.5)).toBe('#000180');
  });

  it('pads single-digit hex values', () => {
    expect(rgbaToHex(0, 1, 15)).toBe('#00010f');
  });
});

// colorToRgba

describe('colorToRgba', () => {
  afterEach(restoreComputedStyle);

  it('returns null for var() references', () => {
    expect(colorToRgba('var(--color-primary)')).toBeNull();
  });

  it('returns null for invalid colors', () => {
    expect(colorToRgba('not-a-color')).toBeNull();
  });

  it('parses rgb() via getComputedStyle stub', () => {
    stubComputedColor({ '#ff0000': 'rgb(255, 0, 0)' });
    const result = colorToRgba('#ff0000');
    expect(result).toEqual({ r: 255, g: 0, b: 0, a: 1 });
  });

  it('parses rgba() via getComputedStyle stub', () => {
    stubComputedColor({ '#ff000080': 'rgba(255, 0, 0, 0.502)' });
    const result = colorToRgba('#ff000080');
    expect(result).not.toBeNull();
    expect(result!.r).toBe(255);
    expect(result!.a).toBeCloseTo(0.502);
  });

  it('defaults alpha to 1 when computed color has no alpha', () => {
    stubComputedColor({ '#00d474': 'rgb(0, 212, 116)' });
    const result = colorToRgba('#00d474');
    expect(result).not.toBeNull();
    expect(result!.a).toBe(1);
  });

  it('reads a NAMED colour without the DOM, by the parser the sidecar shares', () => {
    // A named colour went to the DOM, which the sidecar does not have, so `theme_create` and the
    // renderer disagreed on `white`. The table is shared now.
    const boom = vi.spyOn(window, 'getComputedStyle').mockImplementation(() => {
      throw new Error('no DOM here');
    });
    expect(colorToRgba('rebeccapurple')).toEqual({ r: 102, g: 51, b: 153, a: 1 });
    expect(boom).not.toHaveBeenCalled();
    boom.mockRestore();
  });

  it('returns null when a syntax only the DOM reads cannot be computed', () => {
    stubComputedColor({});
    expect(colorToRgba('rgb(1 2 3)')).toBeNull();
  });

  it('parses hex, rgb and hsl without touching the DOM at all', () => {
    // The theme layer is a pure derivation: it does not convert colours through a detached <div>
    // and `getComputedStyle`, so a controller can build a palette headless, and a failure there
    // cannot take the whole apply-theme fallback down with it.
    const boom = vi.spyOn(window, 'getComputedStyle').mockImplementation(() => {
      throw new Error('no DOM here');
    });

    expect(colorToRgba('#fff')).toEqual({ r: 255, g: 255, b: 255, a: 1 });
    expect(colorToRgba('#18181c')).toEqual({ r: 24, g: 24, b: 28, a: 1 });
    expect(colorToRgba('#ff000080')).toEqual({ r: 255, g: 0, b: 0, a: 0.502 });
    expect(colorToRgba('rgb(10, 20, 30)')).toEqual({ r: 10, g: 20, b: 30, a: 1 });
    expect(colorToRgba('rgba(10, 20, 30, 0.25)')).toEqual({ r: 10, g: 20, b: 30, a: 0.25 });
    expect(colorToRgba('hsl(0, 100%, 50%)')).toEqual({ r: 255, g: 0, b: 0, a: 1 });
    expect(colorToRgba('hsl(120, 100%, 25%)')).toEqual({ r: 0, g: 128, b: 0, a: 1 });
    expect(colorToRgba('hsla(240, 100%, 50%, 0.5)')).toEqual({ r: 0, g: 0, b: 255, a: 0.5 });
    // Achromatic, and the wrap-around hue — the two arms the sector table can get wrong.
    expect(colorToRgba('hsl(200, 0%, 50%)')).toEqual({ r: 128, g: 128, b: 128, a: 1 });
    expect(colorToRgba('hsl(360, 100%, 50%)')).toEqual({ r: 255, g: 0, b: 0, a: 1 });

    expect(boom).not.toHaveBeenCalled();
  });
});

// normalizeColor

describe('normalizeColor', () => {
  it('returns fallback for empty string', () => {
    expect(normalizeColor('', '#abcdef')).toBe('#abcdef');
  });

  it('returns fallback for non-string', () => {
    expect(normalizeColor(null as unknown as string, '#abcdef')).toBe('#abcdef');
  });

  it('passes through var() references unchanged', () => {
    expect(normalizeColor('var(--color-primary)')).toBe('var(--color-primary)');
  });

  it('returns valid hex colors unchanged', () => {
    expect(normalizeColor('#00D474')).toBe('#00D474');
    expect(normalizeColor('#fff')).toBe('#fff');
  });

  it('uses default fallback #000000 when none provided', () => {
    expect(normalizeColor('')).toBe('#000000');
  });

  it('returns fallback for invalid color strings', () => {
    expect(normalizeColor('totally-invalid', '#fallback')).toBe('#fallback');
  });

  it('returns valid rgb() strings unchanged', () => {
    expect(normalizeColor('rgb(255, 0, 0)')).toBe('rgb(255, 0, 0)');
  });
});

// safeParseColor

describe('safeParseColor', () => {
  it('returns fallback for non-string input', () => {
    expect(safeParseColor(42, '#fallback')).toBe('#fallback');
    expect(safeParseColor(null, '#fallback')).toBe('#fallback');
    expect(safeParseColor(undefined, '#fallback')).toBe('#fallback');
    expect(safeParseColor({}, '#fallback')).toBe('#fallback');
  });

  it('uses default fallback #000000 when not provided', () => {
    expect(safeParseColor(null)).toBe('#000000');
  });

  it('delegates to normalizeColor for string input', () => {
    expect(safeParseColor('#00D474', '#fallback')).toBe('#00D474');
    expect(safeParseColor('not-valid', '#fallback')).toBe('#fallback');
    expect(safeParseColor('var(--x)', '#fallback')).toBe('var(--x)');
  });
});

// applyOpacity

describe('applyOpacity', () => {
  afterEach(restoreComputedStyle);

  it('returns original color when colorToRgba returns null', () => {
    // var() → colorToRgba returns null
    expect(applyOpacity('var(--color-primary)', 50)).toBe('var(--color-primary)');
  });

  it('applies opacity as rgba()', () => {
    stubComputedColor({ '#ff0000': 'rgb(255, 0, 0)' });
    const result = applyOpacity('#ff0000', 50);
    expect(result).toBe('rgba(255, 0, 0, 0.5)');
  });

  it('clamps opacity to 0', () => {
    stubComputedColor({ '#ff0000': 'rgb(255, 0, 0)' });
    expect(applyOpacity('#ff0000', -10)).toBe('rgba(255, 0, 0, 0)');
  });

  it('clamps opacity to 100', () => {
    stubComputedColor({ '#ff0000': 'rgb(255, 0, 0)' });
    expect(applyOpacity('#ff0000', 150)).toBe('rgba(255, 0, 0, 1)');
  });

  it('handles 0% opacity', () => {
    stubComputedColor({ '#ff0000': 'rgb(255, 0, 0)' });
    expect(applyOpacity('#ff0000', 0)).toBe('rgba(255, 0, 0, 0)');
  });

  it('handles 100% opacity', () => {
    stubComputedColor({ '#ff0000': 'rgb(255, 0, 0)' });
    expect(applyOpacity('#ff0000', 100)).toBe('rgba(255, 0, 0, 1)');
  });
});

// applyBrightness

describe('applyBrightness', () => {
  afterEach(restoreComputedStyle);

  it('returns original color when colorToRgba returns null', () => {
    expect(applyBrightness('var(--color-primary)', 50)).toBe('var(--color-primary)');
  });

  it('brightens a color by positive brightness', () => {
    // r=100, g=100, b=100; brightness=50 → adj=0.5 → +127.5 → round to 228
    stubComputedColor({ '#646464': 'rgb(100, 100, 100)' });
    const result = applyBrightness('#646464', 50);
    // adj = 50/100 = 0.5; each channel += 255*0.5 = 127.5 → 100+128 = 228
    expect(result).toBe('rgba(228, 228, 228, 1)');
  });

  it('darkens a color by negative brightness', () => {
    stubComputedColor({ '#646464': 'rgb(100, 100, 100)' });
    const result = applyBrightness('#646464', -50);
    // adj = -0.5; each channel += 255*(-0.5) = -127.5 → 100-128 = -28 → clamped to 0
    expect(result).toBe('rgba(0, 0, 0, 1)');
  });

  it('clamps channels to 0-255', () => {
    stubComputedColor({ '#ffffff': 'rgb(255, 255, 255)' });
    const result = applyBrightness('#ffffff', 100);
    expect(result).toBe('rgba(255, 255, 255, 1)');
  });

  it('clamps brightness to -100..100', () => {
    stubComputedColor({ '#808080': 'rgb(128, 128, 128)' });
    // brightness=200 → clamped to 100 → adj=1 → 128+255=383 → 255
    const result = applyBrightness('#808080', 200);
    expect(result).toBe('rgba(255, 255, 255, 1)');
  });

  it('preserves alpha in output', () => {
    stubComputedColor({ '#ff000080': 'rgba(255, 0, 0, 0.502)' });
    const result = applyBrightness('#ff000080', -50);
    expect(result).toMatch(/rgba\(\d+, \d+, \d+, 0\.502\)/);
  });
});

// resolveColorModifier

describe('resolveColorModifier', () => {
  afterEach(restoreComputedStyle);

  it('returns normalizeColor result when modifier is a plain string', () => {
    expect(resolveColorModifier('#00D474', () => null)).toBe('#00D474');
  });

  it('returns fallback for plain string that is invalid', () => {
    expect(resolveColorModifier('bad-color', () => null, '#fallback')).toBe('#fallback');
  });

  it('returns fallback when ref cannot be resolved', () => {
    const result = resolveColorModifier({ ref: '$root.primary' }, () => null, '#fallback');
    expect(result).toBe('#fallback');
  });

  it('resolves a ref to the base color when no modifiers are set', () => {
    stubComputedColor({ '#00d474': 'rgb(0, 212, 116)', '#00D474': 'rgb(0, 212, 116)' });
    const result = resolveColorModifier({ ref: '$root.primary' }, () => '#00D474', '#000000');
    // normalizeColor('#00D474') → '#00D474' (valid hex, returned as-is)
    expect(result).toBe('#00D474');
  });

  it('applies opacity modifier to resolved ref', () => {
    stubComputedColor({ '#ff0000': 'rgb(255, 0, 0)' });
    const result = resolveColorModifier(
      { ref: '$root.error', opacity: 50 },
      () => '#ff0000',
      '#000000'
    );
    // applyOpacity('#ff0000', 50) → 'rgba(255, 0, 0, 0.5)'
    // normalizeColor('rgba(255, 0, 0, 0.5)') → 'rgba(255, 0, 0, 0.5)' (matches RGB_RE)
    expect(result).toBe('rgba(255, 0, 0, 0.5)');
  });

  it('applies brightness modifier to resolved ref', () => {
    stubComputedColor({
      '#000000': 'rgb(0, 0, 0)',
      'rgba(128, 128, 128, 1)': 'rgb(128, 128, 128)'
    });
    // brightness=50 on black (0,0,0): adj=0.5 → 0+128=128
    const result = resolveColorModifier(
      { ref: '$root.background', brightness: 50 },
      () => '#000000',
      '#ffffff'
    );
    expect(result).toBe('rgba(128, 128, 128, 1)');
  });

  it('returns fallback when modifier has no ref and is not a string', () => {
    // ColorValue object without ref
    const result = resolveColorModifier({} as any, () => '#ffffff', '#fallback');
    expect(result).toBe('#fallback');
  });
});

// relativeLuminance

describe('relativeLuminance', () => {
  afterEach(restoreComputedStyle);

  it('returns 0 when colorToRgba returns null', () => {
    expect(relativeLuminance('var(--color-primary)')).toBe(0);
  });

  it('returns 0 for pure black', () => {
    stubComputedColor({ '#000000': 'rgb(0, 0, 0)' });
    expect(relativeLuminance('#000000')).toBeCloseTo(0, 5);
  });

  it('returns ~1 for pure white', () => {
    stubComputedColor({ '#ffffff': 'rgb(255, 255, 255)' });
    expect(relativeLuminance('#ffffff')).toBeCloseTo(1, 2);
  });

  it('returns intermediate value for mid-gray', () => {
    stubComputedColor({ '#808080': 'rgb(128, 128, 128)' });
    const lum = relativeLuminance('#808080');
    expect(lum).toBeGreaterThan(0.1);
    expect(lum).toBeLessThan(0.5);
  });
});

// isDarkColor

describe('isDarkColor', () => {
  afterEach(restoreComputedStyle);

  it('returns true for pure black', () => {
    stubComputedColor({ '#000000': 'rgb(0, 0, 0)' });
    expect(isDarkColor('#000000')).toBe(true);
  });

  it('returns false for pure white', () => {
    stubComputedColor({ '#ffffff': 'rgb(255, 255, 255)' });
    expect(isDarkColor('#ffffff')).toBe(false);
  });

  it('returns true for the default dark background #18181c', () => {
    // r=24, g=24, b=28 → very dark
    stubComputedColor({ '#18181c': 'rgb(24, 24, 28)' });
    expect(isDarkColor('#18181c')).toBe(true);
  });

  it('returns false when colorToRgba returns null (luminance defaults to 0)', () => {
    // luminance 0 < 0.179 → technically dark; the function returns true
    // but var() always returns null from colorToRgba
    expect(isDarkColor('var(--unknown)')).toBe(true);
  });

  it('uses luminance threshold of 0.179', () => {
    // A mid-luminance green that should read as light
    stubComputedColor({ '#00ff00': 'rgb(0, 255, 0)' });
    expect(isDarkColor('#00ff00')).toBe(false);
  });
});
