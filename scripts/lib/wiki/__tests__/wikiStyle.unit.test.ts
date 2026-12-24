import { describe, expect, it } from 'bun:test';
import { styleText } from '../wikiStyle';

/** The kinds `styleText` reports for a page's text, in order. */
const kinds = (text: string) => styleText(text).findings.map((f) => f.kind);

const COVERED = '---\ntitle: A page\ntype: module\ncovers:\n  - src/sidecar/app.ts\n---\n\n';

describe('wiki:style', () => {
  it('ends a sentence at each list item, so items with no full stop are not one long sentence', () => {
    const items = Array.from({ length: 8 }, (_, i) => `- item ${i} has five words`).join('\n');
    expect(kinds(items)).toEqual([]);
    // The same words in one paragraph are one sentence of 40 words.
    const paragraph = Array.from({ length: 8 }, (_, i) => `item ${i} has five words`).join(' ');
    expect(kinds(`${paragraph}.`)).toEqual(['long-sentence']);
  });

  it('reads a link or a bold term that starts a list item, and its dash, as a label', () => {
    expect(kinds('- [flows/run](flows/run.md) — the run, from the button to the result.')).toEqual(
      []
    );
    expect(kinds('- **Run** — the run, from the button to the result.')).toEqual([]);
    expect(kinds('- The run ends — the result shows.')).toEqual(['em-dash']);
  });

  it('ends a sentence at a full stop inside bold, and after a number', () => {
    const words = (n: number) => Array.from({ length: n }, (_, i) => `w${i}`).join(' ');
    expect(kinds(`**${words(20)}.** ${words(20)}.`)).toEqual([]);
    expect(kinds(`${words(20)} at 3.55:1. ${words(20)}.`)).toEqual([]);
    expect(kinds(`${words(20)} on 2026-09-19. ${words(20)}.`)).toEqual([]);
  });

  it('counts an aside in brackets, but not a bracket that only cites code, a file or a date', () => {
    expect(kinds('The pool (`connectionPool.ts`) closes the client (`close`, `destroy`).')).toEqual(
      []
    );
    expect(kinds('It ran once (checked 2026-12-19) and failed (the port was closed).')).toEqual([
      'stacked-brackets'
    ]);
    expect(kinds('Counted (2026-12-19) and named (`a` and `b`) in one place.')).toEqual([]);
  });

  it('reports a slash between words, but not between two code names', () => {
    expect(kinds('The `.wal` / `.shm` siblings stay.')).toEqual([]);
    expect(kinds('Copy / delete the rows.')).toEqual(['slash-or']);
    expect(kinds('The `find` / delete pair.')).toEqual(['slash-or']);
  });

  it('reads a sentence that starts with Never or Always as an instruction', () => {
    expect(kinds('Never put a secret in a log.')).toEqual([]);
    expect(kinds('**Always** close the client.')).toEqual([]);
    expect(kinds('A secret is never logged.')).toEqual(['lazy-extreme']);
  });

  it('takes always and never on a page with covers as checked against them', () => {
    expect(kinds(`${COVERED}A secret is never logged, and it always closes.\n`)).toEqual([]);
    // A claim about people still names where it was checked.
    expect(kinds(`${COVERED}Nobody reads the file.\n`)).toEqual(['lazy-extreme']);
    expect(kinds('---\ntitle: A guide\ntype: guide\n---\n\nA secret is never logged.\n')).toEqual([
      'lazy-extreme'
    ]);
  });
});
