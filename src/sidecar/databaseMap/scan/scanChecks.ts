/**
 * The value checks of a scan, and the evidence each candidate ends with.
 *
 * A check is ONE `distinct` on the target: `B.distinct(field, { field: { $in: values } })`, with
 * `maxTimeMS`. It answers which of the sampled values the target holds, and nothing else leaves
 * the server. On `_id`, or on any indexed field, it reads the index and not the documents. A
 * target field with no index is never checked, because the check would scan the collection.
 */

import {
  type RelationshipEvidence,
  type RelationshipTier,
  SCAN_LIMITS,
  type ValueCheck
} from '@shared/databaseMap/databaseMap';
import { scoreRelationship, TIER_RULES } from '@shared/databaseMap/databaseMapScoring';
import type { Candidate, CollectionInfo } from './candidates';
import { isIndexed, isUnique } from './candidates';

/** What one command came back with. The runner owns the timing, the budget and the stop. */
export type CommandResult<T> =
  | { ok: true; value: T }
  | { ok: false; kind: 'timeout' | 'unauthorized' | 'error' | 'stopped'; message: string };

/** One `distinct` against one target field. Supplied by the runner, so a test can fake it. */
export type RunDistinct = (
  target: string,
  path: string,
  values: readonly unknown[]
) => Promise<CommandResult<unknown[]>>;

/** Values the budget still allows. The runner counts; the checks ask. */
export type Budget = { remaining(): number; spend(values: number): void };

/** A key two equal BSON values share, so an ObjectId and its copy compare equal. */
function valueKey(value: unknown): string {
  if (value === null || value === undefined) return String(value);
  if (typeof value === 'string') return `s:${value}`;
  if (typeof value === 'number') return `n:${value}`;
  const withHex = value as { toHexString?: () => string };
  if (typeof withHex.toHexString === 'function') return `o:${withHex.toHexString()}`;
  const binary = value as { buffer?: Uint8Array; sub_type?: number };
  if (binary.buffer instanceof Uint8Array) {
    return `b:${binary.sub_type ?? 0}:${Buffer.from(binary.buffer).toString('hex')}`;
  }
  return `x:${String(value)}`;
}

/** How many of `values` came back in `found`. */
export function countMatched(values: readonly unknown[], found: readonly unknown[]): number {
  const present = new Set(found.map(valueKey));
  let matched = 0;
  for (const value of values) if (present.has(valueKey(value))) matched++;
  return matched;
}

export type CheckOutcome =
  | { kind: 'checked'; check: ValueCheck }
  | {
      kind: 'unknown';
      reason: NonNullable<RelationshipEvidence['valuesUnknown']>;
      /** The budget left it undone, so an earlier scan's values still stand. */
      outOfBudget?: true;
    }
  /** A values-only candidate whose first four values missed: not a relationship. */
  | { kind: 'dropped' };

const OUT_OF_BUDGET: CheckOutcome = { kind: 'unknown', reason: 'not-checked', outOfBudget: true };

/** The few values a values-only candidate is probed with before the full check. */
const PROBE_VALUES = 4;
/** A probe keeps a values-only candidate when at least this many of its values are found. */
const PROBE_KEEP = 2;

/**
 * Check one candidate against its target, in at most two commands: a probe of four values for a
 * candidate found by values alone, then the full check.
 *
 * A candidate found by values alone is probed only while half the scan's budget is left, as a
 * rival probe is. It is the weakest evidence and the most probes: one path is probed against every
 * collection that could hold it, so one wide collection early in the scan could spend the budget
 * the named references of every later collection need.
 */
export async function checkCandidate(
  candidate: Candidate,
  target: CollectionInfo | undefined,
  context: { verify: boolean; runDistinct: RunDistinct; budget: Budget; now: () => number }
): Promise<CheckOutcome> {
  if (!context.verify) return { kind: 'unknown', reason: 'not-checked' };
  if (candidate.values.length === 0) return { kind: 'unknown', reason: 'not-checked' };
  if (candidate.targetPath !== '_id' && isIndexed(target, candidate.targetPath) !== true) {
    return { kind: 'unknown', reason: 'not-checked' };
  }
  const values = candidate.values.slice(0, SCAN_LIMITS.valuesPerCandidate);

  if (candidate.valueOnly) {
    const probe = values.slice(0, PROBE_VALUES);
    if (context.budget.remaining() < SCAN_LIMITS.valuesPerScan / 2) return OUT_OF_BUDGET;
    context.budget.spend(probe.length);
    const probed = await context.runDistinct(candidate.target, candidate.targetPath, probe);
    // A probe that did not answer proves nothing, so an earlier scan's evidence stands.
    if (!probed.ok) {
      return { kind: 'unknown', reason: probed.kind === 'stopped' ? 'not-checked' : probed.kind };
    }
    if (countMatched(probe, probed.value) < Math.min(PROBE_KEEP, probe.length)) {
      return { kind: 'dropped' };
    }
  }

  if (context.budget.remaining() < values.length) return OUT_OF_BUDGET;
  context.budget.spend(values.length);
  const result = await context.runDistinct(candidate.target, candidate.targetPath, values);
  if (!result.ok) {
    return { kind: 'unknown', reason: result.kind === 'stopped' ? 'not-checked' : result.kind };
  }
  return {
    kind: 'checked',
    check: {
      tested: values.length,
      matched: countMatched(values, result.value),
      valueType: candidate.valueType,
      checkedAt: new Date(context.now()).toISOString()
    }
  };
}

function median(numbers: readonly number[]): number {
  if (numbers.length === 0) return 0;
  const sorted = [...numbers].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[middle] ?? 0)
    : Math.round(((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2);
}

export type EvidenceInput = {
  candidate: Candidate;
  outcome: CheckOutcome;
  source: CollectionInfo | undefined;
  target: CollectionInfo | undefined;
  sampled: number;
  rivals: string[];
  rivalsChecked: number;
  /** The target's document count, when the scan read it. */
  targetDocuments?: number;
};

/** The evidence a candidate ends with, from its check and what the scan knows about both ends. */
export function buildEvidence(input: EvidenceInput): RelationshipEvidence {
  const { candidate, outcome, source, target } = input;
  const sample = candidate.sample;
  const evidence: RelationshipEvidence = {
    rivals: input.rivals,
    rivalsChecked: input.rivalsChecked,
    nameMatch: candidate.nameMatch,
    sourceTypes: { ...(sample?.types ?? {}) },
    queryUses: candidate.querySources.length,
    querySources: candidate.querySources.slice(0, 5),
    dbRef: candidate.dbRef,
    presence: { documents: sample?.documents ?? 0, sampled: input.sampled }
  };
  if (outcome.kind === 'checked') evidence.values = outcome.check;
  else if (outcome.kind === 'unknown') evidence.valuesUnknown = outcome.reason;
  const targetType = target?.fieldTypes.get(candidate.targetPath);
  if (targetType) evidence.targetType = targetType;
  if (input.targetDocuments !== undefined) evidence.targetDocuments = input.targetDocuments;
  const indexed = isIndexed(source, candidate.sourcePath);
  if (indexed !== undefined) evidence.sourceIndexed = indexed;
  const unique = isUnique(target, candidate.targetPath);
  if (unique !== undefined) evidence.targetUnique = unique;
  if (sample?.inArray && sample.perDocument.length > 0) {
    evidence.arrayShape = {
      median: median(sample.perDocument),
      max: Math.max(...sample.perDocument)
    };
  }
  if (candidate.gridFs) evidence.rule = 'gridfs';
  return evidence;
}

/** The ratio a check found, or `null` for no check. */
function matchRatio(outcome: CheckOutcome): number | null {
  return outcome.kind === 'checked' && outcome.check.tested > 0
    ? outcome.check.matched / outcome.check.tested
    : null;
}

/**
 * The other candidates of the same field that hold at least half its values. Two targets that
 * both hold the values take the clear lead away from either.
 */
export function rivalsOf(
  candidate: Candidate,
  group: readonly { candidate: Candidate; outcome: CheckOutcome }[]
): string[] {
  return group
    .filter(({ candidate: other }) => other !== candidate)
    .filter(({ outcome }) => (matchRatio(outcome) ?? 0) >= TIER_RULES.rivalRatio)
    .map(({ candidate: other }) => other.target)
    .filter((name, index, all) => all.indexOf(name) === index && name !== candidate.target);
}

export type ScoredCandidate = {
  candidate: Candidate;
  evidence: RelationshipEvidence;
  score: number;
  tier: RelationshipTier;
};

/** Score one candidate. `null` when the evidence does not make it a relationship. */
export function scoreCandidate(
  candidate: Candidate,
  evidence: RelationshipEvidence
): ScoredCandidate | null {
  const { score, tier } = scoreRelationship({
    evidence,
    targetPath: candidate.targetPath,
    valueType: candidate.valueType
  });
  return tier ? { candidate, evidence, score, tier } : null;
}

/** How many collections a name-matched ObjectId field is also probed against, for rivals. */
const RIVAL_PROBE_MAX_COLLECTIONS = 30;

/**
 * Look a name-matched ObjectId or UUID field up in the collections that are not already
 * candidates, four values each, so "no other collection holds these values" is a fact and not an
 * absence of looking. A collection that holds at least two of them joins `rivals`. Only on a small
 * database, and only while half the budget is left.
 *
 * @returns how many collections it probed.
 */
export async function probeRivals(
  candidate: Candidate,
  outcome: CheckOutcome,
  collections: readonly CollectionInfo[],
  rivals: string[],
  context: { runDistinct: RunDistinct; budget: Budget; stopped: () => boolean }
): Promise<number> {
  if (outcome.kind !== 'checked' || candidate.valueOnly) return 0;
  if (candidate.valueType !== 'ObjectId' && candidate.valueType !== 'UUID') return 0;
  if (collections.length > RIVAL_PROBE_MAX_COLLECTIONS) return 0;
  const values = candidate.values.slice(0, PROBE_VALUES);
  let probed = 0;
  for (const other of collections) {
    if (other.kind === 'view' || other.name === candidate.target) continue;
    const idType = other.fieldTypes.get('_id');
    if (idType !== undefined && idType !== candidate.valueType) continue;
    if (context.budget.remaining() < SCAN_LIMITS.valuesPerScan / 2 || context.stopped()) break;
    context.budget.spend(values.length);
    const result = await context.runDistinct(other.name, '_id', values);
    if (!result.ok) continue;
    probed += 1;
    if (countMatched(values, result.value) >= PROBE_KEEP && !rivals.includes(other.name)) {
      rivals.push(other.name);
    }
  }
  return probed;
}
