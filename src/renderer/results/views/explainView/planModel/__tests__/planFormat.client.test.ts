import {
  approxMsText,
  candidateNote,
  countText,
  examinedPanelText,
  examinedSentence,
  factorText,
  findingBody,
  isLongCondition,
  mergeSentence,
  misestimateAsideOf,
  misestimatePanelText,
  misestimateSentence,
  modeSentence,
  modeShort,
  modeWords,
  msText,
  nodeTitle,
  planReadout,
  runNote,
  shareText,
  tableRootsOf,
  timingNote
} from '@renderer/results/views/explainView/planModel/planFormat';
import { shellLinesOf, shellText } from '@renderer/results/views/explainView/planModel/planPanel';
import type { ClickhousePlanNode } from '@shared/providers/clickhouse/clickhousePlan';
import type { PlanSummary } from '@shared/providers/plan/planModel';
import { clickhousePlanModel } from '@shared/providers/plan/planModel.clickhouse';
import { postgresqlPlanModel } from '@shared/providers/plan/planModel.postgresql';
import { sqlitePlanModel } from '@shared/providers/plan/planModel.sqlite';
import { readPostgresqlPlan } from '@shared/providers/postgresql/postgresqlPlan';
import type { SqlitePlanNode } from '@shared/providers/sqlite/sqlitePlan';
import { mongodbModel } from '@tests/helpers/client/mongodbFixtures';
import { capturedModel, node, planResult } from '@tests/helpers/client/planFixtures';
import { describe, expect, it } from 'vitest';

/** The plan view's words and numbers: the readout says each number one time. */

describe('the mode words', () => {
  const summary = (
    engine: 'postgresql' | 'clickhouse' | 'sqlite',
    mode: 'estimate' | 'analyze',
    options: string[]
  ): PlanSummary => ({ engine, mode, options, extras: [] });

  it('say a fact only: ClickHouse ANALYZE, no PLAN; SQLite none; PostgreSQL its options', () => {
    expect(modeWords(summary('clickhouse', 'estimate', ['PLAN']))).toBe('');
    expect(modeWords(summary('clickhouse', 'analyze', ['ANALYZE']))).toBe('ANALYZE');
    expect(modeWords(summary('sqlite', 'estimate', []))).toBe('');
    expect(modeWords(summary('postgresql', 'estimate', []))).toBe('Estimate');
    for (const options of [
      ['ANALYZE', 'VERBOSE'],
      ['ANALYZE', 'BUFFERS', 'SETTINGS', 'WAL'],
      ['ANALYZE', 'TIMING OFF']
    ]) {
      expect(modeWords(summary('postgresql', 'analyze', options))).toBe(options.join(' · '));
    }
  });

  it('TIMING OFF adds a note that the table shows rows and loops', () => {
    expect(timingNote(summary('postgresql', 'analyze', ['ANALYZE', 'TIMING OFF']))).toBe(
      'Row counts only: the server timed no step, so the table shows rows and loops.'
    );
    expect(timingNote(summary('postgresql', 'analyze', ['ANALYZE']))).toBeUndefined();
  });
});

describe('the formats', () => {
  it('a time takes its digits by its size, and a share under 1% reads <1%', () => {
    expect([0.214, 4.611, 38.24, 1204.4].map(msText)).toEqual(['0.21', '4.61', '38.2', '1,204']);
    expect([0, 0.001, 0.12, 0.999].map(shareText)).toEqual(['0%', '<1%', '12%', '100%']);
  });

  it('a misestimate reads with its direction, and one under ×2 reads nothing', () => {
    expect(factorText({ factor: 48.2, direction: 'under' })).toBe('×48 under');
    expect(factorText({ factor: 4999, direction: 'over' })).toBe('×4,999 over');
    expect(factorText({ factor: 2.44, direction: 'over' })).toBe('×2.4 over');
    expect(factorText({ factor: 1.9, direction: 'under' })).toBeUndefined();
    expect(factorText({ factor: 1, direction: 'exact' })).toBeUndefined();
    expect(factorText(undefined)).toBeUndefined();
  });

  it("a node's title names its relation with its alias and its index", () => {
    expect(
      nodeTitle(node('Index Scan', {}, [], { relation: 'a.b', alias: 'x', index: 'b_pk' }))
    ).toBe('Index Scan on a.b x using b_pk');
    expect(nodeTitle(node('Seq Scan', {}, [], { relation: 'a.b', alias: 'a.b' }))).toBe(
      'Seq Scan on a.b'
    );
  });
});

describe('the PostgreSQL readout', () => {
  it('an analyzed read: Execution, Rows, Planning and Buffers, each one time', () => {
    const m = capturedModel('pg18-sortspill');
    expect(planReadout(m).map((item) => item.label)).toEqual([
      'Execution',
      'Rows',
      'Planning',
      'Buffers'
    ]);
    expect(planReadout(m).find((item) => item.label === 'Rows')?.value).toBe('60,000');
    expect(modeWords(m.summary)).toBe('ANALYZE · BUFFERS');
    expect(runNote(m.summary)).toBe('The query ran in a read-only transaction to measure it.');
  });

  it('a typed EXPLAIN ANALYZE says it ran, not where', () => {
    expect(runNote(capturedModel('pg18-sortspill', null).summary)).toBe(
      'The query ran to measure it.'
    );
  });

  it("a data change plan says its rows to change, never ModifyTable's 0, and its cost", () => {
    const text = JSON.stringify([
      {
        Plan: {
          'Node Type': 'ModifyTable',
          'Total Cost': 270.4,
          'Plan Rows': 0,
          Plans: [{ 'Node Type': 'Seq Scan', 'Total Cost': 270.4, 'Plan Rows': 310 }]
        }
      }
    ]);
    const plan = readPostgresqlPlan(planResult(text, { mode: 'estimate', options: [] }));
    const m = postgresqlPlanModel(plan!);
    expect(planReadout(m).map((item) => [item.label, item.value])).toEqual([
      ['Rows to change', '310'],
      ['Cost', '270']
    ]);
    expect(modeWords(m.summary)).toBe('Estimate');
    expect(runNote(m.summary)).toBe("Nothing ran. The numbers are the planner's estimates.");
  });
});

describe('the ClickHouse and SQLite readouts', () => {
  it('ClickHouse: Rows to read, Parts and Granules of the reads', () => {
    const plan: ClickhousePlanNode = {
      nodeType: 'Expression',
      indexes: [],
      estimate: { parts: 2, rows: 24_576, marks: 3 },
      children: [
        {
          nodeType: 'ReadFromMergeTree',
          description: 'events.hits',
          indexes: [
            {
              type: 'PrimaryKey',
              initialParts: 6,
              selectedParts: 2,
              initialGranules: 1256,
              selectedGranules: 3
            }
          ],
          children: []
        }
      ]
    };
    const m = clickhousePlanModel(plan);
    expect(planReadout(m).map((item) => [item.label, item.value])).toEqual([
      ['Rows to read', '24,576'],
      ['Parts', '2 / 6'],
      ['Granules', '3 / 1,256']
    ]);
    expect(runNote(m.summary)).toBe("Nothing ran. The counts are the plan's selection.");
  });

  it('SQLite: Steps and Tables, without the synthetic root', () => {
    const plan: SqlitePlanNode = {
      nodeType: 'QUERY PLAN',
      children: [
        { nodeType: 'SCAN o', children: [] },
        { nodeType: 'SEARCH c USING INTEGER PRIMARY KEY (rowid=?)', children: [] },
        { nodeType: 'USE TEMP B-TREE FOR ORDER BY', children: [] }
      ]
    };
    const m = sqlitePlanModel(plan);
    expect(tableRootsOf(m).map((n) => n.kind)).toEqual([
      'SCAN',
      'SEARCH',
      'USE TEMP B-TREE FOR ORDER BY'
    ]);
    expect(planReadout(m).map((item) => [item.label, item.value])).toEqual([
      ['Steps', '3'],
      ['Tables', '2']
    ]);
    expect(runNote(m.summary)).toBe('Nothing ran.');
  });
});

describe('the readout of a ClickHouse EXPLAIN ANALYZE', () => {
  it('shows the time, the rows read and the peak memory of the run', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { parseClickhouseAnalyze } = await import(
      '@shared/providers/clickhouse/clickhouseAnalyze'
    );
    const text = readFileSync(
      join(process.cwd(), 'tests/fixtures/clickhouse/explain/analyze-26.8-pruned.txt'),
      'utf8'
    );
    const analyzed = parseClickhouseAnalyze(text);
    const model = clickhousePlanModel({ ...analyzed!.plan, analyze: analyzed!.summary });
    expect(planReadout(model).map((item) => [item.label, item.value])).toEqual([
      ['Execution', '7.27 ms'],
      ['Rows read', '27,650'],
      ['Peak memory', '134.5 KB'],
      ['Parts', '2 / 12'],
      ['Granules', '130 / 1,952']
    ]);
  });
});

describe('the header sentence and the leading step (look D)', () => {
  const summary = (over: Partial<PlanSummary>): PlanSummary => ({
    engine: 'postgresql',
    mode: 'analyze',
    options: [],
    extras: [],
    ...over
  });

  it('says the mode in plain words, then what ran, by the engine and the request', () => {
    expect(modeSentence(summary({ options: ['ANALYZE', 'BUFFERS'], requested: true }))).toBe(
      'Analyze with buffers. The query ran in a read-only transaction to measure it.'
    );
    expect(modeSentence(summary({ options: ['ANALYZE', 'BUFFERS', 'SETTINGS', 'WAL'] }))).toBe(
      'Analyze with buffers, settings and WAL. The query ran to measure it.'
    );
    expect(modeSentence(summary({ mode: 'estimate', options: [] }))).toBe(
      "Estimate. Nothing ran. The numbers are the planner's estimates."
    );
    // The read-only sentence only where it is true: never ClickHouse's or MongoDB's.
    expect(
      modeSentence(summary({ engine: 'clickhouse', options: ['ANALYZE'], requested: true }))
    ).not.toMatch(/read-only/);
    expect(modeSentence(summary({ engine: 'mongodb', options: ['executionStats'] }))).toBe(
      'Execution stats. The query ran to measure it.'
    );
    // The planner can run candidate plans for a trial, so "nothing ran" is not true.
    expect(
      modeSentence(summary({ engine: 'mongodb', mode: 'estimate', options: ['queryPlanner'] }))
    ).toBe('Query planner. Execution statistics were not requested.');
    expect(modeSentence(summary({ engine: 'sqlite', mode: 'estimate' }))).toBe('Nothing ran.');
    expect(modeSentence(summary({ options: ['ANALYZE', 'TIMING OFF'] }))).toBe(
      'Analyze. The query ran to measure it. Row counts only: the server timed no step, so the table shows rows and loops.'
    );
  });

  it('says the mode in a few words beside Plan, with the full sentence as its title', () => {
    expect(modeShort(summary({ options: ['ANALYZE', 'BUFFERS'], requested: true }))).toBe(
      'Analyze with buffers, in a read-only transaction'
    );
    expect(modeShort(summary({ options: ['ANALYZE', 'TIMING OFF'] }))).toBe('Analyze, rows only');
    expect(modeShort(summary({ mode: 'estimate' }))).toBe('Planned only, nothing ran');
    expect(modeShort(summary({ engine: 'sqlite', mode: 'estimate' }))).toBe(
      'Planned only, nothing ran'
    );
    expect(
      modeShort(summary({ engine: 'mongodb', mode: 'analyze', options: ['executionStats'] }))
    ).toBe('Ran with execution stats');
    expect(
      modeShort(summary({ engine: 'mongodb', mode: 'analyze', options: ['allPlansExecution'] }))
    ).toBe('Ran each candidate plan');
    expect(
      modeShort(summary({ engine: 'mongodb', mode: 'estimate', options: ['queryPlanner'] }))
    ).toBe('Execution statistics were not requested');
    expect(modeShort(summary({ engine: 'clickhouse', mode: 'analyze' }))).toBe('Ran to measure it');
    expect(modeShort(summary({ engine: 'clickhouse', mode: 'profile' }))).toBe(
      "From the server's log"
    );
  });

  it('says under the readout of a sharded aggregate that the merge part did not run', () => {
    // Captured on 7.0 and 8.0 clusters: the merger part has no numbers at all.
    // A merge part of `$mergeCursors` alone has no numbers either (8.0.15).
    for (const name of [
      'agg-sharded-group-exec.7',
      'agg-sharded-group-exec.8',
      'agg-sharded-project-exec.8'
    ]) {
      expect(mergeSentence(mongodbModel(name))).toBe(
        'The numbers cover the shard pipelines. Explain did not run the merge part.'
      );
    }
    expect(mergeSentence(mongodbModel('agg-one-shard-exec.8'))).toBeUndefined();
    expect(mergeSentence(mongodbModel('agg-group-exec.7'))).toBeUndefined();
  });

  it('gives the readout the returned count and the time of one shard that ran it all', () => {
    // 8.0.15: the shard returned 500, and the aggregate itself returned 500 documents.
    const readout = planReadout(mongodbModel('agg-one-shard-exec.8'));
    const item = (label: string) => readout.find((each) => each.label === label);
    expect(item('Returned')).toMatchObject({
      value: '500',
      tooltip: 'The documents the query returned, all from shard sh8a.'
    });
    expect(item('Execution')?.value).toBe('1 ms');
    expect(item('Execution')?.tooltip).toContain('on shard sh8a, which ran it alone');
    // A split aggregate keeps no Returned: the merge reports no count.
    const split = planReadout(mongodbModel('agg-sharded-group-exec.8'));
    expect(split.some((each) => each.label === 'Returned')).toBe(false);
  });

  it("marks an index statement as a candidate the app built, not the engine's advice", () => {
    expect(
      candidateNote('pg.filtered-scan', { kind: 'ddl', label: 'x', sql: 'CREATE INDEX' })
    ).toBe("A candidate from the filter's columns. Check it on your data.");
    expect(
      candidateNote('mg.collscan', { kind: 'ddl', label: 'x', sql: 'db.c.createIndex()' })
    ).toBe('A candidate. Check it on your data.');
    expect(
      candidateNote('pg.misestimate', { kind: 'maintenance', label: 'x', sql: 'ANALYZE t;' })
    ).toBeUndefined();
    expect(candidateNote('pg.inner-loop', { kind: 'ddl', label: 'x' })).toBeUndefined();
  });
});

describe('the step panel says a fact one time', () => {
  const finding = (title: string, text: string) => ({
    ruleId: 'x',
    type: 'warning' as const,
    title,
    text,
    weight: 0,
    actions: []
  });

  it('draws no sentence of the body that only says what the title says', () => {
    expect(
      findingBody(
        finding(
          'SORT sorted 572 documents in memory',
          'SORT sorted 572 documents in memory (137.3 kB), because no index gives their order.'
        )
      )
    ).toBe('SORT sorted 572 documents in memory (137.3 kB), because no index gives their order.');
    expect(
      findingBody(
        finding(
          'IXSCAN read 2,000 keys for 10 documents',
          'IXSCAN read 2,000 keys for 10 documents.'
        )
      )
    ).toBe('');
    expect(
      findingBody(
        finding(
          'COLLSCAN examined 4,000 documents of shop.sales and returned 572',
          'COLLSCAN examined 4,000 documents of shop.sales. No index of the collection serves the filter.'
        )
      )
    ).toBe('No index of the collection serves the filter.');
  });

  it('closes a condition of more than about four lines', () => {
    expect(isLongCondition({ role: 'index', label: 'Bounds of a', text: '[1, 1]' })).toBe(false);
    const many = Array.from({ length: 60 }, (_, i) => `[${i}, ${i}]`).join(', ');
    expect(isLongCondition({ role: 'index', label: 'Bounds of a', text: many })).toBe(true);
    expect(isLongCondition({ role: 'other', label: 'Stage', text: 'a\nb\nc\nd\ne' })).toBe(true);
  });

  it('measures the text the panel shows, not the compact JSON', () => {
    const json = JSON.stringify({ a: { $in: Array.from({ length: 40 }, (_, i) => i) } });
    expect(json.length).toBeLessThan(280);
    const condition = { role: 'filter' as const, label: 'Filter', text: json };
    const shown = shellText(shellLinesOf(json) ?? []);
    expect(shown.split('\n').length).toBeGreaterThan(4);
    expect(isLongCondition(condition, shown)).toBe(true);
  });
});

describe('a count above 2^53 reads as approximate', () => {
  it('writes about and the exponent, never an exact number', () => {
    expect(countText(Number(9_007_199_254_740_993n))).toBe('about 9.0e15');
    expect(countText(Number.MAX_SAFE_INTEGER)).toBe('9,007,199,254,740,991');
    expect(countText(5_000_000_000)).toBe('5,000,000,000');
  });
});

describe('the ratios in words', () => {
  it('says the examined ratio, and none returned at 0', () => {
    expect(examinedSentence(1_842_006, 40)).toBe('46,050 documents examined for each one returned');
    expect(examinedSentence(70, 10)).toBe('7.0 documents examined for each one returned');
    expect(examinedSentence(500, 0)).toBe('500 documents examined and none returned');
    expect(examinedPanelText(1_842_006, 40)).toBe('1,842,006, 46,050 for each one returned');
    expect(examinedPanelText(500, 0)).toBe('500, none returned');
    // Under 1 is no ratio: the count alone.
    expect(examinedPanelText(10, 40)).toBe('10');
  });

  it('says the misestimate both ways, and the two numbers at an estimate of 0 or a run of 0', () => {
    expect(misestimateSentence(144, 12, { factor: 12, direction: 'over' })).toBe(
      'The planner expected 12 times more rows than came'
    );
    expect(misestimateSentence(12, 144, { factor: 12, direction: 'under' })).toBe(
      'The planner expected 12 times fewer rows than came'
    );
    expect(misestimateSentence(0, 5, { factor: 5, direction: 'under' })).toBe(
      'The planner expected no rows, and 5 came'
    );
    expect(misestimateSentence(40, 0, { factor: 40, direction: 'over' })).toBe(
      'The planner expected 40 rows, and none came'
    );
    // Near right: no words, as the cell shows no factor.
    expect(misestimateSentence(10, 12, { factor: 1.2, direction: 'under' })).toBeUndefined();
    expect(misestimatePanelText(144, 12, { factor: 12, direction: 'over' })).toBe(
      '12 times more than came'
    );
    expect(misestimatePanelText(0, 5, { factor: 5, direction: 'under' })).toBe('5 came');
  });
});

describe('the misestimate against zero, and a step a Limit stopped', () => {
  it('puts no multiplier against zero rows', () => {
    // Beside the count, "12 expected, 0 came" and "0 expected, 5 came".
    expect(misestimateAsideOf(12, 0, { factor: 12, direction: 'over' })).toBe('expected, 0 came');
    expect(misestimateAsideOf(0, 5, { factor: 5, direction: 'under' })).toBe('expected, 5 came');
    expect(misestimateAsideOf(144, 12, { factor: 12, direction: 'over' })).toBe('×12 over');
    expect(misestimatePanelText(12, 0, { factor: 12, direction: 'over' })).toBe(
      '0 rows, 12 expected'
    );
  });

  it('says "stopped early" in place of the factor of a step under a Limit that stopped', () => {
    expect(misestimateAsideOf(120000, 10, { factor: 12000, direction: 'over' }, true)).toBe(
      'stopped early'
    );
  });
});

describe('a MongoDB run under one millisecond', () => {
  it('says "<1 ms", because the server gives whole milliseconds and 0 is not none', () => {
    const readout = planReadout(mongodbModel('find-idhack-exec.7'));
    const execution = readout.find((each) => each.label === 'Execution');
    expect(execution?.value).toBe('<1 ms');
    expect(execution?.tooltip).toContain('whole milliseconds');
  });
});

describe('approxMsText: a time under the smallest unit', () => {
  it('says <0.01 for a time that rounds to 0, never ~0.00', () => {
    expect(approxMsText(0.004, false)).toBe('<0.01');
    expect(approxMsText(0.004, true)).toBe('<0.01');
    expect(approxMsText(0, true)).toBe('<0.01');
    expect(approxMsText(0, false)).toBe('0.00');
    expect(approxMsText(2.39, true)).toBe('~2.39');
    expect(approxMsText(2.39, false)).toBe('2.39');
  });

  it('says <1 for an estimate of whole ms that rounds to 0, as MongoDB gives', () => {
    expect(approxMsText(0, true, true)).toBe('<1');
    expect(approxMsText(3, true, true)).toBe('~3.00');
  });
});
