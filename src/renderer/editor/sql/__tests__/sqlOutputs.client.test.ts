import {
  KEYWORD_ENTRIES,
  nameEntries,
  type SqlColumnFacts,
  type SqlCompletionSource,
  sqlIdentifier
} from '@renderer/editor/sql/sqlCompletion';
import { outputAliases, outputsOf } from '@renderer/editor/sql/sqlOutputs';
import { analyzeScope } from '@renderer/editor/sql/sqlScope';
import { suggest } from '@renderer/editor/sql/sqlSuggest';
import { describe, expect, it } from 'vitest';

/** The outputs of a query body: CTE and derived table columns, output aliases. */

const COLUMNS: Record<string, SqlColumnFacts[]> = {
  orders: [
    { name: 'id', type: 'bigint' },
    { name: 'total', type: 'numeric' },
    { name: 'customer_id', type: 'bigint' }
  ],
  customers: [
    { name: 'id', type: 'bigint' },
    { name: 'email', type: 'text' }
  ]
};

const source = (options: { loaded?: boolean; quote?: '`' } = {}): SqlCompletionSource => ({
  entries: [
    ...nameEntries('relation', [{ name: 'orders' }, { name: 'customers' }], sqlIdentifier),
    ...KEYWORD_ENTRIES
  ],
  incomplete: false,
  ...(options.quote ? { quote: options.quote } : {}),
  columnsOf: (ref) => (options.loaded === false ? undefined : (COLUMNS[ref.name] ?? [])),
  load: () => {}
});

/** The columns `suggest` lists at the `|`. */
const at = (marked: string, src = source()) => {
  const offset = marked.indexOf('|');
  const text = marked.slice(0, offset) + marked.slice(offset + 1);
  const word = /[\w$]*$/.exec(text.slice(0, offset))?.[0] ?? '';
  return suggest({ text, offset, wordStart: offset - word.length, word, source: src });
};
const columns = (list: { entries: { kind: string; label: string; detail?: string }[] }) =>
  list.entries
    .filter((entry) => entry.kind === 'column')
    .map((entry) => [entry.label, entry.detail]);

/** The outputs of the first CTE of `text`. */
const cteOutputs = (text: string, src = source()) => {
  const scope = analyzeScope(text, text.length);
  const def = scope.cteDefs[0];
  if (!def) throw new Error('no CTE');
  return outputsOf(
    text,
    def.body,
    'postgresql',
    { columnsOf: (ref) => src.columnsOf?.(ref), ctes: scope.cteDefs, text },
    0,
    def.columns
  );
};

describe('outputsOf', () => {
  it('names, aliases and the types of the columns read', () => {
    expect(
      cteOutputs('WITH r AS (SELECT id, total AS amount, total * 2 FROM orders) SELECT 1')
    ).toEqual([
      { name: 'id', type: 'bigint' },
      { name: 'amount', type: 'numeric' }
    ]);
  });

  it('expands a star; a column list renames by position', () => {
    expect(cteOutputs('WITH r AS (SELECT * FROM orders) SELECT 1')?.map((c) => c.name)).toEqual([
      'id',
      'total',
      'customer_id'
    ]);
    expect(
      cteOutputs('WITH r (a, b) AS (SELECT id, total FROM orders) SELECT 1')?.map((c) => c.name)
    ).toEqual(['a', 'b']);
  });

  it('a UNION gives the first arm; an implicit alias; DISTINCT ON', () => {
    expect(
      cteOutputs('WITH r AS (SELECT id FROM orders UNION SELECT id FROM customers) SELECT 1')
    ).toEqual([{ name: 'id', type: 'bigint' }]);
    expect(cteOutputs('WITH r AS (SELECT count(*) n FROM orders) SELECT 1')).toEqual([
      { name: 'n', type: '' }
    ]);
    expect(
      cteOutputs('WITH r AS (SELECT DISTINCT ON (id) id, total FROM orders) SELECT 1')?.map(
        (c) => c.name
      )
    ).toEqual(['id', 'total']);
  });

  it('a name two outputs share gives no entry; a source loading gives undefined', () => {
    expect(
      cteOutputs('WITH r AS (SELECT o.id, c.id FROM orders o JOIN customers c ON true) SELECT 1')
    ).toEqual([]);
    expect(
      cteOutputs('WITH r AS (SELECT * FROM orders) SELECT 1', source({ loaded: false }))
    ).toBeUndefined();
  });

  it('a CTE over a CTE over a table', () => {
    const text =
      'WITH a AS (SELECT id, total FROM orders), b AS (SELECT id AS k, total FROM a) SELECT 1';
    const scope = analyzeScope(text, text.length);
    const def = scope.cteDefs[1];
    expect(
      outputsOf(text, def?.body as never, 'postgresql', {
        columnsOf: (ref) => COLUMNS[ref.name],
        ctes: scope.cteDefs,
        text
      })
    ).toEqual([
      { name: 'k', type: 'bigint' },
      { name: 'total', type: 'numeric' }
    ]);
  });

  it('outputAliases: the names an AS or an implicit alias gives', () => {
    const text = 'SELECT id, total AS amount, count(*) n FROM orders';
    const scope = analyzeScope(text, 7);
    expect(outputAliases(text, scope.select as never, 'postgresql')).toEqual(['amount', 'n']);
  });
});

describe('suggest with CTE, derived table and output columns', () => {
  it('a CTE alias lists its outputs with their types', () => {
    expect(
      columns(
        at('WITH recent AS (SELECT id, total AS amount FROM orders) SELECT r.| FROM recent r')
      )
    ).toEqual([
      ['id', 'bigint'],
      ['amount', 'numeric']
    ]);
  });

  it("a body inside a derived table reads that table's CTE", () => {
    expect(
      columns(
        at(
          'SELECT x.| FROM (WITH c AS (SELECT id, total FROM orders) SELECT * FROM (SELECT * FROM c) y) x'
        )
      )
    ).toEqual([
      ['id', 'bigint'],
      ['total', 'numeric']
    ]);
    // A CTE reads a CTE beside it in the same derived body.
    expect(
      columns(
        at(
          'SELECT x.| FROM (WITH a AS (SELECT id FROM orders), b AS (SELECT * FROM a) SELECT * FROM b) x'
        )
      )
    ).toEqual([['id', 'bigint']]);
  });

  it('a derived table lists its outputs, in an expression too', () => {
    expect(columns(at('SELECT t.| FROM (SELECT id AS k FROM orders) t'))).toEqual([
      ['k', 'bigint']
    ]);
    expect(columns(at('SELECT | FROM (SELECT id AS k FROM orders) t'))).toEqual([['k', 'bigint']]);
  });

  it('ORDER BY offers the output aliases first; WHERE not in PostgreSQL, yes in ClickHouse', () => {
    const order = at('SELECT id, total AS amount FROM orders ORDER BY |');
    expect(order.entries[0]).toMatchObject({ label: 'amount', kind: 'alias', detail: 'output' });
    expect(order.entries.filter((entry) => entry.label === 'amount')).toHaveLength(1);
    expect(
      at('SELECT total AS amount FROM orders WHERE |').entries.map((e) => e.label)
    ).not.toContain('amount');
    expect(
      at('SELECT total AS amount FROM orders WHERE |', source({ quote: '`' })).entries.map(
        (e) => e.label
      )
    ).toContain('amount');
  });
});

describe('outputs by position, merged joins, DISTINCT FROM, output names', () => {
  it('a column list renames every item by position, an expression with no alias too', () => {
    expect(cteOutputs('WITH r (a, b) AS (SELECT 1, total FROM orders) SELECT 1')).toEqual([
      { name: 'a', type: '' },
      { name: 'b', type: 'numeric' }
    ]);
    expect(
      cteOutputs(
        'WITH RECURSIVE r (n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM r WHERE n < 3) SELECT 1'
      )
    ).toEqual([{ name: 'n', type: '' }]);
    // A shorter list renames the first items; a longer one is the server's error.
    expect(
      cteOutputs('WITH r (a) AS (SELECT id, total FROM orders) SELECT 1')?.map((c) => c.name)
    ).toEqual(['a', 'total']);
    expect(cteOutputs('WITH r (a, b, c) AS (SELECT id, total FROM orders) SELECT 1')).toBeNull();
    // Without a list, an expression with no alias still gives no entry.
    expect(
      cteOutputs('WITH r AS (SELECT 1, total FROM orders) SELECT 1')?.map((c) => c.name)
    ).toEqual(['total']);
  });

  it('a star through USING or NATURAL gives none; a JOIN ON star drops the shared name', () => {
    expect(
      cteOutputs('WITH r AS (SELECT * FROM orders JOIN customers USING (id)) SELECT 1')
    ).toBeNull();
    expect(
      cteOutputs('WITH r AS (SELECT * FROM orders NATURAL JOIN customers) SELECT 1')
    ).toBeNull();
    // A qualified star reads one side only.
    expect(
      cteOutputs('WITH r AS (SELECT c.* FROM orders JOIN customers c USING (id)) SELECT 1')?.map(
        (c) => c.name
      )
    ).toEqual(['id', 'email']);
    expect(
      cteOutputs('WITH r AS (SELECT * FROM orders o JOIN customers c ON true) SELECT 1')?.map(
        (c) => c.name
      )
    ).toEqual(['total', 'customer_id', 'email']);
    expect(
      columns(at('WITH r AS (SELECT * FROM orders o JOIN customers c ON true) SELECT r.| FROM r'))
    ).toEqual([
      ['total', 'numeric'],
      ['customer_id', 'bigint'],
      ['email', 'text']
    ]);
  });

  it('IS [NOT] DISTINCT FROM in a select list ends no list', () => {
    for (const not of ['', 'NOT ']) {
      expect(
        columns(at(`SELECT x.| FROM (SELECT id IS ${not}DISTINCT FROM 1 AS flag FROM orders) x`))
      ).toEqual([['flag', '']]);
    }
  });

  it('ORDER BY keeps an output named as a column, and the column comes qualified', () => {
    const order = at('SELECT id AS total FROM orders ORDER BY |');
    expect(order.entries[0]).toMatchObject({ label: 'total', kind: 'alias', detail: 'output' });
    expect(
      order.entries.filter((entry) => entry.kind === 'column').map((entry) => entry.label)
    ).toContain('orders.total');
    // GROUP BY reads a bare name as the input column: the column, no output entry.
    const group = at('SELECT id AS total FROM orders GROUP BY |');
    expect(group.entries.find((entry) => entry.label === 'total')?.kind).toBe('column');
    expect(group.entries.some((entry) => entry.detail === 'output')).toBe(false);
  });

  it('a CTE over a table not loaded says that more come', () => {
    const list = at(
      'WITH r AS (SELECT id FROM orders) SELECT r.| FROM r',
      source({ loaded: false })
    );
    expect(list.entries).toEqual([]);
    expect(list.incomplete).toBe(true);
  });
});
