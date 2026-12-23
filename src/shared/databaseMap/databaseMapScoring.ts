/**
 * Score a relationship from its evidence and tier it: Verified (75+, a strong check and evidence
 * beyond values), Likely (55+), Possible (30+, hidden by default), or none. The score is a sum of
 * named parts, so `databaseMapText.ts` can say what is missing.
 */

import {
  type DatabaseMapRelationship,
  endColumns,
  type RelationshipEvidence,
  type RelationshipTier
} from './databaseMap';

/** How much each piece of evidence adds, out of 100. */
const SCORE_PARTS = {
  /** All values found, with at least `VALUES_FOR_FULL_WEIGHT` looked up. */
  values: 50,
  nameExact: 20,
  nameSelf: 15,
  namePartial: 12,
  dbRef: 20,
  sameType: 10,
  unknownType: 5,
  query: 10,
  sourceIndexed: 5,
  targetUnique: 5,
  /** Taken off when every sampled value is of another type; scaled by the share that is. */
  mixedTypes: 20,
  rival: 20
} as const;

export const TIER_RULES = {
  verifiedScore: 75,
  likelyScore: 55,
  possibleScore: 30,
  /** Fewer than this many values looked up cannot make a reference Verified. */
  verifiedMinTested: 20,
  verifiedMinRatio: 0.9,
  /** A check of at least this many values that found fewer than `rejectRatio` rejects it. */
  rejectMinTested: 5,
  rejectRatio: 0.3,
  /** A rival that holds at least this share of the values takes the clear lead away. */
  rivalRatio: 0.5
} as const;

/** 20 values, or every document of a smaller target, never fewer than 5. */
export function valuesNeeded(evidence: RelationshipEvidence): number {
  const documents = evidence.targetDocuments;
  if (documents === undefined) return TIER_RULES.verifiedMinTested;
  return Math.min(TIER_RULES.verifiedMinTested, Math.max(TIER_RULES.rejectMinTested, documents));
}

/** Types whose values alone say little, because 1..N or a short code repeats across collections. */
const STRONG_ID_TYPES = new Set(['ObjectId', 'UUID', 'Binary']);

export type ScoreInput = {
  evidence: RelationshipEvidence;
  targetPath: string;
  /** The reference type the source holds most of. */
  valueType: string;
  /** Both ends are SQL columns whose declared types compare as equal. */
  declaredTypesMatch?: boolean;
};

export type Score = { score: number; tier: RelationshipTier | null };

/** The share of sampled values of `valueType`, 1 when none; nulls are absent references. */
function dominantShare(evidence: RelationshipEvidence, valueType: string): number {
  const counts = Object.entries(evidence.sourceTypes)
    .filter(([type]) => type !== 'null' && type !== 'undefined')
    .map(([, n]) => n);
  const total = counts.reduce((sum, n) => sum + n, 0);
  if (total === 0) return 1;
  const own = evidence.sourceTypes[valueType] ?? evidence.sourceTypes['DBRef'] ?? 0;
  return own / total;
}

export function scoreRelationship({
  evidence,
  targetPath,
  valueType,
  declaredTypesMatch = false
}: ScoreInput): Score {
  if (evidence.rule === 'gridfs') return { score: 100, tier: 'verified' };

  const values = evidence.values;
  const ratio = values && values.tested > 0 ? values.matched / values.tested : 0;
  let score = 0;

  if (values && values.tested > 0) {
    // The square root, so 7 of 7 found still weighs 0.59 of a full check.
    score +=
      SCORE_PARTS.values * ratio * Math.sqrt(Math.min(1, values.tested / valuesNeeded(evidence)));
  }
  if (evidence.nameMatch === 'exact') score += SCORE_PARTS.nameExact;
  else if (evidence.nameMatch === 'self') score += SCORE_PARTS.nameSelf;
  else if (evidence.nameMatch === 'partial') score += SCORE_PARTS.namePartial;
  if (evidence.dbRef) score += SCORE_PARTS.dbRef;

  const typeKnownSame =
    (values !== undefined && values.matched > 0) ||
    (evidence.targetType !== undefined && evidence.targetType === valueType);
  if (typeKnownSame) score += SCORE_PARTS.sameType;
  else if (evidence.targetType === undefined) score += SCORE_PARTS.unknownType;

  if (evidence.queryUses > 0) score += SCORE_PARTS.query;
  if (evidence.sourceIndexed) score += SCORE_PARTS.sourceIndexed;
  if (!isIdentity(evidence, targetPath) && evidence.targetUnique) {
    score += SCORE_PARTS.targetUnique;
  }

  score -= SCORE_PARTS.mixedTypes * (1 - dominantShare(evidence, valueType));
  if (evidence.rivals.length > 0) score -= SCORE_PARTS.rival;
  score = Math.max(0, Math.min(100, Math.round(score)));

  return {
    score,
    tier: tierFor(evidence, targetPath, valueType, score, ratio, declaredTypesMatch)
  };
}

/** `_id`, unless the engine has no unique key. */
function isIdentity(evidence: RelationshipEvidence, targetPath: string): boolean {
  return targetPath === '_id' && evidence.noUniqueKey !== true;
}

/** True when something other than the values backs the reference. */
function hasNonValueEvidence(evidence: RelationshipEvidence): boolean {
  return (
    evidence.nameMatch !== 'none' ||
    evidence.dbRef ||
    evidence.queryUses > 0 ||
    evidence.rule !== undefined
  );
}

function tierFor(
  evidence: RelationshipEvidence,
  targetPath: string,
  valueType: string,
  score: number,
  ratio: number,
  declaredTypesMatch: boolean
): RelationshipTier | null {
  const values = evidence.values;
  const tested = values?.tested ?? 0;

  if (tested >= TIER_RULES.rejectMinTested && ratio < TIER_RULES.rejectRatio) {
    return evidence.queryUses > 0 ? 'possible' : null;
  }

  const verified =
    evidence.noUniqueKey !== true &&
    score >= TIER_RULES.verifiedScore &&
    tested >= valuesNeeded(evidence) &&
    ratio >= TIER_RULES.verifiedMinRatio &&
    evidence.rivals.length === 0 &&
    hasNonValueEvidence(evidence) &&
    (isIdentity(evidence, targetPath) || evidence.queryUses > 0);
  if (verified) return 'verified';

  if (score >= TIER_RULES.likelyScore) return 'likely';

  if (!values) {
    const strongName =
      (evidence.nameMatch === 'exact' || evidence.nameMatch === 'self') &&
      (STRONG_ID_TYPES.has(valueType) || declaredTypesMatch);
    if (strongName || evidence.queryUses > 0 || evidence.dbRef) return 'likely';
  }

  if (score >= TIER_RULES.possibleScore) return 'possible';
  return null;
}

type SoleInput = Pick<
  DatabaseMapRelationship,
  'id' | 'source' | 'tier' | 'verdict' | 'origin' | 'evidence'
>;

/**
 * A Likely, unverdicted, non-assistant relationship whose evidence names no rival and which is the
 * only undismissed relationship from its source columns. `relationships` is every drawn one.
 */
export function isSoleLikely(
  relationship: SoleInput,
  relationships: readonly Pick<DatabaseMapRelationship, 'id' | 'source' | 'verdict'>[]
): boolean {
  if (relationship.tier !== 'likely' || relationship.verdict || relationship.origin === 'mcp') {
    return false;
  }
  if (!relationship.evidence || relationship.evidence.rivals.length > 0) return false;
  const columns = endColumns(relationship.source).join('\u0000');
  return !relationships.some(
    (other) =>
      other.id !== relationship.id &&
      other.verdict !== 'dismissed' &&
      other.source.collection === relationship.source.collection &&
      endColumns(other.source).join('\u0000') === columns
  );
}

/** Why a relationship stopped short of Verified, as the first rule it missed. */
export type ShortOfVerified =
  | 'values-alone'
  | 'too-few-values'
  | 'not-checked'
  | 'low-match'
  | 'rival'
  | 'non-id-target'
  | 'low-score';

export function shortOfVerified(
  evidence: RelationshipEvidence,
  targetPath: string,
  score: number
): ShortOfVerified | null {
  if (evidence.rule) return null;
  const values = evidence.values;
  if (!values) return 'not-checked';
  if (!hasNonValueEvidence(evidence)) return 'values-alone';
  if (values.tested < valuesNeeded(evidence)) return 'too-few-values';
  if (values.matched / values.tested < TIER_RULES.verifiedMinRatio) return 'low-match';
  if (evidence.rivals.length > 0) return 'rival';
  if (evidence.noUniqueKey) return 'non-id-target';
  if (targetPath !== '_id' && evidence.queryUses === 0) return 'non-id-target';
  if (score < TIER_RULES.verifiedScore) return 'low-score';
  return null;
}
