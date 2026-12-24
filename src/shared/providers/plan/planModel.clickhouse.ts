/**
 * A ClickHouse plan in the neutral plan model. `EXPLAIN PLAN indexes = 1` runs nothing, so nodes
 * have no time or rows; a MergeTree read has the granules and parts its indexes selected and each
 * condition, and `EXPLAIN ESTIMATE` gives the plan's rows to read. With `EXPLAIN ANALYZE` each step
 * has its rows in and out and its own time; the model's node time includes its children, and
 * `planMath.ts` recovers the self time. The server rounds to three digits, so measured nodes are
 * approximate.
 */
import {
  type ClickhouseIndexUse,
  type ClickhousePlanNode,
  type ClickhouseProjectionUse,
  type ClickhouseSortColumn,
  type ClickhouseStepRuntime,
  granulesOf
} from '../clickhouse/clickhousePlan';
import { capPlanDepth, MORE_STEPS, moreStepsNode } from './planDepth';
import { clickhouseIndexLabel, clickhouseIndexLine } from './planDescriptions.clickhouse';
import { clickhouseFindings } from './planFindings.clickhouse';
import { derivePlanMetrics } from './planMath';
import {
  childId,
  type PlanCondition,
  type PlanExtra,
  type PlanMetrics,
  type PlanModel,
  type PlanNode,
  type PlanSummary,
  ROOT_ID
} from './planModel';

/** The parts a read selected of its total: the first index's total, the last index's selected. */
function partsOf(
  indexes: readonly ClickhouseIndexUse[]
): { selected: number; total: number } | null {
  const total = indexes.find((index) => index.initialParts !== undefined)?.initialParts;
  const selected = indexes.findLast((index) => index.selectedParts !== undefined)?.selectedParts;
  return total === undefined || selected === undefined ? null : { selected, total };
}

/**
 * An index's facts for the node panel: its counts and condition, a skip index's type and
 * granularity, and how the key found its ranges. A Statistics index (26.8) is one more index.
 */
function indexExtras(index: ClickhouseIndexUse): PlanExtra[] {
  const label = clickhouseIndexLabel(index);
  const out: PlanExtra[] = [{ group: 'Indexes', label, value: clickhouseIndexLine(index) }];
  if (index.description) {
    out.push({ group: 'Indexes', label: `${label}, type`, value: index.description });
  }
  if (index.searchAlgorithm) {
    out.push({ group: 'Indexes', label: `${label}, search`, value: index.searchAlgorithm });
  }
  return out;
}

const counted = (n: number | undefined, noun: string) =>
  n === undefined ? [] : [`${n.toLocaleString('en-US')} ${noun}`];

/** A projection a read analyzed: what it selected and ruled out, and how it searched. */
function projectionExtras(projection: ClickhouseProjectionUse): PlanExtra[] {
  const counts = [
    ...counted(projection.selectedParts, 'parts'),
    ...counted(projection.selectedMarks, 'marks'),
    ...counted(projection.selectedRows, 'rows'),
    ...counted(projection.filteredParts, 'parts ruled out')
  ];
  const condition =
    projection.condition !== undefined && projection.condition !== 'true'
      ? ` · ${projection.condition}`
      : '';
  const out: PlanExtra[] = [
    {
      group: 'Projections',
      label: projection.name || 'projection',
      value: `${counts.join(', ') || 'no counts'}${condition}`
    }
  ];
  if (projection.description) {
    out.push({
      group: 'Projections',
      label: `${projection.name}, type`,
      value: projection.description
    });
  }
  if (projection.searchAlgorithm) {
    out.push({
      group: 'Projections',
      label: `${projection.name}, search`,
      value: projection.searchAlgorithm
    });
  }
  return out;
}

/** The detail rows of what `EXPLAIN ANALYZE` measured for a step. */
function runtimeExtras(runtime: ClickhouseStepRuntime | undefined): PlanExtra[] {
  if (runtime === undefined) return [];
  const out: PlanExtra[] = [];
  const add = (label: string, value: number | undefined, unit?: string) => {
    if (value !== undefined) out.push({ group: 'Run', label, value, ...(unit ? { unit } : {}) });
  };
  add('Rows in', runtime.rowsIn);
  add('Rows out', runtime.rowsOut);
  add('Bytes in', runtime.bytesIn, 'bytes');
  add('Bytes out', runtime.bytesOut, 'bytes');
  for (const stage of runtime.stages) {
    out.push({
      group: 'Run',
      label: stage.name === undefined ? 'Time' : `Time of ${stage.name}`,
      value: `${stage.timeMs} ms, ${stage.share}% of the query, ${stage.parallelism} of ${stage.threads} threads`
    });
  }
  return out;
}

/** The words of a read's order (`actions = 1`). */
const READ_ORDER: Record<string, string> = {
  Default: 'any order',
  InOrder: 'the order of the sorting key',
  InReverseOrder: 'the reverse order of the sorting key'
};

/** A sort description as SQL words: `ts DESC, user_id`. */
const sortText = (columns: readonly ClickhouseSortColumn[]) =>
  columns
    .map((c) => `${c.column}${c.ascending ? '' : ' DESC'}${c.withFill ? ' WITH FILL' : ''}`)
    .join(', ');

/** A step's prewhere and sort, as conditions (`actions = 1`). */
function actionConditions(node: ClickhousePlanNode): PlanCondition[] {
  const out: PlanCondition[] = [];
  if (node.prewhere) out.push({ role: 'filter', label: 'Prewhere', text: node.prewhere });
  const sort = node.sort;
  const add = (label: string, columns: readonly ClickhouseSortColumn[] | undefined) => {
    if (columns && columns.length > 0) out.push({ role: 'sort', label, text: sortText(columns) });
  };
  add('Sort', sort?.description);
  add('Sorted input', sort?.prefix);
  add('Result sort', sort?.result);
  return out;
}

/**
 * A step's time with the steps under it: its own time and theirs; undefined with no time. The plan
 * is cut at `PLAN_DEPTH_MAX` first, so the recursion stays shallow.
 */
function totalMsOf(node: ClickhousePlanNode): number | undefined {
  const own = node.runtime?.timeMs;
  const children = node.children.map(totalMsOf);
  if (own === undefined && children.every((ms) => ms === undefined)) return undefined;
  return children.reduce<number>((sum, ms) => sum + (ms ?? 0), own ?? 0);
}

/** The server's plan node that stands for the steps under the deepest level. */
const moreStepsPlan = (): ClickhousePlanNode => ({
  nodeType: MORE_STEPS,
  indexes: [],
  children: []
});

function modelNodeOf(
  node: ClickhousePlanNode,
  id: string,
  hidden: (node: ClickhousePlanNode) => number | undefined
): PlanNode {
  const more = hidden(node);
  if (more !== undefined) return moreStepsNode(id, more);
  const read = node.nodeType === 'ReadFromMergeTree';
  const metrics: PlanMetrics = {};
  const { runtime } = node;
  const totalMs = totalMsOf(node);
  if (totalMs !== undefined) metrics.totalMs = totalMs;
  if (runtime?.rowsOut !== undefined) metrics.rowsActual = runtime.rowsOut;
  // A read step counts no input: 0 is no count of the rows it read.
  if (read && runtime?.rowsIn) metrics.rowsRead = runtime.rowsIn;
  if (read && runtime?.bytesIn) metrics.bytesRead = runtime.bytesIn;
  const granules = granulesOf(node);
  if (granules) metrics.granules = { selected: granules.selected, total: granules.initial };
  const parts = partsOf(node.indexes);
  if (parts) metrics.parts = parts;
  const pruning = node.indexes.flatMap((index) =>
    index.initialGranules !== undefined && index.selectedGranules !== undefined
      ? [
          {
            index: clickhouseIndexLabel(index),
            from: index.initialGranules,
            to: index.selectedGranules
          }
        ]
      : []
  );
  const conditions: PlanCondition[] = node.indexes.flatMap((index) =>
    index.condition !== undefined && index.condition !== 'true'
      ? [{ role: 'index' as const, label: clickhouseIndexLabel(index), text: index.condition }]
      : []
  );
  conditions.push(...actionConditions(node));
  const extras: PlanExtra[] = node.indexes.flatMap((index) => indexExtras(index));
  if (node.readType) {
    extras.push({
      group: 'Read',
      label: 'Order',
      value: READ_ORDER[node.readType] ?? node.readType
    });
  }
  for (const projection of node.projections ?? []) extras.push(...projectionExtras(projection));
  extras.push(...runtimeExtras(runtime));
  return {
    id,
    kind: node.nodeType,
    // A read's description is its table.
    ...(read
      ? node.description === undefined
        ? {}
        : { relation: node.description }
      : node.description === undefined
        ? {}
        : { description: node.description }),
    children: node.children.map((child, i) => modelNodeOf(child, childId(id, i), hidden)),
    metrics,
    conditions,
    ...(pruning.length > 0 ? { pruning } : {}),
    extras,
    // The server rounds what it measured to three digits.
    approximate: runtime !== undefined
  };
}

/**
 * A ClickHouse plan in the engine-neutral model: an estimate with its rows to read, or the run of
 * `EXPLAIN ANALYZE` with its query summary.
 */
export function clickhousePlanModel(plan: ClickhousePlanNode): PlanModel {
  const extras: PlanExtra[] = plan.estimate
    ? [
        { group: 'Estimate', label: 'Parts to read', value: plan.estimate.parts },
        { group: 'Estimate', label: 'Granules to read', value: plan.estimate.marks }
      ]
    : [];
  const { analyze } = plan;
  const add = (label: string, value: number | undefined, unit?: string) => {
    if (value !== undefined) extras.push({ group: 'Run', label, value, ...(unit ? { unit } : {}) });
  };
  add('Rows read', analyze?.readRows);
  add('Bytes read', analyze?.readBytes, 'bytes');
  add('Peak memory', analyze?.peakMemoryBytes, 'bytes');
  const summary: PlanSummary = {
    engine: 'clickhouse',
    mode: analyze ? 'analyze' : (plan.request?.mode ?? 'estimate'),
    options: plan.request?.options ?? (analyze ? ['ANALYZE'] : []),
    ...(plan.estimate ? { rowsToRead: plan.estimate.rows } : {}),
    extras
  };
  const executionMs = analyze?.executionMs ?? analyze?.timeMs;
  if (executionMs !== undefined) summary.executionMs = executionMs;
  if (analyze?.planningMs !== undefined) summary.planningMs = analyze.planningMs;
  if (plan.runtime?.rowsOut !== undefined) summary.rowsReturned = plan.runtime.rowsOut;
  // The plan cut at the deepest level the model holds; the findings read the same tree.
  const { root: capped, hidden } = capPlanDepth(plan, moreStepsPlan);
  const model: PlanModel = {
    summary,
    root: derivePlanMetrics(modelNodeOf(capped, ROOT_ID, hidden))
  };
  return { ...model, findings: clickhouseFindings(capped, model) };
}
