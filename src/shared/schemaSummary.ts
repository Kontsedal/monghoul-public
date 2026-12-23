/**
 * The facts every surface shows about a stored schema: a field's presence and type shares, the
 * counts of sparse, mixed, valued and indexed fields, and whether the schema may be out of date.
 *
 * One module, so the sidebar's hover card and the Schema modal never disagree. A nested field is
 * compared with its parent, not with the whole sample.
 */
import type { CollectionSchema, SchemaField } from './connectionTypes';
import { dotPath } from './schemaCuration';

/** How many parent instances hold a field, and out of how many. */
export type Presence = {
  present: number;
  of: number;
  /** What `of` counts: sampled documents, or the items of the arrays the field sits in. */
  unit: 'documents' | 'items';
};

function isArrayType(type: string): boolean {
  return type === 'array' || type.startsWith('array<');
}

/**
 * The field's presence. A v2 field carries its own counts. An older one only has `count`, which
 * is per root document, so its base is the parent's `count`, or the sample at the root.
 */
export function presenceOf(
  field: SchemaField,
  parent: SchemaField | undefined,
  sampleSize: number
): Presence {
  const unit = parent?.types.some(isArrayType) ? 'items' : 'documents';
  if (field.present !== undefined && field.eligible !== undefined) {
    return { present: field.present, of: field.eligible, unit };
  }
  return { present: field.count, of: parent ? parent.count : sampleSize, unit };
}

/** Compared as counts, never as rounded percents: 499 of 500 is sparse. */
function isSparse(presence: Presence): boolean {
  return presence.present < presence.of;
}

/**
 * Whether a field is sparse, as far as the analysis knows. A SQL column whose server sent NaN and
 * infinity as NULL (`statsUnknown`) has no known NULLs, so its chip and its filter leave it out.
 */
export function isKnownSparse(
  field: SchemaField,
  parent: SchemaField | undefined,
  sampleSize: number
): boolean {
  return !field.statsUnknown && isSparse(presenceOf(field, parent, sampleSize));
}

const ABSENT = new Set(['null', 'undefined']);

/**
 * The BSON types a JavaScript number is stored as. The Node driver writes `10` as Int32 and
 * `10.5` as Double, so a price field holds both and is not mixed. `Decimal128` is a kind of its
 * own, because a Decimal128 next to a Double is a real precision problem.
 */
const NUMBER_KINDS = new Set(['number', 'Int32', 'Double', 'Long']);

/** The kinds of value a field holds. Every array type is one kind, and so is every JS number. */
function kindsOf(field: SchemaField): Set<string> {
  return new Set(
    field.types
      .filter((type) => !ABSENT.has(type))
      .map((type) => (isArrayType(type) ? 'array' : NUMBER_KINDS.has(type) ? 'number' : type))
  );
}

/** True when the field holds more than one kind of value, nulls aside. */
export function isMixed(field: SchemaField): boolean {
  return kindsOf(field).size > 1;
}

/** One type with its share of the field's values. `count` is undefined on an older schema. */
export type TypeShare = { type: string; count?: number; share?: number };

export function typeShares(field: SchemaField): TypeShare[] {
  const counts = field.typeCounts;
  if (!counts) return field.types.map((type) => ({ type }));
  const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
  return field.types
    .map((type) => {
      const count = counts[type] ?? 0;
      return { type, count, share: total > 0 ? count / total : 0 };
    })
    .sort((a, b) => b.count - a.count || a.type.localeCompare(b.type));
}

/** A share as a whole percent, never 100 unless it is all of them and never 0 unless none. */
export function percentLabel(part: number, whole: number): string {
  if (whole <= 0) return '0%';
  const exact = (part / whole) * 100;
  if (part === whole) return '100%';
  if (part === 0) return '0%';
  return `${Math.min(99, Math.max(1, Math.round(exact)))}%`;
}

export type IndexKeys = { keys: Record<string, unknown> }[];

/** The dot paths any index of the collection names. */
function indexedPaths(indexes: IndexKeys | undefined): Set<string> {
  const paths = new Set<string>();
  for (const index of indexes ?? []) for (const key of Object.keys(index.keys)) paths.add(key);
  return paths;
}

export type SchemaSummary = {
  fields: number;
  sparse: number;
  mixed: number;
  withValues: number;
  indexed: number;
};

/** The counts the modal's filter chips and the sidebar's hover card both show. */
export function summarizeSchema(schema: CollectionSchema, indexes?: IndexKeys): SchemaSummary {
  const indexed = indexedPaths(indexes);
  const summary: SchemaSummary = { fields: 0, sparse: 0, mixed: 0, withValues: 0, indexed: 0 };
  const walk = (
    fields: readonly SchemaField[],
    parent: SchemaField | undefined,
    prefix: string[]
  ) => {
    for (const field of fields) {
      const path = [...prefix, field.name];
      summary.fields += 1;
      if (isKnownSparse(field, parent, schema.sampleSize)) summary.sparse += 1;
      if (isMixed(field)) summary.mixed += 1;
      if (field.enumValues?.length) summary.withValues += 1;
      if (indexed.has(dotPath(path))) summary.indexed += 1;
      if (field.nested) walk(field.nested, field, path);
    }
  };
  walk(schema.fields, undefined, []);
  return summary;
}

/** A schema this old is re-analyzed in the background when its tab opens and auto is on. */
export const REFRESH_AFTER_MS = 24 * 60 * 60 * 1000;
/** A schema this old says "May have changed" even when nothing else suggests it. */
export const OLD_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

export type Freshness = {
  /** Why the schema may be out of date, or null. It drives the "May have changed" flag. */
  reason: 'written' | 'grown' | 'old' | null;
  /** True when a background refresh is due. */
  refreshDue: boolean;
  /** Documents added (or removed, when negative) since the analysis, when both counts are known. */
  documentDelta?: number;
};

/**
 * Whether the stored schema may be out of date, from what is already stored. No query runs.
 *
 * `documentCount` is the collection's count as the app last read it. It counts only when it was
 * read after the analysis, which the caller checks.
 */
export function schemaFreshness(
  schema: CollectionSchema,
  context: { now: number; documentCount?: number }
): Freshness {
  if (schema.fields.length === 0) return { reason: null, refreshDue: false };
  const age = context.now - Date.parse(schema.analyzedAt);
  const delta =
    schema.documentCount !== undefined && context.documentCount !== undefined
      ? context.documentCount - schema.documentCount
      : undefined;
  const grown =
    delta !== undefined &&
    Math.abs(delta) >= 10 &&
    Math.abs(delta) >= 0.2 * Math.max(1, schema.documentCount ?? 0);
  const reason = schema.changedAt
    ? 'written'
    : grown
      ? 'grown'
      : age >= OLD_AFTER_MS
        ? 'old'
        : null;
  return {
    reason,
    refreshDue: reason !== null || age >= REFRESH_AFTER_MS,
    ...(delta !== undefined ? { documentDelta: delta } : {})
  };
}

/**
 * The collection's document count when the app read it AFTER the analysis, else undefined. Only
 * a later count says anything about growth since the sample.
 */
export function countSinceAnalysis(
  schema: Pick<CollectionSchema, 'analyzedAt'>,
  stats: { documentCount: number; calculatedAt: string } | undefined
): number | undefined {
  if (!stats) return undefined;
  return Date.parse(stats.calculatedAt) > Date.parse(schema.analyzedAt)
    ? stats.documentCount
    : undefined;
}
