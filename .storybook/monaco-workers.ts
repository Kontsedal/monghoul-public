/**
 * Monaco's web workers, wired up for Storybook. The app gets them from
 * `vite-plugin-monaco-editor-esm`, which serves `/monacoeditorwork/` and injects
 * `MonacoEnvironment` into `index.html`; Storybook's `iframe.html` has neither. Without the
 * TypeScript worker the editor still paints but completion never answers and the "IntelliSense
 * loading…" badge stays; without the editor worker `computeDiff` never settles and the Document
 * Diff shows no changes (`.wiki/pitfalls/monaco-editor-worker-not-bundled.md`). Vite's `?worker`
 * suffix bundles each worker and returns a constructor, so no fixed URL is needed.
 */

import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker';
import JsonWorker from 'monaco-editor/language/json/json.worker.js?worker';
import TsWorker from 'monaco-editor/language/typescript/ts.worker.js?worker';

declare global {
  interface Window {
    MonacoEnvironment?: { getWorker: (moduleId: string, label: string) => Worker };
  }
}

export function installMonacoWorkers(): void {
  window.MonacoEnvironment = {
    getWorker(_moduleId, label) {
      if (label === 'typescript' || label === 'javascript') return new TsWorker();
      if (label === 'json') return new JsonWorker();
      return new EditorWorker();
    }
  };
}
