import { functionsNamed } from '@renderer/editor/sql/functions/sqlFunctions';
import {
  isParametric,
  parameterIndex,
  signatureAt,
  signatureInfo
} from '@renderer/editor/sql/functions/sqlSignature';
import {
  KEYWORD_ENTRIES,
  type SqlColumnFacts,
  type SqlCompletionSource,
  type SqlLink
} from '@renderer/editor/sql/sqlCompletion';
import { hoverAt, plainText } from '@renderer/editor/sql/sqlHover';
import { describe, expect, it } from 'vitest';

/** The hover and the signature help of the SQL editor. */

const COLUMNS: Record<string, SqlColumnFacts[]> = {
  orders: [
    { name: 'id', type: 'bigint', primaryKey: true, notNull: true },
    { name: 'customer_id', type: 'bigint', notNull: true, comment: 'Who placed the order.' },
    { name: 'status', type: 'order_status', values: ['new', 'paid', 'shipped'] },
    { name: 'created_at', type: 'timestamptz', default: 'now()', hasDefault: true }
  ],
  customers: [
    { name: 'id', type: 'bigint', primaryKey: true, notNull: true },
    { name: 'email', type: 'text' }
  ]
};
const LINKS: Record<string, SqlLink[]> = {
  orders: [
    {
      columns: ['customer_id'],
      other: { schema: 'public', name: 'customers' },
      otherColumns: ['id'],
      kind: 'foreign-key'
    }
  ]
};

const loads: unknown[] = [];
const source: SqlCompletionSource = {
  entries: KEYWORD_ENTRIES,
  incomplete: false,
  columnsOf: (ref) => COLUMNS[ref.name],
  linksOf: (ref) => LINKS[ref.name] ?? [],
  resolve: (ref) => ({ schema: ref.schema ?? 'public', name: ref.name }),
  commentOf: (ref) =>
    ref.name === 'orders'
      ? 'One row a placed order.'
      : ref.name === 'customers'
        ? '# Fake heading\n![image](https://example.invalid/pixel) <b>x</b>'
        : undefined,
  load: (refs) => loads.push(refs)
};

/** The hover at the `|`, which stands just before the hovered name's last letter. */
const hover = (marked: string) => {
  const offset = marked.indexOf('|');
  return hoverAt(marked.replace('|', ''), offset, source, 'postgresql');
};

describe('hoverAt', () => {
  it('a qualified column: its type, its key to the other table, its comment', () => {
    const lines = hover('SELECT o.customer_i|d FROM orders o')?.lines.join('\n') ?? '';
    expect(lines).toContain('`o.customer_id`: `bigint`');
    expect(lines).toContain('FK -> customers\\(id\\)');
    expect(lines).toContain('NOT NULL');
    expect(lines).toContain('Who placed the order\\.');
  });

  it('an enum column lists its labels; a default and a key show', () => {
    expect(hover("SELECT * FROM orders WHERE statu|s = 'paid'")?.lines.join('\n')).toContain(
      "Values: 'new', 'paid', 'shipped'"
    );
    expect(hover('SELECT created_a|t FROM orders')?.lines.join('\n')).toContain('default `now()`');
    expect(hover('SELECT i|d FROM orders')?.lines.join('\n')).toContain('PK');
  });

  it('a relation and an alias name the table, its columns and its comment', () => {
    const table = hover('SELECT * FROM order|s o')?.lines ?? [];
    expect(table[0]).toBe('`public.orders`');
    expect(table[1]).toBe('4 columns · PK (id)');
    expect(table[2]).toBe('One row a placed order\\.');
    expect(hover('SELECT |o.id FROM orders o')?.lines[0]).toBe('`o`: alias of `public.orders`');
  });

  it('a function before its bracket shows its signatures', () => {
    const lines = hover('SELECT lowe|r(email) FROM customers')?.lines ?? [];
    expect(lines[0]).toMatch(/^`lower\(.*\) -> text`$/);
  });

  it('a name two relations share, a string and a keyword show nothing', () => {
    expect(hover('SELECT i|d FROM orders o JOIN customers c ON true')).toBeNull();
    expect(hover("SELECT 'i|d' FROM orders")).toBeNull();
    expect(hover('SELE|CT id FROM orders')).toBeNull();
    expect(hover('SELECT id FROM orders -- i|d')).toBeNull();
    expect(hover('SELECT * FROM orders WHERE id i|n (1, 2)')).toBeNull();
  });

  it('a relation with its schema, and a relation before its column list', () => {
    expect(hover('SELECT * FROM public.order|s')?.lines[0]).toBe('`public.orders`');
    expect(hover('INSERT INTO order|s (id) VALUES (1)')?.lines[0]).toBe('`public.orders`');
    expect(hover('SELECT o.customer_i|d FROM public.orders o')?.lines[0]).toBe(
      '`o.customer_id`: `bigint`'
    );
  });

  it('a relation not loaded shows nothing and asks the loader once', () => {
    loads.length = 0;
    expect(hover('SELECT * FROM audi|t')).toBeNull();
    expect(loads).toEqual([[{ name: 'audit' }]]);
    // A bare name with a relation not loaded: no answer, the name may be its column.
    expect(hover('SELECT current_dat|e FROM audit')).toBeNull();
  });

  it('a keyword-like function shows when no column of the block has the name', () => {
    expect(hover('SELECT current_dat|e FROM orders')?.lines[0]).toBe('`current_date -> date`');
    expect(hover('SELECT current_dat|e')?.lines[0]).toBe('`current_date -> date`');
  });
});

describe('signatureAt and signatureInfo', () => {
  const sig = (marked: string, dialect: 'postgresql' | 'clickhouse' = 'postgresql') => {
    const offset = marked.indexOf('|');
    return signatureAt(marked.replace('|', ''), offset, dialect);
  };

  it('names the call and the argument the caret is in', () => {
    expect(sig('SELECT substr(a, |')).toEqual({ fn: 'substr', active: 1 });
    expect(sig('SELECT substr(a, lower(b|')).toEqual({ fn: 'lower', active: 0 });
    expect(sig('SELECT substr(a, (1 + |')).toEqual({ fn: 'substr', active: 1 });
    expect(sig('SELECT substr(a, (1 + 2), |')).toEqual({ fn: 'substr', active: 2 });
    expect(sig('SELECT quantile(0.5)(|', 'clickhouse')).toBeNull();
    expect(sig("SELECT substr('a, |")).toBeNull();
    expect(sig('SELECT a FROM t WHERE |')).toBeNull();
    expect(sig('SELECT substr(a, b); SELECT |')).toBeNull();
    expect(sig('SELECT substr(a, /* x, y */ |')).toEqual({ fn: 'substr', active: 1 });
  });

  it('a bracket that holds no call gives none; a table function after FROM is a call', () => {
    expect(sig('SELECT 1 WHERE x in (1, |', 'clickhouse')).toBeNull();
    expect(sig('SELECT 1 WHERE x IN (1, |')).toBeNull();
    expect(sig('INSERT INTO t (a, |')).toBeNull();
    expect(sig('INSERT INTO t VALUES (1, |')).toBeNull();
    expect(sig('SELECT * FROM a JOIN b USING (id, |')).toBeNull();
    expect(sig('SELECT count(*) OVER (PARTITION BY a, |')).toBeNull();
    expect(sig('SELECT * FROM generate_series(1, |')).toEqual({
      fn: 'generate_series',
      active: 1
    });
  });

  it('marks the parameter: an optional one by its place, `...` for every argument past the list', () => {
    const lag = functionsNamed('postgresql', 'lag')[0];
    const coalesce = functionsNamed('postgresql', 'coalesce')[0];
    const quantile = functionsNamed('clickhouse', 'quantile')[0];
    if (!lag || !coalesce || !quantile) throw new Error('a function is missing');
    const text = (info: ReturnType<typeof signatureInfo>, index: number | null) => {
      const parameter = index === null ? undefined : info.parameters[index];
      return parameter ? info.label.slice(...parameter.label) : null;
    };
    const lagInfo = signatureInfo(lag);
    expect(lagInfo.parameters.map((_, i) => text(lagInfo, i))).toEqual([
      'value anycompatible',
      'offset integer',
      'default anycompatible'
    ]);
    expect(parameterIndex(lagInfo, 3)).toBeNull();
    const coalesceInfo = signatureInfo(coalesce);
    expect(text(coalesceInfo, parameterIndex(coalesceInfo, 0))).toBe('value any');
    expect(text(coalesceInfo, parameterIndex(coalesceInfo, 4))).toBe('...');
    // ClickHouse's parametric form: the last bracket holds the arguments.
    const quantileInfo = signatureInfo(quantile);
    expect(quantileInfo.parameters.map((_, i) => text(quantileInfo, i))).toEqual(['x']);
  });

  it('gives each parameter its place in the label', () => {
    const substr = functionsNamed('postgresql', 'substr')[0];
    if (!substr) throw new Error('no substr');
    const info = signatureInfo(substr);
    const names = info.parameters.map(({ label: [start, end] }) => info.label.slice(start, end));
    expect(names.length).toBeGreaterThanOrEqual(2);
    for (const name of names) expect(name.trim()).toBe(name);
    expect(info.label.startsWith('substr(')).toBe(true);
  });
});

describe('hover owners, declarations, escaped text', () => {
  it('in FROM the name after a keyword is the relation, the word after it its alias', () => {
    expect(hover('SELECT * FROM order|s x JOIN customers orders ON true')?.lines[0]).toBe(
      '`public.orders`'
    );
    expect(hover('SELECT * FROM orders x JOIN customers order|s ON true')?.lines[0]).toBe(
      '`orders`: alias of `public.customers`'
    );
  });

  it('a subquery or a relation not loaded may own a bare name: no hover', () => {
    expect(hover('SELECT i|d FROM orders JOIN (SELECT id FROM customers) q ON true')).toBeNull();
    expect(hover('SELECT customer_i|d FROM orders JOIN audit ON true')).toBeNull();
    // With every owner known, the one owner shows.
    expect(hover('SELECT emai|l FROM orders JOIN (SELECT id FROM customers) q ON true')).toBeNull();
    expect(
      hover('SELECT customer_i|d FROM orders JOIN (SELECT email FROM customers) q ON true')
        ?.lines[0]
    ).toBe('`orders.customer_id`: `bigint`');
  });

  it('a CTE column shows its type', () => {
    expect(hover('WITH r AS (SELECT status FROM orders) SELECT r.statu|s FROM r')?.lines[0]).toBe(
      '`r.status`: `order_status`'
    );
  });

  it('a comment from the database shows as text, never as Markdown', () => {
    const lines = hover('SELECT * FROM customer|s')?.lines ?? [];
    expect(lines[2]).toBe(
      '\\# Fake heading  \n\\!\\[image\\]\\(https://example\\.invalid/pixel\\) \\<b\\>x\\</b\\>'
    );
    expect(plainText('a_b*c`d')).toBe('a\\_b\\*c\\`d');
  });
});

describe('declarations, keyword brackets, parametric functions', () => {
  const sig = (marked: string) => {
    const offset = marked.indexOf('|');
    return signatureAt(marked.replace('|', ''), offset, 'postgresql');
  };

  it('a bracket that declares columns gives none', () => {
    expect(sig('INSERT INTO public.substr(a, |')).toBeNull();
    expect(sig('WITH substr(a, |) AS (SELECT 1, 2) SELECT * FROM substr')).toBeNull();
    expect(sig('WITH x AS (SELECT 1), substr(a, |) AS (SELECT 1, 2) SELECT 1')).toBeNull();
    expect(sig('CREATE TABLE lower (a int, |')).toBeNull();
  });

  it("a keyword's bracket is a group inside the outer call", () => {
    expect(sig('SELECT coalesce(CASE WHEN true THEN (1 + |')).toEqual({
      fn: 'coalesce',
      active: 0
    });
    expect(sig('SELECT coalesce(x IN (1, |')).toEqual({ fn: 'coalesce', active: 0 });
    expect(sig('SELECT coalesce(a, b) AS x, lower(|')).toEqual({ fn: 'lower', active: 0 });
  });

  it('a parametric ClickHouse function is told apart', () => {
    const quantile = functionsNamed('clickhouse', 'quantile')[0];
    const count = functionsNamed('clickhouse', 'count')[0];
    if (!quantile || !count) throw new Error('a function is missing');
    expect(isParametric(quantile)).toBe(true);
    expect(isParametric(count)).toBe(false);
  });
});
