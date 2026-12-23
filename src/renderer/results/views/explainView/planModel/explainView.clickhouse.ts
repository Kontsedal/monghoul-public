/**
 * A ClickHouse plan in the Explain view: the document
 * the view gets and the result header's badge. The plan
 * table draws the plan model, so this file builds no stages and no grade.
 * The badge's one caution is a read whose primary key selected every granule while the filter has
 * a condition on the key but not on a prefix of it (`ch.key-not-used`).
 */
import {
  type ClickhousePlanNode,
  clickhousePlanNodes
} from '@shared/providers/clickhouse/clickhousePlan';
import { keyNotUsedOf } from '@shared/providers/plan/planFindings.clickhouse';
import type { ExplainStats } from '@shared/types';

/** A read whose primary key skips nothing for a filter on the key (`ch.key-not-used`). */
const isKeyNotUsed = (node: ClickhousePlanNode) => keyNotUsedOf(node) !== undefined;

/** The key of the document the Explain view gets for a ClickHouse plan. */
const PLAN_KEY = '$clickhousePlan';

export function clickhouseExplainDocument(plan: ClickhousePlanNode): Record<string, unknown> {
  return { [PLAN_KEY]: plan };
}

/** The plan in an Explain view's document, or `null` for another engine's. */
export function clickhousePlanOf(data: Record<string, unknown>): ClickhousePlanNode | null {
  const plan = data[PLAN_KEY];
  return plan && typeof plan === 'object' ? (plan as ClickhousePlanNode) : null;
}

const reads = (plan: ClickhousePlanNode) =>
  clickhousePlanNodes(plan).filter((node) => node.nodeType === 'ReadFromMergeTree');

/**
 * The badge's stats of a plan: the read it names, and the estimate's rows and marks (`EXPLAIN
 * ESTIMATE`). ClickHouse has no ANALYZE, so the counts and the time are 0 and the popover shows the
 * estimate. An estimate the server did not give stays empty, never 0, and ClickHouse gives no cost.
 */
export function clickhouseExplainStats(plan: ClickhousePlanNode): ExplainStats {
  const read = reads(plan)[0];
  return {
    planSummary: read ? read.nodeType : plan.nodeType,
    docsExamined: 0,
    keysExamined: 0,
    nReturned: 0,
    executionTimeMs: 0,
    estimate: plan.estimate ? { rowsToRead: plan.estimate.rows, marks: plan.estimate.marks } : {},
    ...(reads(plan).some(isKeyNotUsed) ? { filteredScan: true } : {})
  };
}
