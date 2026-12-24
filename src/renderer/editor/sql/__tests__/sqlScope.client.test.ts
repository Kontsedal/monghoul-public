import {
  analyzeScope,
  namedRelations,
  relationAliases,
  type SqlScope
} from '@renderer/editor/sql/sqlScope';
import { lexSql, tokenAt } from '@shared/providers/sql/sqlTokens';
import { describe, expect, it } from 'vitest';

/**
 * The completion's scope of the caret: the statement, the clause, the relations with their aliases,
 * CTEs and derived tables, and strings, quoted names and comments. `|` marks the caret in each
 * text.
 */

const scope = (marked: string, dialect: 'postgresql' | 'clickhouse' = 'postgresql'): SqlScope => {
  const offset = marked.indexOf('|');
  return analyzeScope(marked.replace('|', ''), offset, dialect);
};
const clause = (marked: string, dialect?: 'postgresql' | 'clickhouse') =>
  scope(marked, dialect).clause;
const names = (marked: string, dialect?: 'postgresql' | 'clickhouse') =>
  scope(marked, dialect).relations.map((r) =>
    [r.schema, r.name, r.alias ? `as ${r.alias}` : '', r.kind, r.depth]
      .filter((part) => part !== undefined && part !== '')
      .join(' ')
  );

describe('lexSql', () => {
  it('reads strings, quoted names, comments and dollar quotes as one token each', () => {
    const text = `SELECT 'it''s', E'a\\'b', "Mixed ""Q""", $tag$ ; ' $tag$ -- c ;\n/* x /* y */ ; */ x`;
    const tokens = lexSql(text);
    expect(tokens.map((t) => t.kind)).toEqual([
      'word',
      'string',
      'symbol',
      'string',
      'symbol',
      'quoted',
      'symbol',
      'string',
      'comment',
      'comment',
      'word'
    ]);
    expect(tokens[1]?.value).toBe("it's");
    expect(tokens[3]?.value).toBe("a'b");
    expect(tokens[5]?.value).toBe('Mixed "Q"');
  });

  it('ClickHouse: backticks, a backslash in any string, and no dollar quote', () => {
    const tokens = lexSql("SELECT `a``b`, 'x\\'y', $1 FROM t", 'clickhouse');
    expect(tokens[1]).toMatchObject({ kind: 'quoted', value: 'a`b' });
    expect(tokens[3]).toMatchObject({ kind: 'string', value: "x'y" });
    expect(tokens[5]?.text).toBe('$');
  });

  it('an unclosed string or name runs to the end and is open; the caret at its end is inside', () => {
    const text = "SELECT * FROM t WHERE status = 'shi";
    const tokens = lexSql(text);
    expect(tokens.at(-1)).toMatchObject({ kind: 'string', open: true, value: 'shi' });
    expect(tokenAt(tokens, text.length)?.kind).toBe('string');
    expect(tokenAt(lexSql("x = 'a'"), 7)).toBeUndefined();
  });
});

describe('analyzeScope: the clause', () => {
  it('names the clause of the caret in a SELECT', () => {
    expect(clause('|')).toBe('start');
    expect(clause('SELECT | FROM t')).toBe('select-list');
    expect(clause('SELECT a FROM |')).toBe('from');
    expect(clause('SELECT a FROM t JOIN |')).toBe('join-target');
    expect(clause('SELECT a FROM t JOIN u ON |')).toBe('join-on');
    expect(clause('SELECT a FROM t WHERE |')).toBe('where');
    expect(clause('SELECT a FROM t GROUP BY |')).toBe('group-by');
    expect(clause('SELECT a FROM t GROUP BY a HAVING |')).toBe('having');
    expect(clause('SELECT a FROM t ORDER BY |')).toBe('order-by');
    expect(clause('SELECT a FROM t LIMIT |')).toBe('limit');
  });

  it('names the clause in writes', () => {
    expect(clause('UPDATE |')).toBe('table-target');
    // The column an assignment sets takes a bare name; its value is an expression.
    expect(clause('UPDATE t SET |')).toBe('set-target');
    expect(clause('UPDATE t SET a = 1, |')).toBe('set-target');
    expect(clause('UPDATE t SET a = |')).toBe('set');
    expect(clause('UPDATE t SET a = f(1, |)')).toBe('set');
    expect(clause('INSERT INTO |')).toBe('table-target');
    expect(clause('INSERT INTO sales.orders (|')).toBe('insert-columns');
    expect(clause('INSERT INTO t (a, |) VALUES (1, 2)')).toBe('insert-columns');
    expect(clause('INSERT INTO t (a) VALUES (|')).toBe('values');
    expect(clause('DELETE FROM t WHERE |')).toBe('where');
    expect(clause('ALTER TABLE t UPDATE |', 'clickhouse')).toBe('set-target');
    expect(clause('ALTER TABLE t UPDATE a = |', 'clickhouse')).toBe('set');
    expect(clause('SELECT a FROM t JOIN u USING (|)')).toBe('using');
    expect(clause('DELETE FROM t USING |')).toBe('from');
    expect(clause('SELECT a FROM t WINDOW w AS (PARTITION BY |)')).toBe('group-by');
    expect(clause('SELECT a FROM t FINAL SETTINGS |', 'clickhouse')).toBe('other');
    expect(clause('SELECT a FROM t PREWHERE |', 'clickhouse')).toBe('where');
  });

  it('a function call keeps its block clause; a subquery has its own', () => {
    expect(clause('SELECT a FROM t WHERE lower(|')).toBe('where');
    expect(clause('SELECT a FROM t WHERE id IN (SELECT | FROM u)')).toBe('select-list');
    expect(clause('SELECT a FROM t WHERE id IN (SELECT x FROM u WHERE |)')).toBe('where');
  });

  it('the statement is the one around the caret', () => {
    const s = scope('SELECT 1 FROM a; SELECT | FROM b; SELECT 3');
    expect(s.clause).toBe('select-list');
    expect(s.relations.map((r) => r.name)).toEqual(['b']);
    expect([s.statementStart, s.statementEnd]).toEqual([16, 31]);
  });

  it('says where the caret is: code, a string, a quoted name or a comment', () => {
    expect(scope("SELECT * FROM t WHERE status = 'shi|'").caretIn).toBe('string');
    expect(scope('SELECT "Ord|" FROM t').caretIn).toBe('quoted');
    expect(scope('SELECT 1 -- a comm|ent').caretIn).toBe('comment');
    expect(scope('SELECT |').caretIn).toBe('code');
  });
});

describe('analyzeScope: the relations', () => {
  it('reads aliases with and without AS, schemas, comma joins and join chains', () => {
    expect(
      names('SELECT | FROM sales.orders o JOIN sales.customers AS c ON c.id = o.customer_id')
    ).toEqual(['sales orders as o table 0', 'sales customers as c table 0']);
    expect(names('SELECT | FROM a, b x, "Mixed Case" m')).toEqual([
      'a table 0',
      'b as x table 0',
      'Mixed Case as m table 0'
    ]);
    expect(names('SELECT | FROM a LEFT JOIN b ON true WHERE x')).toEqual([
      'a table 0',
      'b table 0'
    ]);
  });

  it('a keyword after a table is no alias', () => {
    expect(names('SELECT | FROM orders WHERE x = 1')).toEqual(['orders table 0']);
    expect(names('SELECT | FROM events.hits FINAL WHERE x', 'clickhouse')).toEqual([
      'events hits table 0'
    ]);
  });

  it('a subquery: its own relations first, the outer ones after with their depth', () => {
    expect(names('SELECT * FROM t WHERE id IN (SELECT | FROM u x)')).toEqual([
      'u as x table 0',
      't table 1'
    ]);
    expect(names('SELECT d.| FROM (SELECT 1 AS n) d')).toEqual(['as d derived 0']);
    expect(names('SELECT | FROM numbers(10) n', 'clickhouse')).toEqual(['numbers as n derived 0']);
  });

  it('a CTE name is a cte relation, and the statement lists its CTEs', () => {
    const s = scope(
      'WITH recent AS (SELECT id FROM orders), big AS MATERIALIZED (SELECT 1) SELECT r.| FROM recent r'
    );
    expect(s.ctes).toEqual(['recent', 'big']);
    expect(s.relations.map((r) => [r.name, r.alias, r.kind])).toEqual([['recent', 'r', 'cte']]);
  });

  it('writes name their target; ClickHouse ALTER UPDATE names no table after UPDATE', () => {
    expect(names('UPDATE sales.orders o SET |')).toEqual(['sales orders as o table 0']);
    expect(names('INSERT INTO sales.orders (|')).toEqual(['sales orders table 0']);
    expect(names('DELETE FROM t WHERE |')).toEqual(['t table 0']);
    expect(names('ALTER TABLE events.hits UPDATE x = 1 WHERE |', 'clickhouse')).toEqual([
      'events hits table 0'
    ]);
  });

  it('half-typed text answers less, never throws', () => {
    expect(names('SELECT * FROM |')).toEqual([]);
    expect(names('SELECT * FROM sales.|')).toEqual([]);
    expect(scope('SELECT (((( |').clause).toBe('select-list');
    expect(scope("SELECT ' unclosed |").caretIn).toBe('string');
  });
});

describe('relationAliases', () => {
  it("gives each alias's table, in every block, and leaves out an alias of two tables", () => {
    const text =
      'SELECT o.id FROM orders o JOIN customers AS c ON c.id = o.customer_id ' +
      'WHERE EXISTS (SELECT 1 FROM items i WHERE i.order_id = o.id)';
    expect([...relationAliases(text)]).toEqual([
      ['o', 'orders'],
      ['c', 'customers'],
      ['i', 'items']
    ]);
    expect([...relationAliases('SELECT * FROM a x; SELECT * FROM b x')]).toEqual([]);
    expect([...relationAliases('SELECT * FROM a x UNION SELECT * FROM a x')]).toEqual([['x', 'a']]);
    expect([...relationAliases('SELECT * FROM orders')]).toEqual([]);
  });
});

describe('namedRelations', () => {
  it('lists each table of every statement and subquery once; no CTE and no derived table', () => {
    const text =
      'WITH r AS (SELECT * FROM sales.orders) SELECT * FROM r JOIN Customers c ON true;\n' +
      'SELECT * FROM "Mixed" WHERE id IN (SELECT id FROM sales.orders o2) AND x IN (SELECT 1 FROM numbers(3))';
    const found = namedRelations(text);
    expect(found).toHaveLength(3);
    expect(found).toEqual(
      expect.arrayContaining([
        { schema: 'sales', name: 'orders' },
        { name: 'customers' },
        { name: 'Mixed' }
      ])
    );
  });

  it('ClickHouse keeps the case; the limit holds', () => {
    expect(namedRelations('SELECT * FROM Events.Hits', 'clickhouse')).toEqual([
      { schema: 'Events', name: 'Hits' }
    ]);
    expect(namedRelations('SELECT * FROM a, b, c, d', 'postgresql', 2)).toHaveLength(2);
  });
});

describe('analyzeScope: UNION arms, subqueries and CTEs', () => {
  it('only the arm of a UNION that holds the caret', () => {
    expect(names('SELECT | FROM t UNION ALL SELECT * FROM u')).toEqual(['t table 0']);
    expect(names('SELECT * FROM t UNION SELECT | FROM u')).toEqual(['u table 0']);
    expect(names('SELECT * FROM t EXCEPT SELECT * FROM u WHERE id IN (SELECT | FROM v)')).toEqual([
      'v table 0',
      'u table 1'
    ]);
  });

  it("INSERT's target is out of the query that gives the rows, in its column list and RETURNING", () => {
    expect(names('INSERT INTO t SELECT | FROM u')).toEqual(['u table 0']);
    expect(names('INSERT INTO t (|) SELECT * FROM u')).toEqual(['t table 0', 'u table 0']);
    expect(names('INSERT INTO t VALUES (1) RETURNING |')).toEqual(['t table 0']);
    expect(names('INSERT INTO t SELECT * FROM u ON CONFLICT (id) DO UPDATE SET a = |')).toEqual([
      't table 0',
      'u table 0'
    ]);
  });

  it('DELETE ... USING and MERGE ... USING name relations', () => {
    expect(names('DELETE FROM t USING u, v w WHERE |')).toEqual([
      't table 0',
      'u table 0',
      'v as w table 0'
    ]);
    expect(names('MERGE INTO t USING u ON t.id = u.id WHEN MATCHED THEN UPDATE SET a = |')).toEqual(
      ['t table 0', 'u table 0']
    );
    // JOIN ... USING (cols) names no relation.
    expect(names('SELECT * FROM t JOIN u USING (|)')).toEqual(['t table 0', 'u table 0']);
  });

  it('a subquery in FROM and a CTE body see no outer relation; one in an expression does', () => {
    expect(names('SELECT * FROM (SELECT | FROM t) s, u')).toEqual(['t table 0']);
    expect(names('SELECT * FROM u, (SELECT | FROM t) s')).toEqual(['t table 0']);
    expect(names('WITH c AS (SELECT | FROM t) SELECT * FROM c JOIN u ON true')).toEqual([
      't table 0'
    ]);
    expect(names('SELECT * FROM u JOIN LATERAL (SELECT | FROM t) s ON true')).toEqual([
      't table 0',
      'u table 1',
      'as s derived 1'
    ]);
    expect(names('SELECT * FROM v WHERE EXISTS (SELECT | FROM t)')).toEqual([
      't table 0',
      'v table 1'
    ]);
  });

  it('a CTE of a nested block is a CTE there, and an outer CTE is seen inside', () => {
    expect(names('SELECT * FROM t WHERE EXISTS (WITH x AS (SELECT 1) SELECT x.| FROM x)')).toEqual([
      'x cte 0',
      't table 1'
    ]);
    expect(
      scope('WITH c AS (SELECT 1) SELECT * FROM t WHERE id IN (SELECT | FROM c)').ctes
    ).toEqual(['c']);
    expect(
      namedRelations('SELECT * FROM t WHERE EXISTS (WITH x AS (SELECT 1) SELECT * FROM x)')
    ).toEqual([{ name: 't' }]);
  });

  it('ARRAY JOIN, INTO OUTFILE, SELECT INTO a variable and DEFAULT VALUES name no relation', () => {
    expect(names('SELECT | FROM t ARRAY JOIN arr AS e', 'clickhouse')).toEqual(['t table 0']);
    expect(names('SELECT | FROM t LEFT ARRAY JOIN a.arr', 'clickhouse')).toEqual(['t table 0']);
    expect(names("SELECT | FROM t INTO OUTFILE 'x.csv'", 'clickhouse')).toEqual(['t table 0']);
    expect(names('SELECT x INTO var FROM t WHERE |')).toEqual(['t table 0']);
    expect(names('INSERT INTO t DEFAULT VALUES RETURNING |')).toEqual(['t table 0']);
  });

  it("ClickHouse's # comment and nested block comments, as the sidecar reads them", () => {
    expect(clause("SELECT * FROM t # don't\nWHERE |", 'clickhouse')).toBe('where');
    expect(scope("SELECT * FROM t # don't\nWHERE |", 'clickhouse').caretIn).toBe('code');
    expect(clause("/* a /* b */ c' */ SELECT * FROM t WHERE |", 'clickhouse')).toBe('where');
    // `#` alone is no comment.
    expect(lexSql('SELECT a#b', 'clickhouse').some((t) => t.kind === 'comment')).toBe(false);
  });
});

describe('analyzeScope: bodies and the select list', () => {
  const slice = (text: string, range?: { start: number; end: number }) =>
    range ? text.slice(range.start, range.end) : undefined;

  it('gives each CTE its body and column list, and a derived table its body', () => {
    const text =
      'WITH r (a, b) AS (SELECT id, total FROM orders) SELECT * FROM (SELECT 1 AS x) d, r';
    const scope = analyzeScope(text, text.length);
    expect(scope.cteDefs).toHaveLength(1);
    expect(scope.cteDefs[0]?.columns).toEqual(['a', 'b']);
    expect(slice(text, scope.cteDefs[0]?.body)).toBe('SELECT id, total FROM orders');
    const derived = scope.relations.find((relation) => relation.kind === 'derived');
    expect(slice(text, derived?.body)).toBe('SELECT 1 AS x');
  });

  it("gives the select list of the caret's own arm", () => {
    const plain = 'SELECT DISTINCT id, total AS amount FROM orders ORDER BY ';
    expect(slice(plain, analyzeScope(plain, plain.length).select)?.trim()).toBe(
      'DISTINCT id, total AS amount'
    );
    const union = 'SELECT a FROM t UNION SELECT b AS c FROM u ORDER BY ';
    expect(slice(union, analyzeScope(union, union.length).select)?.trim()).toBe('b AS c');
    const nested = 'SELECT x FROM t WHERE id IN (SELECT y AS z FROM u WHERE ';
    expect(slice(nested, analyzeScope(nested, nested.length).select)?.trim()).toBe('y AS z');
  });
});
