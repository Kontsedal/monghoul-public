/**
 * Tests for @renderer/theme/resolver
 *
 * themeToCSSVariables, applyThemeToDocument, and validateTheme are the three
 * public exports.  The module pulls in palette derivation and color utilities
 * which all touch the DOM; we keep the tests deterministic by providing a
 * minimal ThemeConfig whose color values are plain hex strings (no refs, no
 * palette), so color resolution stays inside the regex fast path and never
 * hits getComputedStyle.
 */

import { DEFAULT_THEME_VALUES } from '@renderer/theme/defaults';
import { derivePaletteColors } from '@renderer/theme/palette';
import { applyThemeToDocument, themeToCSSVariables, validateTheme } from '@renderer/theme/resolver';
import type { ThemeConfig } from '@renderer/theme/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Minimal valid ThemeConfig fixture — plain hex strings, no palette, no refs

function makeTheme(overrides: Partial<ThemeConfig> = {}): ThemeConfig {
  return {
    id: 'test-theme',
    name: 'Test Theme',
    isBuiltIn: false,
    version: 2,
    colors: {
      primary: '#00D474',
      secondary: '#00A85C',
      background: '#18181c',
      foreground: '#e1e4e8',
      backgroundSecondary: '#1f1f25',
      backgroundTertiary: '#282830',
      foregroundSecondary: '#8b929e',
      foregroundTertiary: '#5c6370',
      border: '#32323c',
      borderHover: '#44444f',
      borderFocus: '#00D474',
      error: '#ef4444',
      warning: '#f59e0b',
      success: '#22c55e',
      info: '#3b82f6',
      action: '#00D474',
      actionText: '#000000',
      selection: '#2a3548',
      hover: '#24242c',
      active: '#16161a',
      disabled: '#5c6370'
    },
    fonts: {
      family: 'Inter, sans-serif',
      sizes: {
        xs: '10px',
        sm: '12px',
        base: '14px',
        lg: '16px',
        xl: '18px',
        '2xl': '20px',
        '3xl': '24px'
      }
    },
    monaco: {
      source: 'preset',
      presetName: 'dark'
    },
    ...overrides
  };
}

// themeToCSSVariables

describe('themeToCSSVariables', () => {
  describe('global color variables', () => {
    it('produces --color-primary from theme.colors.primary', () => {
      const vars = themeToCSSVariables(makeTheme());
      expect(vars['--color-primary']).toBe('#00D474');
    });

    it('produces --color-background from theme.colors.background', () => {
      const vars = themeToCSSVariables(makeTheme());
      expect(vars['--color-background']).toBe('#18181c');
    });

    it('produces --color-foreground', () => {
      const vars = themeToCSSVariables(makeTheme());
      expect(vars['--color-foreground']).toBe('#e1e4e8');
    });

    it('produces all expected global color variables', () => {
      const vars = themeToCSSVariables(makeTheme());
      const expectedKeys = [
        '--color-primary',
        '--color-secondary',
        '--color-background',
        '--color-foreground',
        '--color-background-secondary',
        '--color-background-tertiary',
        '--color-foreground-secondary',
        '--color-foreground-tertiary',
        '--color-border',
        '--color-border-hover',
        '--color-border-focus',
        '--color-error',
        '--color-warning',
        '--color-success',
        '--color-info',
        '--color-action',
        '--color-action-text',
        '--color-selection',
        '--color-hover',
        '--color-active',
        '--color-disabled'
      ];
      for (const key of expectedKeys) {
        expect(vars).toHaveProperty(key);
      }
    });

    it('falls back to DEFAULT_THEME_VALUES when a color is missing', () => {
      const theme = makeTheme({
        colors: {
          // Only required CoreColors supplied; others omitted
          primary: '#00D474',
          secondary: '#00A85C',
          background: '#18181c',
          foreground: '#e1e4e8'
        }
      });
      const vars = themeToCSSVariables(theme);
      // borderFocus falls back to default value
      expect(vars['--color-border-focus']).toBe(DEFAULT_THEME_VALUES.colors.borderFocus as string);
    });
  });

  describe('MongoDB type color variables', () => {
    it('generates --color-mongo-type-{type} for every mongo type', () => {
      const vars = themeToCSSVariables(makeTheme());
      const mongoTypes = [
        'string',
        'number',
        'boolean',
        'objectId',
        'date',
        'long',
        'int32',
        'double',
        'decimal128',
        'binary',
        'timestamp',
        'uuid',
        'regexp',
        'object',
        'array',
        'null',
        'undefined',
        'minKey',
        'maxKey',
        'symbol',
        'code',
        'dbRef'
      ];
      for (const type of mongoTypes) {
        expect(vars).toHaveProperty(`--color-mongo-type-${type}`);
      }
    });

    it('generates --color-mongo-type-{type}-bg background variants', () => {
      const vars = themeToCSSVariables(makeTheme());
      expect(vars).toHaveProperty('--color-mongo-type-string-bg');
      expect(vars).toHaveProperty('--color-mongo-type-number-bg');
    });

    it('uses provided mongoType color over default', () => {
      const theme = makeTheme({
        colors: {
          ...makeTheme().colors,
          mongoTypes: { string: '#ff0000' }
        }
      });
      const vars = themeToCSSVariables(theme);
      expect(vars['--color-mongo-type-string']).toBe('#ff0000');
    });

    it('falls back to default mongo type color when not provided', () => {
      const vars = themeToCSSVariables(makeTheme());
      // Default 'string' type color from DEFAULT_THEME_VALUES or fallback '#6b7280'
      const stringColor = vars['--color-mongo-type-string'];
      expect(stringColor).toBeTruthy();
      expect(typeof stringColor).toBe('string');
    });
  });

  describe('chart color variables', () => {
    it('generates --color-chart-N for each chart color', () => {
      const theme = makeTheme({
        colors: {
          ...makeTheme().colors,
          chartColors: ['#ff0000', '#00ff00', '#0000ff']
        }
      });
      const vars = themeToCSSVariables(theme);
      expect(vars['--color-chart-1']).toBe('#ff0000');
      expect(vars['--color-chart-2']).toBe('#00ff00');
      expect(vars['--color-chart-3']).toBe('#0000ff');
    });

    it('skips chart variables when chartColors is absent', () => {
      const vars = themeToCSSVariables(makeTheme());
      // No chartColors in fixture → no chart variables
      expect(vars['--color-chart-1']).toBeUndefined();
    });
  });

  describe('section color variables', () => {
    it('generates section variables from sections.resultViewer', () => {
      const theme = makeTheme({
        colors: {
          ...makeTheme().colors,
          sections: {
            resultViewer: {
              headerBackground: '#111111',
              headerText: '#eeeeee'
            }
          }
        }
      });
      const vars = themeToCSSVariables(theme);
      expect(vars['--color-section-resultViewer-headerBackground']).toBe('#111111');
      expect(vars['--color-section-resultViewer-headerText']).toBe('#eeeeee');
    });

    it('skips sections when sections is absent', () => {
      const vars = themeToCSSVariables(makeTheme());
      const sectionKeys = Object.keys(vars).filter((k) => k.startsWith('--color-section-'));
      expect(sectionKeys).toHaveLength(0);
    });

    it('generates section variables for indexes section', () => {
      const theme = makeTheme({
        colors: {
          ...makeTheme().colors,
          sections: {
            indexes: {
              uniqueBadgeBackground: '#aabbcc',
              uniqueBadgeText: '#112233'
            }
          }
        }
      });
      const vars = themeToCSSVariables(theme);
      expect(vars['--color-section-indexes-uniqueBadgeBackground']).toBe('#aabbcc');
      expect(vars['--color-section-indexes-uniqueBadgeText']).toBe('#112233');
    });

    it('uses RESULT_VIEWER_FALLBACKS to derive fallback from global color when section color is an unresolvable ref', () => {
      // Supply a ref that cannot be resolved so the fallback path is taken.
      // RESULT_VIEWER_FALLBACKS.headerBackground = 'backgroundSecondary',
      // which maps to --color-background-secondary.
      const theme = makeTheme({
        colors: {
          ...makeTheme().colors,
          backgroundSecondary: '#aabbcc',
          sections: {
            resultViewer: {
              // An unresolvable ref → falls back to RESULT_VIEWER_FALLBACKS entry
              headerBackground: { ref: '$root.nonExistentKey99' }
            }
          }
        }
      });
      const vars = themeToCSSVariables(theme);
      // The fallback is --color-background-secondary which we set to #aabbcc
      expect(vars['--color-section-resultViewer-headerBackground']).toBe('#aabbcc');
    });
  });

  describe('font variables', () => {
    it('generates --font-family', () => {
      const vars = themeToCSSVariables(makeTheme());
      expect(vars['--font-family']).toBe('Inter, sans-serif');
    });

    it('generates --font-size-* variables for all sizes', () => {
      const vars = themeToCSSVariables(makeTheme());
      expect(vars['--font-size-xs']).toBe('10px');
      expect(vars['--font-size-sm']).toBe('12px');
      expect(vars['--font-size-base']).toBe('14px');
      expect(vars['--font-size-lg']).toBe('16px');
      expect(vars['--font-size-xl']).toBe('18px');
      expect(vars['--font-size-2xl']).toBe('20px');
      expect(vars['--font-size-3xl']).toBe('24px');
    });

    it('generates Tailwind v4 --text-* overrides', () => {
      const vars = themeToCSSVariables(makeTheme());
      expect(vars['--text-xs']).toBe('10px');
      expect(vars['--text-sm']).toBe('12px');
      expect(vars['--text-base']).toBe('14px');
      expect(vars['--text-lg']).toBe('16px');
      expect(vars['--text-xl']).toBe('18px');
      expect(vars['--text-2xl']).toBe('20px');
      expect(vars['--text-3xl']).toBe('24px');
    });

    it('generates line-height companions for Tailwind text sizes', () => {
      const vars = themeToCSSVariables(makeTheme());
      expect(vars['--text-xs--line-height']).toBe('1.35');
      expect(vars['--text-sm--line-height']).toBe('1.4');
      expect(vars['--text-base--line-height']).toBe('1.5');
      expect(vars['--text-lg--line-height']).toBe('1.5');
      expect(vars['--text-xl--line-height']).toBe('1.5');
      expect(vars['--text-2xl--line-height']).toBe('1.4');
      expect(vars['--text-3xl--line-height']).toBe('1.35');
    });

    it('computes proportional in-between sizes from base', () => {
      // base=14px → size9 = round(14*(9/14))=9, size10=10, etc.
      const vars = themeToCSSVariables(makeTheme());
      expect(vars['--text-9px']).toBe('9px');
      expect(vars['--text-10px']).toBe('10px');
      expect(vars['--text-11px']).toBe('11px');
      expect(vars['--text-12px']).toBe('12px');
      expect(vars['--text-13px']).toBe('13px');
    });

    it('scales proportional sizes when base font is non-default', () => {
      const theme = makeTheme({
        fonts: {
          family: 'Inter, sans-serif',
          sizes: {
            xs: '12px',
            sm: '14px',
            base: '16px', // non-default base
            lg: '18px',
            xl: '20px'
          }
        }
      });
      const vars = themeToCSSVariables(theme);
      // base=16px → --text-9px = round(16*(9/14)) = round(10.28) = 10
      expect(vars['--text-9px']).toBe('10px');
    });

    it('generates --font-weight-* variables when weights are provided', () => {
      const theme = makeTheme({
        fonts: {
          family: 'Inter, sans-serif',
          sizes: makeTheme().fonts.sizes,
          weights: { normal: 400, medium: 500, semibold: 600, bold: 700 }
        }
      });
      const vars = themeToCSSVariables(theme);
      expect(vars['--font-weight-normal']).toBe('400');
      expect(vars['--font-weight-medium']).toBe('500');
      expect(vars['--font-weight-semibold']).toBe('600');
      expect(vars['--font-weight-bold']).toBe('700');
    });

    it('omits --font-weight-* when weights are not provided', () => {
      const vars = themeToCSSVariables(makeTheme());
      expect(vars['--font-weight-normal']).toBeUndefined();
    });

    it('generates --line-height-* variables when lineHeights are provided', () => {
      const theme = makeTheme({
        fonts: {
          family: 'Inter, sans-serif',
          sizes: makeTheme().fonts.sizes,
          lineHeights: { tight: '1.25', normal: '1.5', relaxed: '1.75' }
        }
      });
      const vars = themeToCSSVariables(theme);
      expect(vars['--line-height-tight']).toBe('1.25');
      expect(vars['--line-height-normal']).toBe('1.5');
      expect(vars['--line-height-relaxed']).toBe('1.75');
    });

    it('omits --line-height-* when lineHeights are not provided', () => {
      const vars = themeToCSSVariables(makeTheme());
      expect(vars['--line-height-tight']).toBeUndefined();
    });

    it('generates section font variables when fonts.sections is provided', () => {
      const theme = makeTheme({
        fonts: {
          family: 'Inter, sans-serif',
          sizes: makeTheme().fonts.sizes,
          sections: {
            queryEditor: {
              family: '"JetBrains Mono", monospace',
              size: '13px',
              weight: 400,
              lineHeight: '1.6'
            }
          }
        }
      });
      const vars = themeToCSSVariables(theme);
      expect(vars['--font-section-queryEditor-family']).toBe('"JetBrains Mono", monospace');
      expect(vars['--font-section-queryEditor-size']).toBe('13px');
      expect(vars['--font-section-queryEditor-weight']).toBe('400');
      expect(vars['--font-section-queryEditor-line-height']).toBe('1.6');
    });

    it('omits section font variables when fonts.sections is absent', () => {
      const vars = themeToCSSVariables(makeTheme());
      const sectionFontKeys = Object.keys(vars).filter((k) => k.startsWith('--font-section-'));
      expect(sectionFontKeys).toHaveLength(0);
    });
  });

  describe('palette-derived colors', () => {
    it('merges palette-derived colors with explicit overrides', () => {
      const theme: ThemeConfig = {
        ...makeTheme(),
        palette: {
          brand: '#00D474',
          background: '#18181c',
          foreground: '#e1e4e8'
        },
        colors: {
          // Explicitly override primary only
          primary: '#ff0000',
          secondary: '#00A85C',
          background: '#18181c',
          foreground: '#e1e4e8'
        }
      };
      const vars = themeToCSSVariables(theme);
      // Explicit primary overrides palette-derived primary
      expect(vars['--color-primary']).toBe('#ff0000');
    });

    it('skips palette derivation when palette is empty', () => {
      const theme = makeTheme({ palette: {} });
      const vars = themeToCSSVariables(theme);
      // Should still produce primary from explicit colors
      expect(vars['--color-primary']).toBe('#00D474');
    });

    it('skips palette derivation when palette is absent', () => {
      const theme = makeTheme({ palette: undefined });
      const vars = themeToCSSVariables(theme);
      expect(vars['--color-primary']).toBe('#00D474');
    });
  });

  describe('color reference resolution', () => {
    it('resolves $root.{key} references to the corresponding global color', () => {
      const theme = makeTheme({
        colors: {
          ...makeTheme().colors,
          secondary: { ref: '$root.primary' }
        }
      });
      const vars = themeToCSSVariables(theme);
      // secondary references primary, which is #00D474
      expect(vars['--color-secondary']).toBe('#00D474');
    });

    it('resolves $section.{section}.{key} references to a section color', () => {
      const theme = makeTheme({
        colors: {
          ...makeTheme().colors,
          sections: {
            resultViewer: {
              headerBackground: '#aabbcc',
              headerText: { ref: '$section.resultViewer.headerBackground' }
            }
          }
        }
      });
      const vars = themeToCSSVariables(theme);
      expect(vars['--color-section-resultViewer-headerText']).toBe('#aabbcc');
    });

    it('falls back when ref target does not exist', () => {
      const theme = makeTheme({
        colors: {
          ...makeTheme().colors,
          secondary: { ref: '$root.nonExistentKey' }
        }
      });
      const vars = themeToCSSVariables(theme);
      // Falls back to DEFAULT_THEME_VALUES secondary
      expect(vars['--color-secondary']).toBe(DEFAULT_THEME_VALUES.colors.secondary as string);
    });
  });
});

// applyThemeToDocument

describe('applyThemeToDocument', () => {
  let setPropertySpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    setPropertySpy = vi.spyOn(document.documentElement.style, 'setProperty');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('calls setProperty for each CSS variable produced by themeToCSSVariables', () => {
    const theme = makeTheme();
    const vars = themeToCSSVariables(theme);
    applyThemeToDocument(theme);
    // Every variable should have been applied
    for (const [name, value] of Object.entries(vars)) {
      expect(setPropertySpy).toHaveBeenCalledWith(name, value);
    }
  });

  it('sets color-scheme to dark for dark backgrounds', () => {
    const theme = makeTheme(); // background is #18181c which is dark
    applyThemeToDocument(theme);
    expect(setPropertySpy).toHaveBeenCalledWith('color-scheme', 'dark');
  });

  it('sets color-scheme to light for light backgrounds', () => {
    // happy-dom does not implement getComputedStyle color parsing, so we stub
    // it to return rgb(255, 255, 255) for white — making isDarkColor return false.
    const getComputedStyleSpy = vi.spyOn(window, 'getComputedStyle').mockImplementation((el) => {
      const inlineColor = (el as HTMLElement).style?.color ?? '';
      const mapped: Record<string, string> = { '#ffffff': 'rgb(255, 255, 255)' };
      return {
        color: mapped[inlineColor] ?? '',
        getPropertyValue: () => ''
      } as unknown as CSSStyleDeclaration;
    });

    const theme = makeTheme({
      colors: {
        ...makeTheme().colors,
        background: '#ffffff'
      }
    });
    applyThemeToDocument(theme);
    expect(setPropertySpy).toHaveBeenCalledWith('color-scheme', 'light');

    getComputedStyleSpy.mockRestore();
  });

  it('does not throw when setProperty fails on individual variables, and says so', () => {
    // `resolver.ts:300` reports a rejected variable through `console.warn` — a DIFFERENT sink
    // from the `console.error` the fallback cases below assert on, which is why this one used
    // to print on a green run. Asserting it is the point rather than the cost: swallowing a
    // rejected variable *silently* would be the actual bug.
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    setPropertySpy.mockImplementationOnce(() => {
      throw new Error('setProperty failed');
    });

    expect(() => applyThemeToDocument(makeTheme())).not.toThrow();

    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0]?.[0]).toMatch(/^Failed to set CSS variable /);
    warnSpy.mockRestore();
  });

  it('falls back to DEFAULT_THEME_VALUES when theme processing throws', () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    // A shape whose processing throws — the fallback then writes the built-in default's
    // variables, so the app is left with a usable theme rather than none.
    const badTheme = { colors: null, fonts: null } as unknown as ThemeConfig;
    // The failure comes back, so the caller can say the theme did not apply.
    expect(applyThemeToDocument(badTheme)).toBeInstanceOf(Error);
    expect(applyThemeToDocument(makeTheme())).toBeNull();
    for (const [name, value] of Object.entries(themeToCSSVariables(DEFAULT_THEME_VALUES))) {
      expect(setPropertySpy).toHaveBeenCalledWith(name, value);
    }
    consoleSpy.mockRestore();
  });

  it('retries ONCE when the failure is not the theme, instead of recursing', () => {
    // The trigger is anything that makes the body throw for EVERY theme: a missing document, in
    // practice. A fallback that called this function again, whose own catch called it again, would
    // recurse until the stack ran out and swallow the RangeError with no variables written at all.
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    // Every variable is rejected here, so `resolver.ts:300` warns once per variable on both
    // attempts. That is expected and is not what this case is about — silenced so the
    // `console.error` counts below stay the assertion, and checked once at the end so the
    // silencing cannot hide the warn disappearing.
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    setPropertySpy.mockImplementation(() => {
      throw new Error('no document here');
    });

    expect(() => applyThemeToDocument(makeTheme())).not.toThrow();

    // Exactly two attempts — the theme, then the default — each reporting once. Under the
    // recursive version this was hundreds of frames deep before a RangeError unwound it.
    expect(consoleSpy).toHaveBeenCalledTimes(2);
    expect(consoleSpy.mock.calls[0]?.[0]).toBe('Failed to apply theme to document:');
    expect(consoleSpy.mock.calls[1]?.[0]).toBe('Failed to apply the default theme either:');
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
    consoleSpy.mockRestore();
  });

  it('does not retry a default theme that already failed', () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    // As above: the per-variable warn is expected here and is not this case's subject.
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    setPropertySpy.mockImplementation(() => {
      throw new Error('no document here');
    });

    applyThemeToDocument(DEFAULT_THEME_VALUES);

    expect(consoleSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
    consoleSpy.mockRestore();
  });
});

// validateTheme

describe('validateTheme', () => {
  describe('identity fields', () => {
    it('uses provided id', () => {
      expect(validateTheme({ id: 'my-theme' }).id).toBe('my-theme');
    });

    it('falls back to default id when omitted', () => {
      expect(validateTheme({}).id).toBe(DEFAULT_THEME_VALUES.id);
    });

    it('uses provided name', () => {
      expect(validateTheme({ name: 'My Theme' }).name).toBe('My Theme');
    });

    it('falls back to default name when omitted', () => {
      expect(validateTheme({}).name).toBe(DEFAULT_THEME_VALUES.name);
    });

    it('uses provided isBuiltIn', () => {
      expect(validateTheme({ isBuiltIn: true }).isBuiltIn).toBe(true);
      expect(validateTheme({ isBuiltIn: false }).isBuiltIn).toBe(false);
    });

    it('falls back to default isBuiltIn when omitted', () => {
      expect(validateTheme({}).isBuiltIn).toBe(DEFAULT_THEME_VALUES.isBuiltIn);
    });

    it('uses provided version', () => {
      expect(validateTheme({ version: 3 }).version).toBe(3);
    });

    it('defaults version to 2 when omitted', () => {
      expect(validateTheme({}).version).toBe(2);
    });
  });

  describe('color validation', () => {
    it('parses valid primary color', () => {
      const result = validateTheme({ colors: { primary: '#00D474' } as any });
      expect(result.colors.primary).toBe('#00D474');
    });

    it('falls back to default primary when invalid', () => {
      const result = validateTheme({ colors: { primary: 'not-a-color' } as any });
      expect(result.colors.primary).toBe(DEFAULT_THEME_VALUES.colors.primary as string);
    });

    it('falls back to default primary when colors is missing', () => {
      const result = validateTheme({});
      expect(result.colors.primary).toBe(DEFAULT_THEME_VALUES.colors.primary as string);
    });

    it('parses valid background color', () => {
      const result = validateTheme({ colors: { background: '#ffffff' } as any });
      expect(result.colors.background).toBe('#ffffff');
    });

    it('falls back to default background when missing', () => {
      const result = validateTheme({});
      expect(result.colors.background).toBe(DEFAULT_THEME_VALUES.colors.background as string);
    });

    it('includes optional colors only when provided', () => {
      const result = validateTheme({
        colors: {
          primary: '#00D474',
          secondary: '#00A85C',
          background: '#18181c',
          foreground: '#e1e4e8',
          border: '#32323c'
        } as any
      });
      expect(result.colors.border).toBe('#32323c');
    });

    it('omits optional colors when not provided', () => {
      const result = validateTheme({
        colors: {
          primary: '#00D474',
          secondary: '#00A85C',
          background: '#18181c',
          foreground: '#e1e4e8'
        } as any
      });
      expect(result.colors.border).toBeUndefined();
    });

    it('preserves mongoTypes when provided', () => {
      const mongoTypes = { string: '#ff0000' };
      const result = validateTheme({
        colors: {
          primary: '#00D474',
          secondary: '#00A85C',
          background: '#18181c',
          foreground: '#e1e4e8',
          mongoTypes
        } as any
      });
      expect(result.colors.mongoTypes).toBe(mongoTypes);
    });

    it('omits mongoTypes when not provided', () => {
      const result = validateTheme({});
      expect(result.colors.mongoTypes).toBeUndefined();
    });

    it('preserves sections when provided', () => {
      const sections = { resultViewer: { headerBackground: '#aabbcc' } };
      const result = validateTheme({
        colors: {
          primary: '#00D474',
          secondary: '#00A85C',
          background: '#18181c',
          foreground: '#e1e4e8',
          sections
        } as any
      });
      expect(result.colors.sections).toBe(sections);
    });

    it('includes all optional color fields when provided', () => {
      const colors = {
        primary: '#00D474',
        secondary: '#00A85C',
        background: '#18181c',
        foreground: '#e1e4e8',
        backgroundSecondary: '#1f1f25',
        backgroundTertiary: '#282830',
        foregroundSecondary: '#8b929e',
        foregroundTertiary: '#5c6370',
        border: '#32323c',
        borderHover: '#44444f',
        borderFocus: '#00D474',
        error: '#ef4444',
        warning: '#f59e0b',
        success: '#22c55e',
        info: '#3b82f6',
        action: '#00D474',
        actionText: '#000000',
        selection: '#2a3548',
        hover: '#24242c',
        active: '#16161a',
        disabled: '#5c6370'
      };
      const result = validateTheme({ colors: colors as any });
      expect(result.colors.backgroundSecondary).toBe('#1f1f25');
      expect(result.colors.backgroundTertiary).toBe('#282830');
      expect(result.colors.foregroundSecondary).toBe('#8b929e');
      expect(result.colors.foregroundTertiary).toBe('#5c6370');
      expect(result.colors.borderHover).toBe('#44444f');
      expect(result.colors.borderFocus).toBe('#00D474');
      expect(result.colors.error).toBe('#ef4444');
      expect(result.colors.warning).toBe('#f59e0b');
      expect(result.colors.success).toBe('#22c55e');
      expect(result.colors.info).toBe('#3b82f6');
      expect(result.colors.action).toBe('#00D474');
      expect(result.colors.actionText).toBe('#000000');
      expect(result.colors.selection).toBe('#2a3548');
      expect(result.colors.hover).toBe('#24242c');
      expect(result.colors.active).toBe('#16161a');
      expect(result.colors.disabled).toBe('#5c6370');
    });
  });

  /**
   * A core colour the theme does not name comes from its palette. It came from the default theme,
   * and an explicit colour beats a derived one, so a palette-only theme from `theme_create` wore
   * the default theme's four. The tool's half is in `src/sidecar/mcp/tools/workspace/__tests__/createdThemeConfig.unit.test.ts`.
   */
  describe('core colors with a palette', () => {
    // A light palette, so a fallback to the dark default theme cannot pass by accident.
    const PALETTE = { brand: '#7c3aed', background: '#f7f7fb', foreground: '#1a1a2e' };
    const derived = derivePaletteColors(PALETTE);
    const CORE = ['primary', 'secondary', 'background', 'foreground'] as const;

    it('derives all four from a palette alone', () => {
      const result = validateTheme({ palette: PALETTE, colors: {} as any });

      for (const key of CORE) {
        expect(result.colors[key], key).toBe(derived[key]);
        expect(result.colors[key], key).not.toBe(DEFAULT_THEME_VALUES.colors[key]);
      }
      const vars = themeToCSSVariables(result);
      expect(vars['--color-primary']).toBe(derived.primary);
      expect(vars['--color-background']).toBe(derived.background);
    });

    it('keeps an explicit color beside a palette and derives the other three', () => {
      const result = validateTheme({ palette: PALETTE, colors: { primary: '#ff0000' } as any });

      expect(result.colors.primary).toBe('#ff0000');
      for (const key of CORE.slice(1)) {
        expect(result.colors[key], key).toBe(derived[key]);
      }
      expect(themeToCSSVariables(result)['--color-primary']).toBe('#ff0000');
    });

    it('fills from the default theme when there is no palette', () => {
      const result = validateTheme({ colors: { primary: '#ff0000' } as any });

      expect(result.colors.primary).toBe('#ff0000');
      for (const key of CORE.slice(1)) {
        expect(result.colors[key], key).toBe(DEFAULT_THEME_VALUES.colors[key]);
      }
    });
  });

  describe('font validation', () => {
    it('uses provided font family', () => {
      const result = validateTheme({
        fonts: {
          family: 'Roboto, sans-serif',
          sizes: DEFAULT_THEME_VALUES.fonts.sizes
        }
      });
      expect(result.fonts.family).toBe('Roboto, sans-serif');
    });

    it('falls back to default font family when missing', () => {
      const result = validateTheme({});
      expect(result.fonts.family).toBe(DEFAULT_THEME_VALUES.fonts.family);
    });

    it('uses provided font sizes', () => {
      const result = validateTheme({
        fonts: {
          family: 'Inter',
          sizes: { xs: '11px', sm: '13px', base: '15px', lg: '17px', xl: '19px' }
        }
      });
      expect(result.fonts.sizes.xs).toBe('11px');
      expect(result.fonts.sizes.base).toBe('15px');
    });

    it('falls back to default font sizes when missing', () => {
      const result = validateTheme({});
      expect(result.fonts.sizes.xs).toBe(DEFAULT_THEME_VALUES.fonts.sizes.xs);
      expect(result.fonts.sizes.base).toBe(DEFAULT_THEME_VALUES.fonts.sizes.base);
    });

    it('includes optional 2xl and 3xl sizes when provided', () => {
      const result = validateTheme({
        fonts: {
          family: 'Inter',
          sizes: {
            xs: '10px',
            sm: '12px',
            base: '14px',
            lg: '16px',
            xl: '18px',
            '2xl': '22px',
            '3xl': '28px'
          }
        }
      });
      expect(result.fonts.sizes['2xl']).toBe('22px');
      expect(result.fonts.sizes['3xl']).toBe('28px');
    });

    it('omits 2xl/3xl from sizes when not provided', () => {
      const result = validateTheme({
        fonts: {
          family: 'Inter',
          sizes: { xs: '10px', sm: '12px', base: '14px', lg: '16px', xl: '18px' }
        }
      });
      expect(result.fonts.sizes['2xl']).toBeUndefined();
      expect(result.fonts.sizes['3xl']).toBeUndefined();
    });

    it('includes weights when provided', () => {
      const weights = { normal: 400, medium: 500, semibold: 600, bold: 700 };
      const result = validateTheme({
        fonts: {
          family: 'Inter',
          sizes: DEFAULT_THEME_VALUES.fonts.sizes,
          weights
        }
      });
      expect(result.fonts.weights).toEqual(weights);
    });

    it('omits weights when not provided', () => {
      const result = validateTheme({
        fonts: { family: 'Inter', sizes: DEFAULT_THEME_VALUES.fonts.sizes }
      });
      expect(result.fonts.weights).toBeUndefined();
    });

    it('includes lineHeights when provided', () => {
      const lineHeights = { tight: '1.2', normal: '1.5', relaxed: '1.8' };
      const result = validateTheme({
        fonts: {
          family: 'Inter',
          sizes: DEFAULT_THEME_VALUES.fonts.sizes,
          lineHeights
        }
      });
      expect(result.fonts.lineHeights).toEqual(lineHeights);
    });

    it('omits lineHeights when not provided', () => {
      const result = validateTheme({
        fonts: { family: 'Inter', sizes: DEFAULT_THEME_VALUES.fonts.sizes }
      });
      expect(result.fonts.lineHeights).toBeUndefined();
    });

    it('includes font sections when provided', () => {
      const sections = { queryEditor: { family: 'monospace', size: '13px' } };
      const result = validateTheme({
        fonts: {
          family: 'Inter',
          sizes: DEFAULT_THEME_VALUES.fonts.sizes,
          sections
        }
      });
      expect(result.fonts.sections).toEqual(sections);
    });

    it('omits font sections when not provided', () => {
      const result = validateTheme({
        fonts: { family: 'Inter', sizes: DEFAULT_THEME_VALUES.fonts.sizes }
      });
      expect(result.fonts.sections).toBeUndefined();
    });
  });

  describe('monaco configuration', () => {
    it('uses provided monaco config', () => {
      const monaco = { source: 'preset' as const, presetName: 'solarized-dark' };
      const result = validateTheme({ monaco });
      expect(result.monaco).toBe(monaco);
    });

    it('falls back to default monaco config when omitted', () => {
      const result = validateTheme({});
      expect(result.monaco).toBe(DEFAULT_THEME_VALUES.monaco);
    });
  });

  describe('palette pass-through', () => {
    it('preserves palette when provided', () => {
      const palette = { brand: '#00D474', background: '#18181c', foreground: '#e1e4e8' };
      const result = validateTheme({ palette });
      expect(result.palette).toBe(palette);
    });

    it('sets palette to undefined when omitted', () => {
      const result = validateTheme({});
      expect(result.palette).toBeUndefined();
    });
  });
});

describe('type colors of an older theme', () => {
  it('takes `interval` from its `date` and `other` from its `symbol`; its own values win', () => {
    const mongoTypes = { ...DEFAULT_THEME_VALUES.colors.mongoTypes } as Record<string, string>;
    delete mongoTypes['interval'];
    delete mongoTypes['other'];
    mongoTypes['date'] = '#123456';
    mongoTypes['symbol'] = '#abcdef';
    const theme = {
      ...DEFAULT_THEME_VALUES,
      colors: { ...DEFAULT_THEME_VALUES.colors, mongoTypes }
    } as ThemeConfig;
    const vars = themeToCSSVariables(theme);
    expect(vars['--color-mongo-type-interval']).toBe(vars['--color-mongo-type-date']);
    expect(vars['--color-mongo-type-other']).toBe(vars['--color-mongo-type-symbol']);
    const own = themeToCSSVariables({
      ...theme,
      colors: { ...theme.colors, mongoTypes: { ...mongoTypes, interval: '#00ff00' } }
    } as ThemeConfig);
    expect(own['--color-mongo-type-interval']).not.toBe(own['--color-mongo-type-date']);
  });
});

describe('a theme file with gaps and bad references', () => {
  it('a reference with the wrong shape falls back, and never takes another color', () => {
    const vars = themeToCSSVariables(
      makeTheme({
        colors: {
          ...makeTheme().colors,
          accent: { ref: '$root' },
          action: { ref: '$section.resultViewer' },
          info: { ref: 'xroot.primary' },
          selection: { ref: '$root.primary', opacity: 50 }
        }
      } as Partial<ThemeConfig>)
    );
    expect(vars['--color-accent']).not.toBe(vars['--color-primary']);
    expect(vars['--color-action']).not.toBe(vars['--color-primary']);
    // A reference with no `$` is no reference.
    expect(vars['--color-info']).not.toBe(vars['--color-primary']);
    // A good reference with an opacity, in percent, is the referenced color, faded.
    expect(vars['--color-selection']).toBe('rgba(0, 212, 116, 0.5)');
  });

  it('a reference to a section color that is not there falls back', () => {
    const vars = themeToCSSVariables(
      makeTheme({
        colors: {
          ...makeTheme().colors,
          sections: { indexes: { badge: '#123456' } },
          accent: { ref: '$section.indexes.missing' },
          action: { ref: '$section.indexes.badge' }
        }
      } as Partial<ThemeConfig>)
    );
    expect(vars['--color-action']).toBe('#123456');
    expect(vars['--color-accent']).not.toBe('#123456');
  });

  it('missing font sizes, weights and line heights take the defaults', () => {
    const theme = makeTheme();
    const vars = themeToCSSVariables({
      ...theme,
      fonts: {
        family: '',
        sizes: { base: '16px' } as ThemeConfig['fonts']['sizes'],
        weights: { bold: 800 } as NonNullable<ThemeConfig['fonts']['weights']>,
        lineHeights: { tight: '1.1' } as NonNullable<ThemeConfig['fonts']['lineHeights']>,
        sections: { editor: { weight: 0 }, grid: undefined } as never
      }
    });
    const defaults = DEFAULT_THEME_VALUES.fonts;
    expect(vars['--font-family']).toBe(defaults.family);
    expect(vars['--font-size-xs']).toBe(defaults.sizes.xs);
    expect(vars['--font-size-2xl']).toBe(defaults.sizes['2xl'] ?? '20px');
    expect(vars['--font-weight-bold']).toBe('800');
    expect(vars['--font-weight-normal']).toBe(String(defaults.weights?.normal ?? 400));
    expect(vars['--line-height-tight']).toBe('1.1');
    expect(vars['--line-height-relaxed']).toBe(defaults.lineHeights?.relaxed ?? '1.75');
    // A weight of 0 is written; a section with no fonts writes nothing.
    expect(vars['--font-section-editor-weight']).toBe('0');
    expect(Object.keys(vars).some((key) => key.startsWith('--font-section-grid'))).toBe(false);
  });
});
