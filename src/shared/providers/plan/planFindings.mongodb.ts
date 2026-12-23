/**
 * The findings of a MongoDB plan, from the Explain view's insights and thresholds. Pure. A finding
 * states what the plan measured, names its stage, and weighs as that stage's share of the time (or,
 * with no times, the share of examined documents it discarded). The aggregate rules read the
 * model's stages, so they fire on a classic `$group` and on the slot-based engine's `GROUP`. The
 * offered index is the ESR builder's (`planIndexes.mongodb.ts`) for the plan the stage is in (a
 * find, a `$cursor` or a shard), and the window drops ones an existing index covers.
 */

import {
  type MongodbExplain,
  type MongodbStage,
  mongoNumber,
  mongoObject,
  mongoString
} from '../mongodb/mongodbExplain';
import type { EffectiveCollation } from '../mongodb/mongodbExplainTree';
import {
  countText,
  type PlanFinding,
  type PlanFindingAction,
  percentText,
  sortFindings,
  withActionLabels,
  withSuccess
} from './planFindings';
import {
  baseIndexProposal,
  filterHasDisjunction,
  isBucketsNamespace,
  joinIndexProposal,
  joinTargetOf,
  type MongodbIndexProposal,
  PLAN_JOIN_STAGES,
  proposalOptions,
  sortsCollectionFields,
  stagesLeafFirst
} from './planIndexes.mongodb';
import { planModelNodes } from './planMath';
import type { PlanModel, PlanNode } from './planModel';

/** A read that examined more documents than this and kept under 10% of them is a warning. */
const LOW_KEPT_SHARE = 0.1;
const LOW_MIN_EXAMINED = 100;
/** A read that examined more than this and kept under half of them is a note. */
const MODERATE_KEPT_SHARE = 0.5;
const MODERATE_MIN_EXAMINED = 50;
/** An index scan that read more than ten keys a document, over a hundred keys, is a note. */
const KEY_RATIO = 10;
const KEY_MIN = 100;
/** A group that kept under 5% of more than a hundred documents is a note. */
const GROUP_REDUCTION = 0.95;
const GROUP_MIN_INPUT = 100;
/** A sort of grouped documents with no limit after it, over a thousand documents, is a note. */
const SORT_NO_LIMIT_MIN = 1000;
/** A pipeline that returned under 20% of its cursor's documents is a note. */
const PIPELINE_REDUCTION = 0.8;

/** The stages that pass the documents of an index scan up, before any work on them. */
const READ_CHAIN = new Set([
  'FETCH',
  'OR',
  'SORT_MERGE',
  'AND_SORTED',
  'AND_HASH',
  'SHARDING_FILTER',
  'SUBPLAN',
  'PROJECTION_DEFAULT',
  'PROJECTION_SIMPLE',
  'PROJECTION_COVERED'
]);

/** A stage and its model node, with its parent's pair and the collection its stages read. */
interface Pair {
  stage: MongodbStage;
  node: PlanNode;
  parent: Pair | null;
  namespace: string | undefined;
  /** The pairs of the children, in their order. */
  children: Pair[];
}

/** Every stage with its node, the root first. The model stops at its deepest node. */
function pairsOf(root: MongodbStage, node: PlanNode, namespace: string | undefined): Pair[] {
  const out: Pair[] = [];
  const first: Pair = {
    stage: root,
    node,
    parent: null,
    namespace: root.namespace ?? namespace,
    children: []
  };
  const stack: Pair[] = [first];
  while (stack.length > 0) {
    const pair = stack.pop() as Pair;
    out.push(pair);
    for (let i = 0; i < pair.stage.children.length; i++) {
      const child = pair.node.children[i];
      const stage = pair.stage.children[i];
      if (!child || !stage) continue;
      pair.children.push({
        stage,
        node: child,
        parent: pair,
        namespace: stage.namespace ?? pair.namespace,
        children: []
      });
    }
    for (let i = pair.children.length - 1; i >= 0; i--) stack.push(pair.children[i] as Pair);
  }
  return out;
}

/** The stages of the pipeline a stage is in, when its parent runs its children in order. */
const sequenceOf = (pair: Pair): readonly Pair[] =>
  pair.parent?.stage.sequential ? pair.parent.children : [];

/** The share of a node's time; undefined when the plan has no time. */
const shareOf = (node: PlanNode) => node.metrics.share;

/** A node's weight: its share, else the part of the examined documents it did not keep. */
function weightOf(node: PlanNode): number {
  const share = shareOf(node);
  if (share !== undefined) return share;
  const read = node.metrics.rowsRead;
  const kept = node.metrics.rowsActual;
  if (read === undefined || kept === undefined || read <= 0) return 0;
  return Math.max(0, Math.min(1, 1 - kept / read));
}

/** The words of a node's collection, `shop.orders`, or `the collection`. */
const where = (node: PlanNode) => node.relation ?? 'the collection';

/** The action that copies an index's command and opens Create index with it. */
const indexAction = (proposal: MongodbIndexProposal): PlanFindingAction => ({
  kind: 'ddl',
  label: 'Copy index',
  sql: proposal.command,
  createIndex: {
    collection: proposal.collection,
    keys: proposal.keys,
    ...(proposal.collation ? { collation: proposal.collation } : {}),
    ...(proposal.name ? { name: proposal.name } : {}),
    ...(proposal.effectiveCollation ? { effectiveCollation: proposal.effectiveCollation } : {})
  },
  ...(proposal.note ? { note: proposal.note } : {})
});

/** The line of a plan whose filter has an `$or`: the builder builds no index for its branches. */
const OR_ACTION: PlanFindingAction = {
  kind: 'rewrite',
  label: 'Monghoul builds no index for the branches of an $or.'
};

/** The line of a scan of a time-series collection's buckets. */
const BUCKETS_ACTION: PlanFindingAction = {
  kind: 'rewrite',
  label:
    'The scan reads the buckets of a time-series collection. Monghoul offers no index for them; an index of the time-series collection goes on its own fields.'
};

/** What the plan says about why a stage scans the collection, beside the stage. */
interface ScanContext {
  /** The query asked for the scan: `hint({$natural: 1})`. */
  natural: boolean;
  /** The rejected plans that read an index: the planner chose the scan over them. */
  indexedRejected: number;
  /** The plan's filter has an `$or` or a `$nor`. */
  disjunction: boolean;
  /** The explain asked for the plan only (`queryPlanner`), so no stage has counts. */
  planOnly: boolean;
  /** The scan reads the buckets of a time-series collection. */
  buckets: boolean;
}

const INDEX_READS = new Set([
  'IXSCAN',
  'IDHACK',
  'COUNT_SCAN',
  'DISTINCT_SCAN',
  'EXPRESS_IXSCAN',
  'EXPRESS_CLUSTERED_IXSCAN'
]);

/** Whether a plan's stages read an index. */
const readsIndex = (root: MongodbStage): boolean =>
  stagesLeafFirst(root).some((stage) => INDEX_READS.has(stage.stage));

/** The sentence of why the plan scans: what the plan shows, and no more. */
function scanCause(context: ScanContext, filtered: boolean, offered: boolean): string {
  if (context.natural) return 'The query asked for a collection scan with a $natural hint.';
  const n = context.indexedRejected;
  if (n > 0) {
    return n === 1
      ? 'The planner chose the scan over a candidate plan that reads an index.'
      : `The planner chose the scan over ${countText(n)} candidate plans that read an index.`;
  }
  if (!filtered) return 'The query has no filter, so no index narrows the read.';
  if (context.disjunction && !offered) {
    return 'No index serves every branch of the $or of the filter.';
  }
  return 'No index of the collection serves the filter.';
}

/**
 * A COLLSCAN: what it examined and returned, and why the plan scans as far as the plan shows it.
 * A warning only with measured waste, by the low-yield thresholds; with no numbers, a note.
 */
function collectionScan(
  pair: Pair,
  index: MongodbIndexProposal | undefined,
  context: ScanContext
): PlanFinding {
  const { node, stage } = pair;
  const read = node.metrics.rowsRead;
  const kept = node.metrics.rowsActual;
  // The slot-based engine writes `filter: {}` for no filter.
  const filter = mongoObject(stage.details['filter']);
  const filtered = filter !== undefined && Object.keys(filter).length > 0;
  const offered = index !== undefined && !context.natural;
  const cause = scanCause(context, filtered, offered);
  const actions = [
    ...(offered ? [indexAction(index)] : []),
    ...(context.disjunction ? [OR_ACTION] : []),
    ...(context.buckets ? [BUCKETS_ACTION] : [])
  ];
  if (read === undefined || kept === undefined) {
    return {
      ruleId: 'mg.collscan',
      type: 'info',
      nodeId: node.id,
      title: `COLLSCAN reads ${where(node)} with no index`,
      text: context.planOnly
        ? `${cause} Execution statistics were not requested, so the documents it examines are not known.`
        : cause,
      weight: weightOf(node),
      actions
    };
  }
  const share = read > 0 ? kept / read : 1;
  const low = share < LOW_KEPT_SHARE && read > LOW_MIN_EXAMINED;
  return {
    ruleId: 'mg.collscan',
    type: low ? 'warning' : 'info',
    nodeId: node.id,
    title: `COLLSCAN examined ${countText(read)} ${read === 1 ? 'document' : 'documents'} of ${where(node)} and returned ${countText(kept)}`,
    // The title gives both counts, so the body gives the cause only.
    text: cause,
    weight: weightOf(node),
    actions
  };
}

/** A read of the plan that examined many documents and kept few of them. */
function lowYield(pair: Pair): PlanFinding | undefined {
  const { node } = pair;
  // A join's examined documents are the other collection's, and it keeps every input document.
  if (pair.stage.origin !== 'plan' || PLAN_JOIN_STAGES.has(pair.stage.stage)) return undefined;
  const read = node.metrics.rowsRead;
  const kept = node.metrics.rowsActual;
  if (read === undefined || kept === undefined || read <= 0) return undefined;
  const share = kept / read;
  const low = share < LOW_KEPT_SHARE && read > LOW_MIN_EXAMINED;
  if (!low && !(share < MODERATE_KEPT_SHARE && read > MODERATE_MIN_EXAMINED)) return undefined;
  return {
    ruleId: low ? 'mg.low-efficiency' : 'mg.moderate-efficiency',
    type: low ? 'warning' : 'info',
    nodeId: node.id,
    title: `${node.kind} kept ${countText(kept)} of ${countText(read)} documents it examined`,
    text: `That is ${percentText(share)} of what it read from ${where(node)}.`,
    weight: weightOf(node),
    actions: []
  };
}

function blockingSort(
  pair: Pair,
  index: MongodbIndexProposal | undefined,
  context: Pick<ScanContext, 'natural' | 'disjunction'>
): PlanFinding {
  const { node } = pair;
  const input = node.children[0]?.metrics.rowsActual;
  const size = node.metrics.memoryKb;
  const measured =
    input === undefined
      ? 'The plan sorts the documents in memory, because no index gives their order.'
      : // The title has the count, so the text adds the size and the cause.
        `The sort held ${size === undefined ? 'them' : kbText(size)} in memory, because no index gives their order.`;
  return {
    ruleId: 'mg.in-memory-sort',
    type: 'warning',
    nodeId: node.id,
    title:
      input === undefined
        ? 'SORT sorts in memory'
        : `SORT sorted ${countText(input)} documents in memory`,
    text: measured,
    weight: weightOf(node),
    // A `$natural` hint keeps the query off any index, so none is offered.
    actions: [
      ...(index && !context.natural ? [indexAction(index)] : []),
      ...(context.disjunction ? [OR_ACTION] : [])
    ]
  };
}

/** A size in kB as words: `41.2 kB`, `3.5 MB`. */
function kbText(kb: number): string {
  if (kb >= 1024) return `${(kb / 1024).toFixed(1)} MB`;
  return `${kb.toFixed(1)} kB`;
}

/** The rows that leave an index scan's read: the top of the stages that pass its documents up. */
function rowsOfRead(pair: Pair): number | undefined {
  let top = pair;
  while (top.parent && READ_CHAIN.has(top.parent.stage.stage)) top = top.parent;
  return top.node.metrics.rowsActual;
}

function keyRatio(pair: Pair): PlanFinding | undefined {
  const { node } = pair;
  const keys = node.metrics.keysRead;
  const rows = rowsOfRead(pair);
  if (keys === undefined || rows === undefined || keys <= KEY_MIN) return undefined;
  if (keys / Math.max(rows, 1) <= KEY_RATIO) return undefined;
  const index = node.index ? ` of ${node.index}` : '';
  return {
    ruleId: 'mg.key-ratio',
    type: 'info',
    nodeId: node.id,
    title: `IXSCAN read ${countText(keys)} keys for ${countText(rows)} documents`,
    text: `About ${countText(keys / Math.max(rows, 1))} keys for each document: the index${index} does not narrow this query well.`,
    weight: weightOf(node),
    actions: []
  };
}

function spill(pair: Pair): PlanFinding | undefined {
  const { node, stage } = pair;
  if (!stage.usedDisk) return undefined;
  const size = node.metrics.diskKb;
  return {
    ruleId: 'mg.disk-spill',
    type: 'warning',
    nodeId: node.id,
    title: `${node.kind} wrote to disk`,
    text: `${node.kind} did not fit in memory and wrote ${size === undefined ? 'its data' : kbText(size)} to disk, which is slower.`,
    weight: weightOf(node),
    actions: [
      {
        kind: 'rewrite',
        label:
          'A $match before the stage, or an index that gives the order, makes its input smaller'
      }
    ]
  };
}

/** The rows into a stage: the stage before it in a pipeline, else its first child. */
function inputRows(pair: Pair): number | undefined {
  const pipeline = sequenceOf(pair);
  const at = pipeline.indexOf(pair);
  if (at > 0) return pipeline[at - 1]?.node.metrics.rowsActual;
  return pair.node.children[0]?.metrics.rowsActual;
}

function groupReduction(pair: Pair): PlanFinding | undefined {
  const { node } = pair;
  const input = inputRows(pair);
  const out = node.metrics.rowsActual;
  if (input === undefined || out === undefined || input <= GROUP_MIN_INPUT) return undefined;
  if (1 - out / input <= GROUP_REDUCTION) return undefined;
  return {
    ruleId: 'mg.group-reduction',
    type: 'info',
    nodeId: node.id,
    title: `${node.kind} made ${countText(input)} documents into ${countText(out)} ${out === 1 ? 'group' : 'groups'}`,
    text: `It returned ${percentText(out / input)} of its input.`,
    weight: weightOf(node),
    actions: [{ kind: 'rewrite', label: 'A $match before the group makes its input smaller' }]
  };
}

/** Whether a stage sorts grouped documents: a group comes before it. */
function sortsGroups(pair: Pair): boolean {
  const pipeline = sequenceOf(pair);
  const at = pipeline.indexOf(pair);
  if (at >= 0) return pipeline.slice(0, at).some((p) => p.stage.stage === '$group');
  return planModelNodes(pair.node).some((n) => n.kind === 'GROUP');
}

/**
 * Whether the sort is limited: its own limit (a `$sort` and a `$limit` the server joined), a
 * `$limit` after the group in the pipeline, or a LIMIT above it in a plan.
 */
function limited(pair: Pair): boolean {
  const pipeline = sequenceOf(pair);
  const spec = pair.stage.spec as Record<string, unknown> | undefined;
  if (pair.stage.details['limitAmount'] !== undefined || spec?.['limit'] !== undefined) return true;
  const group = pipeline.findIndex((p) => p.stage.stage === '$group');
  if (pipeline.indexOf(pair) >= 0) {
    return pipeline.slice(group + 1).some((p) => p.stage.stage === '$limit');
  }
  for (let up = pair.parent; up; up = up.parent) if (up.stage.stage === 'LIMIT') return true;
  return false;
}

function sortWithoutLimit(pair: Pair): PlanFinding | undefined {
  const { node } = pair;
  const rows = node.metrics.rowsActual;
  if (rows === undefined || rows <= SORT_NO_LIMIT_MIN) return undefined;
  if (!sortsGroups(pair) || limited(pair)) return undefined;
  return {
    ruleId: 'mg.sort-no-limit',
    type: 'info',
    nodeId: node.id,
    title: `${node.kind} sorted ${countText(rows)} groups with no $limit`,
    text: 'The server sorts every group, because no $limit follows the sort.',
    weight: weightOf(node),
    actions: [
      {
        kind: 'rewrite',
        label: 'A $limit after the sort lets the server keep only the top documents'
      }
    ]
  };
}

const SEARCH_STAGES = new Set(['$search', '$vectorSearch', '$_internalSearchMongotRemote']);

function search(pipeline: readonly Pair[]): PlanFinding[] {
  const at = pipeline.findIndex((p) => SEARCH_STAGES.has(p.stage.stage));
  const pair = pipeline[at];
  if (!pair) return [];
  const { node } = pair;
  const vector = node.kind === '$vectorSearch';
  const out: PlanFinding[] = [
    {
      ruleId: 'mg.atlas-search',
      type: 'info',
      nodeId: node.id,
      title: `${node.kind} runs on the Atlas ${vector ? 'Vector Search' : 'Search'} nodes`,
      text: 'The stages after it show the read of its results, not the search.',
      weight: weightOf(node),
      actions: []
    }
  ];
  // The `$cursor` that reads the search's results is not a stage the person wrote.
  const before = pipeline.slice(0, at).filter((p) => p.stage.stage !== '$cursor');
  if (before.length > 0) {
    out.push({
      ruleId: 'mg.search-not-first',
      type: 'warning',
      nodeId: node.id,
      title: `${node.kind} is not the first stage`,
      text: `It runs only as the first stage of a pipeline, and ${countText(before.length)} ${before.length === 1 ? 'stage comes' : 'stages come'} before it.`,
      weight: weightOf(node),
      actions: []
    });
  }
  return out;
}

/**
 * What a join strategy does with the other collection, for the note of a join with no index
 * known: a HashJoin reads it one time, a NestedLoopJoin scans it for each
 * document.
 */
function strategyWords(
  strategy: string | undefined,
  target: { collection: string; field: string }
): string {
  const { collection, field } = target;
  if (strategy === 'HashJoin') {
    return `A HashJoin reads all of ${collection} one time into a hash table. With an index on ${field}, the server can look up the matches of each document instead.`;
  }
  if (strategy === 'NestedLoopJoin') {
    return `A NestedLoopJoin scans ${collection} for each document. With an index on ${field}, each lookup reads only its matches.`;
  }
  return `The plan does not say that an index serves ${field}. With one, each lookup reads only its matches.`;
}

function joinScan(pair: Pair, collation: EffectiveCollation | undefined): PlanFinding | undefined {
  const target = joinTargetOf(pair.stage);
  if (!target) return undefined;
  const { node, stage } = pair;
  const scans = mongoNumber(stage.details['collectionScans']);
  const used = stage.details['indexesUsed'];
  const strategy = mongoString(stage.details['strategy']);
  if (strategy === 'IndexedLoopJoin') return undefined;
  if (scans === 0 && Array.isArray(used) && used.length > 0) return undefined;
  // The other collection is read with the aggregate's collation.
  const action = indexAction(joinIndexProposal(target, proposalOptions(collation, true)));
  if (scans !== undefined && scans > 0) {
    const read = node.metrics.rowsRead;
    return {
      ruleId: 'mg.lookup-scan',
      type: 'warning',
      nodeId: node.id,
      title: `${node.kind} scanned ${target.collection} ${countText(scans)} times`,
      text: `${read === undefined ? 'No' : `It read ${countText(read)} documents in all, because no`} index serves ${target.field}.`,
      weight: weightOf(node),
      actions: [action]
    };
  }
  return {
    ruleId: 'mg.lookup-index',
    type: 'info',
    nodeId: node.id,
    title: `${node.kind} reads ${target.collection} by ${target.field}`,
    text: strategyWords(strategy, target),
    weight: weightOf(node),
    actions: [action]
  };
}

function pipelineReduction(pipeline: readonly Pair[]): PlanFinding | undefined {
  const cursor = pipeline.find((p) => p.stage.stage === '$cursor');
  const last = pipeline[pipeline.length - 1];
  const from = cursor?.node.metrics.rowsActual;
  const to = last?.node.metrics.rowsActual;
  if (!cursor || !last || last === cursor || from === undefined || to === undefined)
    return undefined;
  if (from <= 0 || to >= from || 1 - to / from <= PIPELINE_REDUCTION) return undefined;
  return {
    ruleId: 'mg.pipeline-reduction',
    type: 'info',
    title: `The pipeline made ${countText(from)} documents into ${countText(to)}`,
    text: `The $cursor read ${countText(from)} documents, and the last stage returned ${countText(to)}.`,
    weight: 0,
    actions: []
  };
}

function indexUsed(pairs: readonly Pair[]): PlanFinding | undefined {
  const pair = pairs.find((p) => p.stage.stage === 'IXSCAN' || p.stage.stage === 'IDHACK');
  if (!pair) return undefined;
  const { node } = pair;
  return {
    ruleId: 'mg.index-used',
    type: 'success',
    nodeId: node.id,
    title:
      node.kind === 'IDHACK'
        ? 'The plan finds the document by its _id'
        : `The plan reads the index ${node.index ?? ''}`.trim(),
    // The plan reads through the index; that it reads fewer documents is no fact of the plan
    // (a hint can read every document through an index).
    text: '',
    weight: 0,
    actions: []
  };
}

/** A plan of the explain: its stages leaf first, the index it offers, and why it scans. */
interface PlanOffer {
  plan: MongodbStage[];
  index: MongodbIndexProposal | undefined;
  disjunction: boolean;
  /** The query's `$natural` hint applies to this plan: the explain's own, not a sub-pipeline's. */
  natural: boolean;
  /** The rejected plans of this plan's shard that read an index. */
  indexedRejected: number;
  buckets: boolean;
}

/**
 * The plan a stage is in, with its index: a find's plan, a `$cursor`'s (a nested one
 * of a `$unionWith` reads the other collection), or a shard's. A `$cursor`'s pipeline is the
 * stages after it, whose `$sort` the index can serve.
 */
function offerOf(
  pair: Pair,
  read: MongodbExplain,
  offers: Map<MongodbStage, PlanOffer>
): PlanOffer {
  let top = pair;
  while (top.parent && top.parent.stage.origin === 'plan') top = top.parent;
  const known = offers.get(top.stage);
  if (known) return known;
  const plan = stagesLeafFirst(top.stage).filter((s) => s.origin === 'plan');
  const cursor = top.parent?.stage.stage === '$cursor' ? top.parent : undefined;
  const after = cursor ? sequenceOf(cursor) : [];
  const pipeline = after.slice(after.indexOf(cursor as Pair) + 1).map((p) => p.stage);
  // A sub-pipeline (`$unionWith`, `$lookup`) is planned by itself: the query's hint and its
  // rejected plans are the explain's own plan's, on its own shard.
  let inBranch = false;
  for (let up = top.parent; up; up = up.parent) if (up.stage.origin === 'branch') inBranch = true;
  const shard = shardOf(top);
  // A `$unionWith` reads another collection with the operation's collation.
  const foreign =
    top.namespace !== undefined && read.namespace !== undefined && top.namespace !== read.namespace;
  const offer: PlanOffer = {
    plan,
    index: baseIndexProposal(
      plan,
      top.namespace,
      pipeline,
      proposalOptions(read.collation, foreign)
    ),
    disjunction: filterHasDisjunction(plan),
    natural: !inBranch && mongoObject(read.hint)?.['$natural'] !== undefined,
    indexedRejected: inBranch
      ? 0
      : read.rejected.filter((each) => each.shard === shard && readsIndex(each.root)).length,
    buckets: isBucketsNamespace(top.namespace)
  };
  offers.set(top.stage, offer);
  return offer;
}

/** The findings of a MongoDB plan and its model. `read.root` is the tree the model was cut from. */
export function mongodbFindings(read: MongodbExplain, model: PlanModel): PlanFinding[] {
  const pairs = pairsOf(read.root, model.root, read.namespace);
  const pipeline = pairs.filter((p) => p.parent?.stage.origin === 'pipelineRoot');
  const offers = new Map<MongodbStage, PlanOffer>();
  const out: PlanFinding[] = [];
  const hasCollScan = pairs.some((p) => p.stage.stage === 'COLLSCAN');
  for (const pair of pairs) {
    const kind = pair.stage.stage;
    if (kind === 'COLLSCAN') {
      const { index, ...context } = offerOf(pair, read, offers);
      const planOnly = read.verbosity === 'queryPlanner';
      out.push(collectionScan(pair, index, { ...context, planOnly }));
    }
    // A SORT over a GROUP sorts the groups, as a pipeline's `$sort` does: no index serves it.
    // A sort that measured no input sorted nothing: there is no cost to warn about.
    const sortedNothing = pair.node.children[0]?.metrics.rowsActual === 0;
    if (kind === 'SORT' && sortsCollectionFields(pair.stage) && !sortedNothing) {
      const { index, natural, disjunction } = offerOf(pair, read, offers);
      out.push(blockingSort(pair, index, { natural, disjunction }));
    }
    // A COLLSCAN's own finding gives what it examined and kept: one finding for one fact.
    const rules = [
      kind === 'COLLSCAN' ? undefined : lowYield(pair),
      kind === 'IXSCAN' ? keyRatio(pair) : undefined,
      spill(pair),
      kind === '$group' || kind === 'GROUP' ? groupReduction(pair) : undefined,
      kind === '$sort' || kind === 'SORT' ? sortWithoutLimit(pair) : undefined,
      joinScan(pair, read.collation)
    ];
    for (const finding of rules) if (finding) out.push(finding);
  }
  out.push(...search(pipeline));
  const reduction = pipelineReduction(pipeline);
  if (reduction) out.push(reduction);
  const success = hasCollScan ? undefined : indexUsed(pairs);
  const order = planModelNodes(model.root).map((node) => node.id);
  return withActionLabels(sortFindings(withSuccess(onShards(out, pairs), success), order));
}

/** The name of the shard a stage runs on, from the stage of the shard above it, or undefined. */
function shardOf(pair: Pair): string | undefined {
  for (let up: Pair | null = pair; up; up = up.parent) {
    if (up.stage.origin === 'shard') return up.stage.stage.replace(/^Shard /, '');
  }
  return undefined;
}

/**
 * The findings with the shard named in the title of each finding under a shard: each shard runs
 * its own plan, so two shards give two findings that would read as one.
 */
function onShards(findings: readonly PlanFinding[], pairs: readonly Pair[]): PlanFinding[] {
  const shards = new Map<string, string>();
  for (const pair of pairs) {
    const shard = shardOf(pair);
    if (shard !== undefined) shards.set(pair.node.id, shard);
  }
  return findings.map((finding) => {
    const shard = finding.nodeId === undefined ? undefined : shards.get(finding.nodeId);
    return shard === undefined ? finding : { ...finding, title: `${finding.title} on ${shard}` };
  });
}
