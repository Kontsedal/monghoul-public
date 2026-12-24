import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PlanFinding } from '@shared/providers/plan/planFindings';
import { postgresqlPlanModel } from '@shared/providers/plan/planModel.postgresql';
import {
  type PostgresqlPlanNode,
  readPostgresqlPlan
} from '@shared/providers/postgresql/postgresqlPlan';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { describe, expect, it } from 'vitest';

/**
 * The rules of a PostgreSQL plan: each rule with a plan that triggers it and one near its
 * threshold that must not, then the plans PostgreSQL 15 and 18 gave (`tests/fixtures/postgresql`).
 */

/**
 * The statement the plans are of: it names their tables bare, so an index statement may name them
 * bare too. A test of the schema rule passes its own.
 */
const STATEMENT = 'SELECT * FROM orders, lane_b';
const findingsOf = (plan: PostgresqlPlanNode, statement: string | null = STATEMENT) =>
  postgresqlPlanModel(plan, statement ?? undefined).findings ?? [];
const rule = (plan: PostgresqlPlanNode, id: string, statement: string | null = STATEMENT) =>
  findingsOf(plan, statement).filter((finding) => finding.ruleId === id);

/** A node that ran one loop with ANALYZE. */
const ran = (
  nodeType: string,
  rows: number,
  ms: number,
  more: Partial<PostgresqlPlanNode> = {}
): PostgresqlPlanNode => ({
  nodeType,
  rows,
  actualRows: rows,
  actualLoops: 1,
  actualTotalTime: ms,
  children: [],
  ...more
});

const seq = (kept: number, removed: number, more: Partial<PostgresqlPlanNode> = {}) =>
  ran('Seq Scan', kept, 10, {
    relation: 'orders',
    alias: 'orders',
    filter: "(status = 'paid'::text)",
    rowsRemovedByFilter: removed,
    ...more
  });

describe('pg.filtered-scan', () => {
  it('a Seq Scan that read over 10,000 rows and removed 90% or more, with an index statement', () => {
    const [finding] = rule(seq(500, 9600), 'pg.filtered-scan');
    expect(finding).toMatchObject({
      type: 'warning',
      nodeId: '0',
      title: 'Seq Scan on orders read 10,100 rows to keep 500',
      weight: 1,
      actions: [
        {
          kind: 'ddl',
          sql: 'CREATE INDEX CONCURRENTLY ON orders (status);'
        }
      ]
    });
    expect(finding!.text).toContain('removed 9,600 of them (95%)');
  });

  it('none at 10,000 rows read, under 90% removed, or under 10% of the time', () => {
    expect(rule(seq(500, 9500), 'pg.filtered-scan')).toEqual([]);
    expect(rule(seq(2000, 17_999), 'pg.filtered-scan')).toEqual([]);
    const cheap: PostgresqlPlanNode = ran('Hash Join', 5, 200, {
      children: [seq(500, 9600, { actualTotalTime: 10 }), ran('Seq Scan', 9, 5, { relation: 'x' })]
    });
    // The scan holds 10 of 200 ms: 5%.
    expect(rule(cheap, 'pg.filtered-scan')).toEqual([]);
  });

  it('a filter that does not parse gives no statement and names no column', () => {
    const [finding] = rule(
      seq(500, 9600, { filter: "((status = 'paid'::text) OR (total > 5))" }),
      'pg.filtered-scan'
    );
    expect(finding!.actions).toEqual([
      { kind: 'ddl', label: "An index on the filter's columns can avoid the read" }
    ]);
    expect(finding!.text).not.toContain('status');
  });

  it('none without ANALYZE', () => {
    expect(
      findingsOf({ nodeType: 'Seq Scan', relation: 'orders', rows: 50_000, children: [] })
    ).toEqual([]);
  });
});

describe('pg.index-then-filter', () => {
  const scan = (kept: number, removed: number) =>
    ran('Index Scan', kept, 4, {
      relation: 'orders',
      alias: 'orders',
      index: 'orders_by_day',
      indexCond: "(placed_at > '2026-01-01'::date)",
      filter: '(region = 4)',
      rowsRemovedByFilter: removed
    });

  it('a filter that removed over 10 times the rows kept and over 1,000', () => {
    const [finding] = rule(scan(100, 1001), 'pg.index-then-filter');
    expect(finding).toMatchObject({
      type: 'warning',
      text: 'The scan found 1,101 rows through orders_by_day, and its filter removed 1,001 of them, keeping 100.',
      actions: [
        {
          kind: 'ddl',
          label: 'Copy index',
          why: "The index does not cover the filter's columns",
          sql: 'CREATE INDEX CONCURRENTLY ON orders (region, placed_at);'
        }
      ]
    });
  });

  it('none at 1,000 removed, or at 10 times the rows kept', () => {
    expect(rule(scan(10, 1000), 'pg.index-then-filter')).toEqual([]);
    expect(rule(scan(101, 1010), 'pg.index-then-filter')).toEqual([]);
  });
});

describe('pg.misestimate', () => {
  const join = (estimated: number, actual: number) =>
    ran('Hash Join', 10, 20, {
      children: [
        ran('Seq Scan', actual, 15, { rows: estimated, relation: 'orders', schema: 'sales' }),
        ran('Hash', 5, 1, { children: [ran('Seq Scan', 5, 1, { relation: 'x' })] })
      ]
    });

  it('a factor of 10 per loop on a node with 10% of the time, with ANALYZE as one thing to try', () => {
    const [finding] = rule(join(10, 100), 'pg.misestimate');
    expect(finding).toMatchObject({
      type: 'warning',
      nodeId: '0.0',
      title: 'Seq Scan on sales.orders returned 10 times more rows than the planner expected',
      text: 'The planner expected 10 rows and got 100.',
      actions: [
        {
          kind: 'maintenance',
          // A statement's action is a button with a short verb phrase; the sentence is `why`.
          label: 'Copy ANALYZE statement',
          why: 'One thing to try: ANALYZE the table',
          sql: 'ANALYZE sales.orders;'
        }
      ]
    });
    expect(JSON.stringify(finding)).not.toMatch(/stale/i);
  });

  it('none at a factor under 10, under a Limit that stopped early, or with 0 loops', () => {
    expect(rule(join(10, 99), 'pg.misestimate')).toEqual([]);
    const limited = ran('Limit', 10, 20, { children: [join(10, 1000)] });
    limited.children[0]!.rows = 60_000;
    expect(rule(limited, 'pg.misestimate')).toEqual([]);
    const never = join(10, 0);
    never.children[0]!.actualLoops = 0;
    expect(rule(never, 'pg.misestimate')).toEqual([]);
  });

  it('names only the deepest node of an error that runs up the plan, and no ANALYZE on a join', () => {
    const up = ran('Hash Join', 1000, 20, {
      rows: 10,
      children: [
        ran('Seq Scan', 1000, 15, { rows: 10, relation: 'orders' }),
        ran('Hash', 5, 1, { children: [ran('Seq Scan', 5, 1, { relation: 'x' })] })
      ]
    });
    expect(rule(up, 'pg.misestimate').map((f) => f.nodeId)).toEqual(['0.0']);
    const top = ran('Sort', 10, 21, {
      children: [ran('Aggregate', 10, 20, { rows: 5000, children: [ran('Seq Scan', 5000, 2)] })]
    });
    expect(rule(top, 'pg.misestimate')[0]!.actions).toEqual([]);
  });

  it("none on the root, because no node reads the root's estimate", () => {
    const root = ran('Aggregate', 10, 20, { rows: 5000, children: [ran('Seq Scan', 5000, 2)] });
    expect(rule(root, 'pg.misestimate')).toEqual([]);
  });

  it('keeps the rule for the input of a Limit root, whose cost reads that estimate', () => {
    const limited = ran('Limit', 10, 21, {
      rows: 10,
      children: [ran('Seq Scan', 10, 20, { rows: 1, relation: 'orders' })]
    });
    expect(rule(limited, 'pg.misestimate').map((f) => f.nodeId)).toEqual(['0.0']);
  });
});

describe('pg.inner-loop', () => {
  const loop = (inner: PostgresqlPlanNode) =>
    ran('Nested Loop', 10, 100, { children: [ran('Seq Scan', 10, 1, { relation: 'a' }), inner] });

  it('an inner Seq Scan that ran 1,000 loops', () => {
    const inner = ran('Seq Scan', 1, 0.001, {
      relation: 'b',
      parentRelationship: 'Inner',
      actualLoops: 1000
    });
    expect(rule(loop(inner), 'pg.inner-loop')[0]).toMatchObject({
      nodeId: '0.1',
      title: 'The inner side of a Nested Loop ran 1,000 times'
    });
    expect(rule(loop({ ...inner, actualLoops: 999 }), 'pg.inner-loop')).toEqual([]);
  });

  it('an inner index scan only when it holds 20% of the time', () => {
    const inner = (ms: number) =>
      ran('Index Scan', 1, ms, { relation: 'b', parentRelationship: 'Inner', actualLoops: 5000 });
    // 5,000 loops of 0.006 ms: 30 of 100 ms.
    expect(rule(loop(inner(0.006)), 'pg.inner-loop')).toHaveLength(1);
    // 5,000 loops of 0.002 ms: 10 of 100 ms. Many loops alone is no finding.
    expect(rule(loop(inner(0.002)), 'pg.inner-loop')).toEqual([]);
  });
});

describe('pg.spill', () => {
  it('a sort on disk, a hash in batches and a lossy bitmap, with work_mem and no value', () => {
    const sort = ran('Sort', 10, 10, {
      sortMethod: 'external merge',
      sortSpaceUsed: 2800,
      sortSpaceType: 'Disk'
    });
    const [onDisk] = rule(sort, 'pg.spill');
    expect(onDisk!.text).toBe(
      'The sort wrote 2,800 kB to disk (external merge), because its rows did not fit in memory.'
    );
    expect(onDisk!.actions).toEqual([
      { kind: 'setting', label: 'work_mem is the setting that bounds this memory' }
    ]);
    expect(JSON.stringify(onDisk)).not.toMatch(/raise|increase/i);
    expect(rule({ ...sort, sortSpaceType: 'Memory' }, 'pg.spill')).toEqual([]);
    const hash = ran('Hash', 10, 10, { hashBatches: 2, originalHashBatches: 2 });
    expect(rule(hash, 'pg.spill')).toHaveLength(1);
    expect(rule({ ...hash, hashBatches: 1, originalHashBatches: 1 }, 'pg.spill')).toEqual([]);
    expect(rule({ ...hash, hashBatches: 1, originalHashBatches: 4 }, 'pg.spill')).toHaveLength(1);
    const bitmap = ran('Bitmap Heap Scan', 10, 10, {
      relation: 'o',
      lossyHeapBlocks: 3,
      rowsRemovedByIndexRecheck: 50
    });
    expect(rule(bitmap, 'pg.spill')).toHaveLength(1);
    expect(rule({ ...bitmap, lossyHeapBlocks: 0 }, 'pg.spill')).toEqual([]);
  });
});

describe('pg.heap-fetches', () => {
  const scan = (fetches: number) =>
    ran('Index Only Scan', 10_000, 5, { relation: 'orders', heapFetches: fetches });

  it('over 10% of the rows and over 1,000, with VACUUM', () => {
    expect(rule(scan(1001), 'pg.heap-fetches')[0]!.actions).toEqual([
      {
        kind: 'maintenance',
        label: 'Copy VACUUM statement',
        why: 'VACUUM updates the visibility map',
        sql: 'VACUUM orders;'
      }
    ]);
    expect(rule(scan(1000), 'pg.heap-fetches')).toEqual([]);
  });
});

describe('pg.workers', () => {
  it('fewer workers launched than planned is an observation', () => {
    const gather = (launched: number) =>
      ran('Gather', 10, 10, { workersPlanned: 2, workersLaunched: launched });
    expect(rule(gather(1), 'pg.workers')[0]).toMatchObject({ type: 'info', actions: [] });
    expect(rule(gather(2), 'pg.workers')).toEqual([]);
  });
});

describe('pg.sort-top-n', () => {
  const topN = (input: PostgresqlPlanNode): PostgresqlPlanNode => ({
    nodeType: 'Limit',
    rows: 10,
    children: [{ nodeType: 'Sort', rows: 5000, sortKey: ['created_at DESC'], children: [input] }]
  });

  it('a sort of one table under a Limit: an index in the sort order, after the equalities', () => {
    const scan: PostgresqlPlanNode = {
      nodeType: 'Seq Scan',
      relation: 'orders',
      filter: '(customer_id = 5)',
      rows: 5000,
      children: []
    };
    expect(rule(topN(scan), 'pg.sort-top-n')[0]).toMatchObject({
      type: 'info',
      title: 'The plan sorts orders to return its first 10',
      // A plain sort reads its whole input first; an incremental one does not.
      text: 'A sort reads all of its input before it returns the first row.',
      actions: [{ sql: 'CREATE INDEX CONCURRENTLY ON orders (customer_id, created_at DESC);' }]
    });
    // A range term in the filter gives no statement.
    const ranged = rule(topN({ ...scan, filter: '(total > 5)' }), 'pg.sort-top-n')[0];
    expect(ranged!.actions[0]!.sql).toBeUndefined();
  });

  it('says an incremental sort can stop after its first groups', () => {
    const scan: PostgresqlPlanNode = { nodeType: 'Index Scan', relation: 'orders', children: [] };
    const incremental: PostgresqlPlanNode = {
      nodeType: 'Limit',
      rows: 10,
      children: [
        {
          nodeType: 'Incremental Sort',
          rows: 10,
          sortKey: ['a', 'b'],
          presortedKey: ['a'],
          children: [scan]
        } as PostgresqlPlanNode
      ]
    };
    expect(rule(incremental, 'pg.sort-top-n')[0]?.text).toBe(
      'An incremental sort sorts each group of rows that share the presorted keys, so it can stop after the first groups.'
    );
  });

  it('no advice for a sort over a join, or a sort with no Limit', () => {
    const join: PostgresqlPlanNode = {
      nodeType: 'Hash Join',
      children: [
        { nodeType: 'Seq Scan', relation: 'a', children: [] },
        { nodeType: 'Seq Scan', relation: 'b', children: [] }
      ]
    };
    expect(rule(topN(join), 'pg.sort-top-n')).toEqual([]);
    const plain: PostgresqlPlanNode = {
      nodeType: 'Sort',
      sortKey: ['id'],
      children: [{ nodeType: 'Seq Scan', relation: 'a', children: [] }]
    };
    expect(rule(plain, 'pg.sort-top-n')).toEqual([]);
  });
});

describe('pg.cold-read', () => {
  it('a node with 20% of the time whose own read blocks exceed its hit blocks', () => {
    const scan = (read: number, hit: number) =>
      ran('Seq Scan', 10, 10, {
        relation: 'orders',
        buffers: { sharedRead: read, sharedHit: hit }
      });
    expect(rule(scan(900, 100), 'pg.cold-read')[0]).toMatchObject({
      type: 'info',
      title: "Seq Scan on orders read most blocks from outside PostgreSQL's shared buffers",
      actions: []
    });
    // A read outside the shared buffers can still hit the operating system's cache (look D).
    expect(rule(scan(900, 100), 'pg.cold-read')[0]!.text).toContain("operating system's cache");
    expect(rule(scan(100, 100), 'pg.cold-read')).toEqual([]);
  });
});

describe('pg.jit', () => {
  it('JIT over 20% of the execution time', () => {
    const plan = (jit: number) => ({
      ...ran('Result', 1, 1),
      executionTime: 100,
      jit: { totalMs: jit, options: [] }
    });
    expect(rule(plan(21), 'pg.jit')[0]).toMatchObject({
      type: 'info',
      text: 'JIT compilation took 21.0 ms of the 100.0 ms execution.'
    });
    expect(rule(plan(20), 'pg.jit')).toEqual([]);
  });
});

describe('the one success', () => {
  it('names the table and its index, and gives way to a sequential scan that leads (2.3.0)', () => {
    const customers = ran('Index Scan', 5, 1, {
      relation: 'customers',
      schema: 'sales',
      index: 'customers_region_idx',
      rows: 4
    });
    expect(findingsOf(customers)[0]).toMatchObject({
      ruleId: 'pg.uses-index',
      title: 'sales.customers is read through customers_region_idx'
    });
    // A Seq Scan with a share of 20% or more is the plan's story: no index good sign beside it.
    const join = (seqMs: number) =>
      ran('Hash Join', 5, 10, {
        children: [ran('Seq Scan', 50, seqMs, { relation: 'orders', schema: 'sales' }), customers]
      });
    expect(findingsOf(join(5)).some((f) => f.ruleId === 'pg.uses-index')).toBe(false);
    expect(findingsOf(join(0.1)).some((f) => f.ruleId === 'pg.uses-index')).toBe(true);
  });

  it('one success only, and none beside a warning', () => {
    const indexed = ran('Index Scan', 5, 1, { relation: 'o', index: 'o_pkey', rows: 4 });
    expect(findingsOf(indexed)).toEqual([
      expect.objectContaining({
        ruleId: 'pg.uses-index',
        text: 'The plan reads through o_pkey, and no row estimate is off by 10 times or more.'
      })
    ]);
    const both = ran('Nested Loop', 5, 10, {
      children: [seq(500, 9600, { actualTotalTime: 9 }), indexed]
    });
    expect(findingsOf(both).filter((f) => f.type === 'success')).toEqual([]);
    expect(findingsOf(ran('Seq Scan', 5, 1, { relation: 'o' }))).toEqual([
      expect.objectContaining({
        ruleId: 'pg.good-estimates',
        // It says what was checked and does not call the estimates close (look D).
        title: 'No row estimate is off by 10 times or more'
      })
    ]);
  });

  it('orders the findings by weight, then by the plan order', () => {
    const plan = ran('Nested Loop', 10, 100, {
      children: [
        seq(500, 9600, { actualTotalTime: 30 }),
        ran('Sort', 10, 70, { sortSpaceUsed: 10, sortSpaceType: 'Disk' })
      ]
    });
    expect(findingsOf(plan).map((f) => f.ruleId)).toEqual(['pg.spill', 'pg.filtered-scan']);
  });
});

/** The findings of a captured plan, read as the plan view reads a result. */
function fixtureFindings(name: string): PlanFinding[] {
  const text = readFileSync(
    join(process.cwd(), 'tests/fixtures/postgresql/plans', `${name}.json`),
    'utf8'
  );
  const result = {
    providerId: 'postgresql',
    status: 'success',
    payload: {
      kind: 'tabular',
      columns: [{ name: 'QUERY PLAN', category: 'json' }],
      rows: [[text]]
    }
  } as unknown as SqlResult;
  const plan = readPostgresqlPlan(result);
  if (!plan) throw new Error(`no plan in ${name}`);
  return findingsOf(plan);
}

describe('the plans PostgreSQL gave', () => {
  it.each([
    ['pg18-sortspill', ['pg.spill']],
    ['pg18-hashbatches', ['pg.spill']],
    ['pg18-nestloopplain', ['pg.inner-loop']],
    ['pg18-nestloop', ['pg.uses-index']],
    ['pg18-parallel', []],
    ['pg18-cte', ['pg.jit', 'pg.index-then-filter']],
    ['pg15-sortspill', ['pg.spill']],
    ['pg15-hashbatches', ['pg.spill']],
    ['pg15-cte', ['pg.index-then-filter']]
  ])('%s gives %j', (name, rules) => {
    expect(fixtureFindings(name).map((finding) => finding.ruleId)).toEqual(rules);
  });

  it('the hash says the blocks it wrote, and the CTE plan gives an index on the loop column', () => {
    expect(fixtureFindings('pg18-hashbatches')[0]!.text).toBe(
      'The hash table did not fit in memory, so it used 16 batches, and wrote 404 blocks to temporary files.'
    );
    const [, filter] = fixtureFindings('pg18-cte');
    expect(filter!.actions[0]!.sql).toBe('CREATE INDEX CONCURRENTLY ON lane_b (a_id, id);');
  });

  it('the parallel plan names no misestimate: only its root, which nothing reads, is off', () => {
    expect(fixtureFindings('pg18-parallel')).toEqual([]);
  });
});

describe('rows that do not compare with the estimate', () => {
  it('a BitmapAnd, a BitmapOr and a Bitmap Index Scan get no misestimate and no finding', () => {
    const index = (name: string, rows: number, actual: number) =>
      ran('Bitmap Index Scan', actual, 2, { rows, index: name });
    const plan = ran('Bitmap Heap Scan', 100, 20, {
      rows: 100,
      relation: 'orders',
      children: [
        ran('BitmapAnd', 0, 15, {
          rows: 10_000,
          children: [
            index('a_idx', 50_000, 120),
            ran('BitmapOr', 0, 5, {
              rows: 9000,
              children: [index('b_idx', 9000, 3), index('c_idx', 9000, 2)]
            })
          ]
        })
      ]
    });
    expect(rule(plan, 'pg.misestimate')).toEqual([]);
    const model = postgresqlPlanModel(plan);
    const kinds = new Map<string, unknown>();
    const stack = [model.root];
    while (stack.length > 0) {
      const next = stack.pop()!;
      kinds.set(`${next.kind}:${next.index ?? ''}`, next.metrics.misestimate);
      stack.push(...next.children);
    }
    expect(kinds.get('BitmapAnd:')).toBeUndefined();
    expect(kinds.get('BitmapOr:')).toBeUndefined();
    expect(kinds.get('Bitmap Index Scan:a_idx')).toBeUndefined();
  });
});

describe('the schema an index statement names', () => {
  const scan = (more: Partial<PostgresqlPlanNode> = {}) => seq(500, 9600, more);
  const sqlOf = (plan: PostgresqlPlanNode, statement: string | null) =>
    rule(plan, 'pg.filtered-scan', statement)[0]?.actions[0]?.sql;

  it("takes the plan's schema (VERBOSE), whatever the statement says", () => {
    expect(sqlOf(scan({ schema: 'sales' }), null)).toBe(
      'CREATE INDEX CONCURRENTLY ON sales.orders (status);'
    );
  });

  it("else the schema the statement gives the relation, by its name and the plan's alias", () => {
    expect(sqlOf(scan(), 'SELECT * FROM sales.orders WHERE status = 1')).toBe(
      'CREATE INDEX CONCURRENTLY ON sales.orders (status);'
    );
    const aliased = scan({ alias: 'o' });
    expect(
      sqlOf(aliased, 'SELECT * FROM archive.orders a JOIN sales.orders o ON o.id = a.id')
    ).toBe('CREATE INDEX CONCURRENTLY ON sales.orders (status);');
  });

  it('else the bare name only when the statement names it bare, and else no statement', () => {
    expect(sqlOf(scan(), 'SELECT * FROM orders')).toBe(
      'CREATE INDEX CONCURRENTLY ON orders (status);'
    );
    // No statement: the search path could reach another `orders`.
    expect(sqlOf(scan(), null)).toBeUndefined();
    // Two schemas for one name and no alias to tell them apart.
    expect(
      sqlOf(scan(), 'SELECT * FROM sales.orders UNION ALL SELECT * FROM archive.orders')
    ).toBeUndefined();
    // The statement does not name the relation (a view's table).
    expect(sqlOf(scan(), 'SELECT * FROM recent_orders')).toBeUndefined();
  });
});

describe('an index statement on a column read through a cast', () => {
  it('says for which column type it holds', () => {
    const [finding] = rule(
      seq(500, 9600, { filter: "((id)::text = '42'::text)" }),
      'pg.filtered-scan'
    );
    expect(finding?.actions[0]).toMatchObject({
      sql: 'CREATE INDEX CONCURRENTLY ON orders (id);',
      note: 'Holds when id is a text or varchar column. For another type the index needs the expression.'
    });
    expect(rule(seq(500, 9600), 'pg.filtered-scan')[0]?.actions[0]?.note).toBeUndefined();
  });
});

describe('the plans PostgreSQL 17 gave on a real server', () => {
  it('a healthy BRIN scan gets no lossy finding: every block is lossy and the recheck kept most rows', () => {
    // Exact Heap Blocks 0, Lossy Heap Blocks 64, 704 rows removed by the recheck, 8,000 kept.
    const findings = fixtureFindings('pg17-brin-default');
    expect(findings.filter((finding) => finding.ruleId === 'pg.spill')).toEqual([]);
  });

  it('TIMING OFF: the filtered scan falls back to the share of cost, and no success beside it', () => {
    // A Seq Scan that read 300,000 rows to keep 1,500, with rows and loops but no time.
    const findings = fixtureFindings('pg17-filtered-timing-off');
    const [scan] = findings.filter((finding) => finding.ruleId === 'pg.filtered-scan');
    expect(scan).toMatchObject({
      type: 'warning',
      title: 'Seq Scan on events read 300,000 rows to keep 1,500'
    });
    expect(scan!.text).toContain("of the plan's estimated cost");
    expect(scan!.text).not.toContain("plan's time");
    expect(findings.filter((finding) => finding.type === 'success')).toEqual([]);
  });
});

describe('lossy heap blocks: a finding only for a recheck that removed more than it kept', () => {
  const bitmap = (exact: number, lossy: number, removed: number, kept: number, ms: number) =>
    ran('Nested Loop', kept, 100, {
      children: [
        ran('Bitmap Heap Scan', kept, ms, {
          relation: 'events',
          exactHeapBlocks: exact,
          lossyHeapBlocks: lossy,
          rowsRemovedByIndexRecheck: removed,
          children: [ran('Bitmap Index Scan', kept, 0, { index: 'events_idx' })]
        }),
        ran('Seq Scan', 5, 100 - ms - 1, { relation: 'x' })
      ]
    });

  it('none when the recheck kept more than it removed, or the scan holds under 10% of the time', () => {
    expect(rule(bitmap(0, 64, 704, 8000, 60), 'pg.spill')).toEqual([]);
    expect(rule(bitmap(10, 64, 9000, 100, 5), 'pg.spill')).toEqual([]);
  });

  it('every block lossy: whole blocks by design, as a BRIN index gives them, and no setting', () => {
    const [finding] = rule(bitmap(0, 64, 9000, 100, 60), 'pg.spill');
    expect(finding?.text).toContain('such as BRIN');
    expect(finding?.actions).toEqual([]);
    expect(JSON.stringify(finding)).not.toMatch(/work_mem/);
  });

  it('some blocks exact under one B-tree index scan: the bitmap went over work_mem', () => {
    const [finding] = rule(bitmap(10, 64, 9000, 100, 60), 'pg.spill');
    expect(finding?.actions[0]?.label).toBe('work_mem is the setting that bounds the bitmap');
  });

  it('exact and lossy blocks under a BitmapOr: a BRIN index can give the lossy ones, so the words are conditional', () => {
    // A BRIN range and a B-tree lookup combined: 1 exact block, 64 lossy, 9,900 rows rechecked away.
    const plan = ran('Bitmap Heap Scan', 100, 60, {
      relation: 'events',
      exactHeapBlocks: 1,
      lossyHeapBlocks: 64,
      rowsRemovedByIndexRecheck: 9900,
      children: [
        ran('BitmapOr', 0, 1, {
          children: [
            ran('Bitmap Index Scan', 9000, 0.5, { index: 'events_at_idx' }),
            ran('Bitmap Index Scan', 1, 0.1, { index: 'events_pkey' })
          ]
        })
      ]
    });
    const [finding] = rule(plan, 'pg.spill');
    expect(finding?.actions[0]?.label).toBe(
      'When the index is not a BRIN index, which is lossy by design, work_mem is the setting that bounds the bitmap'
    );
  });

  it('an index whose name says BRIN: the conditional words, also with exact blocks', () => {
    const plan = ran('Bitmap Heap Scan', 100, 60, {
      relation: 'events',
      exactHeapBlocks: 3,
      lossyHeapBlocks: 64,
      rowsRemovedByIndexRecheck: 9900,
      children: [ran('Bitmap Index Scan', 9000, 0.5, { index: 'events_at_brin' })]
    });
    expect(rule(plan, 'pg.spill')[0]?.actions[0]?.label).toMatch(/^When the index is not a BRIN/);
  });
});

describe('lossy heap blocks', () => {
  it('with no count of exact blocks: the rechecks, and work_mem only for an index that is not BRIN', () => {
    const lossy = ran('Bitmap Heap Scan', 100, 10, {
      relation: 'events',
      lossyHeapBlocks: 120,
      rowsRemovedByIndexRecheck: 900,
      children: [ran('Bitmap Index Scan', 100, 1, { index: 'events_brin' })]
    });
    const [finding] = rule(lossy, 'pg.spill');
    expect(finding?.text).toBe(
      'The bitmap scan rechecked every row of 120 lossy blocks: for those blocks the bitmap kept the page and not the rows. The recheck removed 900 rows and kept 100.'
    );
    expect(JSON.stringify(finding)).not.toMatch(/did not fit/);
    expect(finding?.actions).toEqual([
      {
        kind: 'setting',
        label:
          'When the index is not a BRIN index, which is lossy by design, work_mem is the setting that bounds the bitmap'
      }
    ]);
  });
});

describe('pg.misestimate under a Limit and a Sort', () => {
  it('keeps the misestimate of a scan that a full Sort read to its end', () => {
    const plan = ran('Limit', 10, 5, {
      children: [
        ran('Sort', 10, 4, {
          rows: 1_000_000,
          children: [
            ran('Seq Scan', 1000, 3, { rows: 1_000_000, relation: 'orders', alias: 'orders' })
          ]
        })
      ]
    });
    const misestimates = rule(plan, 'pg.misestimate');
    expect(misestimates.map((f) => f.nodeId)).toContain('0.0.0');
  });
});
