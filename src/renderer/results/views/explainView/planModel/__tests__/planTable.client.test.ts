import {
  ancestorsOf,
  filterOf,
  heaviestNodeId,
  initiallyClosed,
  LARGE_PLAN_NODES,
  nodeById,
  nodeMatches,
  planColumnsOf,
  stepPartsShown,
  stoppedEarlyOf,
  visiblePlanRows,
  withGoneRows
} from '@renderer/results/views/explainView/planModel/planTable';
import { planModelNodes } from '@shared/providers/plan/planMath';
import { capturedModel, model, node } from '@tests/helpers/client/planFixtures';
import { describe, expect, it } from 'vitest';

/** The plan table's rows and columns: pure, over hand-made and captured plans. */

const JOIN = model(
  node('Hash Join', { totalMs: 10, loops: 1, rowsActual: 100, rowsEstimated: 100 }, [
    node('Seq Scan', { totalMs: 6, loops: 1, rowsActual: 100, rowsEstimated: 2 }, [], {
      relation: 'sales.orders',
      alias: 'o',
      conditions: [{ role: 'filter', label: 'Filter', text: "(status = 'paid')" }]
    }),
    node('Hash', { totalMs: 1, loops: 1, rowsActual: 5, rowsEstimated: 5 }, [
      node('Index Scan', { totalMs: 1, loops: 4, rowsActual: 5, rowsEstimated: 5 }, [], {
        relation: 'sales.customers',
        index: 'customers_pkey'
      })
    ])
  ])
);
const ROOTS = [JOIN.root];

describe('planColumnsOf', () => {
  it('a timed plan: self time, actual rows, the estimate column and loops over one', () => {
    expect(planColumnsOf(planModelNodes(JOIN.root))).toEqual({
      measure: 'time',
      rows: 'actual',
      estimate: true,
      loops: true
    });
  });

  it('an estimate: self cost and the estimate as Rows; SQLite: no measure and no rows', () => {
    const estimate = model(
      node('Sort', { costTotal: 20, rowsEstimated: 4 }, [
        node('Seq Scan', { costTotal: 10, rowsEstimated: 4 })
      ])
    );
    expect(planColumnsOf(planModelNodes(estimate.root))).toEqual({
      measure: 'cost',
      rows: 'estimate',
      estimate: false,
      loops: false
    });
    expect(planColumnsOf([node('SCAN')])).toEqual({
      measure: 'none',
      rows: null,
      estimate: false,
      loops: false
    });
  });

  it('ClickHouse: the granules when the plan has neither time nor cost', () => {
    expect(
      planColumnsOf([node('ReadFromMergeTree', { granules: { selected: 3, total: 9 } })]).measure
    ).toBe('granules');
  });

  it("TIMING OFF: a run with rows and no time shows rows and loops, not the planner's cost", () => {
    const nodes = [
      node('Seq Scan', { rowsActual: 10, rowsEstimated: 12, loops: 1, costShare: 0.6 }),
      node('Sort', { rowsActual: 10, rowsEstimated: 12, loops: 1, costShare: 0.4 })
    ];
    expect(planColumnsOf(nodes)).toEqual({
      measure: 'none',
      rows: 'actual',
      estimate: true,
      loops: true
    });
  });
});

describe('visiblePlanRows', () => {
  it('lists every row in tree order with its depth, parent and open state', () => {
    const rows = visiblePlanRows(ROOTS, new Set(), '');
    expect(rows.map((r) => [r.node.kind, r.depth, r.parentId, r.expandable, r.expanded])).toEqual([
      ['Hash Join', 0, null, true, true],
      ['Seq Scan', 1, '0', false, false],
      ['Hash', 1, '0', true, true],
      ['Index Scan', 2, '0.1', false, false]
    ]);
  });

  it('a closed row hides its steps and says how many it holds', () => {
    const rows = visiblePlanRows(ROOTS, new Set(['0.1']), '');
    expect(rows.map((r) => r.node.kind)).toEqual(['Hash Join', 'Seq Scan', 'Hash']);
    expect(rows[2]).toMatchObject({ expanded: false, hidden: 1 });
  });

  it('a filter keeps a match and its ancestors lit, opens them, and dims the rest', () => {
    const rows = visiblePlanRows(ROOTS, new Set(['0.1']), 'customers_pkey');
    expect(rows.map((r) => [r.node.kind, r.match, r.dimmed])).toEqual([
      ['Hash Join', false, false],
      ['Seq Scan', false, true],
      ['Hash', false, false],
      ['Index Scan', true, false]
    ]);
  });
});

describe('the filter', () => {
  it('matches the kind, the relation, the alias, the index and the conditions, any case', () => {
    const seq = JOIN.root.children[0]!;
    for (const query of ['seq scan', 'ORDERS', 'o', 'PAID']) {
      expect(nodeMatches(seq, query)).toBe(true);
    }
    expect(nodeMatches(seq, 'customers')).toBe(false);
    expect(nodeMatches(seq, '   ')).toBe(true);
    expect(filterOf(ROOTS, ' ')).toBeNull();
    expect([...(filterOf(ROOTS, 'paid')?.kept ?? [])]).toEqual(['0.0', '0']);
  });
});

describe('initiallyClosed', () => {
  it('a plan of 40 nodes or fewer starts open', () => {
    expect(initiallyClosed(ROOTS).size).toBe(0);
  });

  it('a larger plan closes each quiet branch under 1%, the highest one only, never a root', () => {
    // A busy scan and 25 quiet branches of two nodes: 52 nodes and a root.
    const quiet = Array.from({ length: 25 }, () =>
      node('Bitmap Heap Scan', { totalMs: 0.001, loops: 1 }, [
        node('Bitmap Index Scan', { totalMs: 0.0005, loops: 1 })
      ])
    );
    const large = model(
      node('Append', { totalMs: 100, loops: 1 }, [
        node('Seq Scan', { totalMs: 95, loops: 1 }),
        ...quiet
      ])
    );
    expect(planModelNodes(large.root).length).toBeGreaterThan(LARGE_PLAN_NODES);
    const closed = initiallyClosed([large.root]);
    expect(closed.size).toBe(25);
    expect(closed.has('0')).toBe(false);
    expect(closed.has('0.0')).toBe(false);
    expect(closed.has('0.1')).toBe(true);
    expect(visiblePlanRows([large.root], closed, '')).toHaveLength(27);
  });

  it('a large plan with no shares starts open', () => {
    const steps = Array.from({ length: 45 }, () => node('SCAN', {}, [node('SEARCH')]));
    expect(initiallyClosed([model(node('QUERY PLAN', {}, steps), 'sqlite').root]).size).toBe(0);
  });
});

describe('lookups', () => {
  it('ancestors, a node by id, and the heaviest node', () => {
    expect(ancestorsOf(ROOTS, '0.1.0')).toEqual(['0', '0.1']);
    expect(ancestorsOf(ROOTS, 'nope')).toEqual([]);
    expect(nodeById(ROOTS, '0.1.0')?.kind).toBe('Index Scan');
    expect(nodeById(ROOTS, null)).toBeUndefined();
    expect(heaviestNodeId(planModelNodes(JOIN.root))).toBe('0.0');
    expect(heaviestNodeId([node('SCAN')])).toBeUndefined();
  });

  it('a captured parallel plan: the Gather Merge holds the most time', () => {
    const parallel = capturedModel('pg18-parallel');
    expect(
      nodeById([parallel.root], heaviestNodeId(planModelNodes(parallel.root)) ?? null)?.kind
    ).toBe('Gather Merge');
  });
});

describe('a plan of 10,000 levels in the view', () => {
  it('the rows, the text, the readout and a compare hold it with no stack overflow', async () => {
    const { postgresqlPlanModel } = await import('@shared/providers/plan/planModel.postgresql');
    const { planAsText } = await import('@renderer/results/views/explainView/planModel/planText');
    const { comparePlans } = await import(
      '@renderer/results/views/explainView/planModel/planCompare'
    );
    type Raw = import('@shared/providers/postgresql/postgresqlPlan').PostgresqlPlanNode;
    let raw: Raw = { nodeType: 'Result', rows: 1, totalCost: 1, children: [] };
    for (let i = 0; i < 10_000; i++) {
      raw = { nodeType: 'Result', rows: 1, totalCost: 1, children: [raw] };
    }
    const deep = postgresqlPlanModel(raw);
    const rows = visiblePlanRows([deep.root], new Set(), '');
    expect(rows.at(-1)?.node.kind).toBe('More steps');
    expect(planAsText(deep, [])).toContain('More steps');
    expect(comparePlans(deep, deep).added.size).toBe(0);
  });
});

describe('a gone step of a compare', () => {
  it('is a row just before the step that replaced it, else after its old parent', () => {
    const parent = node('Hash Join', {}, [], { id: '0' } as never);
    const replacement = node('Index Scan', {}, [], { relation: 'orders' });
    const rows = [
      {
        node: { ...parent, id: '0' },
        depth: 0,
        parentId: null,
        expandable: true,
        expanded: true,
        hidden: 0,
        dimmed: false,
        match: false
      },
      {
        node: { ...replacement, id: '0.0' },
        depth: 1,
        parentId: '0',
        expandable: false,
        expanded: false,
        hidden: 0,
        dimmed: false,
        match: false
      },
      {
        node: { ...node('Hash'), id: '0.1' },
        depth: 1,
        parentId: '0',
        expandable: false,
        expanded: false,
        hidden: 0,
        dimmed: false,
        match: false
      }
    ];
    const old = { ...node('Seq Scan', {}, [], { relation: 'orders' }), id: '0.0' };
    const placed = withGoneRows(rows, [old], new Map([['0.0', '0']]), () => '0.0');
    expect(placed.map((row) => `${row.node.kind}${row.gone ? ' gone' : ''}`)).toEqual([
      'Hash Join',
      'Seq Scan gone',
      'Index Scan',
      'Hash'
    ]);
    const after = withGoneRows(rows, [old], new Map([['0.0', '0']]));
    expect(after.map((row) => row.node.kind)).toEqual([
      'Hash Join',
      'Index Scan',
      'Hash',
      'Seq Scan'
    ]);
    expect(after[3]?.depth).toBe(1);
  });
});

describe('the steps a Limit stopped', () => {
  it('names the steps under a Limit that got its rows while its input expected more', () => {
    const m = model(
      node('Limit', { totalMs: 1, rowsActual: 10, rowsEstimated: 10 }, [
        node('Incremental Sort', { totalMs: 0.9, rowsActual: 10, rowsEstimated: 120000 }, [
          node('Index Scan', { totalMs: 0.5, rowsActual: 11, rowsEstimated: 120000 })
        ])
      ])
    );
    expect([...stoppedEarlyOf([m.root])].sort()).toEqual(['0.0', '0.0.0']);
    const ran = model(
      node('Limit', { totalMs: 1, rowsActual: 4, rowsEstimated: 10 }, [
        node('Seq Scan', { totalMs: 0.9, rowsActual: 4, rowsEstimated: 120000 })
      ])
    );
    expect(stoppedEarlyOf([ran.root]).size).toBe(0);
  });
});

describe('a blocking step under a Limit', () => {
  it('stops at a Sort: the Sort read all its input, so the scan under it did not stop early', () => {
    const m = model(
      node('Limit', { totalMs: 1, rowsActual: 10, rowsEstimated: 10 }, [
        node('Sort', { totalMs: 0.9, rowsActual: 10, rowsEstimated: 1_000_000 }, [
          node('Seq Scan', { totalMs: 0.5, rowsActual: 1000, rowsEstimated: 1_000_000 })
        ])
      ])
    );
    expect([...stoppedEarlyOf([m.root])]).toEqual(['0.0']);
  });

  it("stops at a join's Hash, and goes on down the join's other input", () => {
    const m = model(
      node('Limit', { totalMs: 1, rowsActual: 10, rowsEstimated: 10 }, [
        node('Hash Join', { totalMs: 0.9, rowsActual: 10, rowsEstimated: 5000 }, [
          node('Seq Scan', { totalMs: 0.5, rowsActual: 12, rowsEstimated: 5000 }),
          node('Hash', { totalMs: 0.2, rowsActual: 100, rowsEstimated: 100 }, [
            node('Seq Scan', { totalMs: 0.1, rowsActual: 100, rowsEstimated: 100 })
          ])
        ])
      ])
    );
    expect([...stoppedEarlyOf([m.root])].sort()).toEqual(['0.0', '0.0.0']);
  });
});

describe('stepPartsShown: no stubs in a small table', () => {
  it('drops the join word and the relation at 260 px, where they would show under 6 characters', () => {
    // The 260 px scene: "Hash Join inn…" and "Seq Scan sa…".
    expect(stepPartsShown(136, 1, 'Hash Join', ['inner join', 'o.customer_id = c.id'])).toBe(0);
    expect(stepPartsShown(136, 2, 'Seq Scan', ['sales.orders o', "status = 'paid'"])).toBe(0);
  });

  it('keeps a part that shows 6 characters or more, and the parts after it only when the one before is whole', () => {
    expect(stepPartsShown(400, 0, 'Sort', ['o.placed_at DESC'])).toBe(1);
    // Room for the first part whole and 6 characters and an ellipsis of the second.
    const two = stepPartsShown(4 + 16 + 4 * 6.8 + 8 + 9 * 6.6 + 8 + 7 * 6.6 + 1, 0, 'Sort', [
      'sales.ord',
      'o.placed_at DESC'
    ]);
    expect(two).toBe(2);
    // The first part cut: nothing after it.
    expect(
      stepPartsShown(4 + 16 + 4 * 6.8 + 8 + 8 * 6.6, 0, 'Sort', ['sales.orders o', 'x = 1'])
    ).toBe(1);
  });
});
