/**
 * Field ranking for chart suggestions. Pure and deterministic.
 *
 * `rankFields` scores each field of a result profile for one slot of a chart: the X axis, a
 * value, or a split (the group-by). Each score comes with a reason code and its facts, which the
 * UI words. `chartRecommend.ts` fills its chart templates from these ranks. Ties go to the
 * field's column order, then its path.
 */
import type {
  FieldProfile,
  FieldRole,
  FieldType,
  MeasureKind,
  ResultProfile
} from './chartProfile';

export type FieldSlot = 'x' | 'value' | 'split';

/** Why a field has its score: the main fact, as a code the UI words. */
export type FieldReason =
  | { code: 'date-span'; days: number }
  | { code: 'categories'; count: number }
  | { code: 'group-key'; count: number }
  | { code: 'too-many-categories'; count: number }
  | { code: 'numeric'; min: number; max: number }
  | { code: 'measure'; kind: MeasureKind }
  | { code: 'sequence' }
  | { code: 'constant' }
  | { code: 'identifier' }
  | { code: 'free-text'; p90: number }
  | { code: 'not-a-measure'; role: FieldRole }
  | { code: 'other'; type: FieldType };

export interface RankedField {
  path: string;
  score: number;
  reason: FieldReason;
}

const DAY_MS = 86_400_000;

/** The days a field's dates cover, to one decimal. */
export const spanDays = (f: FieldProfile) =>
  f.dates ? Math.round(((f.dates.max - f.dates.min) / DAY_MS) * 10) / 10 : 0;

/** The bonus for how many categories an X axis shows: few is good, very many is bad. */
function cardinalityScore(count: number): number {
  if (count >= 2 && count <= 50) return 20;
  if (count > 50 && count <= 200) return 5;
  if (count > 200) return -15;
  return 0;
}

/**
 * The X score: time 40, dimension 30 (a boolean 15), measure 5, ID −50; for a field that is not
 * a time, 2 to 50 categories +20, 51 to 200 +5, more than 200 −15; a pre-aggregated key +25;
 * −30 × the null share.
 */
function xRank(f: FieldProfile, key: ReadonlySet<string>): RankedField {
  const boolean = f.type === 'boolean';
  const base =
    f.role === 'time'
      ? 40
      : f.role === 'dimension'
        ? boolean
          ? 15
          : 30
        : f.role === 'measure'
          ? 5
          : f.role === 'id'
            ? -50
            : 0;
  const score =
    base +
    (f.role === 'time' ? 0 : cardinalityScore(f.distinctCount)) +
    (key.has(f.path) ? 25 : 0) -
    30 * f.nullShare;
  const count = f.distinctCount;
  const reason: FieldReason =
    f.role === 'id'
      ? { code: 'identifier' }
      : f.role === 'time'
        ? { code: 'date-span', days: spanDays(f) }
        : key.has(f.path)
          ? { code: 'group-key', count }
          : f.role === 'dimension'
            ? count > 200
              ? { code: 'too-many-categories', count }
              : { code: 'categories', count }
            : f.role === 'measure' && f.numbers
              ? { code: 'numeric', min: f.numbers.min, max: f.numbers.max }
              : f.role === 'freeText'
                ? { code: 'free-text', p90: f.labelLengthP90 }
                : { code: 'other', type: f.type };
  return { path: f.path, score, reason };
}

/**
 * The value score: measure 40, +5 when the name says what the measure is; −30 × the null share;
 * a constant −40; a sequence −30 unless the name says what the measure is; an ID −50.
 */
function valueRank(f: FieldProfile): RankedField {
  const constant = f.distinctCount === 1;
  // Amounts in insert order run up like a row number; the name says they are amounts.
  const sequence = f.sequence && !f.measureNamed;
  const score =
    (f.role === 'measure' ? 40 + (f.measureNamed ? 5 : 0) : 0) -
    30 * f.nullShare -
    (constant ? 40 : 0) -
    (sequence ? 30 : 0) -
    (f.role === 'id' ? 50 : 0);
  const reason: FieldReason =
    f.role === 'id'
      ? { code: 'identifier' }
      : sequence
        ? { code: 'sequence' }
        : constant
          ? { code: 'constant' }
          : f.role === 'measure' && f.measureKind
            ? { code: 'measure', kind: f.measureKind }
            : { code: 'not-a-measure', role: f.role };
  return { path: f.path, score, reason };
}

/**
 * The split score: dimension 30, time −20, measure −20, free text −30, ID −50; 2 to 8 values
 * +20, 9 to 20 +5, more than 20 or fewer than 2 −30. In a pre-aggregated result a key field
 * +25 and any other field −50, because only the key splits a grouped result. −30 × the null
 * share.
 */
function splitRank(f: FieldProfile, profile: ResultProfile, key: ReadonlySet<string>): RankedField {
  const base: Record<FieldRole, number> = {
    dimension: 30,
    time: -20,
    measure: -20,
    freeText: -30,
    id: -50,
    array: 0,
    other: 0
  };
  const count = f.distinctCount;
  const spread = count >= 2 && count <= 8 ? 20 : count >= 9 && count <= 20 ? 5 : -30;
  const keyed = profile.preAggregated ? (key.has(f.path) ? 25 : -50) : 0;
  const score = base[f.role] + spread + keyed - 30 * f.nullShare;
  const reason: FieldReason =
    f.role === 'id'
      ? { code: 'identifier' }
      : key.has(f.path)
        ? { code: 'group-key', count }
        : count > 20
          ? { code: 'too-many-categories', count }
          : { code: 'categories', count };
  return { path: f.path, score, reason };
}

/** Best score first; a tie goes to the column order, then the path. */
function sortRanked(ranked: RankedField[], byPath: ReadonlyMap<string, FieldProfile>) {
  return ranked.sort(
    (a, b) =>
      b.score - a.score ||
      (byPath.get(a.path)?.order ?? 0) - (byPath.get(b.path)?.order ?? 0) ||
      a.path.localeCompare(b.path)
  );
}

/** The fields ranked for one slot, best first. Array fields are left out: no chart reads one. */
export function rankFields(profile: ResultProfile, slot: FieldSlot): RankedField[] {
  const key = new Set(profile.groupKey);
  const byPath = new Map(profile.fields.map((f) => [f.path, f]));
  const fields = profile.fields.filter((f) => f.role !== 'array');
  const ranked = fields.map((f) =>
    slot === 'x' ? xRank(f, key) : slot === 'value' ? valueRank(f) : splitRank(f, profile, key)
  );
  return sortRanked(ranked, byPath);
}
