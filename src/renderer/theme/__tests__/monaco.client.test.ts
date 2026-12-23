/**
 * The two facts that stop a Monaco surface from visibly loading.
 *
 * `registerMonacoTheme` is synchronous, so `defineTheme` lands before `@monaco-editor/react`
 * creates the editor and asks Monaco for a theme by name. Monaco answers an unknown name with its
 * LIGHT built-in, so a late theme would paint the first editor of a session white and then dark.
 * The font goes into the options for the same reason: written from `onMount` it would be one paint
 * too late, and it would overwrite whatever size the surface had asked for.
 *
 * A DOM test cannot see either one. happy-dom computes no layout and Monaco is not loaded here,
 * so the assertions are about the two functions the surfaces build their options from.
 */

import { applyMonacoFontSettings, monacoFontOptions, registerMonacoTheme } from '@renderer/theme';
import { contrastRatio } from '@renderer/theme/colors';
import { currentLineBackground, sqlTokenRules } from '@renderer/theme/monaco';
import { applyThemeToDocument } from '@renderer/theme/resolver';
import { DEFAULT_THEME_VALUES, getBuiltInThemes } from '@shared/theme/defaults';
import type { ThemeConfig } from '@shared/theme/types';
import { afterEach, describe, expect, it, vi } from 'vitest';

type MonacoStub = Parameters<typeof registerMonacoTheme>[2];

function monacoStub(): { instance: MonacoStub; defineTheme: ReturnType<typeof vi.fn> } {
  const defineTheme = vi.fn();
  return { instance: { editor: { defineTheme } } as unknown as MonacoStub, defineTheme };
}

const themeWithFont = (font: { family?: string; size?: number; lineHeight?: number }) =>
  ({
    ...DEFAULT_THEME_VALUES,
    monaco: {
      source: 'custom',
      custom: { base: 'vs-dark', inherit: true, rules: [], colors: {}, font }
    }
  }) as ThemeConfig;

describe('registerMonacoTheme', () => {
  it('defines the theme before it returns', () => {
    const { instance, defineTheme } = monacoStub();

    registerMonacoTheme('theme-monghoul-dark', DEFAULT_THEME_VALUES, instance);

    // Synchronously, with nothing awaited. `@monaco-editor/react` calls `beforeMount`,
    // `editor.create` and `setTheme` in one block, so a deferred `defineTheme` is a light flash.
    expect(defineTheme).toHaveBeenCalledTimes(1);
    expect(defineTheme.mock.calls[0]?.[0]).toBe('theme-monghoul-dark');
  });

  it('carries the theme base and rules through', () => {
    const { instance, defineTheme } = monacoStub();

    registerMonacoTheme('theme-x', DEFAULT_THEME_VALUES, instance);

    expect(defineTheme.mock.calls[0]?.[1]).toMatchObject({
      base: DEFAULT_THEME_VALUES.monaco.custom?.base,
      inherit: true
    });
  });
});

/**
 * The current-line band. It must not be the theme's `backgroundSecondary`, which is the tab
 * toolbar's ground: the query editor's first line sits under that toolbar, so the band would read
 * as 20 more pixels of toolbar.
 */
describe('registerMonacoTheme — the current line', () => {
  afterEach(() => {
    document.documentElement.style.cssText = '';
  });

  /** The colours `defineTheme` was given, after the theme was painted on the document. */
  function editorColors(theme: ThemeConfig): Record<string, string> {
    applyThemeToDocument(theme);
    const { instance, defineTheme } = monacoStub();
    registerMonacoTheme(`theme-${theme.id}`, theme, instance);
    const [, defined] = defineTheme.mock.calls[0] as [string, { colors: Record<string, string> }];
    return defined.colors;
  }

  const css = (name: string) => document.documentElement.style.getPropertyValue(name).trim();

  it.each(getBuiltInThemes().map((theme) => [theme.id, theme] as const))(
    '%s: never paints the current line in the toolbar ground',
    (_id, theme) => {
      const line = editorColors(theme)['editor.lineHighlightBackground'] as string;
      const ground = css('--color-background');
      const toolbar = css('--color-background-secondary');

      expect(line.toLowerCase()).not.toBe(toolbar.toLowerCase());
      // Still a band: off the editor's ground, and closer to it than the toolbar is.
      expect(contrastRatio(line, ground)).toBeGreaterThan(1.02);
      expect(contrastRatio(line, toolbar)).toBeGreaterThan(1.02);
      expect(contrastRatio(line, ground)).toBeLessThan(contrastRatio(toolbar, ground));
    }
  );

  // The value each one wrote was its own toolbar ground, which `registerMonacoTheme` replaces.
  // The case above registered every built-in first, so this also fails if registering one wrote
  // the derived band back into the module object.
  it.each(getBuiltInThemes().map((theme) => [theme.id, theme] as const))(
    '%s: names no current line, so the band is derived',
    (_id, theme) => {
      expect(theme.monaco.custom?.colors).not.toHaveProperty('editor.lineHighlightBackground');
    }
  );

  it('writes nothing into the theme it registers', () => {
    const theme = {
      ...DEFAULT_THEME_VALUES,
      monaco: {
        source: 'custom',
        custom: { base: 'vs-dark', inherit: true, rules: [], colors: {} }
      }
    } as ThemeConfig;

    expect(editorColors(theme)).toHaveProperty('editor.lineHighlightBackground');
    expect(theme.monaco.custom?.colors).toEqual({});
  });

  it("keeps a theme's own current line when it is not the toolbar ground", () => {
    const base = getBuiltInThemes()[0] as ThemeConfig;
    const custom = base.monaco.custom as NonNullable<ThemeConfig['monaco']['custom']>;
    const theme: ThemeConfig = {
      ...base,
      monaco: {
        ...base.monaco,
        custom: {
          ...custom,
          colors: { ...custom.colors, 'editor.lineHighlightBackground': '#ff000033' }
        }
      }
    };

    expect(editorColors(theme)['editor.lineHighlightBackground']).toBe('#ff000033');
  });

  it('derives the band when a theme names no current line', () => {
    const theme = {
      ...DEFAULT_THEME_VALUES,
      monaco: {
        source: 'custom',
        custom: { base: 'vs-dark', inherit: true, rules: [], colors: {} }
      }
    } as ThemeConfig;

    expect(editorColors(theme)['editor.lineHighlightBackground']).toBe(
      currentLineBackground(
        css('--color-background'),
        css('--color-foreground'),
        css('--color-background-secondary')
      )
    );
  });

  it('sits halfway between the two grounds', () => {
    expect(currentLineBackground('#18181c', '#e1e4e8', '#1f1f25')).toBe('#1c1c21');
  });

  it('mixes in the text colour when the two grounds are one colour', () => {
    const line = currentLineBackground('#18181c', '#e1e4e8', '#18181c');
    expect(line).not.toBe('#18181c');
    expect(contrastRatio(line, '#18181c')).toBeGreaterThan(1.02);
  });
});

describe('monacoFontOptions', () => {
  it('takes the family, size and line height from the theme', () => {
    expect(
      monacoFontOptions(themeWithFont({ family: 'JetBrains Mono', size: 13, lineHeight: 20 }))
    ).toMatchObject({ fontFamily: 'JetBrains Mono', fontSize: 13, lineHeight: 20 });
  });

  it('always pins the weight and the per-character measurement', () => {
    // A variable font measured by Monaco's canvas diverges from the DOM and offsets the cursor.
    expect(monacoFontOptions(DEFAULT_THEME_VALUES)).toMatchObject({
      fontWeight: '400',
      fontVariations: false,
      disableMonospaceOptimizations: true,
      fontLigatures: false
    });
  });

  it("lets a surface's own font size win over the theme", () => {
    const options = monacoFontOptions(
      themeWithFont({ family: 'JetBrains Mono', size: 13, lineHeight: 20 }),
      { fontSize: 11 }
    );

    expect(options.fontSize).toBe(11);
    expect(options.fontFamily).toBe('JetBrains Mono');
  });

  it('drops the theme line height when a surface sets only a size', () => {
    // Without this, 11px text keeps the theme's 20px rows and the cluster monitor's detail panel
    // reads double-spaced. The value is 1.5, a multiple of the size Monaco honours on
    // every platform. Its own `0` derives 1.35 on Windows, and the viewers size their box for 1.5.
    expect(
      monacoFontOptions(themeWithFont({ size: 13, lineHeight: 20 }), { fontSize: 11 }).lineHeight
    ).toBe(1.5);
  });

  it('keeps an explicit line height a surface asks for', () => {
    expect(
      monacoFontOptions(themeWithFont({ size: 13, lineHeight: 20 }), {
        fontSize: 14,
        lineHeight: 1.6
      }).lineHeight
    ).toBe(1.6);
  });

  it('omits what neither the theme nor the surface names', () => {
    const options = monacoFontOptions(themeWithFont({}));

    expect(options).not.toHaveProperty('fontFamily');
    expect(options).not.toHaveProperty('fontSize');
    expect(options).not.toHaveProperty('lineHeight');
  });
});

describe('applyMonacoFontSettings', () => {
  it('writes the same options a surface is created with', () => {
    const updateOptions = vi.fn();
    const theme = themeWithFont({ family: 'JetBrains Mono', size: 13, lineHeight: 20 });

    applyMonacoFontSettings(
      { updateOptions } as unknown as Parameters<typeof applyMonacoFontSettings>[0],
      theme,
      { fontSize: 12 }
    );

    expect(updateOptions).toHaveBeenCalledWith(monacoFontOptions(theme, { fontSize: 12 }));
  });
});

/**
 * A SQL token takes the colour the same token has in MongoDB's editor. Monaco's base themes write
 * `string.sql`, `operator.sql` and `predefined.sql`, and a longer token wins, so without these
 * rules a SQL string was red where a MongoDB string is the theme's string colour.
 */
describe('registerMonacoTheme — SQL tokens', () => {
  type Rule = { token: string; foreground?: string; fontStyle?: string };

  afterEach(() => {
    document.documentElement.style.cssText = '';
  });

  function definedRules(theme: ThemeConfig): Rule[] {
    applyThemeToDocument(theme);
    const { instance, defineTheme } = monacoStub();
    registerMonacoTheme(`theme-${theme.id}`, theme, instance);
    return (defineTheme.mock.calls[0] as [string, { rules: Rule[] }])[1].rules;
  }

  /** The last rule for a token, which is the one Monaco paints with. */
  const last = (rules: Rule[], token: string) => rules.filter((r) => r.token === token).at(-1);

  it.each(getBuiltInThemes().map((theme) => [theme.id, theme] as const))(
    '%s: paints each SQL token in the colour of its generic token',
    (_id, theme) => {
      const rules = definedRules(theme);
      const pairs = [
        ['string.sql', 'string'],
        ['operator.sql', 'operator'],
        ['predefined.sql', 'function'],
        ['keyword.sql', 'keyword'],
        ['number.sql', 'number'],
        ['comment.sql', 'comment']
      ] as const;
      for (const [sql, generic] of pairs) {
        const own = last(rules, generic);
        expect(own, `${theme.id} names ${generic}`).toBeDefined();
        expect(last(rules, sql)).toMatchObject({
          foreground: own?.foreground,
          ...(own?.fontStyle && { fontStyle: own.fontStyle })
        });
      }
    }
  );

  it('gives a theme with no rules the base string colour and the editor foreground', () => {
    const theme = {
      ...DEFAULT_THEME_VALUES,
      monaco: { source: 'custom', custom: { base: 'vs', inherit: true, rules: [], colors: {} } }
    } as ThemeConfig;

    const rules = definedRules(theme);
    const foreground = document.documentElement.style
      .getPropertyValue('--color-foreground')
      .trim()
      .slice(1, 7);

    expect(last(rules, 'string.sql')?.foreground).toBe('A31515');
    expect(last(rules, 'operator.sql')?.foreground).toBe(foreground);
    expect(last(rules, 'predefined.sql')?.foreground).toBe(foreground);
    // Monaco's base writes no keyword, number or comment rule for SQL, so none is added.
    expect(last(rules, 'keyword.sql')).toBeUndefined();
  });

  it('takes an editor foreground in any colour form the document holds', () => {
    expect(sqlTokenRules([], 'vs-dark', 'rgb(225, 228, 232)')).toContainEqual({
      token: 'operator.sql',
      foreground: 'e1e4e8'
    });
    expect(sqlTokenRules([], 'vs-dark', '#E1E4E8')).toContainEqual({
      token: 'predefined.sql',
      foreground: 'e1e4e8'
    });
  });

  it("keeps a theme's own SQL rule and writes nothing into the theme", () => {
    const own = [
      { token: 'string', foreground: '112233' },
      { token: 'string.sql', foreground: '445566' }
    ];
    const theme = {
      ...DEFAULT_THEME_VALUES,
      monaco: {
        source: 'custom',
        custom: { base: 'vs-dark', inherit: true, rules: own, colors: {} }
      }
    } as ThemeConfig;

    const rules = definedRules(theme);

    expect(rules.filter((r) => r.token === 'string.sql')).toEqual([own[1]]);
    expect(theme.monaco.custom?.rules).toHaveLength(2);
  });
});
