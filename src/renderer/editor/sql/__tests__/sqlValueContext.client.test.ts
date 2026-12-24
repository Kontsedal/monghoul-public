import type { SqlColumnFacts, SqlCompletionSource } from '@renderer/editor/sql/sqlCompletion';
import { valueColumn, valueContextAt, valueText } from '@renderer/editor/sql/sqlValueContext';
import { describe, expect, it } from 'vitest';

/** The context at the `|` of `text`. */
function at(text: string, dialect: 'postgresql' | 'clickhouse' = 'postgresql') {
  const offset = text.indexOf('|');
  const clean = text.slice(0, offset) + text.slice(offset + 1);
  return { clean, offset, context: valueContextAt(clean, offset, dialect) };
}

const named = (text: string, dialect: 'postgresql' | 'clickhouse' = 'postgresql') => {
  const { context } = at(text, dialect);
  return context ? [...context.qualifier, context.column].join('.') : null;
};

describe('valueContextAt', () => {
  it('finds the column of a comparison, bare, quoted or qualified', () => {
    expect(named("SELECT * FROM t WHERE status = 'shi|'")).toBe('status');
    expect(named(`SELECT * FROM t WHERE "Status" = 'shi|'`)).toBe('Status');
    expect(named(`SELECT * FROM t o WHERE o."status" = '|'`)).toBe('o.status');
    expect(named(`SELECT * FROM t WHERE "sales"."orders"."status" = '|'`)).toBe(
      'sales.orders.status'
    );
    expect(named("SELECT * FROM t WHERE Status <> '|'")).toBe('status');
    expect(named("SELECT * FROM t WHERE status != '|'")).toBe('status');
    expect(named("SELECT * FROM t WHERE Status == '|'", 'clickhouse')).toBe('Status');
  });

  it('finds the column of an IN list, after earlier strings', () => {
    expect(named("SELECT * FROM t WHERE status IN ('a', 'b', '|')")).toBe('status');
    expect(named("SELECT * FROM t WHERE status NOT IN ('|')")).toBe('status');
    expect(named("SELECT * FROM t WHERE status GLOBAL IN ('a', '|')", 'clickhouse')).toBe('status');
  });

  it('finds the column of UPDATE ... SET and of an INSERT tuple with a column list', () => {
    expect(named("UPDATE t SET status = '|' WHERE id = 1")).toBe('status');
    expect(named("INSERT INTO sales.orders (id, status) VALUES (1, '|')")).toBe(
      'sales.orders.status'
    );
    expect(named("INSERT INTO orders (status, id) VALUES ('|', 1)")).toBe('orders.status');
    expect(named("INSERT INTO orders (id, status) VALUES (1, 'a'), (2, '|')")).toBe(
      'orders.status'
    );
  });

  it('gives null where the string names no column', () => {
    for (const text of [
      "SELECT * FROM t WHERE status LIKE '%x|'",
      "SELECT * FROM t WHERE status = 'a' || '|'",
      "SELECT * FROM t WHERE lower(status) = '|'",
      "SELECT '|'",
      "SELECT * FROM t WHERE status = 'a'|",
      "SELECT * FROM t WHERE status = '|'::text",
      'SELECT * FROM t -- status = |',
      "INSERT INTO orders VALUES (1, '|')",
      "INSERT INTO orders (id, status) VALUES (f(1), '|')",
      "SELECT * FROM t WHERE status = ANY(ARRAY['|'])",
      'SELECT $$ status = | $$',
      "SELECT * FROM t WHERE x = 1 AND '|' = status"
    ]) {
      expect(at(text).context, text).toBeNull();
    }
  });

  it('gives the inside of the quotes, an open string to its end, and the escape rule', () => {
    const closed = at("SELECT * FROM t WHERE status = 'de|l'");
    expect(closed.context).toMatchObject({ innerStart: 32, innerEnd: 35, escaped: false });
    const open = at("SELECT * FROM t WHERE status = 'de|");
    expect(open.context).toMatchObject({ innerStart: 32, innerEnd: 34 });
    expect(at("SELECT * FROM t WHERE status = E'it\\'s|'").context).toMatchObject({
      innerStart: 33,
      escaped: true
    });
    expect(at("SELECT * FROM t WHERE status = 'it''s|'").context?.column).toBe('status');
    // Each statement reads its own column.
    expect(named("SELECT 1 FROM a WHERE x = 'q'; SELECT * FROM t WHERE status = '|'")).toBe(
      'status'
    );
  });
});

describe('valueColumn: the relation of the column', () => {
  const COLUMNS: Record<string, SqlColumnFacts[]> = {
    orders: [
      { name: 'id', type: 'integer' },
      { name: 'status', type: 'order_status', values: ['pending', 'delivered'] }
    ],
    returns: [
      { name: 'id', type: 'integer' },
      { name: 'status', type: 'return_status', values: ['open', 'closed'] }
    ]
  };
  const source: SqlCompletionSource = {
    entries: [],
    incomplete: false,
    columnsOf: (ref) => COLUMNS[ref.name] ?? [],
    load: () => {}
  };
  const resolve = (text: string) => {
    const { clean, offset, context } = at(text);
    if (!context) return 'no context';
    const column = valueColumn(clean, offset, context, source, 'postgresql');
    return column === 'loading' || column === null ? column : column.values;
  };

  it('takes the alias, the one owner, or the INSERT target', () => {
    expect(resolve("SELECT * FROM orders o JOIN returns r ON true WHERE r.status = '|'")).toEqual([
      'open',
      'closed'
    ]);
    expect(resolve("SELECT * FROM orders WHERE status = '|'")).toEqual(['pending', 'delivered']);
    expect(resolve("INSERT INTO returns (id, status) VALUES (1, '|')")).toEqual(['open', 'closed']);
  });

  it('gives null for a name two relations share, a CTE, and a column with no values', () => {
    expect(resolve("SELECT * FROM orders JOIN returns ON true WHERE status = '|'")).toBeNull();
    expect(resolve("WITH c AS (SELECT 1) SELECT * FROM c WHERE status = '|'")).toBeNull();
    expect(resolve("SELECT * FROM orders WHERE id = '|'")).toBeUndefined();
  });

  it("reads a CTE's or a subquery's column through its body", () => {
    expect(
      resolve("WITH r AS (SELECT id, status FROM returns) SELECT * FROM r WHERE status = '|'")
    ).toEqual(['open', 'closed']);
    expect(
      resolve("WITH r AS (SELECT * FROM returns) SELECT * FROM r WHERE r.status = '|'")
    ).toEqual(['open', 'closed']);
    expect(resolve("SELECT * FROM (SELECT status AS s FROM orders) x WHERE x.s = '|'")).toEqual([
      'pending',
      'delivered'
    ]);
    expect(
      resolve("WITH r (st) AS (SELECT status FROM returns) SELECT * FROM r WHERE st IN ('|')")
    ).toEqual(['open', 'closed']);
    // An expression gives no labels, and a CTE beside a table that has the name is ambiguous.
    expect(
      resolve(
        "WITH r AS (SELECT lower(status) AS status FROM returns) SELECT * FROM r WHERE status = '|'"
      )
    ).toBeUndefined();
    expect(
      resolve("WITH r AS (SELECT status FROM returns) SELECT * FROM r, orders WHERE status = '|'")
    ).toBeNull();
  });

  it('PostgreSQL reads no table past its alias; ClickHouse does', () => {
    expect(resolve("SELECT * FROM orders o WHERE orders.status = '|'")).toBeNull();
    const { clean, offset, context } = at(
      "SELECT * FROM orders o WHERE orders.status = '|'",
      'clickhouse'
    );
    const column = valueColumn(clean, offset, context!, source, 'clickhouse');
    expect(column === 'loading' || column === null ? column : column.values).toEqual([
      'pending',
      'delivered'
    ]);
  });

  it('gives loading while the columns are not loaded', () => {
    const loading: SqlCompletionSource = { ...source, columnsOf: () => undefined };
    const { clean, offset, context } = at("SELECT * FROM orders WHERE status = '|'");
    expect(valueColumn(clean, offset, context!, loading, 'postgresql')).toBe('loading');
  });
});

describe('valueText', () => {
  const plain = { qualifier: [], column: 'c', innerStart: 0, innerEnd: 0, escaped: false };
  it('doubles a quote; an escaped string doubles a backslash; ClickHouse escapes both', () => {
    expect(valueText("it's", plain, 'postgresql')).toBe("it''s");
    expect(valueText("a\\'b", { ...plain, escaped: true }, 'postgresql')).toBe("a\\\\''b");
    expect(valueText("a\\'b", { ...plain, escaped: true }, 'clickhouse')).toBe("a\\\\\\'b");
  });
});

describe('the range of a string the user has not closed', () => {
  it('ends at the word at the caret, not at a later quote of the line', () => {
    const text = "SELECT * FROM t WHERE status = 'x AND kind = 'y'";
    const offset = text.indexOf("'x") + 2;
    const context = valueContextAt(text, offset, 'postgresql');
    expect(context?.innerEnd).toBe(offset);
    const closed = "SELECT * FROM t WHERE status = 'del'";
    expect(valueContextAt(closed, closed.indexOf('del') + 2, 'postgresql')?.innerEnd).toBe(
      closed.indexOf('del') + 3
    );
  });
});

describe('a closed string is replaced whole', () => {
  it('a label replaces the whole inside of a closed string, never a part of it', () => {
    const text = "SELECT * FROM t WHERE status = 'in progress' AND x = 1";
    const start = text.indexOf("'in") + 1;
    const context = valueContextAt(text, start, 'postgresql');
    expect(context).toMatchObject({ innerStart: start, innerEnd: text.indexOf("' AND") });
    const last = "SELECT * FROM t WHERE status = 'in progress'";
    expect(valueContextAt(last, last.indexOf("'in") + 1, 'postgresql')?.innerEnd).toBe(
      last.length - 1
    );
    const list = "SELECT * FROM t WHERE status IN ('in progress', 'x')";
    expect(valueContextAt(list, list.indexOf("'in") + 1, 'postgresql')?.innerEnd).toBe(
      list.indexOf("',")
    );
  });
});
