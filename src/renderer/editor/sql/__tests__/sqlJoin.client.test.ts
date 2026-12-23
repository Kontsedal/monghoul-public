import {
  KEYWORD_ENTRIES,
  nameEntries,
  type SqlCompletionSource,
  type SqlLink,
  type SqlRelationRef,
  sqlIdentifier
} from '@renderer/editor/sql/sqlCompletion';
import { freeAlias, linkText, snippetText } from '@renderer/editor/sql/sqlJoin';
import { analyzeScope } from '@renderer/editor/sql/sqlScope';
import { suggest } from '@renderer/editor/sql/sqlSuggest';
import { describe, expect, it } from 'vitest';

/** The keys of the fixture, as each relation's own links; `linksOf` adds the reverse ones. */
const KEYS: Record<string, SqlLink[]> = {
  customers: [],
  orders: [
    {
      columns: ['customer_id'],
      other: { schema: 'public', name: 'customers' },
      otherColumns: ['id'],
      kind: 'foreign-key',
      name: 'orders_customer_fk'
    }
  ],
  order_items: [],
  shipments: [
    {
      columns: ['order_id', 'line_no'],
      other: { schema: 'public', name: 'order_items' },
      otherColumns: ['order_id', 'line_no'],
      kind: 'foreign-key'
    }
  ],
  employees: [
    {
      columns: ['manager_id'],
      other: { schema: 'public', name: 'employees' },
      otherColumns: ['id'],
      kind: 'foreign-key'
    }
  ],
  invoices: [
    {
      columns: ['billing_id'],
      other: { schema: 'public', name: 'customers' },
      otherColumns: ['id'],
      kind: 'foreign-key',
      name: 'invoices_billing_fk'
    },
    {
      columns: ['shipping_id'],
      other: { schema: 'public', name: 'customers' },
      otherColumns: ['id'],
      kind: 'foreign-key',
      name: 'invoices_shipping_fk'
    }
  ],
  Orders: [
    {
      columns: ['CustomerId'],
      other: { schema: 'public', name: 'customers' },
      otherColumns: ['id'],
      kind: 'foreign-key'
    }
  ],
  audit_log: []
};

function source(options: { loaded?: boolean; extra?: Record<string, SqlLink[]> } = {}) {
  const keys = { ...KEYS, ...options.extra };
  const loads: SqlRelationRef[][] = [];
  const value: SqlCompletionSource = {
    entries: [
      ...nameEntries(
        'relation',
        Object.keys(keys).map((name) => ({ name })),
        sqlIdentifier
      ),
      ...KEYWORD_ENTRIES
    ],
    incomplete: false,
    columnsOf: () => [],
    load: (refs) => loads.push([...refs]),
    resolve: (ref) => ({ schema: ref.schema ?? 'public', name: ref.name }),
    linksOf: (ref) => {
      if (options.loaded === false) return undefined;
      const own = keys[ref.name];
      if (!own) return undefined;
      const reverse: SqlLink[] = [];
      for (const [name, list] of Object.entries(keys)) {
        if (name === ref.name) continue;
        for (const link of list) {
          if (link.other.name !== ref.name) continue;
          reverse.push({
            columns: link.otherColumns,
            other: { schema: 'public', name },
            otherColumns: link.columns,
            kind: link.kind,
            ...(link.name ? { name: link.name } : {})
          });
        }
      }
      return [...own, ...reverse];
    }
  };
  return { value, loads };
}

/** The list at the `|` of `text`. */
function at(text: string, src: SqlCompletionSource) {
  const offset = text.indexOf('|');
  const clean = text.slice(0, offset) + text.slice(offset + 1);
  const word = /[\w$]*$/.exec(clean.slice(0, offset))?.[0] ?? '';
  return suggest({ text: clean, offset, wordStart: offset - word.length, word, source: src });
}

const joins = (list: { entries: { kind: string; label: string }[] }) =>
  list.entries.filter((entry) => entry.kind === 'join').map((entry) => entry.label);

describe('the JOIN at the caret', () => {
  const join = (text: string) => {
    const offset = text.indexOf('|');
    return analyzeScope(text.replace('|', ''), offset).join;
  };

  it('names the joined relation and the relations before it', () => {
    expect(join('SELECT * FROM customers c JOIN orders o ON |')).toMatchObject({
      target: { name: 'orders', alias: 'o' },
      earlier: [{ name: 'customers', alias: 'c' }]
    });
    const chain = join('SELECT * FROM a JOIN b ON true JOIN c ON |');
    expect(chain?.target?.name).toBe('c');
    expect(chain?.earlier.map((r) => r.name)).toEqual(['a', 'b']);
    expect(join('SELECT * FROM a JOIN |')).toEqual({
      earlier: [expect.objectContaining({ name: 'a' })]
    });
    expect(join('SELECT * FROM a WHERE |')).toBeUndefined();
    // The caret's own block only.
    expect(
      join('SELECT * FROM x WHERE id IN (SELECT 1 FROM a JOIN b ON |)')?.earlier.map((r) => r.name)
    ).toEqual(['a']);
  });
});

describe('ON items from the keys', () => {
  it('writes the joined side on the left, in both directions of a key', () => {
    expect(joins(at('SELECT * FROM customers c JOIN orders o ON |', source().value))).toEqual([
      'o.customer_id = c.id'
    ]);
    expect(joins(at('SELECT * FROM orders o JOIN customers c ON |', source().value))).toEqual([
      'c.id = o.customer_id'
    ]);
  });

  it('joins the pairs of a key of several columns with AND', () => {
    expect(joins(at('SELECT * FROM shipments s JOIN order_items i ON |', source().value))).toEqual([
      'i.order_id = s.order_id AND i.line_no = s.line_no'
    ]);
  });

  it('no key, no item: the columns come as before', () => {
    const list = at('SELECT * FROM customers c JOIN audit_log a ON |', source().value);
    expect(joins(list)).toEqual([]);
  });

  it('a self join offers the key both ways, the key first', () => {
    expect(joins(at('SELECT * FROM employees a JOIN employees b ON |', source().value))).toEqual([
      'b.manager_id = a.id',
      'b.id = a.manager_id'
    ]);
  });

  it('two keys to one relation give two items, each with its key name', () => {
    const list = at('SELECT * FROM customers c JOIN invoices i ON |', source().value);
    const items = list.entries.filter((entry) => entry.kind === 'join');
    expect(items.map((entry) => [entry.label, entry.description])).toEqual([
      ['i.billing_id = c.id', 'invoices_billing_fk'],
      ['i.shipping_id = c.id', 'invoices_shipping_fk']
    ]);
  });

  it('quotes a name that needs it', () => {
    expect(joins(at('SELECT * FROM customers c JOIN "Orders" o ON |', source().value))).toEqual([
      'o."CustomerId" = c.id'
    ]);
  });

  it('a relation still loading gives no item, an incomplete list, and asks the loader', () => {
    const { value, loads } = source({ loaded: false });
    const list = at('SELECT * FROM customers c JOIN orders o ON |', value);
    expect(joins(list)).toEqual([]);
    expect(list.incomplete).toBe(true);
    expect(loads.flat()).toContainEqual({ name: 'orders' });
  });

  it('a likely map line is marked and comes after a key', () => {
    const extra = {
      payments: [
        {
          columns: ['order_id'],
          other: { schema: 'public', name: 'orders' },
          otherColumns: ['id'],
          kind: 'likely' as const
        },
        {
          columns: ['ord_id'],
          other: { schema: 'public', name: 'orders' },
          otherColumns: ['id'],
          kind: 'foreign-key' as const
        }
      ]
    };
    const list = at('SELECT * FROM orders o JOIN payments p ON |', source({ extra }).value);
    const items = list.entries.filter((entry) => entry.kind === 'join');
    expect(items.map((entry) => [entry.label, entry.description])).toEqual([
      ['p.ord_id = o.id', undefined],
      ['p.order_id = o.id', 'likely']
    ]);
  });
});

describe('JOIN snippets', () => {
  it('offers each relation a key joins to the block, with a free alias, before the plain names', () => {
    const list = at('SELECT * FROM customers c JOIN |', source().value);
    const items = list.entries.filter((entry) => entry.kind === 'join');
    expect(items[0]).toMatchObject({
      label: 'orders o ON o.customer_id = c.id',
      insertText: 'orders ${1:o} ON ${1:o}.customer_id = c.id',
      snippet: true
    });
    expect(items.map((entry) => entry.label)).toContain('invoices i ON i.billing_id = c.id');
    // The plain relations still come, after the snippets.
    const first = list.entries.findIndex((entry) => entry.kind === 'relation');
    expect(first).toBeGreaterThan(list.entries.indexOf(items[items.length - 1] as never));
  });

  it('a typed word filters the snippets by the relation name', () => {
    const list = at('SELECT * FROM customers c JOIN ord|', source().value);
    expect(list.entries[0]?.label).toBe('orders o ON o.customer_id = c.id');
  });

  it('freeAlias takes initials and skips a taken alias or a reserved word', () => {
    expect(freeAlias('orders', new Set(), sqlIdentifier)).toBe('o');
    expect(freeAlias('orders', new Set(['o']), sqlIdentifier)).toBe('o2');
    expect(freeAlias('order_items', new Set(), sqlIdentifier)).toBe('oi');
    // `as` is reserved.
    expect(freeAlias('audit_sessions', new Set(), sqlIdentifier)).toBe('as2');
  });

  it('linkText and snippetText', () => {
    expect(
      linkText('t', 'e', { columns: ['a', 'b'], otherColumns: ['x', 'y'] }, sqlIdentifier)
    ).toBe('t.a = e.x AND t.b = e.y');
    expect(snippetText('a$b}c\\d')).toBe('a\\$b\\}c\\\\d');
  });
});

describe('ON after a join target', () => {
  it('offers ON with the key text first, then ON and USING', () => {
    const list = at('SELECT * FROM customers c JOIN orders o |', source().value);
    expect(list.entries.slice(0, 3).map((entry) => entry.label)).toEqual([
      'ON o.customer_id = c.id',
      'ON',
      'USING'
    ]);
    expect(list.entries[0]?.insertText).toBe('ON o.customer_id = c.id');
  });
});

describe('an earlier alias that ends with the new alias', () => {
  it('keeps the placeholder out of the earlier alias', () => {
    const extra = {
      customer_orders: [],
      orders: [
        {
          columns: ['customer_order_id'],
          other: { schema: 'public', name: 'customer_orders' },
          otherColumns: ['id'],
          kind: 'foreign-key' as const
        }
      ]
    };
    const list = at('SELECT * FROM customer_orders co JOIN |', source({ extra }).value);
    const snippet = list.entries.find((entry) => entry.kind === 'join');
    expect(snippet?.insertText).toBe('orders ${1:o} ON ${1:o}.customer_order_id = co.id');
  });
});
