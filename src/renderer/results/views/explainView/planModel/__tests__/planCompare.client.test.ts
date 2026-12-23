import { changeWordsOf } from '@renderer/results/views/explainView/planModel/planColor';
import {
  compareNotes,
  comparePlans,
  compareReadout,
  compareVerdictOf,
  matchPlanNodes,
  measureBeforeValue,
  rowsBeforeValue
} from '@renderer/results/views/explainView/planModel/planCompare';
import { tableNodesOf } from '@renderer/results/views/explainView/planModel/planFormat';
import { planColumnsOf } from '@renderer/results/views/explainView/planModel/planTable';
import { planAsMarkdown, planAsText } from '@renderer/results/views/explainView/planModel/planText';
import type { PlanModel } from '@shared/providers/plan/planModel';
import { model, node } from '@tests/helpers/client/planFixtures';
import { describe, expect, it } from 'vitest';

/**
 * A plan beside an older plan of the tab: the match by path, then by kind, relation and index
 * anywhere; the new and the gone steps; the numbers before; the readout; and the notes.
 */

/** A Seq Scan plan: a Sort over a Hash Join of a Seq Scan of orders and a Hash of customers. */
const SEQ = model(
  node('Sort', { totalMs: 10.4, rowsActual: 1032, loops: 1 }, [
    node('Hash Join', { totalMs: 9.2, rowsActual: 1032, loops: 1 }, [
      node('Seq Scan', { totalMs: 4.61, rowsActual: 2154, loops: 1 }, [], {
        relation: 'sales.orders',
        alias: 'o'
      }),
      node('Hash', { totalMs: 0.4, rowsActual: 448, loops: 1 }, [
        node('Index Scan', { totalMs: 0.21, rowsActual: 448, loops: 1 }, [], {
          relation: 'sales.customers',
          index: 'customers_region_idx'
        })
      ])
    ])
  ])
);

/** The same query once an index on orders exists: an Index Scan in the Seq Scan's place. */
const INDEXED = model(
  node('Sort', { totalMs: 2.1, rowsActual: 1032, loops: 1 }, [
    node('Hash Join', { totalMs: 1.8, rowsActual: 1032, loops: 1 }, [
      node('Index Scan', { totalMs: 0.9, rowsActual: 1032, loops: 1 }, [], {
        relation: 'sales.orders',
        alias: 'o',
        index: 'orders_status_idx'
      }),
      node('Hash', { totalMs: 0.4, rowsActual: 448, loops: 1 }, [
        node('Index Scan', { totalMs: 0.21, rowsActual: 448, loops: 1 }, [], {
          relation: 'sales.customers',
          index: 'customers_region_idx'
        })
      ])
    ])
  ])
);

const withSummary = (m: PlanModel, patch: Partial<PlanModel['summary']>): PlanModel => ({
  ...m,
  summary: { ...m.summary, ...patch }
});

describe('matchPlanNodes', () => {
  it('matches by path first, then by identity anywhere, and leaves two of one identity unmatched', () => {
    const before = [
      node('Sort', {}, [], { id: '0' }),
      node('Seq Scan', {}, [], { id: '0.0', relation: 'a' }),
      node('Seq Scan', {}, [], { id: '0.1', relation: 'b' })
    ];
    const after = [
      node('Sort', {}, [], { id: '0' }),
      // The scans swapped places: each finds its own by its relation.
      node('Seq Scan', {}, [], { id: '0.0', relation: 'b' }),
      node('Seq Scan', {}, [], { id: '0.1', relation: 'a' }),
      // A second scan of a: two shown scans of a for one, so neither matches.
      node('Seq Scan', {}, [], { id: '0.2', relation: 'a' })
    ];
    const matches = matchPlanNodes(before, after);
    expect([...matches].map(([id, old]) => [id, old.id])).toEqual([
      ['0', '0'],
      ['0.0', '0.1']
    ]);
  });
});

describe('comparePlans', () => {
  it('shows the Seq Scan as gone and the Index Scan as new, and matches the rest', () => {
    const compare = comparePlans(SEQ, INDEXED);
    expect(compare.added).toEqual(new Set(['0.0.0']));
    expect(compare.gone.map((n) => [n.kind, n.relation])).toEqual([['Seq Scan', 'sales.orders']]);
    expect([...compare.before.keys()]).toEqual(['0', '0.0', '0.0.1', '0.0.1.0']);
    expect(compare.notes).toEqual([]);
  });

  it('gives the readout as before → after, and a value only the shown plan has as it is', () => {
    const a = withSummary(SEQ, { executionMs: 10.4, rowsReturned: 1032 });
    const b = withSummary(INDEXED, { executionMs: 2.1, rowsReturned: 1032, planningMs: 0.3 });
    expect(comparePlans(a, b).readout.map((item) => [item.label, item.value])).toEqual([
      ['Execution', '10.4 ms → 2.10 ms'],
      ['Rows', '1,032 → 1,032'],
      ['Planning', '0.30 ms']
    ]);
    expect(compareReadout([], [{ label: 'Time', value: '1 ms', tooltip: '' }])[0]?.value).toBe(
      '1 ms'
    );
  });

  it("gives each row's numbers before as plain text, and 'new' for a new step", () => {
    const compare = comparePlans(SEQ, INDEXED);
    const columns = planColumnsOf(tableNodesOf(INDEXED));
    const join = INDEXED.root.children[0]!;
    const scan = join.children[0]!;
    expect(measureBeforeValue(join, compare, columns)).toMatch(/^\d/);
    expect(rowsBeforeValue(join, compare, columns)).toBe('1,032');
    expect(measureBeforeValue(scan, compare, columns)).toBe('new');
    expect(rowsBeforeValue(scan, compare, columns)).toBe('');
  });
});

describe('compareNotes', () => {
  const a = SEQ.summary;

  it('says when the mode, the options or the statement differ, and nothing when they agree', () => {
    expect(compareNotes(a, a, { baseline: 'SELECT 1', shown: 'SELECT 1\n' })).toEqual([]);
    expect(compareNotes({ ...a, mode: 'estimate', options: [] }, a, {})).toEqual([
      "The older plan is the planner's estimate and this plan is a measured run, so the numbers do not compare."
    ]);
    expect(compareNotes(a, { ...a, options: ['ANALYZE', 'BUFFERS'] }, {})).toEqual([
      'The plans used other options: ANALYZE before, ANALYZE · BUFFERS now. Some numbers do not compare.'
    ]);
    expect(compareNotes(a, a, { baseline: 'SELECT 1', shown: 'SELECT 2' })).toEqual([
      'The plans are of other statements, so the numbers do not compare.'
    ]);
    // A statement the window does not know is no difference it can name.
    expect(compareNotes(a, a, { shown: 'SELECT 2' })).toEqual([]);
  });

  it('never calls a run faster or slower', () => {
    const compare = comparePlans(
      withSummary(SEQ, { executionMs: 10 }),
      withSummary(INDEXED, { executionMs: 2 })
    );
    expect(JSON.stringify(compare.notes)).not.toMatch(/faster|slower|better|worse/i);
  });
});

describe('the copies with a compare on', () => {
  it('hold the numbers before, the new steps, the gone steps and the baseline', () => {
    const compare = comparePlans(SEQ, INDEXED);
    const versus = { compare, baseline: 'plan 1 of 2, 14:02' };
    const text = planAsText(INDEXED, [], versus);
    expect(text).toContain('(new)');
    // Previous before Current, labelled, as the table and the readout.
    expect(text).toContain('rows previous 1,032, current 1,032');
    expect(text).toMatch(/self previous [\d.~]+ ms, current [\d.~]+ ms/);
    expect(text).not.toContain('(was');
    expect(text).toContain('Compared with plan 1 of 2, 14:02.');
    expect(text).toContain('Gone: Seq Scan on sales.orders o');
    const markdown = planAsMarkdown(INDEXED, [], 'SELECT 1', versus);
    expect(markdown).toContain('Gone: Seq Scan on sales.orders o');
    expect(planAsText(INDEXED, [])).not.toContain('was');
  });
});

describe('the identity of a node', () => {
  it('matches on the alias, so two scans of one table that swap places keep their own numbers', () => {
    const before = [
      node('Hash Join', {}, [], { id: '0' }),
      node('Seq Scan', {}, [], { id: '0.0', relation: 'orders', alias: 'buyer' }),
      node('Seq Scan', {}, [], { id: '0.1', relation: 'orders', alias: 'seller' })
    ];
    const after = [
      node('Hash Join', {}, [], { id: '0' }),
      node('Seq Scan', {}, [], { id: '0.0', relation: 'orders', alias: 'seller' }),
      node('Seq Scan', {}, [], { id: '0.1', relation: 'orders', alias: 'buyer' })
    ];
    const matches = matchPlanNodes(before, after);
    expect(matches.get('0.0')?.alias).toBe('seller');
    expect(matches.get('0.1')?.alias).toBe('buyer');
  });

  it('leaves two candidates of one identity unmatched when the path does not decide', () => {
    const before = [
      node('Append', {}, [], { id: '0' }),
      node('Seq Scan', {}, [], { id: '0.0', relation: 'parts' }),
      node('Seq Scan', {}, [], { id: '0.1', relation: 'parts' })
    ];
    const after = [
      node('Append', {}, [], { id: '0' }),
      node('Sort', {}, [], { id: '0.0' }),
      node('Seq Scan', {}, [], { id: '0.0.0', relation: 'parts' }),
      node('Seq Scan', {}, [], { id: '0.0.1', relation: 'parts' })
    ];
    const matches = matchPlanNodes(before, after);
    expect(matches.has('0.0.0')).toBe(false);
    expect(matches.has('0.0.1')).toBe(false);
  });

  it('reads two statements that differ only inside a literal as two statements', () => {
    const a = SEQ.summary;
    expect(
      compareNotes(a, a, {
        baseline: "SELECT 1 WHERE s = 'a  b'",
        shown: "SELECT 1 WHERE s = 'a b'"
      })
    ).toEqual(['The plans are of other statements, so the numbers do not compare.']);
    expect(compareNotes(a, a, { baseline: '  SELECT 1\n', shown: 'SELECT 1' })).toEqual([]);
  });
});

describe('the compare answers', () => {
  it('says the change in words by the colour thresholds', () => {
    expect(changeWordsOf(10.4, 2.31, 'ms')).toBe('4.5× faster');
    expect(changeWordsOf(2.31, 4.2, 'ms')).toBe('1.8× slower');
    expect(changeWordsOf(10, 9, 'ms')).toBe('about the same');
    expect(changeWordsOf(1000, 100, 'count')).toBe('10× fewer');
    expect(changeWordsOf(100, 180, 'count')).toBe('1.8× more');
  });

  it('puts the words on the readout item, and the verdict says the same with the access path', () => {
    const compare = comparePlans(
      withSummary(SEQ, { executionMs: 10.4 }),
      withSummary(INDEXED, { executionMs: 2.1 })
    );
    const execution = compare.readout.find((item) => item.label === 'Execution');
    expect(execution?.changeWords).toBe('5.0× faster');
    expect(compareVerdictOf(compare)).toEqual({
      text: 'Execution 5.0× faster: 10.4 ms → 2.10 ms.',
      tone: 'good',
      path: 'Index Scan on sales.orders o using orders_status_idx replaced Seq Scan on sales.orders o.'
    });
  });

  it('places a gone step at its old place: under the matched parent, after its subtree', () => {
    const compare = comparePlans(SEQ, INDEXED);
    expect(compare.goneParent.get(compare.gone[0]?.id ?? '')).toBe('0.0');
  });
});

describe('a change to or from zero', () => {
  it('says no ratio when either side is 0 or rounds to 0', () => {
    expect(changeWordsOf(10, 0, 'ms')).toBe('faster');
    expect(changeWordsOf(0, 10, 'ms')).toBe('slower');
    expect(changeWordsOf(10, 0.004, 'ms')).toBe('faster');
    expect(changeWordsOf(0.3, 0, 'ms')).toBe('about the same');
    expect(changeWordsOf(0, 0, 'ms')).toBe('about the same');
  });

  it('never prints more than three digits before ×', () => {
    expect(changeWordsOf(5000, 1, 'ms')).toBe('over 999× faster');
    expect(changeWordsOf(1, 5000, 'count')).toBe('over 999× more');
    expect(changeWordsOf(999, 1, 'ms')).toBe('999× faster');
  });
});

describe('a self-join whose two reads both changed', () => {
  it('pairs each gone read with the new read of its own alias, one to one', () => {
    const plan = (kind: string) =>
      model(
        node('Hash Join', { totalMs: 10, loops: 1 }, [
          node(kind, { totalMs: 4, loops: 1 }, [], { relation: 'orders', alias: 'buyer' }),
          node('Hash', { totalMs: 4, loops: 1 }, [
            node(kind, { totalMs: 3, loops: 1 }, [], { relation: 'orders', alias: 'seller' })
          ])
        ])
      );
    const compare = comparePlans(plan('Seq Scan'), plan('Index Scan'));
    const pairs = [...compare.replaced].map(([gone, now]) => [
      compare.gone.find((n) => n.id === gone)?.alias,
      compare.addedNodes.find((n) => n.id === now)?.alias
    ]);
    expect(pairs).toEqual([
      ['buyer', 'buyer'],
      ['seller', 'seller']
    ]);
    const path = compareVerdictOf(compare)?.path ?? '';
    expect(path.match(/replaced/g)).toHaveLength(2);
    expect(path).toMatch(/orders buyer replaced Seq Scan on orders buyer/);
    expect(path).toMatch(/orders seller replaced Seq Scan on orders seller/);
  });
});
