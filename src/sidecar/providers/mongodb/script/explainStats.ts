/**
 * Extract compact execution stats from a MongoDB explain result.
 * Handles both find and aggregate explain formats.
 */

export interface ExplainStatsData {
  /** Total documents scanned */
  docsExamined: number;
  /** Total index keys scanned */
  keysExamined: number;
  nReturned: number;
  /** Server-side execution time (ms) */
  executionTimeMs: number;
  /** Plan summary (e.g., "IXSCAN" or "COLLSCAN") */
  planSummary: string;
  /** Name of the index used, if any */
  indexName?: string;
}

/** A winning plan's stage, which names its input stage. */
interface PlanStage {
  stage?: string;
  indexName?: string;
  inputStage?: PlanStage;
  queryPlan?: PlanStage;
}

/** The parts of an `explain` answer the statistics come from. */
interface ExplainOutput {
  executionStats?: {
    totalDocsExamined?: number;
    totalKeysExamined?: number;
    nReturned?: number;
    executionTimeMillis?: number;
  };
  queryPlanner?: { winningPlan?: PlanStage };
  /** An aggregation answers a list of stages; checked before it is read. */
  stages?: unknown;
}

export function extractExplainStats(
  explain: ExplainOutput | null | undefined
): ExplainStatsData | undefined {
  if (explain?.executionStats) {
    const stats = explain.executionStats;
    const planner = explain.queryPlanner;

    let planSummary = 'COLLSCAN';
    let indexName: string | undefined;

    if (planner?.winningPlan) {
      let stage = planner.winningPlan;
      // MongoDB 6+ may wrap in queryPlan
      if (stage.queryPlan) stage = stage.queryPlan;
      while (stage.inputStage) {
        stage = stage.inputStage;
      }
      planSummary = stage.stage || 'UNKNOWN';
      if (stage.stage === 'IXSCAN') {
        indexName = stage.indexName;
      }
    }

    return {
      docsExamined: stats.totalDocsExamined ?? 0,
      keysExamined: stats.totalKeysExamined ?? 0,
      nReturned: stats.nReturned ?? 0,
      executionTimeMs: stats.executionTimeMillis ?? 0,
      planSummary,
      indexName
    };
  }

  if (explain?.stages && Array.isArray(explain.stages)) {
    const cursorStage = explain.stages.find((s: { $cursor?: ExplainOutput }) => s.$cursor);
    if (cursorStage?.$cursor) {
      return extractExplainStats(cursorStage.$cursor);
    }
  }

  return undefined;
}
