/**
 * The access line's reads: how the plan reads each table, in plan order, on the captured plans of
 * the four engines. A chip never says a false thing: only a read operator makes one.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  accessClassOf,
  accessCovered,
  accessOf,
  accessShown
} from '@renderer/results/views/explainView/planModel/planAccess';
import { groupedRoots } from '@renderer/results/views/explainView/planModel/planGroups';
import { parseClickhouseAnalyze } from '@shared/providers/clickhouse/clickhouseAnalyze';
import {
  type ClickhousePlanNode,
  parseClickhousePlan
} from '@shared/providers/clickhouse/clickhousePlan';
import type { PlanFinding } from '@shared/providers/plan/planFindings';
import { planModelNodes } from '@shared/providers/plan/planMath';
import type { PlanEngine, PlanModel } from '@shared/providers/plan/planModel';
import { clickhousePlanModel } from '@shared/providers/plan/planModel.clickhouse';
import { sqlitePlanModel } from '@shared/providers/plan/planModel.sqlite';
import { SQLITE_PLAN_ROOT, type SqlitePlanNode } from '@shared/providers/sqlite/sqlitePlan';
import { mongodbModel } from '@tests/helpers/client/mongodbFixtures';
import { capturedModel, model, node } from '@tests/helpers/client/planFixtures';
import { describe, expect, it } from 'vitest';

const reads = (m: PlanModel) =>
  accessOf(m.root, m.findings ?? [], m.summary.engine).map((a) => [
    a.id,
    a.word,
    a.plain,
    a.relation,
    a.index,
    a.tone
  ]);

describe('accessOf on MongoDB plans', () => {
  it('joins FETCH and its IXSCAN into one index read, green', () => {
    expect(reads(mongodbModel('find-ixscan-limit-exec.7'))).toEqual([
      ['0.0.0', 'IXSCAN', 'Index scan', 'shop.sales', 'region_1', 'good']
    ]);
  });

  it('reads an _id lookup through _id_', () => {
    expect(reads(mongodbModel('find-idhack-exec.7'))).toEqual([
      ['0', 'IDHACK', 'Index scan', 'shop.sales', '_id_', 'good']
    ]);
  });

  it('says a collection scan is a full scan, a note when the rule only noted it', () => {
    expect(reads(mongodbModel('find-collscan-exec.7'))).toEqual([
      ['0', 'COLLSCAN', 'Full scan', 'shop.sales', undefined, 'note']
    ]);
  });

  it('names both indexes of an $or under one FETCH', () => {
    expect(reads(mongodbModel('find-or-exec.7'))).toEqual([
      ['0.0.0.0', 'IXSCAN', 'Index scan', 'shop.sales', 'region_1 or amount_1', 'good']
    ]);
  });

  it('gives a $lookup its own read, before the reads under it', () => {
    expect(reads(mongodbModel('agg-lookup-exec.8'))).toEqual([
      ['0.0.0', 'EQ_LOOKUP', 'Lookup', 'shop.orders', undefined, 'note'],
      ['0.0.0.0.0.0', 'IXSCAN', 'Index scan', 'shop.sales', 'amount_1', 'good']
    ]);
  });

  it('names the index a classic $lookup used, from its indexesUsed', () => {
    const lookup = accessOf(mongodbModel('agg-heavy-lookup-exec.8c').root, [], 'mongodb').find(
      (a) => a.method === 'lookup'
    );
    expect(lookup).toMatchObject({ plain: 'Lookup', index: 'grp_1' });
    // A lookup is never green, even through an index.
    expect(lookup?.tone).toBeUndefined();
  });

  it('an OR of two index scans with no FETCH above is one read', () => {
    const or = model(
      node('OR', {}, [
        node('IXSCAN', {}, [], { relation: 'shop.c', index: 'a_1' }),
        node('IXSCAN', {}, [], { relation: 'shop.c', index: 'b_1' }),
        node('IXSCAN', {}, [], { relation: 'shop.c', index: 'c_1' })
      ]),
      'mongodb'
    );
    expect(reads(or)).toEqual([['0.0', 'IXSCAN', 'Index scan', 'shop.c', 'a_1 or 2 more', 'good']]);
  });

  it('a $lookup of its own collection keeps both reads', () => {
    const self = model(
      node('EQ_LOOKUP', {}, [node('COLLSCAN', {}, [], { relation: 'shop.c' })], {
        relation: 'shop.c'
      }),
      'mongodb'
    );
    expect(reads(self).map((r) => r[2])).toEqual(['Lookup', 'Full scan']);
  });

  it('a write makes no read', () => {
    const write = model(
      node('UPDATE', {}, [node('IXSCAN', {}, [], { relation: 'shop.c', index: 'a_1' })], {
        relation: 'shop.c'
      }),
      'mongodb'
    );
    expect(reads(write).map((r) => r[2])).toEqual(['Index scan']);
  });
});

describe('accessOf on PostgreSQL plans', () => {
  it('joins a Bitmap Heap Scan and its Bitmap Index Scan', () => {
    expect(reads(capturedModel('pg17-brin-default'))).toEqual([
      ['0.0', 'Bitmap Heap Scan', 'Index scan', 'events', 'events_created_brin', 'good']
    ]);
  });

  it('keeps a join’s two reads in plan order; every index read is green, a full scan quiet', () => {
    expect(reads(capturedModel('pg18-nestloop'))).toEqual([
      ['0.0', 'Seq Scan', 'Full scan', 'lane_b', undefined, undefined],
      ['0.1.0', 'Index Scan', 'Index scan', 'lane_a', 'lane_a_pkey', 'good']
    ]);
  });

  it('a subquery of the same table keeps the outer full scan', () => {
    const plan = model(
      node(
        'Seq Scan',
        { totalMs: 2, loops: 1 },
        [
          node('Index Scan', { totalMs: 1, loops: 1 }, [], {
            relation: 't',
            alias: 'inner',
            index: 't_pkey'
          })
        ],
        { relation: 't', alias: 'outer' }
      )
    );
    expect(reads(plan).map((r) => [r[2], r[3], r[4]])).toEqual([
      ['Full scan', 't', undefined],
      ['Index scan', 't', 't_pkey']
    ]);
  });

  it('an INSERT, ModifyTable over Result, reads nothing', () => {
    const insert = model(node('ModifyTable', {}, [node('Result')], { relation: 't' }));
    expect(reads(insert)).toEqual([]);
  });

  it('thirty partitions of one table are one chip, with the index family', () => {
    const partition = (i: number) => {
      const p = String(i).padStart(2, '0');
      return node(
        'Bitmap Heap Scan',
        { totalMs: i === 2 ? 30 : 1, loops: 1 },
        [
          node('Bitmap Index Scan', { totalMs: 0.1, loops: 1 }, [], {
            index: `events_p${p}_kind_idx`
          })
        ],
        { relation: `analytics.events_p${p}` }
      );
    };
    const plan = model(
      node('Hash Join', { totalMs: 100, loops: 1 }, [
        node(
          'Append',
          { totalMs: 60, loops: 1 },
          Array.from({ length: 30 }, (_, i) => partition(i + 1))
        ),
        node('Hash', { totalMs: 2, loops: 1 }, [
          node('Seq Scan', { totalMs: 1, loops: 1 }, [], { relation: 'analytics.accounts' })
        ])
      ])
    );
    const { roots } = groupedRoots([plan.root], (n) => n.id === '0.0.1');
    const access = accessOf(roots, [], 'postgresql');
    expect(access.map((a) => [a.plain, a.relation, a.partitions, a.index])).toEqual([
      ['Index scan', 'analytics.events', 30, 'events_kind_idx'],
      ['Full scan', 'analytics.accounts', undefined, undefined]
    ]);
    // A click selects the costliest partition.
    expect(access[0]?.id).toBe('0.0.1');
  });
});

describe('accessOf on SQLite and ClickHouse plans', () => {
  const step = (nodeType: string): SqlitePlanNode => ({ nodeType, children: [] });
  it('reads SQLite’s SCAN, its automatic index, an index and the rowid', () => {
    const m = sqlitePlanModel({
      nodeType: SQLITE_PLAN_ROOT,
      children: [
        step('SCAN o'),
        step('SEARCH c USING AUTOMATIC COVERING INDEX (region=?)'),
        step('SEARCH p USING INDEX by_day (placed_at>?)'),
        step('SEARCH x USING INTEGER PRIMARY KEY (rowid=?)')
      ]
    });
    expect(reads(m)).toEqual([
      ['0.0', 'SCAN', 'Full scan', 'o', undefined, 'note'],
      ['0.1', 'SEARCH', 'Index scan', 'c', 'automatic covering index', 'bad'],
      ['0.2', 'SEARCH', 'Index scan', 'p', 'by_day', 'good'],
      ['0.3', 'SEARCH', 'Index scan', 'x', 'INTEGER PRIMARY KEY', 'good']
    ]);
  });

  it('says a ClickHouse read that pruned granules reads through the index that pruned', () => {
    const text = readFileSync(
      join(process.cwd(), 'tests/fixtures/clickhouse/explain/analyze-26.8-pruned.txt'),
      'utf8'
    );
    const analyzed = parseClickhouseAnalyze(text);
    const m = clickhousePlanModel({ ...analyzed!.plan, analyze: analyzed!.summary });
    const [read] = accessOf(m.root, m.findings ?? [], 'clickhouse');
    // Granule pruning is no index scan. The chip says the granules it read.
    expect(read).toMatchObject({
      word: 'ReadFromMergeTree',
      plain: 'Pruned read',
      method: 'pruned'
    });
    expect(read?.granules).toMatch(/^[\d,]+ of [\d,]+ granules$/);
    expect(read?.tone).not.toBe('good');
  });

  it('a ClickHouse read that pruned nothing is a full scan', () => {
    const read: ClickhousePlanNode = {
      nodeType: 'ReadFromMergeTree',
      description: 'db.t',
      indexes: [{ type: 'PrimaryKey', keys: ['k'], initialGranules: 100, selectedGranules: 100 }],
      children: []
    };
    const [access] = accessOf(clickhousePlanModel(read).root, [], 'clickhouse');
    expect(access).toMatchObject({ plain: 'Full scan', method: 'full' });
    expect(access?.granules).toBeUndefined();
  });

  it('names the skip index that pruned, never the primary key that kept every granule', () => {
    const read: ClickhousePlanNode = {
      nodeType: 'ReadFromMergeTree',
      description: 'db.t',
      indexes: [
        { type: 'PrimaryKey', keys: ['k'], initialGranules: 100, selectedGranules: 100 },
        { type: 'Skip', name: 's_idx', keys: ['s'], initialGranules: 100, selectedGranules: 5 }
      ],
      children: []
    };
    const [access] = accessOf(clickhousePlanModel(read).root, [], 'clickhouse');
    // The index names go to the tooltip; the chip shows the granules read.
    expect(access?.index).toBe('Skip s_idx (s)');
    expect(access?.index).not.toMatch(/primary/i);
    expect(access).toMatchObject({ plain: 'Pruned read', granules: '5 of 100 granules' });
  });
});

describe('the chips that show, the tone and the findings the line drops', () => {
  it('shows three tables, a self-join’s two reads of one table count one', () => {
    const plan = model(
      node('Nested Loop', {}, [
        node('Seq Scan', {}, [], { relation: 'a', alias: 'x' }),
        node('Seq Scan', {}, [], { relation: 'a', alias: 'y' }),
        node('Seq Scan', {}, [], { relation: 'b' }),
        node('Seq Scan', {}, [], { relation: 'c' }),
        node('Seq Scan', {}, [], { relation: 'd' })
      ])
    );
    const access = accessOf(plan.root, [], 'postgresql');
    expect(access).toHaveLength(5);
    expect(accessShown(access).map((a) => a.relation)).toEqual(['a', 'a', 'b', 'c']);
  });

  it('drops only the good sign the chip says, never a note on the same step', () => {
    const m = capturedModel('pg18-nestloop');
    const findings: PlanFinding[] = [
      {
        ruleId: 'pg.uses-index',
        type: 'success',
        title: 'u',
        text: 'u',
        weight: 0,
        actions: [],
        nodeId: '0.1.0'
      },
      {
        ruleId: 'pg.cold-read',
        type: 'info',
        title: 'c',
        text: 'c',
        weight: 0,
        actions: [],
        nodeId: '0.1.0'
      }
    ];
    const covered = accessCovered(accessOf(m.root, findings, 'postgresql'));
    expect([...covered]).toEqual(['pg.uses-index|0.1.0']);
  });
});

describe('every operator of the repo’s plan fixtures has a class', () => {
  const kindsOf = (models: PlanModel[]) =>
    new Set(models.flatMap((m) => planModelNodes(m.root).map((n) => n.kind)));
  const check = (engine: PlanEngine, kinds: Set<string>) => {
    const unknown = [...kinds].filter((kind) => accessClassOf(engine, kind) === 'unknown');
    expect(unknown).toEqual([]);
  };

  it('PostgreSQL', () => {
    const files = readdirSync('tests/fixtures/postgresql/plans').map((f) => f.replace('.json', ''));
    check('postgresql', kindsOf(files.map((f) => capturedModel(f))));
  });

  it('MongoDB', () => {
    const files = readdirSync('tests/fixtures/mongodbExplains').map((f) => f.replace('.json', ''));
    check('mongodb', kindsOf(files.map((f) => mongodbModel(f))));
  });

  it('ClickHouse', () => {
    const dir = 'tests/fixtures/clickhouse/explain';
    const models = readdirSync(dir).flatMap((f) => {
      const text = readFileSync(join(dir, f), 'utf8');
      if (f.endsWith('.txt')) {
        const a = parseClickhouseAnalyze(text);
        return a ? [clickhousePlanModel({ ...a.plan, analyze: a.summary })] : [];
      }
      if (!f.endsWith('.json')) return [];
      const p = parseClickhousePlan(text);
      return p ? [clickhousePlanModel(p)] : [];
    });
    check('clickhouse', kindsOf(models));
  });

  it('an unknown operator makes no chip, never a full scan', () => {
    expect(accessClassOf('postgresql', 'Foreign Scan')).toBe('unknown');
    const plan = model(node('Foreign Scan', {}, [], { relation: 'remote_t' }));
    expect(accessOf(plan.root, [], 'postgresql')).toEqual([]);
  });
});

describe('a SQLite SCAN through an index', () => {
  const step = (nodeType: string): SqlitePlanNode => ({ nodeType, children: [] });
  it('is a full scan that names the index it reads whole, with no green', () => {
    const m = sqlitePlanModel({
      nodeType: SQLITE_PLAN_ROOT,
      children: [step('SCAN t USING COVERING INDEX t_x'), step('SCAN u USING INDEX u_y')]
    });
    expect(reads(m)).toEqual([
      ['0.0', 'SCAN', 'Full scan', 't', 'covering index t_x', undefined],
      ['0.1', 'SCAN', 'Full scan', 'u', 'index u_y', undefined]
    ]);
  });
});
