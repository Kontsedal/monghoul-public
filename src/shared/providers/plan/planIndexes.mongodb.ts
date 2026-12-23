/**
 * The ESR (Equality, Sort, Range) index a MongoDB plan's findings offer. Pure. It reads the plan,
 * not the typed query, since the server rewrites filters and moves predicates into scan bounds
 * (`.wiki/pitfalls/explain-shape-realities.md`). `$or`, `$nor` and two array fields give no index.
 */
import { collatedIndexName, indexCommand } from '../mongodb/collatedIndexName';
import { type MongodbStage, mongoObject, mongoString } from '../mongodb/mongodbExplain';
import type { EffectiveCollation } from '../mongodb/mongodbExplainTree';
import type { PlanIndexProposal } from './planFindings';

/** An index the builder offers, with the command that creates it. */
export interface MongodbIndexProposal extends PlanIndexProposal {
  /** `db.collection('orders').createIndex({"region":1})`. */
  command: string;
  /** For which case the index holds, when the plan cannot say it: parallel arrays. */
  note?: string;
}

type FieldCategory = 'equality' | 'range';

/** One predicate the builder places: from the plan's `filter` or from the scan's bounds. */
type FilterField = { field: string; category: FieldCategory };

const RANGE_OPS = new Set([
  '$gt',
  '$gte',
  '$lt',
  '$lte',
  '$in',
  '$nin',
  '$ne',
  '$regex',
  '$exists'
]);
const EQUALITY_OPS = new Set(['$eq']);

/** Stages after which a `$sort` sorts values no collection index orders. */
const TRANSFORM_STAGES = new Set([
  '$group',
  '$bucket',
  '$bucketAuto',
  '$project',
  '$addFields',
  '$set',
  '$unset',
  '$replaceRoot',
  '$replaceWith',
  '$unwind',
  '$lookup',
  '$graphLookup',
  '$unionWith',
  '$facet',
  '$setWindowFields',
  '$count',
  '$densify',
  '$fill',
  '$redact',
  '$sample'
]);

/** The stages of a plan, the leaves first. */
export function stagesLeafFirst(root: MongodbStage): MongodbStage[] {
  const out: MongodbStage[] = [];
  const visit = (stage: MongodbStage) => {
    for (const child of stage.children) visit(child);
    out.push(stage);
  };
  visit(root);
  return out;
}

/** The predicates of a filter, and whether it holds an `$or` or a `$nor` the builder reads. */
interface FilterRead {
  fields: FilterField[];
  disjunction: boolean;
}

/** Equality and range paths; `$or` and `$nor` branches give none. */
function filterFields(filter: Record<string, unknown>, prefix = ''): FilterRead {
  const out: FilterRead = { fields: [], disjunction: false };
  const join = (read: FilterRead) => {
    out.fields.push(...read.fields);
    if (read.disjunction) out.disjunction = true;
  };
  for (const [key, value] of Object.entries(filter)) {
    if (key === '$or' || key === '$nor') {
      out.disjunction = true;
      continue;
    }
    if (key === '$and') {
      if (Array.isArray(value)) {
        for (const child of value) {
          const each = mongoObject(child);
          if (each) join(filterFields(each, prefix));
        }
      }
      continue;
    }
    if (key.startsWith('$')) continue;
    const field = prefix ? `${prefix}.${key}` : key;
    const ops = mongoObject(value);
    if (!ops) {
      out.fields.push({ field, category: 'equality' });
      continue;
    }
    const names = Object.keys(ops);
    if (names.some((op) => RANGE_OPS.has(op))) out.fields.push({ field, category: 'range' });
    else if (names.some((op) => EQUALITY_OPS.has(op))) {
      out.fields.push({ field, category: 'equality' });
    } else if (names.every((op) => !op.startsWith('$'))) join(filterFields(ops, field));
    else out.fields.push({ field, category: 'range' });
  }
  return out;
}

/** The first filter of a plan's stages, as the builder reads it. */
const planFilter = (plan: readonly MongodbStage[]) =>
  plan.map((s) => mongoObject(s.details['filter'])).find(Boolean);

/** Whether the plan's filter holds an `$or` or a `$nor`: each branch needs its own index. */
export function filterHasDisjunction(plan: readonly MongodbStage[]): boolean {
  const filter = planFilter(plan);
  return filter ? filterFields(filter).disjunction : false;
}

/** Predicates from a single index scan's bounds: a point is an equality, one interval a range. */
function boundFields(stages: readonly MongodbStage[]): FilterField[] {
  const scans = stages.filter((s) => s.stage === 'IXSCAN');
  if (scans.length !== 1) return [];
  const bounds = mongoObject(scans[0]?.details['indexBounds']);
  if (!bounds) return [];
  const out: FilterField[] = [];
  for (const [field, intervals] of Object.entries(bounds)) {
    if (!Array.isArray(intervals) || intervals.length !== 1) continue;
    const interval = intervals[0];
    if (typeof interval !== 'string') continue;
    const match = /^[[(](.*), (.*)[\])]$/.exec(interval);
    if (!match) continue;
    const [, lower, upper] = match;
    if (lower === 'MinKey' && upper === 'MaxKey') continue;
    out.push({ field, category: lower === upper ? 'equality' : 'range' });
  }
  return out;
}

function sortFields(spec: Record<string, unknown> | undefined): { field: string; dir: number }[] {
  if (!spec) return [];
  return Object.entries(spec)
    .filter(([key]) => !key.startsWith('$'))
    .map(([field, dir]) => ({ field, dir: Number(dir) === -1 ? -1 : 1 }));
}

/** The stages of a plan the slot-based engine ran whole that make or reshape fields. */
const PLAN_TRANSFORMS = new Set(['GROUP', 'EQ_LOOKUP', 'EQ_LOOKUP_UNWIND', 'UNWIND']);

/** No stage under the SORT makes or reshapes fields. */
export function sortsCollectionFields(sort: MongodbStage): boolean {
  const stack = [...sort.children];
  while (stack.length > 0) {
    const stage = stack.pop() as MongodbStage;
    if (PLAN_TRANSFORMS.has(stage.stage)) return false;
    stack.push(...stage.children);
  }
  return true;
}

/** Fields the index scans say are or are not arrays. */
function multikeyFields(plan: readonly MongodbStage[]): {
  multi: Set<string>;
  single: Set<string>;
} {
  const multi = new Set<string>();
  const single = new Set<string>();
  for (const stage of plan) {
    const pattern = Object.keys(mongoObject(stage.details['keyPattern']) ?? {});
    const paths = mongoObject(stage.details['multiKeyPaths']);
    if (paths) {
      for (const [field, list] of Object.entries(paths)) {
        (Array.isArray(list) && list.length > 0 ? multi : single).add(field);
      }
    } else if (stage.details['isMultiKey'] === false) {
      for (const field of pattern) single.add(field);
    }
  }
  return { multi, single };
}

/** The note of a compound index whose fields the plan does not say are free of arrays. */
const PARALLEL_ARRAYS_NOTE =
  'MongoDB cannot build this index when two of its fields hold arrays in the same document.';

/** The collation the command must carry, and the effective one for the coverage check. */
export interface ProposalOptions {
  carry?: Record<string, unknown>;
  effective?: { value?: Record<string, unknown>; known: boolean };
}

/**
 * An index carries the collation only when the command named one; on a `$lookup`'s collection a
 * non-simple collation is carried (`explainView.indexes.ts` adds a simple one when needed).
 */
export function proposalOptions(
  collation: EffectiveCollation | undefined,
  foreign: boolean
): ProposalOptions {
  if (!collation) return {};
  const effective = {
    ...(collation.value ? { value: collation.value } : {}),
    known: collation.expanded
  };
  // The command's own words, not the server's expansion, so the offer's name is the one Create
  // index derives from the same typed collation.
  const named = collation.explicit
    ? (collation.named ?? collation.value ?? { locale: 'simple' })
    : undefined;
  // Another collection is read with the operation's collation, never its own default, so an
  // offer for it carries that collation always, simple included.
  const operation =
    collation.named ?? collation.value ?? (collation.expanded ? { locale: 'simple' } : undefined);
  const carry = foreign ? operation : named;
  return { ...(carry ? { carry } : {}), effective };
}

/** The index and its `createIndex` command, with the collation and its name as the options. */
function proposal(
  collection: string,
  keys: Record<string, number>,
  options: ProposalOptions = {}
): MongodbIndexProposal {
  const { carry, effective } = options;
  const name = carry ? collatedIndexName(keys, carry) : undefined;
  return {
    collection,
    keys,
    ...(carry ? { collation: carry, name } : {}),
    ...(effective ? { effectiveCollation: effective } : {}),
    command: indexCommand(collection, keys, carry ? { name, collation: carry } : {})
  };
}

/** Whether a namespace is the buckets of a time-series collection. */
export const isBucketsNamespace = (namespace: string | undefined): boolean =>
  (namespace?.split('.').slice(1).join('.') ?? '').startsWith('system.buckets.');

/**
 * Equalities, then the sort, then ranges, for a collection scan or blocking sort. Undefined without
 * either, with `$or` or `$nor`, for `_id` alone, or for two array fields.
 */
export function baseIndexProposal(
  plan: readonly MongodbStage[],
  namespace: string | undefined,
  pipeline: readonly MongodbStage[],
  options: ProposalOptions = {}
): MongodbIndexProposal | undefined {
  const scans = plan.some((s) => s.stage === 'COLLSCAN');
  const sort = plan.find((s) => s.stage === 'SORT' && sortsCollectionFields(s));
  if (!scans && !sort) return undefined;
  const collection = namespace?.split('.').slice(1).join('.') || 'collection';
  // A time-series collection's buckets are no place for an index the user creates.
  if (isBucketsNamespace(namespace)) return undefined;
  const filter = planFilter(plan);
  const read = filter ? filterFields(filter) : { fields: [], disjunction: false };
  // The branches of an `$or` give no field; the conditions beside it do.
  if (read.disjunction && read.fields.length === 0) return undefined;

  // The plan's own sort is on fields of the collection by its construction. A pipeline's `$sort`
  // is too, only when it comes before any stage that makes, reshapes or adds documents.
  let sortSpec = sort ? mongoObject(sort.details['sortPattern']) : undefined;
  if (!sortSpec) {
    const firstTransform = pipeline.findIndex((s) => TRANSFORM_STAGES.has(s.stage));
    const firstSort = pipeline.findIndex((s) => s.stage === '$sort');
    if (firstSort >= 0 && (firstTransform === -1 || firstSort < firstTransform)) {
      const spec = mongoObject(pipeline[firstSort]?.spec);
      sortSpec = mongoObject(spec?.['sortPattern'] ?? spec?.['sortKey']);
    }
  }

  // The bound fields lead: they are the prefix of the index the plan has. The plan filter's
  // category wins for a field in both.
  const fields = [
    ...boundFields(plan).filter((b) => !read.fields.some((f) => f.field === b.field)),
    ...read.fields
  ];
  // An `_id` the query sorts by stays: it gives a stable order the index has to give too.
  const sorts = sortFields(sortSpec);

  const keys: Record<string, number> = {};
  for (const f of fields) if (f.category === 'equality' && !(f.field in keys)) keys[f.field] = 1;
  for (const f of sorts) if (!(f.field in keys)) keys[f.field] = f.dir;
  for (const f of fields) if (f.category === 'range' && !(f.field in keys)) keys[f.field] = 1;
  const names = Object.keys(keys);
  if (names.length === 0 || (names.length === 1 && names[0] === '_id')) return undefined;
  if (names.length < 2) return proposal(collection, keys, options);
  // A compound index cannot hold two array fields.
  const { multi, single } = multikeyFields(plan);
  // `_id` never holds an array.
  single.add('_id');
  const arrays = names.filter((name) => multi.has(name)).length;
  if (arrays >= 2) return undefined;
  const unknown = names.filter((name) => !multi.has(name) && !single.has(name)).length;
  const found = proposal(collection, keys, options);
  return arrays + unknown >= 2 ? { ...found, note: PARALLEL_ARRAYS_NOTE } : found;
}

/** The stages of a plan the slot-based engine ran whole that join another collection. */
export const PLAN_JOIN_STAGES = new Set(['EQ_LOOKUP', 'EQ_LOOKUP_UNWIND']);

/** The collection and field a join reads: `$lookup`, `EQ_LOOKUP` or `EQ_LOOKUP_UNWIND`. */
export function joinTargetOf(stage: MongodbStage): { collection: string; field: string } | null {
  if (stage.stage === '$lookup') {
    const spec = mongoObject(stage.spec);
    const from = mongoString(spec?.['from']);
    const field = mongoString(spec?.['foreignField']);
    return from && field ? { collection: from, field } : null;
  }
  if (PLAN_JOIN_STAGES.has(stage.stage)) {
    const namespace = mongoString(stage.details['foreignCollection']);
    const field = mongoString(stage.details['foreignField']);
    const collection = namespace?.split('.').slice(1).join('.');
    return collection && field ? { collection, field } : null;
  }
  return null;
}

/** The index on the field a join reads in the other collection. */
export function joinIndexProposal(
  target: { collection: string; field: string },
  options: ProposalOptions = {}
): MongodbIndexProposal {
  return proposal(target.collection, { [target.field]: 1 }, options);
}
