/**
 * The answer of `query_explain`: a SQL plan as a compact, versioned JSON object that an
 * assistant reads. Pure. The plan model and its findings are the window's own
 * (`src/shared/providers/plan/`), so the app and the assistant say one thing about one plan.
 *
 * The answer is data. Every name, condition and finding text in it comes from the plan and stays
 * in a JSON field. The notes are fixed sentences that name nothing of the plan.
 */
import { readClickhouseExplain } from '@shared/providers/clickhouse/clickhouseAnalyze';
import type { PlanFinding, PlanFindingAction } from '@shared/providers/plan/planFindings';
import { planModelNodes } from '@shared/providers/plan/planMath';
import type {
  PlanBuffers,
  PlanCondition,
  PlanEngine,
  PlanMisestimate,
  PlanMode,
  PlanModel,
  PlanNode
} from '@shared/providers/plan/planModel';
import { clickhousePlanModel } from '@shared/providers/plan/planModel.clickhouse';
import { postgresqlPlanModel } from '@shared/providers/plan/planModel.postgresql';
import { sqlitePlanModel } from '@shared/providers/plan/planModel.sqlite';
import { sqliteNamesOf } from '@shared/providers/plan/planStatement';
import { readPostgresqlPlan } from '@shared/providers/postgresql/postgresqlPlan';
import type { SqlExplainMode } from '@shared/providers/sql/sqlExplain';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { readSqlitePlan } from '@shared/providers/sqlite/sqlitePlan';

/** The version of the answer's shape. A change that removes or renames a field raises it. */
export const EXPLAIN_ANSWER_VERSION = 1;

/** The most nodes the answer lists by their share, before their ancestors join them. */
export const EXPLAIN_NODES_MAX = 50;

/** One node of the answer. A field the plan does not give is left out. */
export interface ExplainNodeAnswer {
  id: string;
  /** The node that holds this one; absent for the root. */
  parentId?: string;
  kind: string;
  relation?: string;
  index?: string;
  joinType?: string;
  selfMs?: number;
  totalMs?: number;
  share?: number;
  costShare?: number;
  rowsEstimated?: number;
  rowsActual?: number;
  misestimate?: PlanMisestimate;
  loops?: number;
  rowsRemoved?: number;
  /** The node's own buffers: its total less the buffers of the nodes it holds. */
  buffers?: PlanBuffers;
  memoryKb?: number;
  diskKb?: number;
  workers?: { planned: number; launched?: number };
  granules?: { selected: number; total: number };
  parts?: { selected: number; total: number };
  /** The node's own numbers are about right only: workers or a subplan share its time. */
  approximate?: true;
  conditions?: PlanCondition[];
}

interface ExplainFindingAnswer {
  ruleId: string;
  type: PlanFinding['type'];
  nodeId?: string;
  title: string;
  text: string;
  actions?: PlanFindingAction[];
}

/** What the whole plan says, less the fields the answer has at its top. */
interface ExplainSummaryAnswer {
  executionMs?: number;
  planningMs?: number;
  jitMs?: number;
  rowsReturned?: number;
  rowsEstimated?: number;
  rowsToRead?: number;
  rowsToChange?: number;
  cost?: number;
  extras?: PlanModel['summary']['extras'];
}

/** The plan part of a completed answer. */
export interface ExplainPlanAnswer {
  version: typeof EXPLAIN_ANSWER_VERSION;
  engine: PlanEngine;
  /** What ran: `estimate` (nothing ran) or `analyze` (the statement ran to measure it). */
  mode: PlanMode;
  /** What the server was asked, in its own words: `['ANALYZE', 'BUFFERS']`. */
  options: string[];
  summary: ExplainSummaryAnswer;
  nodes: ExplainNodeAnswer[];
  /** The plan's nodes in all; more than `nodes` holds when `truncated`. */
  nodeCount: number;
  truncated?: true;
  findings: ExplainFindingAnswer[];
  units: typeof EXPLAIN_UNITS;
  notes: string[];
}

/** The units of the answer's numbers. */
const EXPLAIN_UNITS = {
  time: 'ms',
  memory: 'kB',
  buffers: 'blocks',
  share: 'fraction of the plan, 0 to 1'
} as const;

/** The notes. Each one is a fixed sentence: it names no table, column or condition of the plan. */
export const EXPLAIN_NOTES = {
  estimate: 'Estimates only: the statement did not run.',
  clickhouseEstimate:
    'Nothing ran: the parts and granules are what the indexes select, and the rows to read are an estimate.',
  sqlite: 'SQLite gives no rows, cost or time: the plan holds its steps only, and nothing ran.',
  sqliteAnalyze: 'SQLite has no Analyze, so the answer is its plan.',
  writeNotRun:
    'The statement changes data, so Analyze did not run it: the answer is the estimate, and nothing changed.',
  analyzed: 'The statement ran to measure the plan.',
  readOnly: 'The read ran in a read-only transaction.',
  clickhouseRounded:
    'ClickHouse rounds each number to three digits, so the numbers of a node are approximate.',
  truncated:
    'The answer lists the nodes with the largest share and their ancestors. nodeCount is the plan in all.'
} as const;

/**
 * The plan model of a SQL result, or null when the result holds no plan this tool reads.
 * `statement` is the request's text: an index statement names a table only when the plan or the
 * statement confirms which one it is.
 */
export function planModelOfResult(
  providerId: string,
  result: SqlResult,
  statement?: string
): PlanModel | null {
  if (providerId === 'postgresql') {
    const plan = readPostgresqlPlan(result);
    return plan ? postgresqlPlanModel(plan, statement) : null;
  }
  if (providerId === 'clickhouse') {
    const plan = readClickhouseExplain(result);
    return plan ? clickhousePlanModel(plan) : null;
  }
  if (providerId === 'sqlite') {
    const plan = readSqlitePlan(result);
    const names = statement === undefined ? undefined : sqliteNamesOf(statement);
    return plan ? sqlitePlanModel(plan, names) : null;
  }
  return null;
}

/** A number with at most `digits` decimals, so the answer stays short. */
const rounded = (value: number | undefined, digits: number): number | undefined =>
  value === undefined || !Number.isFinite(value)
    ? value
    : Math.round(value * 10 ** digits) / 10 ** digits;

/** An object with its undefined fields left out. */
function defined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined)) as T;
}

function nodeAnswer(node: PlanNode, parentId: string | undefined): ExplainNodeAnswer {
  const m = node.metrics;
  return defined<ExplainNodeAnswer>({
    id: node.id,
    parentId,
    kind: node.kind,
    relation: node.relation,
    index: node.index,
    joinType: node.joinType,
    selfMs: rounded(m.selfMs, 3),
    totalMs: rounded(m.totalMs, 3),
    share: rounded(m.share, 4),
    costShare: rounded(m.costShare, 4),
    rowsEstimated: m.rowsEstimated,
    rowsActual: m.rowsActual,
    misestimate: m.misestimate
      ? { factor: rounded(m.misestimate.factor, 2) as number, direction: m.misestimate.direction }
      : undefined,
    loops: m.loops,
    rowsRemoved: m.rowsRemoved,
    buffers: m.buffers && Object.keys(m.buffers).length > 0 ? m.buffers : undefined,
    memoryKb: m.memoryKb,
    diskKb: m.diskKb,
    workers: m.workers,
    granules: m.granules,
    parts: m.parts,
    approximate: node.approximate ? true : undefined,
    conditions: node.conditions.length > 0 ? node.conditions : undefined
  });
}

/** How much a node weighs for the cap: its share of the time, else of the cost. */
const weightOf = (node: PlanNode): number => node.metrics.share ?? node.metrics.costShare ?? 0;

/**
 * The nodes of the answer, root first: every node of a plan of `max` nodes or fewer, else the
 * `max` nodes with the largest weight and each of their ancestors. A tie keeps the plan's order.
 */
export function cappedNodes(
  root: PlanNode,
  max = EXPLAIN_NODES_MAX
): { nodes: ExplainNodeAnswer[]; nodeCount: number; truncated: boolean } {
  const all = planModelNodes(root);
  const parentOf = new Map<string, PlanNode>();
  for (const node of all) for (const child of node.children) parentOf.set(child.id, node);
  let kept: ReadonlySet<string> | null = null;
  if (all.length > max) {
    const ranked = all
      .map((node, order) => ({ node, order }))
      .sort((a, b) => weightOf(b.node) - weightOf(a.node) || a.order - b.order)
      .slice(0, max);
    const ids = new Set<string>();
    for (const { node } of ranked) {
      for (let at: PlanNode | undefined = node; at && !ids.has(at.id); at = parentOf.get(at.id)) {
        ids.add(at.id);
      }
    }
    kept = ids;
  }
  const nodes = all
    .filter((node) => kept === null || kept.has(node.id))
    .map((node) => nodeAnswer(node, parentOf.get(node.id)?.id));
  return { nodes, nodeCount: all.length, truncated: kept !== null };
}

function findingAnswer(finding: PlanFinding): ExplainFindingAnswer {
  return defined<ExplainFindingAnswer>({
    ruleId: finding.ruleId,
    type: finding.type,
    nodeId: finding.nodeId,
    title: finding.title,
    text: finding.text,
    actions: finding.actions.length > 0 ? finding.actions : undefined
  });
}

/** The notes of a plan: what ran and what the numbers are. */
function explainNotes(model: PlanModel, wanted: SqlExplainMode): string[] {
  const { engine, mode, requested } = model.summary;
  if (engine === 'sqlite') {
    return wanted === 'analyze'
      ? [EXPLAIN_NOTES.sqliteAnalyze, EXPLAIN_NOTES.sqlite]
      : [EXPLAIN_NOTES.sqlite];
  }
  if (mode === 'analyze') {
    if (engine === 'clickhouse') return [EXPLAIN_NOTES.analyzed, EXPLAIN_NOTES.clickhouseRounded];
    return requested ? [EXPLAIN_NOTES.analyzed, EXPLAIN_NOTES.readOnly] : [EXPLAIN_NOTES.analyzed];
  }
  // Only a data change gets the estimate when Analyze was asked (`postgresqlExplainRequestFor`).
  const notes: string[] = wanted === 'analyze' ? [EXPLAIN_NOTES.writeNotRun] : [];
  notes.push(engine === 'clickhouse' ? EXPLAIN_NOTES.clickhouseEstimate : EXPLAIN_NOTES.estimate);
  return notes;
}

/** The plan part of `query_explain`'s completed answer. */
export function explainPlanAnswer(
  model: PlanModel,
  wanted: SqlExplainMode,
  max = EXPLAIN_NODES_MAX
): ExplainPlanAnswer {
  const { engine, mode, options, extras, ...numbers } = model.summary;
  const { nodes, nodeCount, truncated } = cappedNodes(model.root, max);
  const notes = explainNotes(model, wanted);
  if (truncated) notes.push(EXPLAIN_NOTES.truncated);
  return {
    version: EXPLAIN_ANSWER_VERSION,
    engine,
    mode,
    options,
    summary: defined<ExplainSummaryAnswer>({
      executionMs: rounded(numbers.executionMs, 3),
      planningMs: rounded(numbers.planningMs, 3),
      jitMs: rounded(numbers.jitMs, 3),
      rowsReturned: numbers.rowsReturned,
      rowsEstimated: numbers.rowsEstimated,
      rowsToRead: numbers.rowsToRead,
      rowsToChange: numbers.rowsToChange,
      cost: numbers.cost,
      extras: extras.length > 0 ? extras : undefined
    }),
    nodes,
    nodeCount,
    ...(truncated ? { truncated: true as const } : {}),
    findings: (model.findings ?? []).map(findingAnswer),
    units: EXPLAIN_UNITS,
    notes
  };
}
