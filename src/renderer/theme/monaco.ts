/** The app theme on Monaco: its theme, its SQL token colours and its fonts. */

import type * as monaco from 'monaco-editor';
import { compositeOver } from './colorMath';
import { colorToRgba } from './colors';
import type { ThemeConfig } from './types';

/** Font options from the theme; a call site's value wins. */
export interface MonacoFontOverrides {
  fontFamily?: string;
  fontSize?: number;
  lineHeight?: number;
}

/** Two colour strings that paint the same pixel. `false` when either one does not parse. */
function sameColor(a: string, b: string): boolean {
  const x = colorToRgba(a);
  const y = colorToRgba(b);
  return !!x && !!y && x.r === y.r && x.g === y.g && x.b === y.b && x.a === y.a;
}

/**
 * The current-line band, halfway between the editor and toolbar grounds, so the first line does not
 * read as more toolbar; a user theme using the toolbar ground has it replaced.
 */
export function currentLineBackground(
  background: string,
  foreground: string,
  toolbar: string
): string {
  if (!sameColor(background, toolbar) && colorToRgba(toolbar)) {
    return compositeOver(toolbar, 0.5, background);
  }
  return compositeOver(foreground, 0.04, background);
}

/**
 * SQL tokens and the generic token whose colour each takes: Monaco's base themes colour `.sql`
 * tokens themselves and a longer token wins. The third field is the fallback colour.
 */
const SQL_TOKENS: ReadonlyArray<
  readonly [sql: string, generic: string, fallback?: 'base-string' | 'foreground']
> = [
  ['string.sql', 'string', 'base-string'],
  ['operator.sql', 'operator', 'foreground'],
  ['predefined.sql', 'function', 'foreground'],
  ['keyword.sql', 'keyword'],
  ['number.sql', 'number'],
  ['comment.sql', 'comment']
];

/** The `string` rule of each Monaco base theme (`standalone/common/themes.js`). */
const BASE_STRING: Record<monaco.editor.BuiltinTheme, string> = {
  vs: 'A31515',
  'vs-dark': 'CE9178',
  'hc-black': 'CE9178',
  'hc-light': 'A31515'
};

/** The `.sql` rules a theme needs; its own `.sql` rules are kept. */
export function sqlTokenRules(
  rules: readonly monaco.editor.ITokenThemeRule[],
  base: monaco.editor.BuiltinTheme,
  foreground: string | undefined
): monaco.editor.ITokenThemeRule[] {
  const named = new Map(rules.map((rule) => [rule.token, rule]));
  // Any colour the document resolves, as Monaco's hash-less hex.
  const rgba = foreground ? colorToRgba(foreground) : null;
  const editorForeground = rgba
    ? [rgba.r, rgba.g, rgba.b].map((part) => part.toString(16).padStart(2, '0')).join('')
    : undefined;
  const added: monaco.editor.ITokenThemeRule[] = [];
  for (const [sql, generic, fallback] of SQL_TOKENS) {
    if (named.has(sql)) continue;
    const source = named.get(generic);
    const color = fallback === 'base-string' ? BASE_STRING[base] : editorForeground;
    if (source) added.push({ ...source, token: sql });
    else if (fallback && color) added.push({ token: sql, foreground: color });
  }
  return added;
}

function generateMonacoTheme(themeConfig: ThemeConfig): monaco.editor.IStandaloneThemeData {
  const custom = themeConfig.monaco.custom || {
    base: 'vs-dark' as const,
    inherit: true,
    rules: [],
    colors: {}
  };

  return {
    base: custom.base || 'vs-dark',
    inherit: custom.inherit !== undefined ? custom.inherit : true,
    rules: custom.rules || [],
    // A copy, because `registerMonacoTheme` writes the synced colours and the derived current
    // line into it. Without the copy they land in the theme itself: in a built-in theme's module
    // object, and from there in every theme the editor starts from it.
    colors: { ...custom.colors }
  };
}

/**
 * Define the theme synchronously: the editor sets it in the same tick, and an unknown name paints
 * the light built-in first.
 */
export function registerMonacoTheme(
  themeId: string,
  themeConfig: ThemeConfig,
  monacoInstance: typeof monaco
): void {
  // Always re-define — Monaco's defineTheme is idempotent and cheap.
  // This avoids stale themes when the same themeId is reused after a theme edit.
  try {
    const monacoTheme = generateMonacoTheme(themeConfig);

    // Always sync the cursor and editor colours with the app theme, read off the resolved CSS
    // variables, so a Monaco theme that disagrees with the app's background and foreground cannot
    // leave an invisible cursor (white on white).
    if (!monacoTheme.colors) monacoTheme.colors = {};
    const root = document.documentElement;
    const resolvedFg = root.style.getPropertyValue('--color-foreground').trim();
    const resolvedBg = root.style.getPropertyValue('--color-background').trim();
    if (resolvedFg) {
      monacoTheme.colors['editorCursor.foreground'] = resolvedFg;
      monacoTheme.colors['editor.foreground'] = resolvedFg;
    }
    if (resolvedBg) {
      monacoTheme.colors['editor.background'] = resolvedBg;
    }
    // The current line. A theme's own value is kept, unless it is the tab toolbar's ground.
    const resolvedToolbar = root.style.getPropertyValue('--color-background-secondary').trim();
    const lineHighlight = monacoTheme.colors['editor.lineHighlightBackground'];
    if (resolvedBg && resolvedFg && (!lineHighlight || sameColor(lineHighlight, resolvedToolbar))) {
      monacoTheme.colors['editor.lineHighlightBackground'] = currentLineBackground(
        resolvedBg,
        resolvedFg,
        resolvedToolbar
      );
    }
    // After the theme's own rules, so a theme's generic colour reaches SQL.
    monacoTheme.rules = [
      ...monacoTheme.rules,
      ...sqlTokenRules(monacoTheme.rules, monacoTheme.base, monacoTheme.colors['editor.foreground'])
    ];

    monacoInstance.editor.defineTheme(themeId, monacoTheme);
  } catch (error) {
    console.error(`Failed to register Monaco theme ${themeId}:`, error);
    const isLight = themeConfig.monaco.custom?.base === 'vs';
    monacoInstance.editor.defineTheme(themeId, {
      base: isLight ? 'vs' : 'vs-dark',
      inherit: true,
      rules: [],
      colors: {
        'editor.background': isLight ? '#fafbfc' : '#141414',
        'editor.foreground': isLight ? '#1a2332' : '#E5E7EB',
        'editorCursor.foreground': isLight ? '#1a2332' : '#E5E7EB'
      }
    });
  }
}

/** 1.5 times the font size; Monaco's own default differs by platform. */
export const SIZE_DERIVED_LINE_HEIGHT = 1.5;

/**
 * Spread into `options`, not `onMount`, or the editor paints in the default font first. The
 * stability options keep the cursor aligned with a variable font; `overrides` wins.
 */
export function monacoFontOptions(
  themeConfig: ThemeConfig,
  overrides?: MonacoFontOverrides
): monaco.editor.IEditorOptions {
  const themeFont = themeConfig.monaco.custom?.font;
  const family = overrides?.fontFamily ?? themeFont?.family;
  const size = overrides?.fontSize ?? themeFont?.size;
  const lineHeight =
    overrides?.lineHeight ??
    (overrides?.fontSize !== undefined ? SIZE_DERIVED_LINE_HEIGHT : themeFont?.lineHeight);

  return {
    fontWeight: '400',
    fontVariations: false,
    disableMonospaceOptimizations: true,
    fontLigatures: false,
    ...(family !== undefined && { fontFamily: family }),
    ...(size !== undefined && { fontSize: size }),
    ...(lineHeight !== undefined && { lineHeight })
  };
}

/** For a live editor only; on mount it would override each surface's own size. */
export function applyMonacoFontSettings(
  editor: monaco.editor.IStandaloneCodeEditor,
  themeConfig: ThemeConfig,
  overrides?: MonacoFontOverrides
): void {
  editor.updateOptions(monacoFontOptions(themeConfig, overrides));
}
