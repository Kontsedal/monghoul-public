/**
 * A MongoDB explain in the neutral plan model, one node per stage, so it draws in the SQL plan
 * view. Pure.
 * - A find's plan is its winning plan, output at the root.
 * - An aggregate's stages are the top rows in order, with the `$cursor`'s winning plan under the
 *   `$cursor`; the root is an undrawn `Pipeline` node (`tableRootsOf`), as SQLite's `QUERY PLAN`.
 * - A stage's time is the server's estimate including the stages under it (`planMath.ts` gives self
 *   time); a pipeline stage's estimate also includes earlier stages, so each later stage gets its
 *   estimate less the previous one. Shards under a merge run in parallel and keep their own times.
 * - Every time is an estimate, so timed nodes are `approximate`; with `queryPlanner` the query did
 *   not run and nodes have no numbers.
 */
import {
  type MongodbExplain,
  type MongodbStage,
  mongoNumber,
  mongoObject,
  mongoString,
  readMongodbExplain
} from '../mongodb/mongodbExplain';
import { capPlanDepth, MORE_STEPS, moreStepsNode } from './planDepth';
import { MONGODB_STAGE_DESCRIPTIONS } from './planDescriptions.mongodb';
import { mongodbFindings } from './planFindings.mongodb';
import { PLAN_JOIN_STAGES } from './planIndexes.mongodb';
import { derivePlanMetrics } from './planMath';
import {
  childId,
  MONGODB_PIPELINE,
  type PlanCandidate,
  type PlanCondition,
  type PlanExtra,
  type PlanMetrics,
  type PlanModel,
  type PlanNode,
  type PlanSummary,
  ROOT_ID
} from './planModel';

/** The stages that read the documents or the keys of a collection: their row names it. */
const READ_STAGES = new Set([
  'COLLSCAN',
  'IXSCAN',
  'FETCH',
  'IDHACK',
  'COUNT_SCAN',
  'DISTINCT_SCAN',
  'EXPRESS_IXSCAN',
  'EXPRESS_CLUSTERED_IXSCAN',
  'TEXT_MATCH',
  'GEO_NEAR_2D',
  'GEO_NEAR_2DSPHERE'
]);

/** One line of a value of the document, for a condition. */
const line = (value: unknown): string =>
  typeof value === 'string' ? value : (JSON.stringify(value) ?? String(value));

/** The database of a namespace, `shop` of `shop.orders`. */
const databaseOf = (namespace: string | undefined) => namespace?.split('.')[0];

/** The collection a stage reads: its own namespace, a shard's, or the explain's. */
function relationOf(stage: MongodbStage, namespace: string | undefined): string | undefined {
  if (READ_STAGES.has(stage.stage)) return namespace;
  if (PLAN_JOIN_STAGES.has(stage.stage)) return mongoString(stage.details['foreignCollection']);
  const spec = mongoObject(stage.spec);
  const from =
    stage.stage === '$unionWith'
      ? (mongoString(stage.spec) ?? mongoString(spec?.['coll']))
      : stage.stage === '$lookup' || stage.stage === '$graphLookup'
        ? mongoString(spec?.['from'])
        : undefined;
  const db = databaseOf(namespace);
  return from === undefined ? undefined : db ? `${db}.${from}` : from;
}

/** The conditions of a stage: its filter, the index's bounds and key, its sort, its spec. */
function conditionsOf(stage: MongodbStage): PlanCondition[] {
  const out: PlanCondition[] = [];
  const { details } = stage;
  if (details['filter'] !== undefined) {
    out.push({ role: 'filter', label: 'Filter', text: line(details['filter']) });
  }
  const bounds = mongoObject(details['indexBounds']);
  for (const [field, intervals] of Object.entries(bounds ?? {})) {
    const text = Array.isArray(intervals) ? intervals.map(line).join(', ') : line(intervals);
    out.push({ role: 'index', label: `Bounds of ${field}`, text });
  }
  if (details['keyPattern'] !== undefined) {
    out.push({ role: 'index', label: 'Key pattern', text: line(details['keyPattern']) });
  }
  if (details['sortPattern'] !== undefined) {
    out.push({ role: 'sort', label: 'Sort', text: line(details['sortPattern']) });
  }
  if (PLAN_JOIN_STAGES.has(stage.stage)) {
    const local = mongoString(details['localField']);
    const foreign = mongoString(details['foreignField']);
    if (local && foreign) out.push({ role: 'join', label: 'Join', text: `${local} = ${foreign}` });
  }
  if (stage.origin !== 'pipeline' || stage.spec === undefined) return out;
  const spec = mongoObject(stage.spec);
  if (stage.stage === '$match')
    out.push({ role: 'filter', label: 'Filter', text: line(stage.spec) });
  else if (stage.stage === '$sort') {
    out.push({ role: 'sort', label: 'Sort', text: line(spec?.['sortKey'] ?? stage.spec) });
  } else if (stage.stage === '$group') {
    out.push({ role: 'group', label: 'Group', text: line(stage.spec) });
  } else if (stage.stage === '$lookup' && spec?.['localField'] !== undefined) {
    out.push({
      role: 'join',
      label: 'Join',
      text: `${line(spec['localField'])} = ${line(spec['foreignField'])}`
    });
  } else if (stage.stage !== '$facet') {
    out.push({ role: 'other', label: 'Stage', text: line(stage.spec) });
  }
  return out;
}

/** The fields of a stage the step panel lists, by group, with the server's names. */
const EXTRA_FIELDS: ReadonlyArray<[group: string, field: string, unit?: string]> = [
  ['Run', 'works'],
  ['Run', 'advanced'],
  ['Run', 'needTime'],
  ['Run', 'needYield'],
  ['Run', 'seeks'],
  ['Run', 'dupsTested'],
  ['Run', 'dupsDropped'],
  ['Run', 'numTested'],
  ['Run', 'nCounted'],
  ['Run', 'nSkipped'],
  ['Write', 'nMatched'],
  ['Write', 'nWouldModify'],
  ['Write', 'nWouldUpsert'],
  ['Write', 'nWouldDelete'],
  ['Index', 'direction'],
  ['Index', 'isMultiKey'],
  ['Index', 'isUnique'],
  ['Index', 'isSparse'],
  ['Index', 'isPartial'],
  ['Sort', 'type'],
  ['Sort', 'memLimit', 'bytes'],
  ['Sort', 'totalDataSizeSorted', 'bytes'],
  ['Sort', 'totalDataSizeSortedBytesEstimate', 'bytes'],
  ['Memory', 'totalOutputDataSizeBytes', 'bytes'],
  ['Memory', 'usedDisk'],
  ['Memory', 'spills'],
  ['Memory', 'spilledDataStorageSize', 'bytes'],
  ['Join', 'strategy'],
  ['Join', 'collectionScans'],
  ['Join', 'indexesUsed'],
  ['Shard', 'connectionString'],
  ['Shard', 'host'],
  ['Shard', 'mergeType']
];

function extrasOf(stage: MongodbStage, pipelineMs: number | undefined): PlanExtra[] {
  const out: PlanExtra[] = [];
  for (const [group, field, unit] of EXTRA_FIELDS) {
    const value = stage.details[field];
    if (value === undefined || value === null) continue;
    const n = mongoNumber(value);
    const shown =
      typeof value === 'boolean'
        ? value
          ? 'yes'
          : 'no'
        : n !== undefined
          ? n
          : Array.isArray(value)
            ? value.map(line).join(', ') || 'none'
            : line(value);
    out.push({ group, label: field, value: shown, ...(unit ? { unit } : {}) });
  }
  // A shard's and a merge's elapsed time is an extra, never a time of the row.
  const elapsed = mongoNumber(stage.details['executionTimeMillis']);
  if (elapsed !== undefined && (stage.origin === 'shard' || SHARD_MERGES.has(stage.stage))) {
    out.push({
      group: 'Shard',
      label: stage.origin === 'shard' ? 'Elapsed on the shard' : 'Elapsed with the merge',
      value: elapsed,
      unit: 'ms'
    });
  }
  // A pipeline stage's own estimate holds the stages before it: the panel says so.
  if (pipelineMs !== undefined) {
    out.push({
      group: 'Run',
      label: 'Time with the stages before it',
      value: pipelineMs,
      unit: 'ms'
    });
  }
  return out;
}

function metricsOf(stage: MongodbStage, totalMs: number | undefined): PlanMetrics {
  const m: PlanMetrics = {};
  if (totalMs !== undefined) m.totalMs = totalMs;
  if (stage.nReturned !== undefined) m.rowsActual = stage.nReturned;
  if (stage.docsExamined !== undefined) m.rowsRead = stage.docsExamined;
  if (stage.keysExamined !== undefined) m.keysRead = stage.keysExamined;
  const sorted = mongoNumber(stage.details['totalDataSizeSorted']);
  if (sorted !== undefined && !stage.usedDisk) m.memoryKb = sorted / 1024;
  if (stage.usedDisk && stage.spilledBytes !== undefined) m.diskKb = stage.spilledBytes / 1024;
  return m;
}

/** The node of a branch: a `$facet`'s or a `$lookup`'s sub-pipeline. */
const BRANCH_WORDS = (label: string) =>
  label === 'pipeline' ? 'The pipeline run for each document' : `The $facet branch "${label}"`;

interface Walk {
  namespace: string | undefined;
  hidden: (stage: MongodbStage) => number | undefined;
}

/**
 * The model node of a stage. `totalMs` is the time the node holds: its estimate, or a later
 * pipeline stage's part. A sub-pipeline's stages give no time, because their estimates overlap the
 * stage that runs them, which holds the time.
 */
function nodeOf(
  stage: MongodbStage,
  id: string,
  walk: Walk,
  totalMs: number | undefined
): PlanNode {
  const more = walk.hidden(stage);
  if (more !== undefined) return moreStepsNode(id, more);
  // A shard and a nested `$cursor` name the collection their stages read.
  const inner: Walk =
    stage.namespace === undefined ? walk : { ...walk, namespace: stage.namespace };
  const relation = relationOf(stage, inner.namespace);
  const index = mongoString(stage.details['indexName']);
  const generic =
    stage.origin === 'branch' ? BRANCH_WORDS(stage.stage) : MONGODB_STAGE_DESCRIPTIONS[stage.stage];
  // The merger part of a sharded aggregate is not measured: the readout's sentence says so one
  // time for the plan, so its rows keep their short phrase.
  const description = generic;
  const inBranch = stage.origin === 'branch';
  const parts = stage.sequential && !inBranch ? partsOf(stage.children) : undefined;
  const children = stage.children.map((child, i) =>
    nodeOf(child, childId(id, i), inner, inBranch ? undefined : parts ? parts[i] : child.timeMs)
  );
  const pipelineMs =
    stage.origin === 'pipeline' && stage.stage !== '$cursor' && stage.timeMs !== undefined
      ? stage.timeMs
      : undefined;
  // The stages of a sub-pipeline hold no time: the stage that runs them holds it. The `$cursor`'s
  // plan and the shards under a merge keep theirs.
  const timeless = inBranch || (stage.origin === 'pipeline' && !TIMED_CHILDREN.has(stage.stage));
  return {
    id,
    kind: stage.stage,
    ...(description ? { description } : {}),
    ...(relation ? { relation } : {}),
    ...(index ? { index } : {}),
    children: timeless ? children.map(withoutTime) : children,
    metrics: metricsOf(stage, totalMs),
    conditions: conditionsOf(stage),
    extras: extrasOf(stage, pipelineMs),
    approximate: totalMs !== undefined
  };
}

/** The stages that merge the shards of a sharded find. */
const SHARD_MERGES = new Set(['SHARD_MERGE', 'SHARD_MERGE_SORT', 'SINGLE_SHARD']);

/** The pipeline stages whose children keep their times: a plan, or the shards. */
const TIMED_CHILDREN = new Set(['$cursor', '$mergeCursors']);

/**
 * The parts of the time of a pipeline's stages: the first stage's estimate, then each later
 * stage's estimate less the one before it, at least 0. A stage with no estimate has no part.
 */
function partsOf(stages: readonly MongodbStage[]): Array<number | undefined> {
  let before: number | undefined;
  return stages.map((stage) => {
    if (stage.timeMs === undefined) return undefined;
    const own = before === undefined ? stage.timeMs : Math.max(0, stage.timeMs - before);
    before = stage.timeMs;
    return own;
  });
}

/** A sub-pipeline's node and the nodes under it, with no time. */
function withoutTime(node: PlanNode): PlanNode {
  const { totalMs: _, ...metrics } = node.metrics;
  return { ...node, metrics, approximate: false, children: node.children.map(withoutTime) };
}

/**
 * The aggregate's root: its stages as children, each with its part of the time (`partsOf`). The
 * root has no time: the server gives the whole pipeline none.
 */
function pipelineNode(root: MongodbStage, walk: Walk): PlanNode {
  const parts = partsOf(root.children);
  const children = root.children.map((stage, i) =>
    nodeOf(stage, childId(ROOT_ID, i), walk, parts[i])
  );
  return {
    id: ROOT_ID,
    kind: MONGODB_PIPELINE,
    description: MONGODB_STAGE_DESCRIPTIONS[MONGODB_PIPELINE] as string,
    children,
    metrics: metricsOf(root, undefined),
    conditions: [],
    extras: [],
    approximate: false
  };
}

const moreStepsStage = (): MongodbStage => ({
  stage: MORE_STEPS,
  origin: 'plan',
  details: {},
  children: []
});

/** The model's tree of a read explain, and the server's stage of each node, for the rules. */
function treeOf(read: MongodbExplain): { root: PlanNode; capped: MongodbStage } {
  const { root: capped, hidden } = capPlanDepth(read.root, moreStepsStage);
  const walk: Walk = { namespace: read.namespace, hidden };
  const root =
    capped.origin === 'pipelineRoot'
      ? pipelineNode(capped, walk)
      : nodeOf(capped, ROOT_ID, walk, capped.timeMs);
  return { root: derivePlanMetrics(root), capped };
}

function summaryOf(read: MongodbExplain): PlanSummary {
  const summary: PlanSummary = {
    engine: 'mongodb',
    mode: read.verbosity === 'queryPlanner' ? 'estimate' : 'analyze',
    options: [read.verbosity],
    extras: read.facts.map((fact) => ({ group: 'Explain', label: fact.label, value: fact.value }))
  };
  const { totals } = read;
  if (totals.executionMs !== undefined) summary.executionMs = totals.executionMs;
  if (totals.nReturned !== undefined) summary.rowsReturned = totals.nReturned;
  if (totals.docsExamined !== undefined) summary.rowsRead = totals.docsExamined;
  if (totals.keysExamined !== undefined) summary.keysRead = totals.keysExamined;
  const run = (label: string, value: unknown, unit?: string) => {
    const n = mongoNumber(value);
    if (n === undefined) return;
    summary.extras.push({ group: 'Run', label, value: n, ...(unit ? { unit } : {}) });
  };
  // A count's and a write's counters are the root stage's.
  for (const [label, field] of OPERATION_COUNTERS) run(label, read.root.details[field]);
  return summary;
}

/** The counters of a count's and a write's root stage, with the readout's words. */
const OPERATION_COUNTERS: ReadonlyArray<[label: string, field: string]> = [
  ['Counted', 'nCounted'],
  ['Matched', 'nMatched'],
  ['Would modify', 'nWouldModify'],
  ['Would upsert', 'nWouldUpsert'],
  ['Would delete', 'nWouldDelete']
];

/** The rejected plans as small trees, with their trials' totals. */
function candidatesOf(read: MongodbExplain): PlanCandidate[] {
  return read.rejected.map(({ root, trial, shard }) => {
    const { root: capped, hidden } = capPlanDepth(root, moreStepsStage);
    const node = derivePlanMetrics(
      nodeOf(capped, ROOT_ID, { namespace: read.namespace, hidden }, capped.timeMs)
    );
    const on = shard === undefined ? {} : { shard };
    if (!trial) return { root: node, ...on };
    const out: NonNullable<PlanCandidate['trial']> = {};
    if (trial.executionMs !== undefined) out.executionMs = trial.executionMs;
    if (trial.nReturned !== undefined) out.rowsReturned = trial.nReturned;
    if (trial.docsExamined !== undefined) out.rowsRead = trial.docsExamined;
    if (trial.keysExamined !== undefined) out.keysRead = trial.keysExamined;
    if (trial.score !== undefined) out.score = trial.score;
    return { root: node, trial: out, ...on };
  });
}

/** The plan model of a MongoDB explain document, or undefined when the document is not one. */
export function mongodbPlanModel(doc: Record<string, unknown>): PlanModel | undefined {
  const read = readMongodbExplain(doc);
  if (!read) return undefined;
  const { root, capped } = treeOf(read);
  const rejected = candidatesOf(read);
  const model: PlanModel = {
    summary: summaryOf(read),
    root,
    ...(rejected.length > 0 ? { rejected } : {})
  };
  return { ...model, findings: mongodbFindings({ ...read, root: capped }, model) };
}
