import {
  CLICKHOUSE_KEYWORDS,
  clickhouseIdentifier,
  completionList,
  completionSpan,
  KEYWORD_ENTRIES,
  nameEntries,
  quotedEntry,
  SQL_COMPLETION_LIMIT,
  sqlIdentifier
} from '@renderer/editor/sql/sqlCompletion';
import { describe, expect, it } from 'vitest';

/**
 * The SQL completion's entries and list: names quoted when they must be, the ranking, and the
 * cut at 100 with the mark that more exist.
 */

describe('sqlIdentifier', () => {
  it('keeps a plain lower-case name bare', () => {
    expect(sqlIdentifier('orders')).toBe('orders');
    expect(sqlIdentifier('_tmp$1')).toBe('_tmp$1');
  });

  it('quotes reserved words, spaces, quotes, mixed case and a leading digit', () => {
    expect(sqlIdentifier('user')).toBe('"user"');
    expect(sqlIdentifier('order')).toBe('"order"');
    expect(sqlIdentifier('line items')).toBe('"line items"');
    expect(sqlIdentifier('say "hi"')).toBe('"say ""hi"""');
    expect(sqlIdentifier('CamelCase')).toBe('"CamelCase"');
    expect(sqlIdentifier('1st')).toBe('"1st"');
    expect(sqlIdentifier('café')).toBe('"café"');
  });
});

describe('completionList', () => {
  const source = {
    entries: [
      ...KEYWORD_ENTRIES,
      ...nameEntries('schema', [{ name: 'sales' }]),
      ...nameEntries('relation', [{ name: 'orders', detail: 'table' }, { name: 'Order Lines' }]),
      ...nameEntries('column', [{ name: 'order_id', detail: 'bigint' }])
    ],
    incomplete: false
  };

  it('puts prefix matches first, then columns, relations, schemas and keywords', () => {
    const list = completionList(source, 'or');
    expect(list.entries.map((entry) => entry.label)).toEqual([
      'order_id',
      'Order Lines',
      'orders',
      'OR',
      'ORDER'
    ]);
    // Labels that only contain the word. COALESCE is a function entry, not a keyword.
    expect(completionList(source, 'ale').entries.map((entry) => entry.label)).toEqual(['sales']);
    // A prefix match comes before a label that only contains the word, whatever its kind: the
    // keyword `ORDER` before the column `color`.
    const mixed = {
      entries: [...KEYWORD_ENTRIES, ...nameEntries('column', [{ name: 'color' }])],
      incomplete: false
    };
    expect(completionList(mixed, 'or').entries.map((entry) => entry.label)).toEqual([
      'OR',
      'ORDER',
      'color'
    ]);
    expect(list.entries[1]?.insertText).toBe('"Order Lines"');
    expect(list.incomplete).toBe(false);
  });

  it('cuts at 100 and says that more exist; a source with more rows says so too', () => {
    const many = {
      entries: nameEntries(
        'relation',
        Array.from({ length: 150 }, (_, i) => ({ name: `t${String(i).padStart(3, '0')}` }))
      ),
      incomplete: false
    };
    const list = completionList(many, 't');
    expect(list.entries).toHaveLength(SQL_COMPLETION_LIMIT);
    expect(list.entries[0]?.label).toBe('t000');
    expect(list.incomplete).toBe(true);
    expect(completionList({ ...many, incomplete: true }, 't149').incomplete).toBe(true);
    expect(completionList(many, 't149')).toEqual({
      entries: [{ label: 't149', insertText: 't149', kind: 'relation' }],
      incomplete: false
    });
  });

  it('an empty word lists everything up to the cut', () => {
    expect(completionList(source, '').entries.length).toBe(
      Math.min(SQL_COMPLETION_LIMIT, source.entries.length)
    );
  });
});

describe('completionSpan', () => {
  it('a plain word is its own span', () => {
    expect(completionSpan('FROM ord', { startColumn: 6, endColumn: 9 })).toEqual({
      startColumn: 6,
      endColumn: 9,
      quoted: false
    });
  });

  it('a typed quote and the one Monaco closed join the span', () => {
    expect(completionSpan('FROM "Ord"', { startColumn: 7, endColumn: 10 })).toEqual({
      startColumn: 6,
      endColumn: 11,
      quoted: true
    });
    expect(completionSpan('FROM "Ord', { startColumn: 7, endColumn: 10 })).toEqual({
      startColumn: 6,
      endColumn: 10,
      quoted: true
    });
  });

  it('a quoted entry inserts the name quoted, even a bare one', () => {
    expect(
      quotedEntry({ label: 'orders', insertText: 'orders', kind: 'relation' }).insertText
    ).toBe('"orders"');
  });

  it('a shared column quotes each part, never one name', () => {
    const shared = {
      label: 'O.id',
      insertText: '"O".id',
      kind: 'column' as const,
      filterText: 'id'
    };
    expect(quotedEntry(shared).insertText).toBe('"O"."id"');
    expect(quotedEntry({ ...shared, label: 'o.id' }, '`').insertText).toBe('`o`.`id`');
    // A name with a dot and no filterText is one name.
    expect(quotedEntry({ label: 'a.b', insertText: '"a.b"', kind: 'column' }).insertText).toBe(
      '"a.b"'
    );
  });
});

describe("ClickHouse's completion", () => {
  it('keeps a plain name bare with its case, and quotes others with backticks', () => {
    expect(clickhouseIdentifier('UserId')).toBe('UserId');
    expect(clickhouseIdentifier('order')).toBe('`order`');
    expect(clickhouseIdentifier('Logs 2026')).toBe('`Logs 2026`');
    expect(clickhouseIdentifier('a`b')).toBe('`a\\`b`');
  });

  it("offers ClickHouse's clauses and none the app refuses", () => {
    expect(CLICKHOUSE_KEYWORDS).toEqual(
      expect.arrayContaining([
        'PREWHERE',
        'FINAL',
        'SAMPLE',
        'ARRAY JOIN',
        'LIMIT BY',
        'WITH TOTALS'
      ])
    );
    for (const refused of ['SETTINGS', 'FORMAT', 'OUTFILE']) {
      expect(CLICKHOUSE_KEYWORDS).not.toContain(refused);
    }
  });

  it('a typed backtick opens a quoted name, and the entry goes in with backticks', () => {
    expect(completionSpan('SELECT `Ev`', { startColumn: 9, endColumn: 11 }, '`')).toEqual({
      startColumn: 8,
      endColumn: 12,
      quoted: true
    });
    expect(completionSpan('SELECT "Ev"', { startColumn: 9, endColumn: 11 }, '`').quoted).toBe(
      false
    );
    expect(
      quotedEntry({ label: 'Event Time', insertText: '`Event Time`', kind: 'column' }, '`')
        .insertText
    ).toBe('`Event Time`');
  });
});
