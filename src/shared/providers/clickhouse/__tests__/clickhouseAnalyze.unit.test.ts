import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CLICKHOUSE_EXPLAIN_ANALYZE_PREFIX,
  parseClickhouseAnalyze,
  readableAmountOf,
  readableDurationMsOf,
  readClickhouseAnalyze,
  readClickhouseExplain
} from '@shared/providers/clickhouse/clickhouseAnalyze';
import { clickhousePlanNodes, granulesOf } from '@shared/providers/clickhouse/clickhousePlan';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { REPO_ROOT } from '@tests/helpers/repoRoot';

/**
 * The reader of `EXPLAIN ANALYZE`: the text 26.8 writes, one line a row, into the plan's nodes
 * with what the run measured. The fixtures are 26.8.34.13's own answers. 26.3 has no `EXPLAIN
 * ANALYZE`: it answers a syntax error.
 */

const fixture = (name: string): string =>
  readFileSync(
    join(REPO_ROOT, 'tests/fixtures/clickhouse/explain', `analyze-26.8-${name}.txt`),
    'utf8'
  );
const parsed = (name: string) => {
  const analyze = parseClickhouseAnalyze(fixture(name));
  if (!analyze) throw new Error(`${name} did not parse`);
  return analyze;
};

describe('the readable numbers of EXPLAIN ANALYZE', () => {
  it('reads counts, sizes in both unit systems, and times', () => {
    expect(readableAmountOf('1')).toBe(1);
    expect(readableAmountOf('1.99 thousand')).toBe(1990);
    expect(readableAmountOf('20.00 million')).toBe(20_000_000);
    expect(readableAmountOf('1.43 billion')).toBe(1_430_000_000);
    expect(readableAmountOf('8 B')).toBe(8);
    expect(readableAmountOf('31.84 KB')).toBe(31_840);
    expect(readableAmountOf('160.00 MB')).toBe(160_000_000);
    expect(readableAmountOf('90.25 KiB')).toBe(92_416);
    expect(readableAmountOf('6.32 MiB')).toBeCloseTo(6.32 * 1024 * 1024, 0);
    expect(readableAmountOf('many')).toBeUndefined();
    expect(readableDurationMsOf('960.00 ns')).toBeCloseTo(0.00096, 8);
    expect(readableDurationMsOf('947.98 us')).toBeCloseTo(0.94798, 8);
    expect(readableDurationMsOf('9.50 ms')).toBe(9.5);
    expect(readableDurationMsOf('1.50 s')).toBe(1500);
    expect(readableDurationMsOf('soon')).toBeUndefined();
  });
});

describe('EXPLAIN ANALYZE (26.8 fixtures)', () => {
  it('names its prefix', () => {
    expect(CLICKHOUSE_EXPLAIN_ANALYZE_PREFIX).toBe('EXPLAIN ANALYZE ');
  });

  it('reads the query summary, the output and a plan of two steps', () => {
    const { summary, output, plan } = parsed('one');
    expect(summary.timeMs).toBeCloseTo(0.43593, 6);
    expect(summary.planningMs).toBeCloseTo(0.29038, 6);
    expect(summary.executionMs).toBeCloseTo(0.14555, 6);
    expect(summary).toMatchObject({ readRows: 1, readBytes: 1, peakMemoryBytes: 0 });
    expect(output).toBe('1');
    expect(plan.nodeType).toBe('Expression');
    expect(plan.description).toBe(
      '(Project names + (Projection + Change column names to column identifiers))'
    );
    expect(plan.runtime).toMatchObject({ rowsIn: 1, rowsOut: 1, bytesIn: 1, bytesOut: 9 });
    expect(plan.runtime!.stages).toEqual([
      { timeMs: 0.00177, share: 1.2, parallelism: 0.98, threads: 1 }
    ]);
    expect(plan.children.map((child) => child.nodeType)).toEqual(['ReadFromSystemOne']);
    expect(plan.children[0]!.runtime).toMatchObject({ rowsIn: 0, rowsOut: 1, timeShare: 8.7 });
  });

  it("reads a MergeTree read's indexes, parts, prewhere and its measured time", () => {
    const { summary, plan } = parsed('pruned');
    expect(summary.readRows).toBe(27_650);
    expect(summary.readBytes).toBe(462_050);
    expect(summary.peakMemoryBytes).toBeCloseTo(134.51 * 1024, 0);
    const nodes = clickhousePlanNodes(plan);
    expect(nodes.map((node) => node.nodeType)).toEqual([
      'Expression',
      'Aggregating',
      'Expression',
      'Expression',
      'ReadFromMergeTree'
    ]);
    const aggregating = nodes[1]!;
    expect(aggregating.runtime).toMatchObject({ rowsIn: 26, rowsOut: 1, bytesIn: 0, bytesOut: 8 });
    expect(aggregating.runtime!.stages).toEqual([
      { name: 'partial aggregation', timeMs: 0.06472, share: 0.9, parallelism: 1, threads: 2 },
      { name: 'final aggregation', timeMs: 0.00474, share: 0.1, parallelism: 0.97, threads: 1 }
    ]);
    expect(aggregating.runtime!.timeMs).toBeCloseTo(0.06946, 8);
    expect(aggregating.runtime!.timeShare).toBeCloseTo(1, 8);
    // A step with no bytes on its I/O line has none.
    expect(nodes[2]!.runtime).toMatchObject({ rowsIn: 26, rowsOut: 26 });
    expect(nodes[2]!.runtime!.bytesIn).toBeUndefined();
    const read = nodes[4]!;
    expect(read).toMatchObject({
      description: 'fixture.t',
      readType: 'Default',
      parts: 2,
      granules: 130,
      prewhere: "k <= 300000 AND k >= 100000 AND d >= '2026-02-01' AND s = '42'"
    });
    expect(read.indexes).toEqual([
      {
        type: 'MinMax',
        keys: ['d'],
        condition: '(d in [20485, +Inf))',
        initialParts: 12,
        selectedParts: 8,
        initialGranules: 1952,
        selectedGranules: 1280
      },
      {
        type: 'Partition',
        keys: ['toYYYYMM(d)'],
        condition: '(toYYYYMM(d) in [202602, +Inf))',
        initialParts: 8,
        selectedParts: 8,
        initialGranules: 1280,
        selectedGranules: 1280
      },
      {
        type: 'Statistics',
        keys: ['d', 'k'],
        initialParts: 8,
        selectedParts: 2,
        initialGranules: 1280,
        selectedGranules: 320
      },
      {
        type: 'PrimaryKey',
        keys: ['k'],
        condition: 'and((k in (-Inf, 300000]), (k in [100000, +Inf)))',
        searchAlgorithm: 'binary search',
        initialParts: 2,
        selectedParts: 2,
        initialGranules: 320,
        selectedGranules: 130
      },
      {
        type: 'Skip',
        name: 's_idx',
        description: 'bloom_filter GRANULARITY 1',
        initialParts: 2,
        selectedParts: 2,
        initialGranules: 130,
        selectedGranules: 130
      }
    ]);
    expect(granulesOf(read)).toEqual({ selected: 130, initial: 1952 });
    expect(read.runtime).toMatchObject({ rowsIn: 0, rowsOut: 26, timeMs: 6.74, timeShare: 92.6 });
    expect(read.runtime!.stages[0]).toMatchObject({ parallelism: 1.84, threads: 2 });
  });

  it('reads millions, a sort description and a step with no time line', () => {
    const nodes = clickhousePlanNodes(parsed('sorted').plan);
    const limit = nodes.find((node) => node.nodeType === 'Limit')!;
    expect(limit.runtime).toEqual({ rowsIn: 3, rowsOut: 3, bytesIn: 24, bytesOut: 24, stages: [] });
    const sorting = nodes.find((node) => node.nodeType === 'Sorting')!;
    expect(sorting.sort).toEqual({ description: [{ column: 'number', ascending: false }] });
    expect(sorting.runtime).toMatchObject({
      rowsIn: 20_000_000,
      rowsOut: 3,
      bytesIn: 160_000_000,
      timeMs: 11.38,
      timeShare: 81.5
    });
  });

  it('reads a union of two branches and a join of two reads', () => {
    const union = parsed('union').plan;
    expect(union.nodeType).toBe('Union');
    expect(union.runtime).toMatchObject({ rowsIn: 0, rowsOut: 0, stages: [] });
    expect(union.children.map((child) => child.description)).toEqual([
      '(Project names + Projection)',
      '(Conversion before UNION + (Project names + (Projection + Change column names to column identifiers)))'
    ]);
    const join = clickhousePlanNodes(parsed('join').plan);
    const step = join.find((node) => node.nodeType === 'Join')!;
    expect(step.children).toHaveLength(2);
    expect(step.runtime!.stages.map((stage) => stage.name)).toEqual(['build', 'probe']);
    expect(join.filter((node) => node.nodeType === 'ReadFromMergeTree')).toHaveLength(2);
  });

  it('keeps the stage times and leaves out the time per processor (processors = 1)', () => {
    const nodes = clickhousePlanNodes(parsed('processors').plan);
    const aggregating = nodes.find((node) => node.nodeType === 'Aggregating')!;
    expect(aggregating.runtime!.stages.map((stage) => stage.name)).toEqual([
      'partial aggregation',
      'final aggregation'
    ]);
    expect(aggregating.runtime!.rowsIn).toBe(2_000_000);
    expect(nodes.find((node) => node.nodeType === 'ReadFromMergeTree')!.runtime).toMatchObject({
      timeMs: 36.35,
      timeShare: 94.3
    });
  });

  it('reads an empty read, and answers null for a text that is not EXPLAIN ANALYZE', () => {
    const read = clickhousePlanNodes(parsed('empty').plan).at(-1)!;
    expect(read).toMatchObject({ parts: 0, granules: 0 });
    expect(granulesOf(read)).toEqual({ selected: 0, initial: 1952 });
    expect(parseClickhouseAnalyze('')).toBeNull();
    expect(parseClickhouseAnalyze('[{"Plan": {}}]')).toBeNull();
    expect(parseClickhouseAnalyze('Query summary:\n  Time: 1 ms\n')).toBeNull();
  });

  it('reads a result of one line a row, and nothing from a cut or another result', () => {
    const lines = fixture('one').replace(/\n$/, '').split('\n');
    const result = {
      providerId: 'clickhouse',
      payload: {
        kind: 'tabular',
        columns: [{ name: 'explain' }],
        rows: lines.map((line) => [line]),
        completeness: { rowsComplete: true }
      }
    } as unknown as SqlResult;
    expect(readClickhouseAnalyze(result)?.plan.nodeType).toBe('Expression');
    const cut = {
      ...result,
      payload: { ...result.payload, completeness: { rowsComplete: false } }
    };
    expect(readClickhouseAnalyze(cut as SqlResult)).toBeNull();
    expect(readClickhouseAnalyze({ ...result, providerId: 'postgresql' } as SqlResult)).toBeNull();
    expect(readClickhouseAnalyze(null)).toBeNull();
  });
});

describe('the Explain result reader', () => {
  it('reads a Plan or an Analyze, names the request, and reads no Pipeline', () => {
    const lines = fixture('one').replace(/\n$/, '').split('\n');
    const tabular = (rows: string[]) =>
      ({
        providerId: 'clickhouse',
        explain: { mode: 'analyze', options: ['ANALYZE'] },
        payload: {
          kind: 'tabular',
          columns: [{ name: 'explain' }],
          rows: rows.map((line) => [line]),
          completeness: { rowsComplete: true }
        }
      }) as unknown as SqlResult;
    const analyzed = readClickhouseExplain(tabular(lines));
    expect(analyzed).toMatchObject({
      nodeType: 'Expression',
      request: { mode: 'analyze', options: ['ANALYZE'] },
      analyze: { readRows: 1 }
    });
    expect(analyzed?.analyze?.timeMs).toBeCloseTo(0.43593, 6);
    // A Plan's one JSON cell reads as a plan, with no summary.
    const plan = readClickhouseExplain(
      tabular(['[{"Plan": {"Node Type": "Expression", "Plans": []}}]'])
    );
    expect(plan).toMatchObject({ nodeType: 'Expression' });
    expect(plan?.analyze).toBeUndefined();
    // Pipeline and Syntax answer text: no plan.
    expect(readClickhouseExplain(tabular(['(Expression)', 'ExpressionTransform']))).toBeNull();
    expect(readClickhouseExplain(tabular(['SELECT number\nFROM numbers(10)']))).toBeNull();
  });
});
