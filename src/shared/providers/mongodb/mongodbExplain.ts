/**
 * The reader of a MongoDB explain document (as the sidecar sends it, in relaxed Extended JSON) into
 * one tree of stages for the plan model. Pure. The shapes, measured on MongoDB 7.0 and 8.0:
 *
 * - A classic-engine find (`explainVersion` 1): `queryPlanner.winningPlan`, and
 *   `executionStats.executionStages`, a tree of `inputStage` and `inputStages`.
 * - A slot-based-engine plan (`explainVersion` 2): the stages are
 *   `queryPlanner.winningPlan.queryPlan`, and `executionStages` is a tree of SBE operators that
 *   name their stage by `planNodeId`; the reader adds their numbers to it.
 * - An aggregate: `stages`, the first `$cursor` with its own plan. A stage's numbers sit beside its
 *   key, and its time includes the stages before it. An aggregate the engine runs whole has no
 *   `stages` and reads as a find.
 * - A sharded explain: `SHARD_MERGE` or `SINGLE_SHARD` with `shards`, each with its own plans. A
 *   sharded aggregate has a `shards` object and a `splitPipeline` whose `mergerPart` runs after
 *   them and gives no numbers.
 * - An aggregate whose first stage reads no collection (`$collStats`) has no `$cursor`. A
 *   `$unionWith`'s pipeline holds its own `$cursor`.
 * - `count`, `distinct`, `update`, `delete` and `findAndModify` read as a find; the root stage
 *   carries the operation's counters.
 */
import { isExplainShape, isShardExplain } from './explainShape';
import {
  type EffectiveCollation,
  type MongodbExplain,
  type MongodbStage,
  type MongodbTotals,
  type MongodbVerbosity,
  measuredOf,
  mongoNumber,
  mongoObject,
  mongoObjects,
  mongoString,
  type QueryHalves,
  rejectedOf,
  totalsOf,
  winningTree
} from './mongodbExplainTree';

export {
  type MongodbExplain,
  type MongodbStage,
  mongoNumber,
  mongoObject,
  mongoString
} from './mongodbExplainTree';

/** An aggregate stage; a `$unionWith`'s `$cursor` keeps the other collection's plan. */
function pipelineStage(raw: Record<string, unknown>): MongodbStage {
  const name = Object.keys(raw)[0] ?? 'unknown';
  const spec = raw[name];
  const beside: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) if (key !== name) beside[key] = value;
  const node: MongodbStage = {
    stage: name,
    origin: 'pipeline',
    details: beside,
    spec: name === '$cursor' || name === '$mergeCursors' ? undefined : spec,
    children: [],
    ...measuredOf(beside, true)
  };
  if (name === '$cursor') {
    const halves: QueryHalves = {
      planner: mongoObject(mongoObject(spec)?.['queryPlanner']),
      stats: mongoObject(mongoObject(spec)?.['executionStats'])
    };
    const plan = winningTree(halves);
    if (plan) node.children = [plan];
    const namespace = mongoString(halves.planner?.['namespace']);
    if (namespace !== undefined) node.namespace = namespace;
    if (halves.stats) node.totals = totalsOf(halves.stats);
    // A `$cursor` with no numbers beside it ran nothing, or the server did not report them.
    if (node.nReturned === undefined) {
      const n = mongoNumber(halves.stats?.['nReturned']);
      if (n !== undefined) node.nReturned = n;
    }
    return node;
  }
  node.children = subPipelinesOf(name, mongoObject(spec));
  return node;
}

/** The stages of a sub-pipeline: a `$facet` branch, or the pipeline of a `$lookup` or `$unionWith`. */
function subPipelinesOf(name: string, spec: Record<string, unknown> | undefined): MongodbStage[] {
  if (!spec) return [];
  const branch = (label: string, stages: unknown[]): MongodbStage => ({
    stage: label,
    origin: 'branch',
    details: {},
    sequential: true,
    children: stages.flatMap((each) => {
      const raw = mongoObject(each);
      return raw ? [pipelineStage(raw)] : [];
    })
  });
  if (name === '$facet') {
    return Object.entries(spec).flatMap(([label, stages]) =>
      Array.isArray(stages) && stages.length > 0 ? [branch(label, stages)] : []
    );
  }
  const pipeline = spec['pipeline'];
  if (
    (name === '$lookup' || name === '$unionWith' || name === '$graphLookup') &&
    Array.isArray(pipeline) &&
    pipeline.length > 0
  ) {
    return [branch('pipeline', pipeline)];
  }
  return [];
}

/** The verbosity the document shows. */
function verbosityOf(
  stats: Record<string, unknown> | undefined,
  measured: boolean
): MongodbVerbosity {
  if (Array.isArray(stats?.['allPlansExecution'])) return 'allPlansExecution';
  return stats || measured ? 'executionStats' : 'queryPlanner';
}

/** Whether a document is a MongoDB explain: it has a planner's half or an aggregate's stages. */
export function isMongodbExplain(doc: Record<string, unknown>): boolean {
  return isExplainShape(doc);
}

function factsOf(doc: Record<string, unknown>, planner: Record<string, unknown> | undefined) {
  const facts: Array<{ label: string; value: string }> = [];
  const add = (label: string, value: unknown) => {
    const text = typeof value === 'number' ? String(value) : mongoString(value);
    if (text) facts.push({ label, value: text });
  };
  const version = mongoString(doc['explainVersion']);
  add(
    'Engine',
    version === '2'
      ? 'slot-based (explainVersion 2)'
      : version === '1'
        ? 'classic (explainVersion 1)'
        : undefined
  );
  add('Namespace', planner?.['namespace']);
  add('Query hash', planner?.['queryHash']);
  add('Plan cache key', planner?.['planCacheKey']);
  const server = mongoObject(doc['serverInfo']);
  add('Server', server?.['version']);
  return facts;
}

/** The stages that read another collection, with the documents and keys they examined there. */
const FOREIGN_READS = new Set(['$lookup', '$graphLookup']);

/** Documents and keys examined across `$cursor`s and lookups, each counted once. */
function examinedOf(
  stages: readonly MongodbStage[]
): Pick<MongodbTotals, 'docsExamined' | 'keysExamined'> {
  const out: Pick<MongodbTotals, 'docsExamined' | 'keysExamined'> = {};
  const add = (docs: number | undefined, keys: number | undefined) => {
    if (docs !== undefined) out.docsExamined = (out.docsExamined ?? 0) + docs;
    if (keys !== undefined) out.keysExamined = (out.keysExamined ?? 0) + keys;
  };
  const visit = (stage: MongodbStage) => {
    if (stage.stage === '$cursor')
      return add(stage.totals?.docsExamined, stage.totals?.keysExamined);
    if (FOREIGN_READS.has(stage.stage)) return add(stage.docsExamined, stage.keysExamined);
    for (const child of stage.children) visit(child);
  };
  for (const stage of stages) visit(stage);
  return out;
}

/** The pipeline of an aggregate's `stages`, read: its stages and its totals. */
function pipelineOf(raws: readonly Record<string, unknown>[]) {
  const children = raws.map(pipelineStage);
  const cursor = children.find((stage) => stage.stage === '$cursor');
  const last = children[children.length - 1];
  const totals: MongodbTotals = { ...examinedOf(children) };
  // The pipeline's output is the last stage's count. Its time is the `$cursor`'s elapsed time,
  // which holds the stages that pull from it: on 7.0 and 8.0, classic and slot-based, it is at
  // least the last stage's inclusive estimate.
  if (last?.nReturned !== undefined) totals.nReturned = last.nReturned;
  if (cursor?.totals?.executionMs !== undefined) totals.executionMs = cursor.totals.executionMs;
  const root: MongodbStage = {
    stage: 'Pipeline',
    origin: 'pipelineRoot',
    details: {},
    sequential: true,
    children,
    ...(totals.nReturned === undefined ? {} : { nReturned: totals.nReturned })
  };
  return { root, totals, measured: children.some((stage) => stage.nReturned !== undefined) };
}

/** Each shard of a sharded aggregate, read, by its name. */
function shardReads(doc: Record<string, unknown>) {
  return Object.entries(mongoObject(doc['shards']) ?? {}).flatMap(([name, each]) => {
    const shard = mongoObject(each);
    const read = shard ? readMongodbExplain(shard, true) : null;
    return shard && read ? [{ name, shard, read }] : [];
  });
}

/** A sharded aggregate: merger stages, with each shard's pipeline under `$mergeCursors`. */
function shardedAggregate(doc: Record<string, unknown>): Omit<MongodbExplain, 'facts'> {
  const reads = shardReads(doc);
  const shards = reads.map(({ name, shard, read }): MongodbStage => {
    const pipeline = read.root.origin === 'pipelineRoot';
    // The shard's elapsed time is a fact of the shard, not a time over its stages.
    const elapsed = read.totals.executionMs;
    const returned = pipeline ? read.root.nReturned : read.totals.nReturned;
    return {
      stage: `Shard ${name}`,
      origin: 'shard',
      details: {
        host: shard['host'],
        ...(elapsed === undefined ? {} : { executionTimeMillis: elapsed })
      },
      children: pipeline ? read.root.children : [read.root],
      ...(pipeline ? { sequential: true } : {}),
      ...(read.namespace === undefined ? {} : { namespace: read.namespace }),
      ...(returned === undefined ? {} : { nReturned: returned })
    };
  });
  const mergeType = mongoString(doc['mergeType']);
  const merger = mongoObjects(mongoObject(doc['splitPipeline'])?.['mergerPart']).map(pipelineStage);
  // An aggregate routed whole to one shard has no split and no merge type: the shard's plan is
  // the whole plan, with no merge row the server did not run.
  const whole = mergeType === undefined && merger.length === 0;
  if (!whole && !merger.some((stage) => stage.stage === '$mergeCursors')) {
    merger.unshift({ stage: '$mergeCursors', origin: 'pipeline', details: {}, children: [] });
  }
  for (const stage of merger) {
    stage.details = { ...stage.details, mergerPart: true };
    if (mergeType !== undefined) stage.details = { ...stage.details, mergeType };
    if (stage.stage === '$mergeCursors') stage.children = shards;
  }
  const totals: MongodbTotals = {};
  // One shard ran the whole pipeline: its returned count is the result (500 of 500, 8.0.15,
  // `agg-one-shard-exec.8`) and its elapsed time is the whole run on that shard.
  const only = whole && reads.length === 1 ? shards[0] : undefined;
  if (only?.nReturned !== undefined) totals.nReturned = only.nReturned;
  const onlyMs = only ? mongoNumber(only.details['executionTimeMillis']) : undefined;
  if (onlyMs !== undefined) totals.executionMs = onlyMs;
  for (const { read } of reads) {
    const { docsExamined, keysExamined } = read.totals;
    if (docsExamined !== undefined) totals.docsExamined = (totals.docsExamined ?? 0) + docsExamined;
    if (keysExamined !== undefined) totals.keysExamined = (totals.keysExamined ?? 0) + keysExamined;
  }
  const first = reads[0]?.read;
  const verbosities = reads.map(({ read }) => read.verbosity);
  return {
    verbosity: verbosities.includes('allPlansExecution')
      ? 'allPlansExecution'
      : verbosities.includes('executionStats')
        ? 'executionStats'
        : 'queryPlanner',
    ...(first?.explainVersion === undefined ? {} : { explainVersion: first.explainVersion }),
    ...(first?.namespace === undefined ? {} : { namespace: first.namespace }),
    aggregate: true,
    root: {
      stage: 'Pipeline',
      origin: 'pipelineRoot',
      details: {},
      sequential: !whole,
      children: whole ? shards : merger
    },
    totals,
    rejected: reads.flatMap(({ name, read }) =>
      read.rejected.map((plan) => ({ ...plan, shard: plan.shard ?? name }))
    )
  };
}

/**
 * Where the server writes the collation (8.0.15); a place without one read the simple collation.
 */
function collationPlaces(value: unknown, out: Array<Record<string, unknown> | null>, depth = 0) {
  const object = mongoObject(value);
  if (!object || depth > 6) return;
  const planner = mongoObject(object['queryPlanner']);
  if (planner) {
    const shards = mongoObject(planner['winningPlan'])?.['shards'];
    if (Array.isArray(shards)) {
      for (const shard of shards) out.push(mongoObject(mongoObject(shard)?.['collation']) ?? null);
    } else {
      out.push(mongoObject(planner['collation']) ?? null);
    }
    return;
  }
  const stages = object['stages'];
  if (Array.isArray(stages)) {
    collationPlaces(mongoObject(mongoObject(stages[0])?.['$cursor']), out, depth + 1);
    return;
  }
  for (const shard of Object.values(mongoObject(object['shards']) ?? {})) {
    collationPlaces(shard, out, depth + 1);
  }
}

/** The places' one collation: null for simple, undefined when no place says or two disagree. */
function plannerCollation(doc: unknown): Record<string, unknown> | null | undefined {
  const places: Array<Record<string, unknown> | null> = [];
  collationPlaces(doc, places);
  const [first] = places;
  if (first === undefined) return undefined;
  const key = JSON.stringify(first);
  return places.every((place) => JSON.stringify(place) === key) ? first : undefined;
}

/** The effective collation and hint; unknown when absent or when shards disagree. */
function commandFacts(doc: Record<string, unknown>): Pick<MongodbExplain, 'collation' | 'hint'> {
  const command = mongoObject(doc['command']);
  const named = mongoObject(command?.['collation']);
  const expanded = plannerCollation(doc);
  const hint = command?.['hint'];
  const typedSimple = named === undefined || mongoString(named['locale']) === 'simple';
  const facts: EffectiveCollation = expanded
    ? { value: expanded, expanded: true, explicit: named !== undefined }
    : expanded === null && typedSimple
      ? { expanded: true, explicit: named !== undefined }
      : named && !typedSimple
        ? { value: named, expanded: false, explicit: true }
        : { expanded: false, explicit: named !== undefined };
  const collation = named ? { ...facts, named } : facts;
  return { collation, ...(hint === undefined ? {} : { hint }) };
}

/** A read explain, or null; on 7.0 a shard is recognised by its test. */
export function readMongodbExplain(
  doc: Record<string, unknown>,
  shard = false
): MongodbExplain | null {
  if (!(shard ? isShardExplain(doc) : isMongodbExplain(doc))) return null;
  const explainVersion = mongoString(doc['explainVersion']);
  const stages = doc['stages'];
  if (!Array.isArray(stages) && mongoObject(doc['shards'])) {
    const read = shardedAggregate(doc);
    const facts = factsOf(
      doc,
      read.namespace === undefined ? undefined : { namespace: read.namespace }
    );
    return { ...read, facts, ...commandFacts(doc) };
  }
  if (Array.isArray(stages)) {
    const raws = mongoObjects(stages);
    const cursorRaw = mongoObject(raws.find((raw) => mongoObject(raw['$cursor']))?.['$cursor']);
    const halves: QueryHalves = {
      planner: mongoObject(cursorRaw?.['queryPlanner']),
      stats: mongoObject(cursorRaw?.['executionStats'])
    };
    const { root, totals, measured } = pipelineOf(raws);
    const namespace = mongoString(halves.planner?.['namespace']);
    return {
      verbosity: verbosityOf(halves.stats, measured),
      ...(explainVersion === undefined ? {} : { explainVersion }),
      ...(namespace === undefined ? {} : { namespace }),
      aggregate: true,
      root,
      totals,
      rejected: rejectedOf(halves),
      facts: factsOf(doc, halves.planner),
      ...commandFacts(doc)
    };
  }
  const halves: QueryHalves = {
    planner: mongoObject(doc['queryPlanner']),
    stats: mongoObject(doc['executionStats'])
  };
  const root = winningTree(halves);
  if (!root) return null;
  // A sharded plan names its collection in each shard's half.
  const shards = mongoObjects(mongoObject(halves.planner?.['winningPlan'])?.['shards']);
  const namespace =
    mongoString(halves.planner?.['namespace']) ?? mongoString(shards[0]?.['namespace']);
  return {
    verbosity: verbosityOf(halves.stats, false),
    ...(explainVersion === undefined ? {} : { explainVersion }),
    ...(namespace === undefined ? {} : { namespace }),
    aggregate: false,
    root,
    totals: totalsOf(halves.stats),
    rejected: rejectedOf(halves),
    facts: factsOf(doc, halves.planner),
    ...commandFacts(doc)
  };
}
