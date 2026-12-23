/**
 * The MongoDB explain documents of the plan tests. Each `*.7.json` and `*.8.json` is a real
 * `.explain()` answer of MongoDB 7.0 (the classic engine) or 8.0 (the slot-based engine), as the
 * sidecar serializes it; the database name reads `shop`.
 *
 * More were captured on throwaway servers:
 * - `find-sharded-*`, `agg-sharded-*`: clusters of 7.0 and 8.0.15 with a config server, two
 *   single-node shards and a mongos; `shop.sales` sharded on a hashed `_id`, data on both shards.
 * - `agg-unionwith-exec.8`, `find-*-exec.8`, `cmd-*.8`: a plain 8.0.15 server. `cmd-*.7`: 7.0.
 * - `agg-lookup-unwind-exec.8`: 8.0.15 with `internalQueryFrameworkControl` `trySbeEngine`. With
 *   the default `trySbeRestricted`, 8.0.15 and 8.3.8 run a `$lookup` then `$unwind` on the classic
 *   engine, and the plan has no `EQ_LOOKUP_UNWIND`.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PlanFindingAction } from '@shared/providers/plan/planFindings';
import type { PlanModel } from '@shared/providers/plan/planModel';
import { mongodbPlanModel } from '@shared/providers/plan/planModel.mongodb';
import { REPO_ROOT } from '@tests/helpers/repoRoot';

const DIR = join(REPO_ROOT, 'tests/fixtures/mongodbExplains');

/** A fixture document by its file name, `find-collscan-exec.7`. */
export function explainFixture(name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(DIR, `${name}.json`), 'utf8')) as Record<string, unknown>;
}

/** The plan model of a fixture or a document; the test fails when it is not a MongoDB explain. */
export function mongodbModel(doc: string | Record<string, unknown>): PlanModel {
  const model = mongodbPlanModel(typeof doc === 'string' ? explainFixture(doc) : doc);
  if (!model) throw new Error('not a MongoDB explain');
  return model;
}

/** The index actions of a plan's findings, one for each command. */
export function indexActionsOf(model: PlanModel): PlanFindingAction[] {
  const seen = new Set<string>();
  return (model.findings ?? [])
    .flatMap((finding) => finding.actions)
    .filter((action) => {
      if (!action.createIndex || !action.sql || seen.has(action.sql)) return false;
      seen.add(action.sql);
      return true;
    });
}

/** The keys of the first index the plan offers. */
export const firstKeys = (doc: Record<string, unknown>) =>
  indexActionsOf(mongodbModel(doc))[0]?.createIndex?.keys;

/** A find explain of one plan tree, with execution stats over the same tree. */
export function findExplain(
  stages: Record<string, unknown>,
  namespace = 'testdb.items',
  totals: Record<string, unknown> = {
    nReturned: 10,
    totalDocsExamined: 1000,
    totalKeysExamined: 0,
    executionTimeMillis: 50
  }
): Record<string, unknown> {
  return {
    queryPlanner: { namespace, winningPlan: stages, rejectedPlans: [] },
    executionStats: { ...totals, executionStages: stages }
  };
}
