---
title: Monaco paints before its theme and its tokenizer exist, so define the theme synchronously and warm the languages
type: pitfall
covers:
  - src/renderer/theme/monaco.ts @1b79d0347b84
  - src/renderer/editor/useMonacoEditor.ts @145a66f781a2
  - src/renderer/editor/monacoSetup.ts @42a94ff41cad
  - src/renderer/theme/__tests__/monaco.client.test.ts @e508066c3545
  - src/renderer/editor/fontRemeasure.ts @251f3728f980
edges:
  - {type: related, target: monaco-language-services-moved.md}
  - {type: related, target: vite-monaco-optimize-chunk.md}
  - {type: related, target: ../modules/editor.md}
  - {type: related, target: ../modules/theme.md}
last_verified: 2026-12-24
confidence: high
---

# Monaco paints before its theme and its tokenizer exist

Monaco is the code editor. A flash of white, of another font or of grey text when an editor opens
comes from one of the rules below. Read this page before you change how an editor is created or
themed.

## The rules

1. **Define the theme synchronously, inside `beforeMount`.** Anything that defers `defineTheme`,
   even by one microtask, makes the editor paint in Monaco's LIGHT built-in first.
2. **Put the font in the creation `options`.** A font written from `onMount` arrives after the first
   paint, so the text renders once in Monaco's default stack and again in yours.
3. **Warm the language tokenizers at idle.** They are a second lazy layer under the editor, and they
   colour the text one import later.
4. **Measure the fonts again when a web font arrives.** Monaco measures a font once, and the first
   editor asks before the font's file has loaded.

## Why rule 1

`@monaco-editor/react` creates the editor like this, with nothing awaited between the three
calls (`node_modules/@monaco-editor/react/dist/index.mjs`, the `Editor` component):

```js
beforeMount(monaco);
editor = monaco.editor.create(container, { model, automaticLayout: true, ...options });
monaco.editor.setTheme(themeProp);
```

Monaco answers an unknown theme name with the light built-in, not with an error and not with the
current theme:

```js
// monaco-editor/esm/vs/editor/standalone/browser/standaloneThemeService.js
setTheme(themeName) {
  let theme;
  if (this._knownThemes.has(themeName)) { theme = this._knownThemes.get(themeName); }
  else { theme = this._knownThemes.get(VS_LIGHT_THEME_NAME); }
  this._updateActualTheme(theme);
}
```

`defineTheme` does not repair it either. It refreshes only the theme that is already current,
and the editor is on `vs` at that moment:

```js
if (this._theme.themeName === themeName) { this.setTheme(themeName); }
```

So an `async registerMonacoTheme` shows a white editor that turns dark one effect later.

## Why rule 2

A font written from `onMount` through `updateOptions` has two effects:

- an editor with no `fontFamily` paints in Monaco's default monospace and then in the theme's font;
- the theme's size overwrites the size the surface asked for. `@monaco-editor/react` then puts the
  surface's size back on the next render, because it calls `updateOptions(options)` whenever the
  identity of the object changes. The size oscillates.

`monacoFontOptions(theme, overrides)` in `theme/monaco.ts` is the one place that builds the font.
`useMonacoEditor` returns its result as `fontOptions`. Spread that into the surface's `options`, and
pass the surface's own size to `useMonacoEditor` so a later theme change merges rather than
overwrites.

**An override that sets a size and no line height gets `lineHeight: 1.5`**
(`SIZE_DERIVED_LINE_HEIGHT`). Without that, 11px text keeps the theme's 20px rows. Monaco reads a
value under 8 as a multiple of the font size. Its own "derive it" value, `0`, gives 1.5 on macOS and
1.35 on Windows and Linux. So a viewer that sizes its box for 1.5 per line leaves blank space under
the last line on Windows.

## Why rule 3

A language's tokenizer is a separate lazy import, and the editor renders before it lands. For a
monarch language the factory is registered up front and resolved on demand:

```js
// monaco-editor/esm/vs/languages/definitions/_.contribution.js
languages.registerTokensProviderFactory(languageId, {
  create: async () => (await lazyLanguageLoader.load()).language
});
```

JSON takes the same shape through `languages/features/json/register.js`, whose `onLanguage`
handler imports `jsonMode.js` and calls `setupMode`. Until that import resolves, the text has no
tokens and renders in the plain foreground colour. So the first JSON viewer of a session shows
grey text that turns into syntax colours.

`warmMonacoLanguages()` in `monacoSetup.ts` moves that import to idle. It creates an empty model
per language and disposes it, because `TextModel`'s constructor calls
`requestRichLanguageFeatures` (`editor/common/model/textModel.js`), which is what fires
`onLanguage`. `app.tsx` calls it from `preWarmMonaco`.

## Why rule 4

A web font loads on first use, so Monaco's first measurement reads the first installed font of the
stack instead. That is Fira Code on one machine and Cascadia Code on another. Monaco keeps the
answer, and the line number column takes its width from it: 40px or 38px, where JetBrains Mono at
13px gives 39px. `remeasureWhenFontsLoad` in `editor/fontRemeasure.ts` calls Monaco's
`remeasureFonts` on each `loadingdone` event of `document.fonts`.

## How to tell it regressed

Reload, then open the cluster monitor without opening a query tab first, and expand an operation. A
white flash, a change of typeface, or a change of size after the text appears means that one of the
rules is broken. A rendered test cannot see any of it: happy-dom computes no layout and Monaco is
not loaded there. `src/renderer/theme/__tests__/monaco.client.test.ts` pins what a unit test can
reach: `defineTheme` is called before `registerMonacoTheme` returns, and a surface's size survives
with a derived line height.
