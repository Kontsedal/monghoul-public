import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CLICKHOUSE_EXPLAIN_PREFIX,
  CLICKHOUSE_LEGACY_EXPLAIN_PREFIX,
  clickhousePlanNodes,
  granulesOf,
  legacyExplainText,
  parseClickhousePlan,
  readClickhousePlan
} from '@shared/providers/clickhouse/clickhousePlan';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { REPO_ROOT } from '@tests/helpers/repoRoot';

/**
 * ClickHouse's plan reader: the JSON of `EXPLAIN PLAN indexes = 1, json = 1` as both fixture
 * servers write it, the index type's two spellings, the granules a read selected, the caution, and
 * an Explain result with its estimate. The files under `tests/fixtures/clickhouse/explain/` are
 * the servers' own answers, with the `actions = 1` expressions left out.
 */

const fixture = (name: string): string =>
  readFileSync(join(REPO_ROOT, 'tests/fixtures/clickhouse/explain', name), 'utf8');

const read = (indexes: object[]) => ({
  'Node Type': 'ReadFromMergeTree',
  'Node Id': 'ReadFromMergeTree_0',
  Description: 'monghoul_ch_test.events',
  Indexes: indexes
});
const index = (
  type: string,
  condition: string,
  selected: number,
  initial = 98,
  keys?: string[]
) => ({
  Type: type,
  ...(keys ? { Keys: keys } : {}),
  Condition: condition,
  'Initial Parts': 1,
  'Selected Parts': 1,
  'Initial Granules': initial,
  'Selected Granules': selected
});
const planText = (leaf: object) =>
  JSON.stringify([
    {
      Plan: {
        'Node Type': 'Expression',
        Description: 'Project names',
        Plans: [{ 'Node Type': 'Filter', Plans: [leaf] }]
      }
    }
  ]);

describe("ClickHouse's plan", () => {
  it('reads the tree root first, and both spellings of the min-max index', () => {
    for (const spelling of ['Min-Max', 'MinMax']) {
      const plan = parseClickhousePlan(planText(read([index(spelling, 'true', 98)])))!;
      expect(clickhousePlanNodes(plan).map((node) => node.nodeType)).toEqual([
        'Expression',
        'Filter',
        'ReadFromMergeTree'
      ]);
      expect(plan.description).toBe('Project names');
      expect(plan.children[0]!.children[0]!.indexes[0]!.type).toBe('MinMax');
    }
  });

  it('takes the first index total and the last index selection', () => {
    const plan = parseClickhousePlan(
      planText(
        read([
          index('MinMax', 'true', 98),
          index('PrimaryKey', "(kind in ['click', 'click'])", 1, 98, ['kind', 'user_id']),
          index('Skip', "(kind in ['click', 'click'])", 1, 1)
        ])
      )
    )!;
    const leaf = clickhousePlanNodes(plan).at(-1)!;
    expect(granulesOf(leaf)).toEqual({ selected: 1, initial: 98 });
    expect(leaf.indexes[1]).toMatchObject({ keys: ['kind', 'user_id'], selectedParts: 1 });
  });

  it('reads an Explain result with its estimate, and nothing else', () => {
    const result = {
      providerId: 'clickhouse',
      estimate: { parts: '1', rows: '34816', marks: '34' },
      payload: {
        kind: 'tabular',
        columns: [{ name: 'explain' }],
        rows: [[planText(read([index('PrimaryKey', 'true', 98)]))]],
        completeness: {}
      }
    } as unknown as SqlResult;
    expect(readClickhousePlan(result)?.estimate).toEqual({ parts: 1, rows: 34816, marks: 34 });
    expect(readClickhousePlan({ ...result, providerId: 'postgresql' } as SqlResult)).toBeNull();
    expect(parseClickhousePlan('not json')).toBeNull();
    expect(parseClickhousePlan('[]')).toBeNull();
  });

  it('asks for the projections and the sort, and keeps the indexes and the JSON', () => {
    expect(CLICKHOUSE_EXPLAIN_PREFIX).toBe(
      'EXPLAIN PLAN indexes = 1, projections = 1, sorting = 1, json = 1 '
    );
  });

  it('gives the old prefix, of the same length, to a server that does not know an option', () => {
    const text = `${CLICKHOUSE_EXPLAIN_PREFIX}SELECT 1`;
    const unknown = {
      code: 115,
      message: 'Unknown setting "projections" for EXPLAIN PLAN query. Supported settings: json'
    };
    const legacy = legacyExplainText(unknown, text)!;
    expect(legacy).toStartWith('EXPLAIN PLAN indexes = 1, json = 1 ');
    expect(legacy).toEndWith(' SELECT 1');
    expect(legacy).toHaveLength(text.length);
    expect(CLICKHOUSE_LEGACY_EXPLAIN_PREFIX).toHaveLength(CLICKHOUSE_EXPLAIN_PREFIX.length);
    // Another error, another option or another text keeps the error.
    expect(legacyExplainText({ code: 62, message: unknown.message }, text)).toBeNull();
    expect(legacyExplainText({ code: 115, message: 'Unknown setting "bogus"' }, text)).toBeNull();
    expect(legacyExplainText(unknown, 'SELECT 1')).toBeNull();
  });

  it("reads each step's ID, a skip index's description and the key's search", () => {
    const plan = parseClickhousePlan(
      planText({
        ...read([
          {
            ...index('PrimaryKey', '(k in [1001, +Inf))', 768, 768, ['k']),
            'Search Algorithm': 'binary search'
          },
          {
            ...index('Skip', 'true', 156, 768),
            Name: 's_idx',
            Description: 'bloom_filter GRANULARITY 1'
          }
        ])
      })
    )!;
    const leaf = clickhousePlanNodes(plan).at(-1)!;
    expect(leaf.nodeId).toBe('ReadFromMergeTree_0');
    expect(leaf.indexes[0]!.searchAlgorithm).toBe('binary search');
    expect(leaf.indexes[1]).toMatchObject({
      name: 's_idx',
      description: 'bloom_filter GRANULARITY 1'
    });
    // A plan with no step ID, as a test builds it, has none.
    expect(plan.nodeId).toBeUndefined();
  });

  it("reads 26.8's Statistics index, whose total is the read's (fixture)", () => {
    const plan = parseClickhousePlan(fixture('plan-26.8-statistics.json'))!;
    const leaf = clickhousePlanNodes(plan).find((node) => node.nodeType === 'ReadFromMergeTree')!;
    expect(leaf.indexes.map((use) => use.type)).toEqual(['Statistics', 'PrimaryKey']);
    expect(leaf.indexes[0]).toMatchObject({ keys: ['v'], initialParts: 4, selectedParts: 1 });
    expect(granulesOf(leaf)).toEqual({ selected: 98, initial: 392 });
  });

  it('reads the projections a read analyzed for its parts (26.3 fixture)', () => {
    const plan = parseClickhousePlan(fixture('plan-26.3-projection-filter.json'))!;
    const leaf = clickhousePlanNodes(plan).find((node) => node.nodeType === 'ReadFromMergeTree')!;
    expect(leaf.projections).toEqual([
      {
        name: 'p_by_v',
        description: 'Projection has been analyzed and is used for part-level filtering',
        condition: '(v in [1004242, 1004242])',
        searchAlgorithm: 'binary search',
        selectedParts: 1,
        selectedMarks: 1,
        selectedRanges: 1,
        selectedRows: 1024,
        filteredParts: 3
      }
    ]);
    // A step with no projection has no list.
    expect(plan.projections).toBeUndefined();
  });

  it('reads the read order, the prewhere and the sort of an actions = 1 plan (fixtures)', () => {
    const inOrder = clickhousePlanNodes(
      parseClickhousePlan(fixture('plan-26.8-in-order-actions.json'))!
    );
    const read = inOrder.find((node) => node.nodeType === 'ReadFromMergeTree')!;
    expect(read).toMatchObject({ readType: 'InOrder', parts: 12, granules: 156 });
    expect(read.prewhere).toStartWith("and(equals(__table1.s, '7'_String)");
    const sorting = inOrder.find((node) => node.nodeType === 'Sorting')!;
    expect(sorting.sort).toEqual({
      prefix: [{ column: '__table1.k', ascending: true }],
      result: [{ column: '__table1.k', ascending: true }]
    });
    const projected = clickhousePlanNodes(
      parseClickhousePlan(fixture('plan-26.3-projection-actions.json'))!
    );
    expect(projected.find((node) => node.nodeType === 'Sorting')!.sort).toEqual({
      description: [{ column: '__table1.v', ascending: true }]
    });
    // The read of a projection names the projection, not the table.
    expect(projected.find((node) => node.nodeType === 'ReadFromMergeTree')).toMatchObject({
      description: 'p_by_v',
      readType: 'Default',
      prewhere: '_projection_filter'
    });
  });

  it('reads a plan thousands of levels deep with no stack overflow', () => {
    let node: object = read([]);
    for (let i = 0; i < 5000; i++) node = { 'Node Type': 'Expression', Plans: [node] };
    const plan = parseClickhousePlan(JSON.stringify([{ Plan: node }]))!;
    expect(clickhousePlanNodes(plan)).toHaveLength(5001);
  });
});
