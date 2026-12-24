import { describe, expect, it } from 'bun:test';
import { parsePostgresStatements } from '@sidecar/providers/postgresql/statements/postgresqlParser';
import { editableSelect } from '@sidecar/providers/postgresql/writes/postgresqlEditShape';

/**
 * The SELECT shape a grid edit needs: one table, plain columns or `*`, with WHERE, ORDER BY, LIMIT
 * and OFFSET. Every other shape gives a read-only result.
 */

async function shape(sql: string) {
  const outcome = await parsePostgresStatements(sql);
  if (!outcome.ok) throw new Error(`parse error: ${outcome.message}`);
  expect(outcome.statements).toHaveLength(1);
  return editableSelect(outcome.statements[0]!);
}

describe('editableSelect', () => {
  it('accepts one table with plain columns, star, an alias and the read clauses', async () => {
    expect(await shape('SELECT * FROM sales.orders')).toEqual({ schema: 'sales', name: 'orders' });
    expect(await shape('TABLE orders')).toEqual({ schema: null, name: 'orders' });
    expect(
      await shape(
        'SELECT o.id, o.total AS t, status FROM ONLY "Sales"."Orders" AS o WHERE o.total > 5 ORDER BY id DESC LIMIT 100 OFFSET 20'
      )
    ).toEqual({ schema: 'Sales', name: 'Orders' });
    expect(await shape('SELECT o.* FROM orders o')).toEqual({ schema: null, name: 'orders' });
    expect(await shape('SELECT sales.orders.id FROM sales.orders')).toEqual({
      schema: 'sales',
      name: 'orders'
    });
    expect(await shape('SELECT orders.id FROM orders WHERE lower(status) = $$x$$')).toEqual({
      schema: null,
      name: 'orders'
    });
  });
});

describe('editableSelect refuses every other shape', () => {
  const refused = [
    'SELECT * FROM a JOIN b ON a.id = b.a_id',
    'SELECT * FROM a, b',
    'SELECT * FROM (SELECT * FROM a) s',
    'WITH x AS (SELECT * FROM a) SELECT * FROM x',
    'SELECT DISTINCT id FROM a',
    'SELECT DISTINCT ON (id) id FROM a',
    'SELECT status, count(*) FROM a GROUP BY status',
    'SELECT id FROM a GROUP BY id HAVING count(*) > 1',
    'SELECT id, row_number() OVER w FROM a WINDOW w AS (ORDER BY id)',
    'SELECT id FROM a UNION SELECT id FROM b',
    'SELECT id FROM a FOR UPDATE',
    'SELECT id INTO TEMP t FROM a',
    'SELECT id + 1 FROM a',
    'SELECT upper(name) FROM a',
    "SELECT 'x' AS label, id FROM a",
    'SELECT id FROM a WHERE id IN (SELECT a_id FROM b)',
    'SELECT id FROM a ORDER BY (SELECT 1)',
    'SELECT b.id FROM a',
    'SELECT x.a.id FROM a',
    'SELECT a.id FROM a AS z',
    'SELECT * FROM generate_series(1, 3)',
    'VALUES (1)',
    'SELECT 1',
    'SELECT * FROM mydb.sales.orders'
  ];
  for (const sql of refused) {
    it(sql, async () => {
      expect(await shape(sql)).toBeNull();
    });
  }

  it('is null for a statement that is not a SELECT', async () => {
    expect(await shape('UPDATE a SET x = 1 WHERE id = 1')).toBeNull();
    expect(await shape('EXPLAIN SELECT * FROM a')).toBeNull();
  });
});
