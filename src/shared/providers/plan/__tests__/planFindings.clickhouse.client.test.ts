import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseClickhouseAnalyze } from '@shared/providers/clickhouse/clickhouseAnalyze';
import {
  type ClickhouseIndexUse,
  type ClickhousePlanNode,
  parseClickhousePlan
} from '@shared/providers/clickhouse/clickhousePlan';
import type { ClickhouseQueryLogProfile } from '@shared/providers/clickhouse/clickhouseQueryLog';
import {
  clickhouseProfileFindings,
  prunedShareText
} from '@shared/providers/plan/planFindings.clickhouse';
import { planModelNodes } from '@shared/providers/plan/planMath';
import { clickhousePlanModel } from '@shared/providers/plan/planModel.clickhouse';
import { describe, expect, it } from 'vitest';

/**
 * The rules of a ClickHouse plan and of a run's profile: each rule with a plan that triggers it
 * and one near its threshold that must not, then the plans 26.3 and 26.8 gave
 * (`tests/fixtures/clickhouse/explain`).
 */

const read = (indexes: ClickhouseIndexUse[]): ClickhousePlanNode => ({
  nodeType: 'Expression',
  indexes: [],
  children: [{ nodeType: 'ReadFromMergeTree', description: 'db.events', indexes, children: [] }]
});
const key = (selected: number, initial: number, condition: string): ClickhouseIndexUse => ({
  type: 'PrimaryKey',
  keys: ['site', 'user_id'],
  condition,
  initialParts: 2,
  selectedParts: 2,
  initialGranules: initial,
  selectedGranules: selected
});
const findingsOf = (plan: ClickhousePlanNode) => clickhousePlanModel(plan).findings ?? [];
const rule = (plan: ClickhousePlanNode, id: string) =>
  findingsOf(plan).filter((finding) => finding.ruleId === id);

describe('ch.key-not-used', () => {
  it('a key that selects every granule for a condition not on its prefix, with the counts', () => {
    const [finding] = rule(read([key(64, 64, '(user_id in [5, 5])')]), 'ch.key-not-used');
    expect(finding).toMatchObject({
      type: 'warning',
      nodeId: '0.0',
      title: 'The primary key of db.events skips no granule',
      text: 'The primary key (site, user_id) of db.events selects 64 of 64 granules (100%). The filter has a condition on the key, but not on a prefix of it.',
      actions: [
        { kind: 'ddl', label: 'A skip index on the filtered columns can skip granules' },
        {
          kind: 'ddl',
          label: 'A projection ordered by the filtered columns can serve this filter'
        }
      ]
    });
    expect(finding!.actions.every((action) => action.sql === undefined)).toBe(true);
    expect(finding!.text).not.toMatch(/large|small/);
  });

  it('none under 64 granules, for a condition on the prefix, a condition true, or a pruning key', () => {
    expect(findingsOf(read([key(63, 63, '(user_id in [5, 5])')]))).toEqual([]);
    expect(rule(read([key(64, 64, '(site in [1, 1])')]), 'ch.key-not-used')).toEqual([]);
    expect(rule(read([key(64, 64, 'true')]), 'ch.key-not-used')).toEqual([]);
    expect(rule(read([key(63, 64, '(user_id in [5, 5])')]), 'ch.key-not-used')).toEqual([]);
    // A key with no columns in the plan: the rule cannot tell a prefix, so it says nothing.
    const bare = { ...key(64, 64, '(user_id in [5, 5])'), keys: undefined };
    expect(rule(read([bare]), 'ch.key-not-used')).toEqual([]);
  });
});

describe('ch.skip-index-idle', () => {
  const skip = (selected: number): ClickhouseIndexUse => ({
    type: 'Skip',
    name: 'by_kind',
    description: 'bloom_filter GRANULARITY 1',
    initialGranules: 40,
    selectedGranules: selected
  });

  it('a skip index that selected every granule it checked', () => {
    expect(rule(read([skip(40)]), 'ch.skip-index-idle')[0]).toMatchObject({
      type: 'info',
      text: 'The skip index by_kind (bloom_filter GRANULARITY 1) on db.events selected all 40 granules it checked.'
    });
    expect(rule(read([skip(39)]), 'ch.skip-index-idle')).toEqual([]);
  });

  it('a warning when its read holds half of the time or more (the scene fixture)', () => {
    const text = readFileSync(
      join(process.cwd(), 'tests/fixtures/clickhouse/explain/analyze-26.8-pruned.txt'),
      'utf8'
    );
    const analyzed = parseClickhouseAnalyze(text);
    const plan = { ...analyzed!.plan, analyze: analyzed!.summary };
    const model = clickhousePlanModel(plan);
    const idle = (model.findings ?? []).filter((f) => f.ruleId === 'ch.skip-index-idle');
    expect(idle.length).toBeGreaterThan(0);
    for (const finding of idle) {
      const node = planModelNodes(model.root).find((n) => n.id === finding.nodeId);
      const share = node?.metrics.share ?? 0;
      expect(finding.type, `share ${share}`).toBe(share >= 0.5 ? 'warning' : 'info');
    }
  });
});

describe('ch.partition-all', () => {
  const partition = (selected: number, condition: string): ClickhouseIndexUse => ({
    type: 'Partition',
    keys: ['toYYYYMM(d)'],
    condition,
    initialParts: 12,
    selectedParts: selected
  });

  it('a partition key that selects every part while the filter has a condition on it', () => {
    expect(
      rule(read([partition(12, '(toYYYYMM(d) in [202602, +Inf))')]), 'ch.partition-all')[0]
    ).toMatchObject({
      type: 'info',
      text: 'The partition key selects 12 of 12 parts of db.events for this filter.'
    });
    expect(
      rule(read([partition(11, '(toYYYYMM(d) in [202602, +Inf))')]), 'ch.partition-all')
    ).toEqual([]);
    expect(rule(read([partition(12, 'true')]), 'ch.partition-all')).toEqual([]);
  });
});

describe('ch.pruned', () => {
  it('one success under 10% of the granules, and none beside a warning', () => {
    expect(findingsOf(read([key(9, 100, '(site in [1, 1])')]))).toEqual([
      expect.objectContaining({
        ruleId: 'ch.pruned',
        type: 'success',
        text: "That is 91.0% pruned. The share comes from the plan's selection before the read."
      })
    ]);
    expect(rule(read([key(10, 100, '(site in [1, 1])')]), 'ch.pruned')).toEqual([]);
    const both: ClickhousePlanNode = {
      nodeType: 'Union',
      indexes: [],
      children: [
        read([key(1, 1000, '(site in [1, 1])')]),
        read([key(64, 64, '(user_id in [5, 5])')])
      ]
    };
    expect(findingsOf(both).map((finding) => finding.ruleId)).toEqual(['ch.key-not-used']);
  });

  it('never says 100% while a granule is selected', () => {
    expect(prunedShareText(1, 100_000)).toBe('99.9%');
    expect(prunedShareText(0, 10)).toBe('100.0%');
  });
});

/** A finished run's profile, with the counts a rule reads. */
const profileOf = (more: Partial<ClickhouseQueryLogProfile>): ClickhouseQueryLogProfile => ({
  queryId: 'q',
  outcome: 'finished',
  queryDurationMs: 100,
  readRows: 10,
  readBytes: 100,
  resultRows: 10,
  resultBytes: 100,
  writtenRows: 0,
  writtenBytes: 0,
  memoryUsage: 1000,
  events: {},
  distributed: false,
  notes: [],
  ...more
});

describe('clickhouseProfileFindings', () => {
  it('a run that read over 1,000 times the rows it returned, and over 1,000,000', () => {
    const [finding] = clickhouseProfileFindings(
      profileOf({ readRows: 2_000_001, readBytes: 3 * 1024 * 1024, resultRows: 2000 })
    );
    expect(finding).toMatchObject({
      ruleId: 'ch.read-ratio',
      type: 'warning',
      title: 'The run read 2,000,001 rows to return 2,000',
      text: 'The read was 3.0 MB.'
    });
    expect(clickhouseProfileFindings(profileOf({ readRows: 2_000_000, resultRows: 2000 }))).toEqual(
      []
    );
    expect(clickhouseProfileFindings(profileOf({ readRows: 1_000_000, resultRows: 0 }))).toEqual(
      []
    );
  });

  it('each spill with its size, and the setting that bounds a sort or an aggregation', () => {
    const findings = clickhouseProfileFindings(
      profileOf({
        events: {
          ExternalSortWritePart: 3,
          ExternalSortUncompressedBytes: 2048,
          ExternalAggregationWritePart: 0,
          ExternalJoinWritePart: 1
        }
      })
    );
    expect(findings.map((finding) => [finding.ruleId, finding.text])).toEqual([
      ['ch.spill', "The run's sort wrote 3 parts to disk (2.0 kB uncompressed)."],
      ['ch.spill', "The run's join wrote 1 part to disk."]
    ]);
    expect(findings[0]!.actions).toEqual([
      {
        kind: 'setting',
        label: 'max_bytes_before_external_sort is the setting that bounds this memory'
      }
    ]);
    expect(findings[1]!.actions).toEqual([]);
  });

  it("the distributed note, in the profile's words", () => {
    const note = 'The run read other servers through a Distributed table.';
    expect(clickhouseProfileFindings(profileOf({ distributed: true, notes: [note] }))).toEqual([
      expect.objectContaining({ ruleId: 'ch.distributed', type: 'info', text: note })
    ]);
  });
});

/** The findings of a captured plan. */
const fixture = (name: string) => {
  const plan = parseClickhousePlan(
    readFileSync(join(process.cwd(), 'tests/fixtures/clickhouse/explain', name), 'utf8')
  );
  if (!plan) throw new Error(`no plan in ${name}`);
  return findingsOf(plan).map((finding) => finding.ruleId);
};

describe('the plans ClickHouse gave', () => {
  it.each([
    // A projection that selects 3 of 293 granules.
    ['plan-26.3-projection-actions.json', ['ch.pruned']],
    // The key's condition is `true`: the filter is not on the key.
    ['plan-26.3-projection-filter.json', []],
    // The key's condition names its first column, and the skip index prunes 768 to 156.
    ['plan-26.8-in-order-actions.json', []],
    ['plan-26.8-statistics.json', []]
  ])('%s gives %j', (name, rules) => {
    expect(fixture(name)).toEqual(rules);
  });
});

describe('an idle skip index with no name', () => {
  it('says "A skip index", never "The skip index a skip index"', () => {
    const [finding] = rule(
      read([{ type: 'Skip', keys: ['tags'], initialGranules: 4, selectedGranules: 4 }]),
      'ch.skip-index-idle'
    );
    expect(finding?.title).toBe('A skip index on tags skipped no granule');
    expect(finding?.text).toBe(
      'A skip index on tags of db.events selected all 4 granules it checked.'
    );
  });
});
