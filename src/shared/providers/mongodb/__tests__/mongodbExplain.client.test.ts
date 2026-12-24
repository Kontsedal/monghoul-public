/**
 * The reader of a MongoDB explain document: which documents are one, the numbers as the sidecar
 * sends them, and the verbosity. The trees are under test in `planModel.mongodb.client.test.ts`.
 */

import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  isMongodbExplain,
  mongoNumber,
  readMongodbExplain
} from '@shared/providers/mongodb/mongodbExplain';
import { explainFixture } from '@tests/helpers/client/mongodbFixtures';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import { describe, expect, it } from 'vitest';

describe('isMongodbExplain', () => {
  it('knows a find, an aggregate and a sharded aggregate, split or routed whole to one shard', () => {
    expect(isMongodbExplain(explainFixture('find-collscan-exec.7'))).toBe(true);
    expect(isMongodbExplain(explainFixture('agg-collstats-exec.7'))).toBe(true);
    expect(isMongodbExplain(explainFixture('agg-sharded-group-exec.7'))).toBe(true);
    // An equality on the whole shard key: no mergeType, splitPipeline null (8.0.15).
    expect(isMongodbExplain(explainFixture('agg-one-shard-exec.8'))).toBe(true);
  });

  it('refuses a plain document, a document with explain-like fields, and a SQL plan', () => {
    expect(isMongodbExplain({ ok: 1 })).toBe(false);
    expect(isMongodbExplain({ stages: [{ name: 'x' }] })).toBe(false);
    expect(isMongodbExplain({ 'QUERY PLAN': [{ Plan: {} }] })).toBe(false);
    expect(isMongodbExplain({ _id: 1, queryPlanner: null })).toBe(false);
    expect(isMongodbExplain({ _id: 1, executionStats: 3 })).toBe(false);
    expect(isMongodbExplain({ _id: 1, mergeType: 'x', shards: { a: { stages: [] } } })).toBe(false);
    expect(isMongodbExplain({ _id: 1, stages: ['a', 'b'] })).toBe(false);
    // A saved pipeline: `$` stages with no field the server writes.
    expect(isMongodbExplain({ _id: 'a', stages: [{ $match: {} }] })).toBe(false);
  });

  it('reads every captured explain as one, and a shard on 7.0 has only host and stages', () => {
    const names = readdirSync(join(REPO_ROOT, 'tests/fixtures/mongodbExplains'))
      .filter((file) => file.endsWith('.json'))
      .map((file) => file.slice(0, -'.json'.length));
    expect(names.length).toBeGreaterThanOrEqual(75);
    for (const name of names) {
      expect([name, isMongodbExplain(explainFixture(name))]).toEqual([name, true]);
    }
    const shard = (explainFixture('agg-sharded-group-exec.7')['shards'] as Record<string, object>)[
      'sh7a'
    ];
    expect(Object.keys(shard ?? {}).sort()).toEqual(['host', 'stages']);
  });

  it('takes no stored document for an explain', () => {
    // An empty winning plan, a server field of the wrong type, and shards with nothing a server
    // writes beside them.
    expect(isMongodbExplain({ _id: 1, queryPlanner: { winningPlan: {} } })).toBe(false);
    expect(
      isMongodbExplain({ _id: 2, command: 'saved pipeline', stages: [{ $match: { status: 'x' } }] })
    ).toBe(false);
    expect(isMongodbExplain({ _id: 3, shards: { a: { stages: [{ $match: {} }] } } })).toBe(false);
    expect(isMongodbExplain({ _id: 4, explainVersion: 'one', stages: [{ $match: {} }] })).toBe(
      false
    );
    expect(isMongodbExplain({ _id: 5, serverInfo: {}, stages: [{ $match: {} }] })).toBe(false);
  });
});

describe('mongoNumber', () => {
  it('reads a plain number and each Extended JSON number', () => {
    expect(mongoNumber(3)).toBe(3);
    expect(mongoNumber({ $numberInt: '4' })).toBe(4);
    expect(mongoNumber({ $numberLong: '5000000000' })).toBe(5_000_000_000);
    expect(mongoNumber({ $numberDouble: '1.5' })).toBe(1.5);
  });

  it('gives nothing for anything else', () => {
    expect(mongoNumber({ $numberDecimal: '1' })).toBeUndefined();
    expect(mongoNumber({ a: 1 })).toBeUndefined();
    expect(mongoNumber('')).toBeUndefined();
    expect(mongoNumber(Number.NaN)).toBeUndefined();
  });
});

describe('readMongodbExplain', () => {
  it('reads the verbosity from the halves the document has', () => {
    const verbosity = (name: string) => readMongodbExplain(explainFixture(name))?.verbosity;
    expect(verbosity('find-collscan-planner.7')).toBe('queryPlanner');
    expect(verbosity('find-collscan-exec.7')).toBe('executionStats');
    expect(verbosity('find-rejected-all.7')).toBe('allPlansExecution');
    expect(verbosity('agg-group-planner.7')).toBe('queryPlanner');
    expect(verbosity('agg-group-exec.7')).toBe('executionStats');
  });

  it("takes an aggregate's output from its last stage, and its time from its $cursor", () => {
    const read = readMongodbExplain(explainFixture('agg-lookup-exec.7'));
    expect(read?.aggregate).toBe(true);
    // The $cursor's executionTimeMillis holds the stages that pull from it. The
    // documents examined add the $lookup's 240,000 of orders to the cursor's 400 of sales.
    expect(read?.totals).toEqual({
      executionMs: 42,
      nReturned: 400,
      docsExamined: 240_400,
      keysExamined: 400
    });
  });

  it('lists the facts of the whole explain', () => {
    expect(readMongodbExplain(explainFixture('find-collscan-exec.7'))?.facts).toEqual([
      { label: 'Engine', value: 'classic (explainVersion 1)' },
      { label: 'Namespace', value: 'shop.sales' },
      { label: 'Query hash', value: '24D50007' },
      { label: 'Plan cache key', value: '24D50007' },
      { label: 'Server', value: '7.0.30' }
    ]);
  });
});
