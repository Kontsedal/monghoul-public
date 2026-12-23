/**
 * A PostgreSQL plan in the Explain view: the document the view
 * gets, and the result header's scan badge. The plan table draws the plan model, so
 * this file builds no stages and no grade.
 */

import { postgresqlPlanModel } from '@shared/providers/plan/planModel.postgresql';
import {
  actualRowsOf,
  isAnalyzed,
  isFullScan,
  isIndexScan,
  type PostgresqlPlanNode,
  planNodes,
  planScan,
  postgresqlRowsToChange
} from '@shared/providers/postgresql/postgresqlPlan';
import type { ExplainStats } from '@shared/types';

/** The key of the document the Explain view gets for a PostgreSQL plan. */
const PLAN_KEY = '$postgresqlPlan';

export function postgresqlExplainDocument(plan: PostgresqlPlanNode): Record<string, unknown> {
  return { [PLAN_KEY]: plan };
}

/** The plan in an Explain view's document, or `null` for MongoDB's explain. */
export function postgresqlPlanOf(data: Record<string, unknown>): PostgresqlPlanNode | null {
  const plan = data[PLAN_KEY];
  return plan && typeof plan === 'object' ? (plan as PostgresqlPlanNode) : null;
}

/**
 * The ids of the nodes a filtered scan finding names (`pg.filtered-scan`): the badge's
 * caution tone. The ids are the plan model's, the node's path from the root.
 */
function filteredScanIds(plan: PostgresqlPlanNode): Set<string> {
  const findings = postgresqlPlanModel(plan).findings ?? [];
  return new Set(
    findings.flatMap((finding) =>
      finding.ruleId === 'pg.filtered-scan' && finding.nodeId ? [finding.nodeId] : []
    )
  );
}

/** A time in ms as the view shows it: two decimals, where EXPLAIN ANALYZE gives three. */
const milliseconds = (time: number | undefined) =>
  time === undefined ? undefined : Math.round(time * 100) / 100;

/** The badge's words of a plan that reads a table in full and one by an index. */
const SEQ_AND_INDEX = 'Seq and index scans';

/**
 * The scan badge's stats of a plan: the scan it names and its index, with the root's
 * estimated rows and cost. A plan that reads a table in full and one through an index names both,
 * in one phrase, so the badge does not say `Seq Scan` of a plan that uses an index. A plan
 * has no examined counts, so those are 0. With ANALYZE `actual` has the root's rows and the
 * execution time; without it the returned count and the time are 0, and the popover shows the
 * estimate only. `filteredScan` gives the badge the caution tone of a filtered scan finding.
 */
export function postgresqlExplainStats(plan: PostgresqlPlanNode): ExplainStats {
  const scan = planScan(plan);
  const nodes = planNodes(plan);
  const both = isFullScan(scan.nodeType) && nodes.some((node) => isIndexScan(node.nodeType));
  const indexName = nodes.find((node) => isIndexScan(node.nodeType) && node.index)?.index;
  const rows = isAnalyzed(plan) ? actualRowsOf(plan) : undefined;
  const timeMs = milliseconds(plan.executionTime) ?? 0;
  const toChange = postgresqlRowsToChange(plan);
  return {
    planSummary: both ? SEQ_AND_INDEX : scan.nodeType,
    ...(both ? (indexName ? { indexName } : {}) : scan.index ? { indexName: scan.index } : {}),
    docsExamined: 0,
    keysExamined: 0,
    nReturned: rows ?? 0,
    executionTimeMs: rows === undefined ? 0 : Math.round(timeMs),
    estimate: {
      ...(toChange === undefined ? { rows: plan.rows ?? 0 } : { rowsToChange: toChange }),
      cost: plan.totalCost ?? 0
    },
    ...(rows === undefined ? {} : { actual: { rows, timeMs } }),
    ...(filteredScanIds(plan).size > 0 ? { filteredScan: true } : {})
  };
}
