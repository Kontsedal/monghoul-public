/**
 * Candidate generation: which (field → collection.field) pairs are worth checking, for one
 * sampled source collection.
 *
 * A candidate comes from one of five places, and it records which ones, because `databaseMapScoring.ts`
 * weighs them differently:
 *
 * 1. The field's NAME names a collection (`nameMatching.ts`).
 * 2. A DBRef in the field names the collection.
 * 3. A literal `$lookup` in a saved query, the history or a view joins the two fields.
 * 4. The GridFS convention: `<bucket>.chunks.files_id` → `<bucket>.files._id`.
 * 5. VALUES alone: an ObjectId or UUID field with none of the above is probed against every
 *    collection whose `_id` could hold it. Only those two types, because an ObjectId or a UUID is
 *    unique across collections by construction and an integer is not. Only up to
 *    `SCAN_LIMITS.probeAllUpTo` collections, because the probes cost one command each.
 *
 * A target other than `_id` needs a unique index on the target field, or a `$lookup` that names
 * it. Without either, "couponCode is coupons.code" is a guess the data cannot back cheaply.
 */

import { type NameMatch, SCAN_LIMITS, type ScanGap } from '@shared/databaseMap/databaseMap';
import {
  type PathValueSample,
  VALUE_SAMPLE_DEFAULTS
} from '../../providers/mongodb/schema/schemaSampling';
import { nameCandidates } from '../nameMatching';
import { type LookupIndex, lookupKey } from './lookupUsage';

/** What the scan knows about a collection before it samples anything. */
export type CollectionInfo = {
  name: string;
  kind: 'collection' | 'view' | 'timeseries';
  /** The dominant type of each path in the stored schema, when a schema exists. */
  fieldTypes: Map<string, string>;
  /** `undefined` when `listIndexes` failed, so "no index" and "do not know" stay apart. */
  indexes?: { keys: Record<string, unknown>; unique: boolean }[];
};

export type Candidate = {
  sourcePath: string;
  target: string;
  targetPath: string;
  nameMatch: NameMatch;
  /** Where a `$lookup` joins these two fields. Empty when none does. */
  querySources: string[];
  dbRef: boolean;
  /** Found by values alone: no name, no DBRef, no `$lookup`. */
  valueOnly: boolean;
  gridFs: boolean;
  /** Distinct sampled values of `valueType`, at most `SCAN_LIMITS.valuesPerCandidate`. */
  values: unknown[];
  /** The reference type the field holds most of. */
  valueType: string;
  sample: PathValueSample | null;
};

/** Types a reference can be, in the order a tie is broken. */
const REFERENCE_TYPES = ['ObjectId', 'UUID', 'Binary', 'string', 'number', 'Int32', 'Long'];

/** The reference type a path holds most of, or `null` when it holds none. */
export function dominantReferenceType(sample: PathValueSample): string | null {
  let best: string | null = null;
  let bestCount = 0;
  for (const type of REFERENCE_TYPES) {
    const count = sample.types[type] ?? 0;
    if (count > bestCount) {
      best = type;
      bestCount = count;
    }
  }
  if (sample.types['DBRef'] && (sample.types['DBRef'] ?? 0) >= bestCount) return 'DBRef';
  return best;
}

/** The BSON type name of one value, as `collectValueSample` counts them. */
function typeOfValue(value: unknown): string {
  if (typeof value === 'string') return 'string';
  if (typeof value === 'number') return 'number';
  return (value as object)?.constructor?.name ?? typeof value;
}

/** True when an index leads with `path`. `undefined` when the indexes are unknown. */
export function isIndexed(info: CollectionInfo | undefined, path: string): boolean | undefined {
  if (!info?.indexes) return undefined;
  return info.indexes.some((index) => Object.keys(index.keys)[0] === path);
}

/** True when a unique index covers exactly `path`. `_id` always is. */
export function isUnique(info: CollectionInfo | undefined, path: string): boolean | undefined {
  if (path === '_id') return true;
  if (!info?.indexes) return undefined;
  return info.indexes.some((index) => {
    const keys = Object.keys(index.keys);
    return index.unique && keys.length === 1 && keys[0] === path;
  });
}

/** Whether a collection's `_id` could hold values of `type`: unknown counts as could. */
function idCouldHold(info: CollectionInfo, type: string): boolean {
  const idType = info.fieldTypes.get('_id');
  return idType === undefined || idType === type;
}

export type CandidateContext = {
  collections: readonly CollectionInfo[];
  lookups: LookupIndex;
};

/** Every candidate for one sampled source collection, one per (path, target, target path). */
export function buildCandidates(
  source: string,
  samples: readonly PathValueSample[],
  context: CandidateContext
): Candidate[] {
  const byKey = new Map<string, Candidate>();
  const byName = new Map(context.collections.map((c) => [c.name, c]));
  const names = context.collections.filter((c) => c.kind !== 'view').map((c) => c.name);

  const add = (
    candidate: Omit<Candidate, 'querySources' | 'dbRef' | 'gridFs'> & Partial<Candidate>
  ) => {
    const key = `${candidate.sourcePath}\u0000${candidate.target}\u0000${candidate.targetPath}`;
    const existing = byKey.get(key);
    if (existing) {
      if (candidate.nameMatch !== 'none' && existing.nameMatch === 'none') {
        existing.nameMatch = candidate.nameMatch;
      }
      existing.dbRef ||= candidate.dbRef ?? false;
      existing.valueOnly &&= candidate.valueOnly;
      for (const where of candidate.querySources ?? []) {
        if (!existing.querySources.includes(where)) existing.querySources.push(where);
      }
      return;
    }
    byKey.set(key, {
      querySources: [],
      dbRef: false,
      gridFs: false,
      ...candidate
    });
  };

  for (const sample of samples) {
    if (sample.path === '_id') continue;
    const dominant = dominantReferenceType(sample);
    if (!dominant) continue;
    const valueType = dominant === 'DBRef' ? typeOfValue(sample.values[0]) : dominant;
    const values = sample.values.filter((value) => typeOfValue(value) === valueType);
    const base = { sourcePath: sample.path, values, valueType, sample };
    const before = byKey.size;

    for (const match of nameCandidates(source, sample.path, names)) {
      const info = byName.get(match.collection);
      if (match.targetPath !== '_id') {
        const joined = context.lookups.has(
          lookupKey(source, sample.path, match.collection, match.targetPath)
        );
        if (!joined && !isUnique(info, match.targetPath)) continue;
      }
      add({
        ...base,
        target: match.collection,
        targetPath: match.targetPath,
        nameMatch: match.match,
        valueOnly: false
      });
    }

    for (const collection of Object.keys(sample.dbRefCollections ?? {})) {
      if (!byName.has(collection)) continue;
      add({
        ...base,
        target: collection,
        targetPath: '_id',
        nameMatch: 'none',
        valueOnly: false,
        dbRef: true
      });
    }

    for (const [key, places] of context.lookups) {
      const [src, localField, from, foreignField] = key.split('\u0000');
      if (src !== source || localField !== sample.path || !from || !foreignField) continue;
      if (!byName.has(from)) continue;
      add({
        ...base,
        target: from,
        targetPath: foreignField,
        nameMatch: 'none',
        valueOnly: false,
        querySources: [...places]
      });
    }

    const valueOnlyType = valueType === 'ObjectId' || valueType === 'UUID';
    if (
      byKey.size === before &&
      valueOnlyType &&
      values.length > 0 &&
      context.collections.length <= SCAN_LIMITS.probeAllUpTo
    ) {
      for (const info of context.collections) {
        if (info.kind === 'view' || !idCouldHold(info, valueType)) continue;
        add({ ...base, target: info.name, targetPath: '_id', nameMatch: 'none', valueOnly: true });
      }
    }
  }

  // A known convention, not an inference: GridFS chunks point at their files.
  if (source.endsWith('.chunks')) {
    const files = `${source.slice(0, -'.chunks'.length)}.files`;
    if (byName.has(files)) {
      add({
        sourcePath: 'files_id',
        target: files,
        targetPath: '_id',
        nameMatch: 'exact',
        valueOnly: false,
        gridFs: true,
        values: [],
        valueType: 'ObjectId',
        sample: null
      });
    }
  }

  return [...byKey.values()];
}

/**
 * How likely a candidate's path is a reference, lowest first: a DBRef, a `$lookup` or the GridFS
 * rule, then a name, then an ObjectId or UUID found by its values alone.
 */
function pathRank(candidate: Candidate): number {
  if (candidate.dbRef || candidate.gridFs || candidate.querySources.length > 0) return 0;
  if (candidate.nameMatch === 'exact' || candidate.nameMatch === 'self') return 1;
  if (candidate.nameMatch === 'partial') return 2;
  return 3;
}

export type PathSelection = {
  /** The candidates of the kept paths, the likeliest first, so they spend the budget first. */
  candidates: Candidate[];
  /** The paths with at least one candidate: the fields that could be references. */
  paths: number;
  /** The paths kept. */
  checked: number;
};

/**
 * The candidates of the `limit` paths likeliest to be references. A path ranks as its best
 * candidate, and paths of one rank keep the sample's order, so the choice is the same on every
 * scan of the same sample. A path with no candidate costs nothing and is not counted: most fields,
 * `status` or `total`, can never be a reference.
 */
export function limitPaths(
  candidates: readonly Candidate[],
  limit: number = SCAN_LIMITS.fieldsPerCollection
): PathSelection {
  const rank = new Map<string, number>();
  for (const candidate of candidates) {
    const own = pathRank(candidate);
    rank.set(candidate.sourcePath, Math.min(rank.get(candidate.sourcePath) ?? own, own));
  }
  const order = [...rank.keys()];
  const kept = order
    .map((path, index) => ({ path, index, rank: rank.get(path) ?? 3 }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .slice(0, limit);
  const position = new Map(kept.map((entry, at) => [entry.path, at]));
  return {
    candidates: candidates
      .filter((candidate) => position.has(candidate.sourcePath))
      .sort((a, b) => (position.get(a.sourcePath) ?? 0) - (position.get(b.sourcePath) ?? 0)),
    paths: order.length,
    checked: kept.length
  };
}

/**
 * The gap to report when a collection was read but not every field that could be a reference was
 * checked: more than `limit` of them, or more distinct fields than the sampler follows.
 */
export function fieldsGap(
  collection: string,
  selection: Pick<PathSelection, 'paths' | 'checked'>,
  pathLimitReached: boolean
): ScanGap | null {
  const parts: string[] = [];
  if (selection.checked < selection.paths) {
    parts.push(
      `It has ${selection.paths.toLocaleString('en-US')} fields that could be references, and the scan checked the ${selection.checked.toLocaleString('en-US')} likeliest: a name, a DBRef or a $lookup first, then ObjectId and UUID fields.`
    );
  }
  if (pathLimitReached) {
    const most = VALUE_SAMPLE_DEFAULTS.maxPaths.toLocaleString('en-US');
    parts.push(
      `Its sampled documents have more than ${most} different fields, so the fields after the first ${most} were not read.`
    );
  }
  return parts.length > 0 ? { collection, kind: 'fields', message: parts.join(' ') } : null;
}

/** The candidates of one source path, grouped, so rivals can be read off one group. */
export function groupByPath(candidates: readonly Candidate[]): Map<string, Candidate[]> {
  const groups = new Map<string, Candidate[]>();
  for (const candidate of candidates) {
    const group = groups.get(candidate.sourcePath) ?? [];
    group.push(candidate);
    groups.set(candidate.sourcePath, group);
  }
  return groups;
}
