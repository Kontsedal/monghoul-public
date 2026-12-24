import {
  KEYWORD_ENTRIES,
  nameEntries,
  type SqlColumnFacts,
  type SqlCompletionSource,
  type SqlRelationRef,
  sqlIdentifier
} from '@renderer/editor/sql/sqlCompletion';
import { qualifierBefore, suggest } from '@renderer/editor/sql/sqlSuggest';
import { COVERAGE_RUN } from '@tests/helpers/client/coverageRun';
import { describe, expect, it } from 'vitest';

const COLUMNS: Record<string, SqlColumnFacts[]> = {
  orders: [
    { name: 'id', type: 'bigint', primaryKey: true, notNull: true },
    { name: 'customer_id', type: 'bigint', foreignKey: true },
    { name: 'Total Due', type: 'numeric', notNull: true }
  ],
  customers: [
    { name: 'id', type: 'bigint', primaryKey: true, notNull: true },
    { name: 'email', type: 'text' }
  ]
};

/** A source whose loader holds `orders` and `customers`, and logs what it is asked to load. */
function source(options: { loaded?: boolean; quote?: '`' } = {}) {
  const loads: { relations: SqlRelationRef[]; schemas: string[] }[] = [];
  const loaded = options.loaded ?? true;
  const value: SqlCompletionSource = {
    entries: [
      ...nameEntries('relation', [{ name: 'orders' }, { name: 'customers' }], sqlIdentifier),
      ...nameEntries('schema', [{ name: 'sales' }], sqlIdentifier),
      ...KEYWORD_ENTRIES
    ],
    incomplete: false,
    ...(options.quote ? { quote: options.quote } : {}),
    columnsOf: (ref) => (loaded ? (COLUMNS[ref.name] ?? []) : undefined),
    relationsIn: (schema) =>
      schema === 'sales' ? [{ name: 'orders', detail: 'table' }] : undefined,
    load: (relations, schemas = []) =>
      loads.push({ relations: [...relations], schemas: [...schemas] })
  };
  return { value, loads };
}

/** The list at the `|` of `text`, with the word before the caret. */
function at(text: string, src: SqlCompletionSource) {
  const offset = text.indexOf('|');
  const clean = text.slice(0, offset) + text.slice(offset + 1);
  const word = /[\w$]*$/.exec(clean.slice(0, offset))?.[0] ?? '';
  return suggest({ text: clean, offset, wordStart: offset - word.length, word, source: src });
}

const labels = (list: { entries: { label: string; kind: string }[] }, kind?: string) =>
  list.entries.filter((entry) => !kind || entry.kind === kind).map((entry) => entry.label);

describe('suggest: the scope of the caret', () => {
  it('in SELECT, the columns of the relations in scope come first, with their relation and marks', () => {
    const list = at('SELECT | FROM orders o', source().value);
    expect(labels(list).slice(0, 3)).toEqual(['id', 'customer_id', 'Total Due']);
    const id = list.entries[0];
    expect(id?.detail).toBe('bigint');
    expect(id?.description).toBe('o · PK');
    expect(list.entries[1]?.description).toBe('o · FK');
    expect(list.entries[2]?.description).toBe('o · NOT NULL');
    expect(list.entries[2]?.insertText).toBe('"Total Due"');
    expect(labels(list, 'alias')).toEqual(['o']);
  });

  it('after an alias and a dot, only that relation`s columns', () => {
    const list = at('SELECT c.| FROM orders o JOIN customers c ON true', source().value);
    expect(labels(list)).toEqual(['id', 'email']);
  });

  it('a name two relations share comes as alias.column, matched by the column name', () => {
    const list = at(
      'SELECT i| FROM orders o JOIN customers c ON o.customer_id = c.id',
      source().value
    );
    expect(labels(list, 'column')).toContain('o.id');
    expect(labels(list, 'column')).toContain('c.id');
    const shared = list.entries.find((entry) => entry.label === 'c.id');
    expect(shared?.insertText).toBe('c.id');
    expect(shared?.filterText).toBe('id');
  });

  it('in FROM, relations, schemas and CTE names; no columns', () => {
    const list = at('WITH recent AS (SELECT 1) SELECT * FROM |', source().value);
    expect(labels(list, 'column')).toEqual([]);
    expect(labels(list, 'cte')).toEqual(['recent']);
    expect(labels(list, 'relation')).toEqual(['customers', 'orders']);
    expect(labels(list, 'schema')).toEqual(['sales']);
  });

  it('in a string or a comment, nothing', () => {
    expect(at("SELECT * FROM orders WHERE email = 'a|'", source().value).entries).toEqual([]);
    expect(at('SELECT * FROM orders -- a|', source().value).entries).toEqual([]);
  });

  it('while the columns load, the list asks the loader and is incomplete', () => {
    const { value, loads } = source({ loaded: false });
    const list = at('SELECT | FROM orders', value);
    expect(list.incomplete).toBe(true);
    expect(loads.at(-1)?.relations).toEqual([{ name: 'orders' }]);
    expect(labels(list, 'column')).toEqual([]);
    expect(labels(list, 'keyword')).toContain('DISTINCT');
  });

  it('after a schema and a dot, its relations, and the schema is not described as a table', () => {
    const { value, loads } = source();
    const list = at('SELECT * FROM sales.|', value);
    expect(labels(list)).toEqual(['orders']);
    // The schema's relations are known, so nothing loads, and `sales` is never described.
    expect(loads).toEqual([]);
  });

  it('schema.table. gives that table`s columns', () => {
    const list = at('SELECT sales.orders.| FROM sales.orders', source().value);
    expect(labels(list)).toEqual(['id', 'customer_id', 'Total Due']);
  });

  it("INSERT's column list gives the target's columns", () => {
    const list = at('INSERT INTO customers (|', source().value);
    expect(labels(list)).toEqual(['id', 'email']);
  });

  it("the caret's own block comes before the block around it; an outer column of the same name is left out", () => {
    const list = at('SELECT * FROM customers WHERE id IN (SELECT | FROM orders)', source().value);
    const columns = labels(list, 'column');
    expect(columns.slice(0, 3)).toEqual(['id', 'customer_id', 'Total Due']);
    expect(columns).toContain('email');
    expect(columns.filter((name) => name === 'id')).toHaveLength(1);
  });

  it('ClickHouse quotes a name with backticks', () => {
    const list = at('SELECT | FROM orders', source({ quote: '`' }).value);
    expect(list.entries.find((entry) => entry.label === 'Total Due')?.insertText).toBe(
      '`Total Due`'
    );
  });

  it('a source with no loader keeps the old whole list', () => {
    const plain: SqlCompletionSource = {
      entries: [...nameEntries('column', [{ name: 'id' }], sqlIdentifier), ...KEYWORD_ENTRIES],
      incomplete: false
    };
    const list = at('SELECT | FROM orders', plain);
    expect(labels(list, 'column')).toEqual(['id']);
    expect(list.incomplete).toBe(false);
  });
});

describe('qualifierBefore', () => {
  it('reads the names before the dot, folding PostgreSQL words and keeping quoted ones', () => {
    const text = 'SELECT Sales."Orders".';
    expect(qualifierBefore(text, text.length, 'postgresql')).toEqual(['sales', 'Orders']);
    expect(qualifierBefore('SELECT o.', 9, 'postgresql')).toEqual(['o']);
    expect(qualifierBefore('SELECT o', 8, 'postgresql')).toBeNull();
    expect(qualifierBefore('SELECT 1.', 9, 'postgresql')).toEqual([]);
  });

  it('keeps the case of a ClickHouse name', () => {
    expect(qualifierBefore('SELECT Db.', 10, 'clickhouse')).toEqual(['Db']);
  });
});

describe('suggest speed', () => {
  it.skipIf(COVERAGE_RUN)('a 2000-line text answers in well under a frame budget per call', () => {
    const line = 'SELECT o.id, c.email FROM orders o JOIN customers c ON o.customer_id = c.id;\n';
    const text = `${line.repeat(2000)}SELECT  FROM orders`;
    const offset = text.length - ' FROM orders'.length;
    const src = source().value;
    const started = performance.now();
    for (let i = 0; i < 10; i++) {
      suggest({ text, offset, wordStart: offset, word: '', source: src });
    }
    // A loose bound: the lexer reads the whole text, and a slow CI machine must still pass.
    expect((performance.now() - started) / 10).toBeLessThan(150);
  });
});

describe('suggest: outer columns, aliases and quotes', () => {
  it('an outer column whose name the caret block has is left out', () => {
    const list = at(
      'SELECT * FROM customers WHERE EXISTS (SELECT | FROM orders o JOIN customers c ON true)',
      source().value
    );
    // `id` is in both own relations: only `o.id` and `c.id`, no bare `id` from the outer block.
    expect(labels(list, 'column')).toContain('o.id');
    expect(labels(list, 'column')).not.toContain('id');
  });

  it('an alias compares exactly', () => {
    const list = at('SELECT "A".| FROM orders "a", customers "A"', source().value);
    expect(labels(list)).toEqual(['id', 'email']);
  });

  it('a long string or a comment with a quote before the qualifier changes nothing', () => {
    const long = `SELECT '${'x'.repeat(400)}', c.| FROM customers c`;
    expect(labels(at(long, source().value))).toEqual(['id', 'email']);
    const commented = `SELECT -- don't\n${' '.repeat(400)}c.| FROM customers c`;
    expect(labels(at(commented, source().value))).toEqual(['id', 'email']);
  });

  it('USING and a SET target give bare names only', () => {
    expect(labels(at('SELECT * FROM orders o JOIN customers c USING (|)', source().value))).toEqual(
      ['id', 'customer_id', 'Total Due', 'email']
    );
    expect(labels(at('UPDATE customers SET | FROM orders', source().value))).toEqual([
      'id',
      'email'
    ]);
  });
});

describe('suggest: functions', () => {
  const fn = (list: { entries: { kind: string; label: string }[] }) =>
    list.entries.filter((entry) => entry.kind === 'function').map((entry) => entry.label);

  it('a typed word lists the functions, with the signature, above the keywords', () => {
    const list = at('SELECT lo| FROM orders', source().value);
    const lower = list.entries.find((entry) => entry.label === 'lower');
    expect(lower).toMatchObject({ kind: 'function', snippet: true, insertText: 'lower($0)' });
    expect(lower?.detail).toMatch(/^lower\(.*\) -> text$/);
    const keyword = list.entries.findIndex((entry) => entry.kind === 'keyword');
    expect(keyword === -1 || list.entries.indexOf(lower as never) < keyword).toBe(true);
    // No word: no function, so the columns and keywords are not pushed out.
    expect(fn(at('SELECT | FROM orders', source().value))).toEqual([]);
  });

  it('an aggregate goes where SQL takes it: not in WHERE, in HAVING', () => {
    expect(fn(at('SELECT * FROM orders WHERE cou|', source().value))).not.toContain('count');
    expect(fn(at('SELECT * FROM orders GROUP BY id HAVING cou|', source().value))).toContain(
      'count'
    );
  });

  it('FROM takes table functions only', () => {
    const list = fn(at('SELECT * FROM gen|', source().value));
    expect(list).toContain('generate_series');
    expect(fn(at('SELECT * FROM lo|', source().value))).not.toContain('lower');
  });

  it('ClickHouse matches without case and inserts the exact name', () => {
    const exact = at('SELECT uniqex| FROM orders', source({ quote: '`' }).value).entries.find(
      (entry) => entry.label === 'uniqExact'
    );
    expect(exact?.insertText).toBe('uniqExact($0)');
  });

  it('after a qualifier, no function', () => {
    expect(fn(at('SELECT o.lo| FROM orders o', source().value))).toEqual([]);
  });
});

describe('suggest: the rare positions', () => {
  const kinds = (list: { entries: { kind: string; label: string }[] }, kind: string) =>
    list.entries.filter((entry) => entry.kind === kind).map((entry) => entry.label);

  it("a window's brackets have their own words, not the select list's", () => {
    expect(labels(at('SELECT row_number() OVER (|) FROM orders', source().value))).toEqual([
      'PARTITION BY',
      'ORDER BY'
    ]);
    const ordered = kinds(
      at('SELECT row_number() OVER (ORDER BY id |) FROM orders', source().value),
      'keyword'
    );
    expect(ordered.slice(0, 2)).toEqual(['ASC', 'DESC']);
    expect(ordered).not.toContain('AS');
    expect(ordered).not.toContain('FROM');
    const partitioned = kinds(
      at('SELECT rank() OVER (PARTITION BY customer_id |) FROM orders', source().value),
      'keyword'
    );
    expect(partitioned[0]).toBe('ORDER BY');
    expect(partitioned).not.toContain('FROM');
    // The columns still come after PARTITION BY and ORDER BY.
    expect(
      kinds(at('SELECT rank() OVER (ORDER BY |) FROM orders', source().value), 'column')
    ).toContain('customer_id');
  });

  it('a derived table in two pairs of brackets reads no outer relation', () => {
    const list = at('SELECT * FROM orders, ((SELECT | FROM customers)) x', source().value);
    expect(kinds(list, 'column')).toEqual(['id', 'email']);
  });

  it('RETURNING after INSERT ... SELECT reads the target only; a VALUES subquery reads no target', () => {
    const returning = at(
      'INSERT INTO orders (id) SELECT id FROM customers RETURNING |',
      source().value
    );
    expect(kinds(returning, 'column')).toEqual(['id', 'customer_id', 'Total Due']);
    const values = at('INSERT INTO orders (id) VALUES ((SELECT | FROM customers))', source().value);
    expect(kinds(values, 'column')).toEqual(['id', 'email']);
  });

  it("ON reads its own join: no PostgreSQL comma item, no UPDATE target; ClickHouse's comma item", () => {
    expect(
      kinds(at('SELECT * FROM orders o, customers c JOIN orders p ON |', source().value), 'alias')
    ).toEqual(['c', 'p']);
    expect(
      kinds(
        at('SELECT * FROM orders o, customers c JOIN orders p ON |', source({ quote: '`' }).value),
        'alias'
      ).sort()
    ).toEqual(['c', 'o', 'p']);
    expect(
      kinds(
        at('UPDATE orders SET id = 1 FROM customers c JOIN orders p ON |', source().value),
        'alias'
      )
    ).toEqual(['c', 'p']);
    // A later JOIN is not in the ON before it; IS DISTINCT FROM starts no join.
    expect(
      kinds(
        at('SELECT * FROM orders o JOIN customers c ON | JOIN orders p ON true', source().value),
        'alias'
      ).sort()
    ).toEqual(['c', 'o']);
    expect(
      kinds(
        at(
          'SELECT * FROM orders o JOIN customers c ON o.id IS DISTINCT FROM c.id AND |',
          source().value
        ),
        'alias'
      ).sort()
    ).toEqual(['c', 'o']);
  });

  it("ClickHouse's QUALIFY offers the window functions", () => {
    const fns = kinds(
      at('SELECT id FROM orders QUALIFY row_n|', source({ quote: '`' }).value),
      'function'
    );
    expect(fns).toContain('row_number');
    expect(
      kinds(at('SELECT id FROM orders WHERE row_n|', source({ quote: '`' }).value), 'function')
    ).not.toContain('row_number');
  });
});

describe('a column the role writes but may not read', () => {
  const writes = (): SqlCompletionSource => {
    const base = source().value;
    return {
      ...base,
      writeColumnsOf: (ref) =>
        ref.name === 'orders'
          ? [...(COLUMNS['orders'] ?? []), { name: 'pin', type: 'text', canSelect: false }]
          : base.columnsOf?.(ref)
    };
  };

  it("INSERT's column list and SET offer it; a SELECT does not", () => {
    const columnsAt = (text: string) =>
      at(text, writes())
        .entries.filter((entry) => entry.kind === 'column')
        .map((entry) => entry.label);
    expect(columnsAt('INSERT INTO orders (|')).toContain('pin');
    expect(columnsAt('UPDATE orders SET |')).toContain('pin');
    expect(columnsAt('SELECT | FROM orders')).not.toContain('pin');
  });
});
