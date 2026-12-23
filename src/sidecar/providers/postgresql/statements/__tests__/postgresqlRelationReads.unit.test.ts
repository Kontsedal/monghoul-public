import { describe, expect, it } from 'bun:test';
import { relationsReadMoreThanOnce } from '@sidecar/providers/postgresql/statements/postgresqlRelationReads';

/**
 * The relations a statement reads more than once, from the real parser's tree: the lookups link a
 * key of more columns only for a relation the statement reads one time.
 */

const ORDERS = { schema: 'sales', name: 'orders' };
const CUSTOMERS = { schema: 'sales', name: 'customers' };

const twice = async (text: string) => {
  const found = await relationsReadMoreThanOnce(text, [ORDERS, CUSTOMERS]);
  return found === null ? null : [...found].sort();
};

describe('relationsReadMoreThanOnce', () => {
  it('names a relation of a self-join, a subquery or a second schema-free name', async () => {
    expect(
      await twice(
        'SELECT a.customer_id, b.region FROM sales.orders a JOIN orders b ON a.id <> b.id'
      )
    ).toEqual([0]);
    expect(
      await twice(
        'SELECT o.customer_id, o.region FROM orders o WHERE EXISTS (SELECT 1 FROM sales.orders x)'
      )
    ).toEqual([0]);
    expect(
      await twice(
        'SELECT o.customer_id FROM orders o JOIN customers c ON c.id = o.customer_id JOIN customers d ON true'
      )
    ).toEqual([1]);
  });

  it('names nothing for a read of each relation one time, or of another schema', async () => {
    expect(
      await twice(
        'SELECT o.customer_id, o.region FROM sales.orders o JOIN sales.customers c ON c.id = o.customer_id'
      )
    ).toEqual([]);
    expect(
      await twice('SELECT o.customer_id FROM sales.orders o JOIN archive.orders a ON true')
    ).toEqual([]);
  });

  it('cannot tell a CTE read two times, nor a text it cannot read', async () => {
    expect(
      await twice('WITH o AS (SELECT * FROM sales.orders) SELECT a.id FROM o a JOIN o b ON true')
    ).toBeNull();
    expect(await twice('SELECT FROM WHERE')).toBeNull();
    expect(await twice('SELECT 1; SELECT 2')).toBeNull();
    // A CTE read one time reads its relations one time.
    expect(await twice('WITH o AS (SELECT * FROM sales.orders) SELECT a.id FROM o a')).toEqual([]);
  });
});
