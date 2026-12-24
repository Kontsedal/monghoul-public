import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readRendererFile } from '@tests/helpers/client/sourceText';
import { sampleSource } from '@tests/helpers/sourceCode';
import { beforeAll, describe, expect, it } from 'vitest';

/**
 * The loaders of the JavaScript files the package's entry imports. The module runner loads an
 * entry's imports one after the other, and each waits for its own transform: the entry took 33 s
 * alone with a cold transform cache, and past the 60 s hook timeout under a full run's load. Loaded
 * together first, the entry then finds them loaded. The glob only names the files; a file loads
 * when its loader is called, and only the entry's own imports are called.
 */
function monacoEntryImports(): (() => Promise<unknown>)[] {
  const root = '/node_modules/monaco-editor/esm/vs/';
  const files = import.meta.glob('/node_modules/monaco-editor/esm/vs/**/*.js');
  const text = readFileSync(resolve(`.${root}index.js`), 'utf8');
  const imported = [...text.matchAll(/(?:from|import) '\.\/([^']+\.js)'/g)].map(
    (match) => `${root}${match[1]}`
  );
  return imported.flatMap((path) => (files[path] ? [files[path]] : []));
}

/**
 * `monaco-editor` keeps the language services off the `languages` namespace and on the
 * package's top level. The old accessor has no runtime value, but `editor.api.d.ts` still
 * declares it (as a `@deprecated` marker type), so reading it typechecks and lints clean. Two
 * call sites did, and both failed silently: the stage editor's `noSyntaxValidation` was never
 * applied, so every multi-key aggregation stage body carried a red squiggle, and the query
 * editor's readiness probe threw on its first line, so the badge never said "IntelliSense
 * ready".
 *
 * An optional chain reads that as "the contribution has not loaded yet" and retries. It will
 * never load. Nothing in the type system or the linter can say so, which is why this is a test.
 */
describe('monaco typescript namespace', () => {
  /**
   * Imported once, and with a timeout, because it is the whole editor: ~5 s on a warm cache and
   * longer when the suite is running 36 workers. This is the only test in the repo that loads
   * Monaco for real rather than mocking it, and the reason is that the defect being pinned is
   * invisible to every other kind of check.
   */
  let monaco: typeof import('monaco-editor');
  beforeAll(async () => {
    const loads = monacoEntryImports();
    // The entry's own imports were found: a new package layout would leave nothing to load.
    expect(loads.length).toBeGreaterThan(100);
    await Promise.all(loads.map((load) => load()));
    monaco = await import('monaco-editor');
  }, 60_000);

  it('is a top-level export with the defaults objects on it', () => {
    expect(monaco.typescript.javascriptDefaults).toBeDefined();
    expect(monaco.typescript.typescriptDefaults).toBeDefined();
    expect(monaco.typescript.getTypeScriptWorker).toBeTypeOf('function');
  });

  it('is NOT reachable through the languages namespace', () => {
    expect((monaco.languages as unknown as Record<string, unknown>)['typescript']).toBeUndefined();
  });

  /**
   * The parse blanks comments and strings, and deliberately: the files below EXPLAIN the dead
   * accessor by name, and a check that cannot tell an explanation from a call would push the
   * next author into deleting the explanation to get green.
   */
  const DEAD = /languages(\?)?\.typescript/;

  const CALLERS = [
    'editor/mongodb/stageEditor.tsx',
    'editor/mongodb/queryEditor.tsx',
    'editor/mongodb/useIntellisenseReadiness.ts',
    'editor/mongodb/typescriptDefaults.ts',
    'editor/monacoSetup.ts'
  ];

  it.each(CALLERS)('%s calls the top-level namespace, never languages.typescript', (file) => {
    expect(readRendererFile(file).bare).not.toMatch(DEAD);
  });

  it('the control: a caller reaches the top-level namespace, and the check sees a dead one', () => {
    const defaults = readRendererFile('editor/mongodb/typescriptDefaults.ts');
    expect(defaults.calls.some((name) => name.startsWith('typescript.typescriptDefaults.'))).toBe(
      true
    );
    const planted = sampleSource(
      'src/renderer/x.ts',
      '// monaco.languages.typescript is gone\nmonaco.languages?.typescript.typescriptDefaults;'
    );
    expect(planted.bare).toMatch(DEAD);
    expect(planted.bare.split('\n')[0]).not.toMatch(DEAD);
  });
});
