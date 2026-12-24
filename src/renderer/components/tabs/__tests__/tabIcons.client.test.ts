import { TAB_ICON, tabIconFor } from '@renderer/components/tabs/tabIcons';
import { SURFACE_VIEWS } from '@renderer/workspace/surfaces/surfacePresentation';
import { readRendererFile } from '@tests/helpers/client/sourceText';
import { readSources, type SourceFile, sampleSource } from '@tests/helpers/sourceCode';
import { MdTab } from 'react-icons/md';
import { describe, expect, it } from 'vitest';

/**
 * One table of tab glyphs, and the rule that everything drawing one reads it.
 *
 * Two tables that drift apart show one tab type as two different things, depending on which
 * surface draws it, and leave some tab types with no glyph at all.
 *
 * `Record<TabType, IconType>` is the first half of the gate and it costs nothing: a sixth tab type
 * fails to compile until it has a glyph. This file is the second half, which a type cannot state.
 */

/** Every file that draws a tab's type glyph. A new one belongs here. */
const READERS = [
  'workspace/tabPanel/tabPanel.view.tsx',
  'features/commandPalette/commandPalette.view.tsx',
  'components/tabs/tabDragPreview.tsx'
];

describe('TAB_ICON', { timeout: 30_000 }, () => {
  it('covers every surface the presentation registry renders', () => {
    // Read out of the registry rather than listed here, the same way `tabToolbar.client.test.tsx` does
    // it: a seventh surface fails this until it has a glyph.
    const types = Object.keys(SURFACE_VIEWS);

    expect(types.length).toBeGreaterThan(0);
    expect(types.sort()).toEqual(Object.keys(TAB_ICON).sort());
  });

  /**
   * A tab type reaches a reader as a loose `string` twice over. A CLOSED tab's type comes back
   * from storage, and the STRIP's tabs come from the local workspace, which an older build can
   * open after a newer one wrote it. Both need an answer that is safe to render.
   */
  it('always returns a component, whatever string it is given', () => {
    expect(tabIconFor('query')).toBe(TAB_ICON.query);
    // An unknown type falls back rather than handing JSX an `undefined` component, which would
    // take the whole tab strip down.
    expect(tabIconFor('schema-designer')).toBe(MdTab);
    expect(tabIconFor(undefined)).toBe(MdTab);
    // Not a prototype lookup: `in` sees inherited keys, so the guard uses `Object.hasOwn`.
    expect(tabIconFor('toString')).toBe(MdTab);
    expect(tabIconFor('valueOf')).toBe(MdTab);
  });

  /** Every reader imports the shared table, so a second copy cannot drift from it. */
  it.each(READERS)('%s reads the shared table', (path) => {
    const specifiers = readRendererFile(path).imports.map((each) => each.specifier);
    expect(specifiers).toContain('@renderer/components/tabs/tabIcons');
  });

  /**
   * Every table keyed by tab type is typed by `TabType`, swept over the whole renderer.
   *
   * Over the whole renderer rather than over `READERS`, because `READERS` is hand-written, and a
   * hand-written list is what lets a glyph table become two. The sweep also catches a table such as
   * `commandPalette.preview.ts`'s `TAB_BADGE`, a tab type to display-name map at
   * `Record<string, string>` that nobody listed, and that would give a sixth tab type its raw
   * identifier as a label.
   *
   * `TabType` is the rule rather than "read `TAB_ICON`", because these tables hold different facts
   * and need not be one file. What they share is the thing that drifts: a `Record<string, …>` keyed
   * by tab type has no gate, and a `Record<TabType, …>` fails to compile the day a sixth type is
   * added.
   *
   * `case 'query':` is excluded. `TabContent`'s switch is the registry these are derived from, and
   * a switch is not a map.
   */
  it('has no tab-type table that a new tab type could slip past', () => {
    const offenders = readSources('src/renderer')
      .filter(untypedTable)
      .map((file) => file.name);
    expect(offenders).toEqual([]);
    // The control: the shared table is such a table, typed by `TabType`, and the scan sees it.
    expect(keysOf(readRendererFile('components/tabs/tabIcons.ts')).size).toBeGreaterThanOrEqual(3);
  });

  it('the sweep catches a string-keyed table of tab types, and skips a switch and a comment', () => {
    const keys = Object.keys(TAB_ICON).slice(0, 3);
    const table = keys.map((key) => `'${key}': 'x'`).join(', ');
    const planted = (text: string) => untypedTable(sampleSource('src/renderer/x.ts', text));
    expect(planted(`const LABEL: Record<string, string> = { ${table} };`)).toBe(true);
    expect(planted(`const LABEL: Record<TabType, string> = { ${table} };`)).toBe(false);
    expect(planted(`// const LABEL = { ${table} };\nexport {};`)).toBe(false);
    const cases = keys.map((key) => `case '${key}': return 1;`).join(' ');
    expect(planted(`function f(t: string) { switch (t) { ${cases} } return 0; }`)).toBe(false);
  });
});

/** The tab types a file keys an object by, in its code: `case 'query':` is a switch, not a map. */
function keysOf(file: SourceFile): Set<string> {
  const KEY = new RegExp(`(?<!case )'(${Object.keys(TAB_ICON).join('|')})'\\s*:`, 'g');
  return new Set([...file.code.matchAll(KEY)].map((m) => m[1] as string));
}

/** A table keyed by three tab types or more whose file types no table by `TabType`. */
const untypedTable = (file: SourceFile) =>
  keysOf(file).size >= 3 && !/Record<\s*TabType\s*,/.test(file.code);
