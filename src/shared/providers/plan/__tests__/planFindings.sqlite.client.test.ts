import type { PlanFinding } from '@shared/providers/plan/planFindings';
import { sqlitePlanModel } from '@shared/providers/plan/planModel.sqlite';
import { sqliteNamesOf } from '@shared/providers/plan/planStatement';
import type { SqliteTableStats } from '@shared/providers/sql/sqlResult';
import { SQLITE_PLAN_ROOT, type SqlitePlanNode } from '@shared/providers/sqlite/sqlitePlan';
import { describe, expect, it } from 'vitest';

/**
 * The rules of a SQLite plan, each with a plan that triggers it and one that must not. The steps
 * are the lines SQLite 3.53 gave for a probe.
 */

const step = (nodeType: string, children: SqlitePlanNode[] = []): SqlitePlanNode => ({
  nodeType,
  children
});
const planOf = (steps: SqlitePlanNode[], tableStats?: SqliteTableStats): SqlitePlanNode => ({
  ...step(SQLITE_PLAN_ROOT, steps),
  ...(tableStats ? { tableStats } : {})
});
const findingsOf = (plan: SqlitePlanNode): PlanFinding[] => sqlitePlanModel(plan).findings ?? [];
const rule = (plan: SqlitePlanNode, id: string) =>
  findingsOf(plan).filter((finding) => finding.ruleId === id);

/** The facts of a file with `orders` of `rows` rows and `customers`, and stat1 when `rows` is given. */
const facts = (rows?: number): SqliteTableStats => ({
  stat1: rows !== undefined,
  tables: [
    {
      name: 'orders',
      stats:
        rows === undefined
          ? []
          : [
              { index: 'orders_cs', stat: `${rows} 8 3` },
              { index: 'orders_partial', stat: '5 1' }
            ]
    },
    { name: 'customers', stats: rows === undefined ? [] : [{ index: null, stat: '2' }] }
  ]
});

describe('sq.automatic-index', () => {
  it('a warning, with a statement when the statement names the table', () => {
    const line = 'SEARCH orders USING AUTOMATIC COVERING INDEX (total=? AND "my col">?)';
    const plan = planOf([step('SCAN customers'), step(line)], facts(5000));
    const [finding] = (
      sqlitePlanModel(plan, sqliteNamesOf('SELECT * FROM customers JOIN orders')).findings ?? []
    ).filter((f) => f.ruleId === 'sq.automatic-index');
    expect(finding).toMatchObject({
      type: 'warning',
      nodeId: '0.1',
      text: 'SQLite builds an index on orders (total, my col) each time the statement runs, because no stored index fits. When the statement runs again and again, a stored index saves that work.',
      actions: [
        {
          kind: 'ddl',
          label: 'Copy index',
          why: 'A stored index saves the build when the statement repeats',
          sql: 'CREATE INDEX orders_total_my_col_idx ON orders (total, "my col");'
        }
      ]
    });
  });

  it('no statement for an alias, or for a constraint that does not parse', () => {
    const alias = rule(
      planOf([step('SCAN a'), step('SEARCH b USING AUTOMATIC COVERING INDEX (total=?)')], facts()),
      'sq.automatic-index'
    );
    expect(alias[0]!.actions[0]!.sql).toBeUndefined();
    const expression = rule(
      planOf([step('SEARCH orders USING AUTOMATIC COVERING INDEX (lower(x)=?)')], facts()),
      'sq.automatic-index'
    );
    expect(expression[0]!.actions[0]!.sql).toBeUndefined();
    expect(expression[0]!.text).toContain('an index on orders each time');
    // The line that gives the table and its alias names the table.
    const named = rule(
      planOf([step('SEARCH TABLE orders AS o USING AUTOMATIC COVERING INDEX (total=?)')]),
      'sq.automatic-index'
    );
    expect(named[0]!.actions[0]!.sql).toBe('CREATE INDEX orders_total_idx ON orders (total);');
    expect(
      rule(planOf([step('SEARCH orders USING INDEX i (total=?)')]), 'sq.automatic-index')
    ).toEqual([]);
  });
});

describe('sq.full-scan', () => {
  it('an info for a scan of a table, with its rows by sqlite_stat1', () => {
    expect(rule(planOf([step('SCAN orders')], facts(5000)), 'sq.full-scan')[0]).toMatchObject({
      type: 'info',
      title: 'SQLite reads every row of orders',
      text: 'SQLite reads every row of orders. sqlite_stat1 counts 5,000 rows in it.'
    });
    expect(rule(planOf([step('SCAN orders')]), 'sq.full-scan')[0]!.text).toBe(
      'SQLite reads every row of orders.'
    );
  });

  it('a table under 1,000 rows is small and gets no action', () => {
    const [small] = rule(planOf([step('SCAN orders')], facts(999)), 'sq.full-scan');
    expect(small!.text).toBe(
      'SQLite reads every row of orders. The table is small: sqlite_stat1 counts 999 rows in it.'
    );
    expect(small!.actions).toEqual([]);
    expect(
      rule(planOf([step('SCAN orders')], facts(1000)), 'sq.full-scan')[0]!.actions
    ).toHaveLength(1);
  });

  it('no finding for a scan of an index, a subquery, or a constant row', () => {
    const plan = planOf([
      step('CO-ROUTINE x', [step('SCAN CONSTANT ROW')]),
      step('SCAN x'),
      step('SCAN orders USING COVERING INDEX orders_cs')
    ]);
    expect(rule(plan, 'sq.full-scan')).toEqual([]);
  });
});

describe('sq.temp-btree', () => {
  it('index advice only when one table feeds the sort', () => {
    const one = rule(
      planOf([step('SCAN orders'), step('USE TEMP B-TREE FOR ORDER BY')]),
      'sq.temp-btree'
    );
    expect(one[0]).toMatchObject({
      type: 'info',
      title: 'SQLite sorts the rows for ORDER BY',
      text: 'It builds a temporary B-tree each time the statement runs.',
      actions: [
        {
          kind: 'ddl',
          label: 'An index on orders in the ORDER BY order lets SQLite read the rows in that order'
        }
      ]
    });
    const join = rule(
      planOf([
        step('SCAN o'),
        step('SEARCH c USING INTEGER PRIMARY KEY (rowid=?)'),
        step('USE TEMP B-TREE FOR GROUP BY')
      ]),
      'sq.temp-btree'
    );
    expect(join[0]!.actions).toEqual([]);
    expect(rule(planOf([step('UNION USING TEMP B-TREE')]), 'sq.temp-btree')).toEqual([]);
  });
});

describe('sq.correlated-subquery', () => {
  it('a correlated subquery with a full scan under it, and none with a search', () => {
    const scan = planOf([
      step('SCAN c'),
      step('CORRELATED SCALAR SUBQUERY 1', [step('SCAN orders')])
    ]);
    expect(rule(scan, 'sq.correlated-subquery')[0]).toMatchObject({
      type: 'warning',
      nodeId: '0.1',
      // The plan proves neither a run for each outer row (a CASE branch can skip it) nor a full
      // scan each time (a run can stop at its first match).
      title: 'A correlated subquery can scan orders each time its result is needed',
      text: 'At worst, each run reads every row of orders.'
    });
    const search = planOf([
      step('SCAN c'),
      step('CORRELATED SCALAR SUBQUERY 1', [step('SEARCH o USING INDEX orders_cs (customer_id=?)')])
    ]);
    expect(rule(search, 'sq.correlated-subquery')).toEqual([]);
    const plain = planOf([step('SCAN c'), step('SCALAR SUBQUERY 1', [step('SCAN orders')])]);
    expect(rule(plain, 'sq.correlated-subquery')).toEqual([]);
  });
});

describe('sq.covering and sq.no-statistics', () => {
  const covering = step('SEARCH orders USING COVERING INDEX orders_cs (customer_id=?)');

  it('one success for a search through a covering index, and none beside a warning', () => {
    expect(findingsOf(planOf([covering]))).toEqual([
      expect.objectContaining({
        ruleId: 'sq.covering',
        type: 'success',
        text: 'SQLite searches orders through the covering index orders_cs, so it reads no table row.'
      })
    ]);
    const warned = planOf([covering, step('SEARCH b USING AUTOMATIC COVERING INDEX (x=?)')]);
    expect(findingsOf(warned).some((finding) => finding.type === 'success')).toBe(false);
  });

  it('offers ANALYZE when the file has no sqlite_stat1 and the plan joins two tables', () => {
    const join = [
      step('SCAN customers'),
      step('SEARCH orders USING INDEX orders_cs (customer_id=?)')
    ];
    expect(rule(planOf(join, facts()), 'sq.no-statistics')[0]).toMatchObject({
      type: 'info',
      actions: [{ kind: 'maintenance', sql: 'ANALYZE;' }]
    });
    // One table, statistics present, or no facts: no finding.
    expect(rule(planOf([step('SCAN customers')], facts()), 'sq.no-statistics')).toEqual([]);
    expect(rule(planOf(join, facts(5000)), 'sq.no-statistics')).toEqual([]);
    expect(rule(planOf(join), 'sq.no-statistics')).toEqual([]);
  });
});

describe('the model of a plan with table facts', () => {
  it('names the table of an alias the line gives, the rows, and an alias the file does not know', () => {
    const { root, summary } = sqlitePlanModel(
      planOf([step('SCAN TABLE orders AS o'), step('SCAN c')], facts(5000))
    );
    expect(root.children.map((n) => [n.relation, n.alias])).toEqual([
      ['orders', 'o'],
      [undefined, 'c']
    ]);
    expect(root.children[0]!.extras).toContainEqual({
      group: 'Statistics',
      label: 'Table rows',
      value: 5000,
      unit: 'rows'
    });
    expect(summary.extras).toEqual([
      { group: 'Statistics', label: 'sqlite_stat1', value: 'present' }
    ]);
  });

  it("takes an alias's table from the statement, with the file's rows and a statement", () => {
    const plan = planOf([step('SEARCH o USING AUTOMATIC INDEX (status=?)')], facts(5000));
    const model = sqlitePlanModel(plan, new Map([['o', 'orders']]));
    expect([model.root.children[0]!.relation, model.root.children[0]!.alias]).toEqual([
      'orders',
      'o'
    ]);
    const [finding] = (model.findings ?? []).filter((f) => f.ruleId === 'sq.automatic-index');
    expect(finding?.title).toBe('SQLite builds an automatic index on orders');
    expect(finding?.actions[0]?.sql).toBe('CREATE INDEX orders_status_idx ON orders (status);');
  });
});

describe('a name the statement uses both ways', () => {
  it('the alias wins over a table of the same name, and a name of both is confirmed as nothing', () => {
    const files: SqliteTableStats = {
      stat1: false,
      tables: [
        { name: 'orders', stats: [] },
        { name: 'o', stats: [] }
      ]
    };
    const plan = planOf([step('SEARCH o USING AUTOMATIC INDEX (status=?)')], files);
    // `FROM orders o`: the plan's `o` is the alias, not the table `o`.
    const aliased = sqlitePlanModel(plan, new Map([['o', 'orders']]));
    expect(aliased.root.children[0]?.relation).toBe('orders');
    // `FROM orders o JOIN o ...`: the statement names a table `o` too, so no statement is safe.
    const both = sqlitePlanModel(plan, new Map([['o', null]]));
    expect(both.root.children[0]?.relation).toBeUndefined();
    const [finding] = (both.findings ?? []).filter((f) => f.ruleId === 'sq.automatic-index');
    expect(finding?.actions[0]?.sql).toBeUndefined();
  });
});

describe('no statement names a table the plan does not confirm', () => {
  it('with no statement text, a word the file has as a table gives no statement', () => {
    const files: SqliteTableStats = {
      stat1: false,
      tables: [
        { name: 'orders', stats: [] },
        { name: 'o', stats: [] }
      ]
    };
    const plan = planOf([step('SEARCH o USING AUTOMATIC COVERING INDEX (status=?)')], files);
    const sqlOf = (statement?: string) =>
      (
        sqlitePlanModel(plan, statement === undefined ? undefined : sqliteNamesOf(statement))
          .findings ?? []
      ).find((f) => f.ruleId === 'sq.automatic-index')?.actions[0]?.sql;
    expect(sqlOf()).toBeUndefined();
    expect(sqlOf('SELECT * FROM orders AS o WHERE o.status = 1')).toBe(
      'CREATE INDEX orders_status_idx ON orders (status);'
    );
    expect(sqlOf('SELECT * FROM o WHERE status = 1')).toBe(
      'CREATE INDEX o_status_idx ON o (status);'
    );
    expect(sqlOf('SELECT * FROM orders o JOIN o ON o.id = 1')).toBeUndefined();
  });
});
