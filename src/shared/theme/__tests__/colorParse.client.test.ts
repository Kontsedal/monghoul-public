/**
 * The DOM-free colour parser the renderer and the sidecar share. The renderer's `colorToRgba` asks
 * it first, so a named colour needs no DOM.
 */
import { colorToRgba } from '@renderer/theme/colors';
import { DARK_LUMINANCE, luminanceOf, parseCssColor } from '@shared/theme/colorParse';
import { CSS_NAMED_COLORS } from '@shared/theme/namedColors';
import { describe, expect, it } from 'vitest';

describe('parseCssColor', () => {
  it('reads every form a theme stores, to the same channels', () => {
    const white = { r: 255, g: 255, b: 255, a: 1 };
    for (const form of [
      '#fff',
      '#FFFFFF',
      '#ffffffff',
      'rgb(255, 255, 255)',
      'rgba(255,255,255,1)',
      'hsl(0, 0%, 100%)',
      'white',
      ' White '
    ]) {
      expect(parseCssColor(form), form).toEqual(white);
    }
    expect(parseCssColor('transparent')).toEqual({ r: 0, g: 0, b: 0, a: 0 });
    expect(parseCssColor('#11223380')).toEqual({ r: 17, g: 34, b: 51, a: 0.502 });
  });

  it('refuses a five-digit hex and other text', () => {
    for (const bad of ['#fffff', '#ff', 'ffffff', 'rgb(1, 2)', 'notacolour', '']) {
      expect(parseCssColor(bad), bad).toBeNull();
    }
  });

  it('holds the 148 CSS named colours', () => {
    expect(Object.keys(CSS_NAMED_COLORS)).toHaveLength(148);
    expect(CSS_NAMED_COLORS['rebeccapurple']).toBe('#663399');
  });

  it('is what the renderer reads, so the two agree on dark and light', () => {
    for (const form of ['white', 'midnightblue', 'rgb(250, 250, 250)', '#18181c']) {
      expect(colorToRgba(form), form).toEqual(parseCssColor(form));
    }
    expect(luminanceOf(parseCssColor('white')!)).toBeGreaterThan(DARK_LUMINANCE);
    expect(luminanceOf(parseCssColor('#18181c')!)).toBeLessThan(DARK_LUMINANCE);
  });
});
