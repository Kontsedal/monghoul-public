import { loader } from '@monaco-editor/react';
import { remeasureWhenFontsLoad } from '@renderer/editor/fontRemeasure';
import { shouldSuppressMonacoError } from '@renderer/editor/monacoErrorFilter';
import { claimEscapeWhileWidgetOpen } from '@renderer/editor/widgetEscapeClaim';
import * as monaco from 'monaco-editor';
import { typescript } from 'monaco-editor';

/**
 * Point `@monaco-editor/react` at the bundled Monaco, at module scope. The loader fetches Monaco
 * from a CDN unless `loader.config({ monaco })` runs first, and the app works offline. Every
 * component that can mount Monaco imports `useMonacoEditor`, which imports this module, so the
 * config is in place before any `loader.init()`, without making the shell wait for Monaco.
 */
loader.config({ monaco });

/**
 * Turn the built-in JavaScript diagnostics off, at module scope, so no mount order decides it. In
 * `monaco-editor` `languages.typescript` is permanently `undefined` (the services are
 * top-level exports; the type is `@deprecated`), so this uses the top-level `typescript`. Without
 * it every multi-key stage body gets a red squiggle: Monaco parses `{ a: 1, b: 2 }` as a labelled
 * statement. Nothing in the app wants JavaScript diagnostics.
 */
typescript.javascriptDefaults.setDiagnosticsOptions({
  noSemanticValidation: true,
  noSyntaxValidation: true,
  // `noSuggestionDiagnostics` is the third one and it is not optional here. With only the two
  // above, a two-key stage body still gets two `Unused label.` markers at Hint severity — no red
  // underline, but a real marker the editor draws a dotted line under. A labelled
  // statement is what Monaco thinks the body IS, so the suggestion channel reports on it too.
  noSuggestionDiagnostics: true
});
typescript.javascriptDefaults.setCompilerOptions({
  noLib: true,
  allowNonTsExtensions: true
});

/**
 * Let Escape close an open Monaco widget before the modal around the editor, AT MODULE SCOPE, for
 * the same reason as the two settings above. Every editor this Monaco instance creates goes
 * through here, including the two sides of a diff editor, which no surface's `onMount` sees.
 * See `editor/widgetEscapeClaim.ts`.
 */
monaco.editor.onDidCreateEditor(claimEscapeWhileWidgetOpen);

/**
 * Resolves once Monaco is configured — which, since the line above runs at import time, is
 * immediately. It is a promise so that `app.tsx`, whose only purpose in calling it is to force
 * this module to evaluate at idle, reads as intent rather than as a bare import for its side
 * effects.
 *
 * **Do not gate a render on it.** An `isReady` state flipped in an effect would make every surface
 * draw an empty box for one frame to learn a fact that was settled the moment this module was
 * evaluated.
 */
export function initializeMonaco(): Promise<void> {
  return Promise.resolve();
}

/**
 * Load the tokenizers of the languages this app shows, at idle. Monaco imports a language's
 * tokenizer when the first model of that language is created, so the first JSON viewer and query
 * tab would paint grey and then repaint. Creating an empty model triggers the import
 * (`requestRichLanguageFeatures`); it is disposed at once.
 */
export function warmMonacoLanguages(): void {
  for (const language of ['json', 'javascript', 'typescript', 'markdown']) {
    try {
      monaco.editor.createModel('', language).dispose();
    } catch {
      // A warm that fails must be a no-op. The real editor creates its own model either way.
    }
  }
}

if (typeof window !== 'undefined') {
  remeasureWhenFontsLoad(document.fonts, () => monaco.editor.remeasureFonts());

  // Catch Monaco disposal errors that fire from pending animation frames after
  // an editor has been disposed (e.g., during tab or stage drag-and-drop reordering).
  // These are harmless — the editor is being recreated anyway.
  //
  // The predicate lives in `monacoErrorFilter.ts` and consults the STACK, because two of the three
  // messages are generic enough for any code to produce.
  window.addEventListener('error', (event) => {
    const msg = event.error?.message || event.message || '';
    if (shouldSuppressMonacoError(msg, event.error?.stack)) {
      event.preventDefault();
    }
  });
}

export { monaco };
