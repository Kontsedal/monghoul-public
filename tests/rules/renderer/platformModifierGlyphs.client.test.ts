import { readSource, readSources, type SourceFile, sampleSource } from '@tests/helpers/sourceCode';
import { describe, expect, it } from 'vitest';

/**
 * Apple's modifier glyphs are a PLATFORM detail, and Monghoul ships on three platforms.
 *
 * Four `title` strings had `⌘` typed straight into them — the aggregation builder's Undo and
 * Redo, the stage card's "run to this stage" and the editor's Format button — so a Windows or
 * Linux user was shown a key their keyboard does not have. Two of the four were worse than a
 * mislabel: `⌘⇧Z` had the symbols in the wrong order for macOS as well (Apple's order is
 * `⌃⌥⇧⌘`, so it reads `⇧⌘Z`), and the stage card's `⌘↵` named a shortcut that does not exist
 * on any platform — nothing in the aggregation builder listens for Enter at all.
 *
 * `formatChord` (`keybindings/chord.ts`) is the one place that turns a chord into text, and it
 * folds the canonical `mod` token to the platform-primary modifier. Anything a user reads should
 * come from it. This test greps rather than renders because the thing being protected is that
 * rule, and a rule is only real if breaking it fails somewhere.
 *
 * The scan reads the parsed code with its comments blanked: the glyphs appear in a lot of prose
 * (`⌘K`, `⌘↵`) and that is fine, because prose is not shown to anyone.
 */

/**
 * Glyph-carrying lines (after comment stripping) that are allowed, and how many each file has.
 *
 * The count matters as much as the path: allowlisting a filename alone lets a second, hardcoded
 * glyph in beside a legitimate one. Removing a site has to update this table too, which is the
 * point — a stale entry is how an allowlist stops describing the tree.
 */
const ALLOWED: Record<string, number> = {
  /** The formatter itself — these four pushes ARE the macOS branch every other site goes through. */
  'keybindings/chord.ts': 4,
  /** `isMac() ? '⌘' : 'Ctrl+'` — a platform branch, which is the correct shape, just written by hand. */
  'workspace/tabPanel/emptyTabState.tsx': 1,
  /** Same shape through `ctx.deps.platform.isMac()`, for the zoom tip. */
  'features/footer/components/zoom/zoom.controller.ts': 1,
  /** Storybook fixture data for the Menu's `shortcut` slot — never rendered in the app. */
  'components/menu/menu.stories.tsx': 5
};

const GLYPHS = /[⌘⌥⌃⇧]/;

/** The lines of the code that carry a glyph: comments blanked, strings kept. */
const glyphLines = (file: SourceFile) =>
  file.code.split('\n').filter((line) => GLYPHS.test(line)).length;

function scan(): Record<string, number> {
  const found: Record<string, number> = {};
  for (const file of readSources('src/renderer')) {
    const hits = glyphLines(file);
    if (hits > 0) found[file.name.slice('src/renderer/'.length)] = hits;
  }
  return found;
}

/** The literal chords a file hands to `formatChord`. */
const chordsOf = (file: SourceFile) =>
  file
    .callSites()
    .filter((site) => site.name === 'formatChord' && site.args[0]?.type === 'Literal')
    .map((site) => String(site.args[0]?.value));

describe('platform modifier glyphs', { timeout: 30_000 }, () => {
  it('appear only where a platform branch or the formatter puts them', () => {
    // The allowed sites are the control: the scan finds each of them, at its count.
    expect(scan()).toEqual(ALLOWED);
  });

  it('the scan counts a glyph in a string and skips one in a comment', () => {
    const planted = sampleSource(
      'src/renderer/x.tsx',
      "// Press ⌘K to open\nconst title = 'Undo (⌘Z)';\nconst c = <p title='⇧⌘Z' />;"
    );
    expect(glyphLines(planted)).toBe(2);
  });

  it('leaves the repaired sites building their hint from a chord', () => {
    const builder = readSource(
      'src/renderer/features/mongodbQuery/aggregationBuilder/builderHeader.tsx'
    );
    expect(chordsOf(builder)).toEqual(expect.arrayContaining(['mod+KeyZ', 'mod+shift+KeyZ']));
    // The Format button reads `editor.format`'s own default rather than restating it.
    const editor = readSource('src/renderer/editor/formatButton.tsx');
    expect(editor.code).toContain("COMMAND_MAP['editor.format'].defaultKeys[0]");
  });
});
