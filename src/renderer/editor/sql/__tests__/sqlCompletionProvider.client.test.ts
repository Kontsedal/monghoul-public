import { completionList, type SqlCompletionEntry } from '@renderer/editor/sql/sqlCompletion';
import { type SqlItemKinds, toMonacoItems } from '@renderer/editor/sql/sqlCompletionProvider';
import { describe, expect, it } from 'vitest';

/** Monaco's item kinds and its snippet rule, as numbers. */
const KINDS: SqlItemKinds = {
  column: 3,
  alias: 4,
  cte: 21,
  relation: 5,
  schema: 8,
  keyword: 17,
  function: 1,
  value: 13,
  join: 27,
  text: 18,
  snippet: 4
};
const range = { startLineNumber: 1, endLineNumber: 1, startColumn: 1, endColumn: 1 };
const options = { range, quoted: false, quote: '"' as const, typed: '', kinds: KINDS };

const ENTRIES: SqlCompletionEntry[] = [
  {
    label: 'orders o ON o.customer_id = c.id',
    insertText: 'orders ${1:o} ON ${1:o}.customer_id = c.id',
    kind: 'join',
    snippet: true,
    doc: 'A key'
  },
  { label: 'id', insertText: 'id', kind: 'column', detail: 'bigint', description: 'o · PK' },
  { label: 'now', insertText: 'now()', kind: 'function' },
  { label: 'SELECT', insertText: 'SELECT', kind: 'keyword' }
];

describe('toMonacoItems', () => {
  it('maps the kinds, the snippet rule, the details and the list order', () => {
    const { suggestions } = toMonacoItems({ entries: ENTRIES, incomplete: false }, options);
    expect(suggestions.map((item) => [item.kind, item.sortText])).toEqual([
      [27, '000'],
      [3, '001'],
      [1, '002'],
      [17, '003']
    ]);
    expect(suggestions[0]).toMatchObject({ insertTextRules: 4, documentation: 'A key' });
    expect(suggestions[1]).not.toHaveProperty('insertTextRules');
    expect(suggestions[1]?.label).toEqual({
      label: 'id',
      detail: ' bigint',
      description: 'o · PK'
    });
  });

  it('a quoted span keeps names only, quoted, filtered by the quote and the name', () => {
    const { suggestions } = toMonacoItems(
      { entries: ENTRIES, incomplete: false },
      { ...options, quoted: true }
    );
    expect(suggestions.map((item) => [item.insertText, item.filterText])).toEqual([
      ['"id"', '"id']
    ]);
  });

  it('an incomplete list ends with the item that keeps the typed text', () => {
    const { suggestions, incomplete } = toMonacoItems(
      { entries: [], incomplete: true },
      { ...options, typed: 'ord' }
    );
    expect(incomplete).toBe(true);
    expect(suggestions).toEqual([
      expect.objectContaining({ kind: 18, insertText: 'ord', filterText: 'ord', sortText: '999' })
    ]);
  });
});

describe('the rank of an entry', () => {
  const labels = (entries: SqlCompletionEntry[], word = '') =>
    completionList({ entries, incomplete: false }, word, true).entries.map((entry) => entry.label);

  it("sorts by kind, and an entry's own rank wins over its kind's", () => {
    const entries: SqlCompletionEntry[] = [
      { label: 'SELECT', insertText: 'SELECT', kind: 'keyword' },
      { label: 'orders', insertText: 'orders', kind: 'relation' },
      { label: 'now', insertText: 'now()', kind: 'function' },
      { label: 'o', insertText: 'o', kind: 'alias' },
      { label: 'true', insertText: 'true', kind: 'value' },
      { label: 'id', insertText: 'id', kind: 'column' },
      { label: 'join', insertText: 'j', kind: 'join', rank: -2 }
    ];
    expect(labels(entries)).toEqual(['join', 'id', 'true', 'o', 'now', 'orders', 'SELECT']);
    expect(
      labels([...entries, { label: 'WHERE', insertText: 'WHERE', kind: 'keyword', rank: -5 }])[0]
    ).toBe('WHERE');
  });

  it('a prefix match beats a contains match at any rank; equal ranks keep the input order', () => {
    const entries: SqlCompletionEntry[] = [
      { label: 'order_id', insertText: 'order_id', kind: 'column' },
      { label: 'id', insertText: 'id', kind: 'column' },
      { label: 'ID_KEYWORD', insertText: 'ID_KEYWORD', kind: 'keyword' }
    ];
    expect(labels(entries, 'id')).toEqual(['id', 'ID_KEYWORD', 'order_id']);
    expect(labels(entries.slice(0, 2))).toEqual(['order_id', 'id']);
  });
});
