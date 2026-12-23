import {
  clickhouseExplainDocument,
  clickhouseExplainStats,
  clickhousePlanOf
} from '@renderer/results/views/explainView/planModel/explainView.clickhouse';
import {
  explainPrefixOf,
  sqlClientAdapterOf
} from '@renderer/workspace/providers/sql/sqlClientAdapters';
import { sqlPlanReaderOf } from '@renderer/workspace/providers/sql/sqlPlanReaders';
import {
  CLICKHOUSE_EXPLAIN_PREFIX,
  type ClickhousePlanNode
} from '@shared/providers/clickhouse/clickhousePlan';
import type { PlanFinding } from '@shared/providers/plan/planFindings';
import { clickhousePlanModel } from '@shared/providers/plan/planModel.clickhouse';
import { EXPLAIN_ANALYZE_PREFIX } from '@shared/providers/postgresql/postgresqlPlan';
import { describe, expect, it } from 'vitest';

/** A finding as one line of words: its title, its text and its actions. */
const insightsOfFindings = (findings: readonly PlanFinding[]) =>
  findings.map((finding) => ({
    type: finding.type,
    title: finding.title,
    description: [
      finding.text,
      ...finding.actions.map((action) =>
        action.sql === undefined ? `${action.label}.` : `${action.label}: ${action.sql}`
      )
    ].join(' ')
  }));

/**
 * A ClickHouse plan in the Explain view: the caution only on a read whose key skips nothing for a
 * filter on the key (`ch.key-not-used`), the badge's estimate, the plan model's depth, and each
 * engine's Explain prefixes.
 */

/** The old view's insights of a plan: its model's findings. */
const clickhouseInsights = (plan: ClickhousePlanNode) =>
  insightsOfFindings(clickhousePlanModel(plan).findings ?? []);

const readOf = (
  selected: number,
  condition: string,
  initial = 98,
  keys = ['kind']
): ClickhousePlanNode => ({
  nodeType: 'ReadFromMergeTree',
  description: 'db.events',
  indexes: [
    { type: 'MinMax', condition: 'true', initialGranules: initial, selectedGranules: initial },
    {
      type: 'PrimaryKey',
      keys,
      condition,
      initialParts: 1,
      selectedParts: 1,
      initialGranules: initial,
      selectedGranules: selected
    }
  ],
  children: []
});
const planOf = (read: ClickhousePlanNode): ClickhousePlanNode => ({
  nodeType: 'Expression',
  description: 'Project names',
  indexes: [],
  children: [
    { nodeType: 'Sorting', description: 'Sorting for ORDER BY', indexes: [], children: [read] }
  ],
  estimate: { parts: 1, rows: 34816, marks: 34 }
});

describe("ClickHouse's Explain view", () => {
  it('cautions a read whose key skips nothing for a filter on the key, and only that', () => {
    const full = planOf(readOf(98, '(user_id in [5, 5])', 98, ['kind', 'user_id']));
    expect(clickhouseInsights(full)[0]).toMatchObject({
      type: 'warning',
      title: 'The primary key of db.events skips no granule'
    });
    expect(clickhouseExplainStats(full)).toMatchObject({
      filteredScan: true,
      estimate: { rowsToRead: 34816 }
    });

    const pruned = planOf(readOf(1, "(kind in ['click', 'click'])"));
    expect(clickhouseInsights(pruned)[0]!.type).toBe('success');
    // The plan's selection, with the share it pruned: no claim of a measured read.
    expect(clickhouseInsights(pruned)[0]!.description).toBe(
      "That is 99.0% pruned. The share comes from the plan's selection before the read."
    );
    expect(clickhouseExplainStats(pruned).filteredScan).toBeUndefined();

    // A full read no index has a condition on is a full read, with no caution.
    const plain = planOf(readOf(98, 'true'));
    expect(clickhouseInsights(plain)).toEqual([]);
    // A read of fewer than 64 granules, and a key whose prefix the filter names: no caution.
    const small = planOf(readOf(10, '(user_id in [5, 5])', 10, ['kind', 'user_id']));
    expect(clickhouseExplainStats(small).filteredScan).toBeUndefined();
    const prefix = planOf(readOf(98, "(kind not in ['x', 'x'])"));
    expect(clickhouseExplainStats(prefix).filteredScan).toBeUndefined();
  });

  it('gives the pruned share with one decimal, and never 100% while a granule is selected', () => {
    const share = (selected: number, initial: number) =>
      clickhouseInsights(planOf(readOf(selected, "(kind in ['a', 'a'])", initial)))[0]!.description;
    expect(share(3, 1256)).toContain('That is 99.8% pruned.');
    expect(share(1, 100_000)).toContain('That is 99.9% pruned.');
  });

  it('an unknown estimate is empty, never 0, and has no cost', () => {
    const plan = planOf(readOf(1, 'true'));
    // EXPLAIN ESTIMATE's rows are rows to read, not rows returned.
    expect(clickhouseExplainStats(plan).estimate).toEqual({ rowsToRead: 34816, marks: 34 });
    const { estimate: _none, ...noEstimate } = plan;
    expect(clickhouseExplainStats(noEstimate).estimate).toEqual({});
  });

  it("is the view's document, and the adapter's plan reader", () => {
    const plan = planOf(readOf(1, 'true'));
    expect(clickhousePlanOf(clickhouseExplainDocument(plan))).toBe(plan);
    expect(clickhousePlanOf({ queryPlanner: {} })).toBeNull();
    expect(sqlClientAdapterOf('clickhouse')?.planShape).toBeDefined();
    expect(sqlPlanReaderOf('clickhouse')).toBeDefined();
  });

  it("rebuilds the executed text with each engine's own prefix", () => {
    expect(explainPrefixOf('clickhouse', { prefixUtf16: CLICKHOUSE_EXPLAIN_PREFIX.length })).toBe(
      CLICKHOUSE_EXPLAIN_PREFIX
    );
    expect(
      explainPrefixOf('postgresql', {
        prefixUtf16: EXPLAIN_ANALYZE_PREFIX.length,
        explain: { mode: 'analyze', options: ['ANALYZE', 'BUFFERS'] }
      })
    ).toBe(EXPLAIN_ANALYZE_PREFIX);
    // PostgreSQL's prefix follows the request's options, whatever its length.
    expect(
      explainPrefixOf('postgresql', {
        prefixUtf16: 1,
        explain: { mode: 'analyze', options: ['ANALYZE', 'VERBOSE'] }
      })
    ).toBe('EXPLAIN (ANALYZE, VERBOSE, FORMAT JSON) ');
    expect(explainPrefixOf('clickhouse', { prefixUtf16: 0 })).toBe('');
  });
});
