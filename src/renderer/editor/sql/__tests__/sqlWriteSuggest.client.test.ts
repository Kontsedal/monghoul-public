import {
  KEYWORD_ENTRIES,
  nameEntries,
  type SqlColumnFacts,
  type SqlCompletionSource,
  sqlIdentifier
} from '@renderer/editor/sql/sqlCompletion';
import { isBooleanType, operandAt } from '@renderer/editor/sql/sqlOperandContext';
import { suggest } from '@renderer/editor/sql/sqlSuggest';
import { describe, expect, it } from 'vitest';

/** The INSERT and UPDATE helpers and the values of a column. */

const COLUMNS: Record<string, SqlColumnFacts[]> = {
  customers: [
    { name: 'id', type: 'bigint', primaryKey: true, notNull: true },
    { name: 'email', type: 'text' },
    { name: 'active', type: 'boolean', notNull: true }
  ],
  orders: [
    { name: 'id', type: 'bigint', primaryKey: true, notNull: true, identity: 'always' },
    { name: 'customer_id', type: 'bigint', notNull: true },
    { name: 'status', type: 'order_status', values: ['new', "it's"] },
    { name: 'total', type: 'numeric', notNull: true },
    { name: 'created_at', type: 'timestamptz', default: 'now()', hasDefault: true },
    { name: 'locked', type: 'text', canUpdate: false }
  ],
  events: [
    { name: 'id', type: 'UInt64', primaryKey: true },
    { name: 'flag', type: 'Nullable(Bool)' },
    { name: 'mat', type: 'String', generated: true, canInsert: false }
  ]
};

const source = (quote?: '`'): SqlCompletionSource => ({
  entries: [
    ...nameEntries(
      'relation',
      Object.keys(COLUMNS).map((name) => ({ name })),
      sqlIdentifier
    ),
    ...KEYWORD_ENTRIES
  ],
  incomplete: false,
  ...(quote ? { quote } : {}),
  columnsOf: (ref) => COLUMNS[ref.name] ?? [],
  load: () => {}
});

const at = (marked: string, src = source()) => {
  const offset = marked.indexOf('|');
  const text = marked.slice(0, offset) + marked.slice(offset + 1);
  const word = /[\w$]*$/.exec(text.slice(0, offset))?.[0] ?? '';
  return suggest({ text, offset, wordStart: offset - word.length, word, source: src }).entries;
};
const labels = (marked: string, src = source()) => at(marked, src).map((entry) => entry.label);
const valueLabels = (marked: string, src = source()) =>
  at(marked, src)
    .filter((entry) => entry.kind === 'value')
    .map((entry) => entry.label);

describe('operandAt and isBooleanType', () => {
  const op = (marked: string) => {
    const offset = marked.indexOf('|');
    return operandAt(marked.replace('|', ''), offset, 'postgresql');
  };
  it('finds the column of a comparison, IS, and a VALUES slot; none after a cast or a call', () => {
    expect(op('SELECT * FROM c WHERE active = |')).toEqual({
      qualifier: [],
      column: 'active',
      operator: 'compare'
    });
    expect(op('SELECT * FROM c WHERE c.active <> |')).toMatchObject({
      qualifier: ['c'],
      column: 'active'
    });
    expect(op('SELECT * FROM c WHERE active IS |')?.operator).toBe('is');
    expect(op('SELECT * FROM c WHERE active IS NOT |')?.operator).toBe('is');
    expect(op('UPDATE c SET active = |')?.column).toBe('active');
    expect(op('INSERT INTO c (id, active) VALUES (1, |')).toMatchObject({
      column: 'active',
      operator: 'values'
    });
    expect(op('SELECT * FROM c WHERE active::int = |')).toBeNull();
    expect(op('SELECT * FROM c WHERE lower(email) = |')).toBeNull();
    expect(op('SELECT * FROM c WHERE email LIKE |')).toBeNull();
    expect(op('SELECT count(|')).toBeNull();
  });
  it('tells a boolean type for each engine', () => {
    expect(isBooleanType('boolean', 'postgresql')).toBe(true);
    expect(isBooleanType('boolean[]', 'postgresql')).toBe(false);
    expect(isBooleanType('text', 'postgresql')).toBe(false);
    expect(isBooleanType('Bool', 'clickhouse')).toBe(true);
    expect(isBooleanType('Nullable(Bool)', 'clickhouse')).toBe(true);
  });
});

describe('INSERT helpers', () => {
  it('lists the insertable columns the list does not name, the required ones first', () => {
    expect(labels('INSERT INTO orders (|')).toEqual([
      'customer_id',
      'total',
      'status',
      'created_at',
      'locked'
    ]);
    expect(labels('INSERT INTO orders (customer_id, |')).not.toContain('customer_id');
    // ClickHouse leaves a MATERIALIZED column out.
    expect(labels('INSERT INTO events (|', source('`'))).toEqual(['id', 'flag']);
    // A quoted name stays quoted.
    expect(at('INSERT INTO orders (|')[0]?.description).toContain('required');
  });

  it('offers the required columns as one snippet after the target', () => {
    const first = at('INSERT INTO orders |')[0];
    expect(first).toMatchObject({
      label: '(customer_id, total) VALUES (…)',
      insertText: '(customer_id, total) VALUES (${1:customer_id}, ${2:total})$0',
      snippet: true
    });
    expect(labels('INSERT INTO orders |')).toContain('VALUES');
  });

  it('a VALUES slot offers NULL for a nullable column, DEFAULT, and the enum labels quoted', () => {
    // The value items: a keyword NULL of the whole list does not count.
    const status = valueLabels('INSERT INTO orders (customer_id, status) VALUES (1, |');
    expect(status).toEqual(['NULL', 'DEFAULT', "'new'", "'it''s'"]);
    const total = valueLabels('INSERT INTO orders (customer_id, total) VALUES (1, |');
    expect(total).toEqual(['DEFAULT']);
    // ClickHouse has no DEFAULT in a slot.
    expect(valueLabels('INSERT INTO events (id, flag) VALUES (1, |', source('`'))).toEqual([
      'true',
      'false',
      'NULL'
    ]);
  });
});

describe('UPDATE helpers', () => {
  it('lists the columns that may still change', () => {
    const set = labels('UPDATE orders SET |');
    expect(set).not.toContain('locked');
    expect(set).not.toContain('id');
    expect(set).toContain('status');
    expect(labels("UPDATE orders SET status = 'paid', |")).not.toContain('status');
  });

  it('ClickHouse keeps a key column, marked KEY and last', () => {
    const list = at('ALTER TABLE events UPDATE |', source('`'));
    const id = list.find((entry) => entry.label === 'id');
    expect(id?.description).toContain('KEY');
    expect(list[list.length - 1]?.label).toBe('id');
  });
});

describe('values', () => {
  it('a boolean column after = starts with true and false; another column has none', () => {
    expect(labels('SELECT * FROM customers WHERE active = |').slice(0, 2)).toEqual([
      'true',
      'false'
    ]);
    expect(labels('SELECT * FROM customers WHERE email = |')).not.toContain('true');
    expect(labels('SELECT * FROM events WHERE flag = |', source('`')).slice(0, 2)).toEqual([
      'true',
      'false'
    ]);
  });

  it('after IS: TRUE and FALSE for a boolean column only, and no names', () => {
    expect(labels('SELECT * FROM customers WHERE active IS |')).toEqual([
      'NULL',
      'NOT NULL',
      'TRUE',
      'FALSE',
      'DISTINCT FROM'
    ]);
    expect(labels('SELECT * FROM customers WHERE email IS |')).toEqual([
      'NULL',
      'NOT NULL',
      'DISTINCT FROM'
    ]);
  });

  it('a column two relations share gives no value', () => {
    expect(labels('SELECT * FROM customers c JOIN orders o ON true WHERE id = |')).not.toContain(
      'true'
    );
  });
});

describe('write helpers and the alias slot', () => {
  it('after SELECT DISTINCT ON (...) the columns come', () => {
    const list = at('SELECT DISTINCT ON (id) | FROM customers');
    expect(list.filter((entry) => entry.kind === 'column').map((entry) => entry.label)).toContain(
      'email'
    );
    expect(list.map((entry) => entry.label)).not.toContain('DISTINCT');
  });

  it('an alias after AS gets no entry, so Enter keeps it', () => {
    expect(at('SELECT * FROM customers co JOIN orders AS o|')).toEqual([]);
    expect(at('SELECT * FROM orders AS x|')).toEqual([]);
    expect(at('SELECT * FROM public.orders AS |')).toEqual([]);
  });

  it('the INSERT snippet after INSERT targets only, also with a schema', () => {
    expect(at('MERGE INTO orders |').some((entry) => entry.snippet)).toBe(false);
    expect(at('INSERT INTO public.orders |')[0]?.label).toBe('(customer_id, total) VALUES (…)');
    expect(at('INSERT INTO orders (customer_id) |').some((entry) => entry.snippet)).toBe(false);
  });

  it('more than 12 required columns give no snippet', () => {
    const many: SqlColumnFacts[] = Array.from({ length: 13 }, (_, i) => ({
      name: `c${i}`,
      type: 'int',
      notNull: true
    }));
    const src = { ...source(), columnsOf: () => many };
    expect(at('INSERT INTO many |', src).some((entry) => entry.snippet)).toBe(false);
    const twelve = { ...source(), columnsOf: () => many.slice(0, 12) };
    expect(at('INSERT INTO many |', twelve)[0]?.snippet).toBe(true);
  });

  it('only the left side of each SET item is set', () => {
    const after = labels('UPDATE customers SET active = id = 1, |');
    expect(after).not.toContain('active');
    expect(after).toContain('email');
    expect(labels('UPDATE orders SET status = total = 1, |')).toContain('total');
    const tuple = labels("UPDATE orders SET (status, total) = ('new', 1), |");
    expect(tuple).not.toContain('status');
    expect(tuple).not.toContain('total');
    expect(tuple).toContain('customer_id');
  });

  it('a VALUES slot of a column that takes no value of its own', () => {
    const generated: SqlColumnFacts[] = [
      { name: 'gen', type: 'boolean', generated: true, canInsert: false },
      { name: 'auto', type: 'bigint', identity: 'always', notNull: true },
      { name: 'denied', type: 'boolean', canInsert: false },
      { name: 'made', type: 'boolean', generated: true }
    ];
    const src = { ...source(), columnsOf: () => generated };
    expect(valueLabels('INSERT INTO g (auto) VALUES (|', src)).toEqual(['DEFAULT']);
    expect(valueLabels('INSERT INTO g (made) VALUES (|', src)).toEqual(['DEFAULT']);
    expect(valueLabels('INSERT INTO g (denied) VALUES (|', src)).toEqual([]);
    // ClickHouse computes a MATERIALIZED column: nothing.
    expect(valueLabels('INSERT INTO events (mat) VALUES (|', source('`'))).toEqual([]);
  });

  it('ClickHouse offers NULL for a Nullable type only, and marks a sorting key KEY', () => {
    const typed: SqlColumnFacts[] = [
      { name: 'plain', type: 'UInt64' },
      { name: 'maybe', type: 'LowCardinality(Nullable(String))' },
      { name: 'day', type: 'Date', tableKey: true }
    ];
    const src = { ...source('`'), columnsOf: () => typed };
    expect(valueLabels('INSERT INTO e (plain) VALUES (|', src)).toEqual([]);
    expect(valueLabels('INSERT INTO e (maybe) VALUES (|', src)).toEqual(['NULL']);
    const list = at('ALTER TABLE e UPDATE |', src);
    expect(list.find((entry) => entry.label === 'day')?.description).toContain('KEY');
  });
});
