/** Tree readers of a MongoDB explain, which `mongodbExplain.ts` combines. Pure. */
/** How much the server was asked to tell: the verbosity of `.explain()`. */
export type MongodbVerbosity = 'queryPlanner' | 'executionStats' | 'allPlansExecution';

/** Where a stage of the tree came from. */
type MongodbStageOrigin = 'plan' | 'pipeline' | 'shard' | 'branch' | 'pipelineRoot';

/** One stage of the tree, with what the run measured when it ran. */
export interface MongodbStage {
  /** The server's name of the stage: `IXSCAN`, `$group`; a shard's name for a shard. */
  stage: string;
  origin: MongodbStageOrigin;
  /** The server's fields of the stage, less its children and, for a pipeline stage, its numbers. */
  details: Record<string, unknown>;
  /** A pipeline stage's own spec: the value under its key. */
  spec?: unknown;
  children: MongodbStage[];
  nReturned?: number;
  /** The estimate of the stage's time in ms, with the stages under it or before it. */
  timeMs?: number;
  docsExamined?: number;
  keysExamined?: number;
  /** The stage wrote to disk: a sort or a group that did not fit in memory. */
  usedDisk?: boolean;
  /** The bytes a spill wrote, when the server says. */
  spilledBytes?: number;
  /** The collection read below, when not the explain's: a shard's or a `$unionWith`'s. */
  namespace?: string;
  /** A pipeline: each child's time holds the earlier ones. A merge's shards run side by side. */
  sequential?: boolean;
  /** A `$cursor`'s totals, from its own `executionStats`. */
  totals?: MongodbTotals;
}

/** The plan's totals, from `executionStats`. */
export interface MongodbTotals {
  /** `executionTimeMillis`; for a pipeline, its `$cursor`'s. */
  executionMs?: number;
  nReturned?: number;
  docsExamined?: number;
  keysExamined?: number;
}

/** A candidate plan the planner did not pick, with its trial's numbers when profiled. */
export interface MongodbRejectedPlan {
  root: MongodbStage;
  trial?: MongodbTotals & { score?: number };
  /** The shard that planned it, for a sharded explain: each shard plans by itself. */
  shard?: string;
}

/**
 * Written expanded by the server for a non-simple collation (8.0.15); an explicit simple one is in
 * the command only.
 */
export interface EffectiveCollation {
  /** The collation; undefined is the simple binary order. */
  value?: Record<string, unknown>;
  /** Every field is the server's: it came from `queryPlanner.collation`, or it is simple. */
  expanded: boolean;
  /** The command named it, so an index made for it must carry it. */
  explicit: boolean;
  /** As the command names it, so an offer's index name matches a typed one. */
  named?: Record<string, unknown>;
}

/** A MongoDB explain document, read. */
export interface MongodbExplain {
  verbosity: MongodbVerbosity;
  /** `1` for the classic engine, `2` for the slot-based engine. */
  explainVersion?: string;
  namespace?: string;
  aggregate: boolean;
  /** The tree: a find's winning plan, or an aggregate's stages under a `pipelineRoot`. */
  root: MongodbStage;
  totals: MongodbTotals;
  rejected: MongodbRejectedPlan[];
  /** The facts of the whole explain for the plan's details: the version, the plan cache key. */
  facts: Array<{ label: string; value: string }>;
  /** The operation's effective collation. */
  collation?: EffectiveCollation;
  /** The query's hint, from the explained command: an index, or `{$natural: 1}` for a scan. */
  hint?: unknown;
}

/** A number of the document: a plain number or an Extended JSON number. */
export function mongoNumber(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const entries = Object.entries(value as Record<string, unknown>);
    const [key, inner] = entries[0] ?? [];
    if (
      entries.length === 1 &&
      (key === '$numberInt' || key === '$numberLong' || key === '$numberDouble')
    ) {
      return mongoNumber(inner);
    }
  }
  return undefined;
}

/** A string of the document, or `undefined`. */
export const mongoString = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined;

/** A plain object of the document, or `undefined`. */
export function mongoObject(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** The objects of an array of the document; anything else gives none. */
export function mongoObjects(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((each): Record<string, unknown>[] => {
    const object = mongoObject(each);
    return object ? [object] : [];
  });
}

const mongoBoolean = (value: unknown): boolean | undefined =>
  typeof value === 'boolean'
    ? value
    : mongoNumber(value) === undefined
      ? undefined
      : Boolean(mongoNumber(value));

/** The fields of a classic stage that hold its children. */
const CHILD_KEYS = [
  'inputStage',
  'inputStages',
  'thenStage',
  'elseStage',
  'outerStage',
  'innerStage'
];

/** The children of a stage of the server's tree, in the server's order. */
function childrenOf(raw: Record<string, unknown>): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const key of CHILD_KEYS) {
    const value = raw[key];
    if (Array.isArray(value)) {
      for (const each of value) {
        const child = mongoObject(each);
        if (child) out.push(child);
      }
    } else {
      const child = mongoObject(value);
      if (child) out.push(child);
    }
  }
  return out;
}

/** A stage's fields less its children and its shards. */
function detailsOf(raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!CHILD_KEYS.includes(key) && key !== 'shards') out[key] = value;
  }
  return out;
}

/** A stage's own numbers; only a pipeline stage reads `totalDocsExamined` as its own. */
export function measuredOf(raw: Record<string, unknown>, ownTotals = false): Partial<MongodbStage> {
  const out: Partial<MongodbStage> = {};
  const n = mongoNumber(raw['nReturned']);
  if (n !== undefined) out.nReturned = n;
  // Only an estimate is a stage's time. A shard and a merge give the time they ran
  // (`executionTimeMillis`): it stays in the details, as an elapsed time over estimated children
  // would make a self time and a share that no stage had.
  const ms = mongoNumber(raw['executionTimeMillisEstimate']);
  if (ms !== undefined) out.timeMs = ms;
  const docs = mongoNumber(
    raw['docsExamined'] ?? (ownTotals ? raw['totalDocsExamined'] : undefined)
  );
  if (docs !== undefined) out.docsExamined = docs;
  const keys = mongoNumber(
    raw['keysExamined'] ?? (ownTotals ? raw['totalKeysExamined'] : undefined)
  );
  if (keys !== undefined) out.keysExamined = keys;
  const disk = mongoBoolean(raw['usedDisk']);
  if (disk !== undefined) out.usedDisk = disk;
  const spilled = mongoNumber(raw['spilledDataStorageSize'] ?? raw['spilledBytes']);
  if (spilled !== undefined) out.spilledBytes = spilled;
  return out;
}

/** Each shard of the planner's half, by the shard's name: its winning plan and its host. */
type PlannerShards = Map<string, Record<string, unknown>>;

function plannerShardsOf(winning: Record<string, unknown> | undefined): PlannerShards {
  const out: PlannerShards = new Map();
  const shards = winning?.['shards'];
  if (!Array.isArray(shards)) return out;
  for (const each of shards) {
    const shard = mongoObject(each);
    const name = mongoString(shard?.['shardName']);
    if (name !== undefined && shard) out.set(name, shard);
  }
  return out;
}

/** One shard's plan, SBE or classic. */
function shardPlan(
  shard: Record<string, unknown>,
  planned: Record<string, unknown> | undefined
): MongodbStage | null {
  const planner = mongoObject(shard['winningPlan']) ?? mongoObject(planned?.['winningPlan']);
  const queryPlan = mongoObject(planner?.['queryPlan']);
  const executionStages = mongoObject(shard['executionStages']);
  if (queryPlan) {
    return classicTree(queryPlan, executionStages ? sbeIndexOf(executionStages) : null);
  }
  const plan = executionStages ?? planner;
  return plan ? classicTree(plan, null) : null;
}

/** A sharded stage's shards: each shard's plan under a stage of its name. */
function shardsOf(raw: Record<string, unknown>, planned: PlannerShards): MongodbStage[] {
  const shards = raw['shards'];
  if (!Array.isArray(shards)) return [];
  return shards.flatMap((each): MongodbStage[] => {
    const shard = mongoObject(each);
    if (!shard) return [];
    const name = mongoString(shard['shardName']) ?? 'shard';
    const plannerShard = planned.get(name);
    const plan = shardPlan(shard, plannerShard);
    const { winningPlan: _plan, rejectedPlans: _rejected, ...facts } = plannerShard ?? {};
    const namespace = mongoString(plannerShard?.['namespace']);
    return [
      {
        stage: `Shard ${name}`,
        origin: 'shard',
        details: { ...facts, ...detailsOf(shard) },
        children: plan ? [plan] : [],
        ...(namespace === undefined ? {} : { namespace }),
        ...measuredOf(shard)
      }
    ];
  });
}

/** A classic stage tree, or a query solution tree whose numbers the SBE index adds. */
function classicTree(
  raw: Record<string, unknown>,
  sbe: SbeIndex | null,
  planned: PlannerShards = new Map()
): MongodbStage {
  const node: MongodbStage = {
    stage: mongoString(raw['stage']) ?? 'UNKNOWN',
    origin: 'plan',
    details: detailsOf(raw),
    children: [
      ...childrenOf(raw).map((child) => classicTree(child, sbe, planned)),
      ...shardsOf(raw, planned)
    ],
    ...measuredOf(raw)
  };
  const id = mongoNumber(raw['planNodeId']);
  const measured = id === undefined ? undefined : sbe?.get(id);
  return measured ? { ...node, ...measured } : node;
}

/** The numbers of the SBE operators, by the stage they name (`planNodeId`). */
type SbeIndex = Map<number, Partial<MongodbStage>>;

/** The SBE operators that read a document by its record and that count the documents read. */
const SBE_DOC_READS = new Set(['scan', 'seek', 'coscan']);
/** The SBE operators that walk an index. */
const SBE_INDEX_READS = new Set(['ixseek', 'ixscan', 'ixscan_generic', 'simple_ixscan']);

/** Per SBE stage: its first operator gives documents and time; examined counts are sums. */
function sbeIndexOf(executionStages: Record<string, unknown>): SbeIndex {
  const index: SbeIndex = new Map();
  const stack = [executionStages];
  while (stack.length > 0) {
    const raw = stack.pop() as Record<string, unknown>;
    const id = mongoNumber(raw['planNodeId']);
    if (id !== undefined) {
      const entry = index.get(id) ?? {};
      if (!index.has(id)) {
        const n = mongoNumber(raw['nReturned']);
        if (n !== undefined) entry.nReturned = n;
        const ms = mongoNumber(raw['executionTimeMillisEstimate']);
        if (ms !== undefined) entry.timeMs = ms;
      }
      const op = mongoString(raw['stage']) ?? '';
      const reads = mongoNumber(raw['numReads']);
      if (SBE_DOC_READS.has(op) && reads !== undefined) {
        entry.docsExamined = (entry.docsExamined ?? 0) + reads;
      }
      const keys = mongoNumber(raw['keysExamined']);
      if (SBE_INDEX_READS.has(op) && keys !== undefined) {
        entry.keysExamined = (entry.keysExamined ?? 0) + keys;
      }
      if (mongoBoolean(raw['usedDisk'])) entry.usedDisk = true;
      const spilled = mongoNumber(raw['spilledDataStorageSize']);
      if (spilled) entry.spilledBytes = (entry.spilledBytes ?? 0) + spilled;
      index.set(id, entry);
    }
    const children = childrenOf(raw);
    for (let i = children.length - 1; i >= 0; i--)
      stack.push(children[i] as Record<string, unknown>);
  }
  return index;
}

/** The planner's half and the run's half of one query: a find's, or an aggregate's `$cursor`. */
export interface QueryHalves {
  planner: Record<string, unknown> | undefined;
  stats: Record<string, unknown> | undefined;
}

/** The winning plan of a query with what it measured, or null when it has none. */
export function winningTree({ planner, stats }: QueryHalves): MongodbStage | null {
  const winning = mongoObject(planner?.['winningPlan']);
  const queryPlan = mongoObject(winning?.['queryPlan']);
  const executionStages = mongoObject(stats?.['executionStages']);
  if (queryPlan) {
    // The slot-based engine: the query solution's stages, and the operators' numbers.
    return classicTree(queryPlan, executionStages ? sbeIndexOf(executionStages) : null);
  }
  const plan = executionStages ?? winning;
  return plan ? classicTree(plan, null, plannerShardsOf(winning)) : null;
}

export function totalsOf(stats: Record<string, unknown> | undefined): MongodbTotals {
  const out: MongodbTotals = {};
  if (!stats) return out;
  const ms = mongoNumber(stats['executionTimeMillis']);
  if (ms !== undefined) out.executionMs = ms;
  const n = mongoNumber(stats['nReturned']);
  if (n !== undefined) out.nReturned = n;
  const docs = mongoNumber(stats['totalDocsExamined']);
  if (docs !== undefined) out.docsExamined = docs;
  const keys = mongoNumber(stats['totalKeysExamined']);
  if (keys !== undefined) out.keysExamined = keys;
  return out;
}

/** A plan's signature to match a rejected plan with its trial: its stages and indexes, in order. */
function signatureOf(raw: Record<string, unknown>): string {
  const stage = mongoString(raw['stage']) ?? '';
  const index = mongoString(raw['indexName']);
  const children = childrenOf(raw).map(signatureOf);
  return `${stage}${index ? `(${index})` : ''}[${children.join(',')}]`;
}

/** Rejected plans with their trials under `allPlansExecution`, matched by stages, else by order. */
export function rejectedOf({ planner, stats }: QueryHalves): MongodbRejectedPlan[] {
  const winning = mongoObject(planner?.['winningPlan']);
  const shards = mongoObjects(winning?.['shards']);
  if (shards.length === 0) {
    return rejectedOfOne(planner?.['rejectedPlans'], mongoObjects(stats?.['allPlansExecution']));
  }
  const ran = mongoObjects(mongoObject(stats?.['executionStages'])?.['shards']);
  return shards.flatMap((shard) => {
    const name = mongoString(shard['shardName']);
    const trials = ran.find((each) => mongoString(each['shardName']) === name);
    return rejectedOfOne(shard['rejectedPlans'], mongoObjects(trials?.['allPlansExecution'])).map(
      (plan) => (name === undefined ? plan : { ...plan, shard: name })
    );
  });
}

function rejectedOfOne(
  rejected: unknown,
  trials: Record<string, unknown>[]
): MongodbRejectedPlan[] {
  if (!Array.isArray(rejected)) return [];
  const used = new Set<number>();
  return rejected.flatMap((each, i): MongodbRejectedPlan[] => {
    const raw = mongoObject(each);
    if (!raw) return [];
    const queryPlan = mongoObject(raw['queryPlan']);
    const plan = queryPlan ?? raw;
    const signature = signatureOf(plan);
    let at = trials.findIndex((trial, t) => {
      const stages = mongoObject(trial['executionStages']);
      return !used.has(t) && stages !== undefined && signatureOf(stages) === signature;
    });
    if (at < 0 && trials.length === rejected.length + 1 && !used.has(i + 1)) at = i + 1;
    const trial = at >= 0 ? trials[at] : undefined;
    if (at >= 0) used.add(at);
    const trialStages = mongoObject(trial?.['executionStages']);
    // A slot-based trial's stages are operators: the plan's stages take their numbers.
    const root = queryPlan
      ? classicTree(queryPlan, trialStages ? sbeIndexOf(trialStages) : null)
      : classicTree(trialStages ?? plan, null);
    if (!trial) return [{ root }];
    const totals = totalsOf(trial);
    const time = mongoNumber(trial['executionTimeMillisEstimate']);
    const score = mongoNumber(trial['score']);
    return [
      {
        root,
        trial: {
          ...totals,
          ...(time === undefined ? {} : { executionMs: time }),
          ...(score === undefined ? {} : { score })
        }
      }
    ];
  });
}
