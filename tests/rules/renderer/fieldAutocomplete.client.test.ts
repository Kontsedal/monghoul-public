import { rendererFiles } from '@tests/helpers/client/sourceText';
import { type SourceFile, sampleSource } from '@tests/helpers/sourceCode';
import { describe, expect, it } from 'vitest';

/**
 * A text field in the app shows no list of past entries. The webview keeps what a person typed
 * in a field and offers it again under the field, over the app's own suggestions. Each `<input>`
 * and `<textarea>` that takes text sets `autoComplete="off"`; `Input`, `Textarea` and
 * `SearchInput` set it for their callers. On Windows the host also turns WebView2's autofill off
 * (`src-tauri/src/lib.rs`), because Chromium can fill a field that says `off`.
 *
 * A checkbox, radio, range, color, file or hidden input takes no typed text and is not checked.
 */

const NO_TEXT = new Set(['checkbox', 'radio', 'range', 'color', 'file', 'hidden']);

/**
 * Files whose one field takes its attributes from a spread and no text, with the reason. The
 * task-list box of a rendered Markdown file: react-markdown passes `type="checkbox"`.
 */
const SPREAD_EXEMPT = ['src/renderer/features/markdownViewer/markdownViewer.view.tsx'];

/** Each `<input>` and `<textarea>` element of the parse, with its line and attribute names. */
function fields(file: SourceFile) {
  return [...file.nodes()]
    .filter(
      (node) =>
        node.type === 'JSXOpeningElement' &&
        ['input', 'textarea'].includes((node.name as { name?: string })?.name ?? '')
    )
    .map((node) => {
      const attributes = (node.attributes as any[]) ?? [];
      const named = attributes.filter((each) => each.type === 'JSXAttribute');
      const type = named.find((each) => each.name?.name === 'type')?.value?.value as
        | string
        | undefined;
      return {
        line: file.lineOf(node.start),
        names: named.map((each) => each.name?.name as string),
        spread: attributes.some((each) => each.type === 'JSXSpreadAttribute'),
        takesText: type === undefined || !NO_TEXT.has(type)
      };
    });
}

/** The fields of a file that take text and set no `autoComplete`, by line. */
const missing = (file: SourceFile) =>
  fields(file)
    .filter((field) => field.takesText && !field.names.includes('autoComplete'))
    .filter((field) => !(field.spread && SPREAD_EXEMPT.includes(file.name)))
    .map((field) => `${file.name}:${field.line}`);

const tsx = rendererFiles().filter((file) => file.name.endsWith('.tsx'));

describe('a text field shows no list of past entries', () => {
  it('every text input and textarea sets autoComplete', () => {
    expect(tsx.flatMap(missing)).toEqual([]);
  });

  it('the control: the scan finds the fields it means to check', () => {
    // A scan that finds nothing passes for the wrong reason.
    const withFields = tsx.filter((file) => fields(file).length > 0).map((file) => file.name);
    expect(withFields).toContain('src/renderer/primitives/form/input/index.tsx');
    expect(withFields).toContain('src/renderer/results/grid/inCellEditor.tsx');
    expect(withFields.length).toBeGreaterThan(10);
    for (const exempt of SPREAD_EXEMPT) expect(withFields).toContain(exempt);
  });

  it('the check catches a field with no autoComplete, and skips a checkbox and a comment', () => {
    const planted = sampleSource(
      'src/renderer/features/x.tsx',
      [
        '// <input value={a} />',
        'const a = <input value={a} />;',
        'const b = <textarea autoComplete="off" />;',
        'const c = <input type="checkbox" />;'
      ].join('\n')
    );
    expect(missing(planted)).toEqual(['src/renderer/features/x.tsx:2']);
  });
});
