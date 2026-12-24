/**
 * What a scan notices in one collection's sample, for the Findings view.
 *
 * It runs on the documents the scan already sampled, once, and keeps only counts: how many
 * documents hold each type, the size of the largest document, the length of the longest array.
 * No value is kept, so the result can go into the scan row with the collection's other facts
 * (journal decision 20: no sampled value reaches disk).
 *
 * Each list keeps only what passes its threshold, so a collection with nothing to say stores
 * nothing. The sentences are in `@shared/databaseMap/databaseMapFindings`.
 */

import { bsonSize } from '../../providers/mongodb/client/bsonTagKey';
import { getTypeName } from '../../providers/mongodb/schema/schemaSampling';
import type { FieldCounts } from '../history';

export type CollectionObservations = {
  /** BSON bytes of the largest sampled document, when it is at least `LARGE_DOCUMENT_BYTES`. */
  largestDocument?: number;
  /** Fields that hold more than one kind of value: how many documents hold each. */
  mixed?: { path: string; types: Record<string, number> }[];
  /** Fields with strings of 24 hex digits: how many documents hold one, and hold an ObjectId. */
  hexStrings?: { path: string; strings: number; objectIds: number }[];
  /** Arrays whose longest is far longer than the median. */
  arrays?: { path: string; max: number; median: number }[];
  /** Field names that differ only by case, and how many documents hold each. */
  caseVariants?: { path: string; documents: number }[][];
  /** Indexes with no operation since the server started counting (`$indexStats`). */
  unusedIndexes?: { name: string; since: string }[];
};

/** Half the 16 MB document limit. */
export const LARGE_DOCUMENT_BYTES = 8 * 1024 * 1024;
/** An array is worth a line when its longest holds this many and ten times the median. */
const LONG_ARRAY_MIN = 100;
/** An index counts as unused only after the server has counted for this long. */
const UNUSED_INDEX_MIN_DAYS = 7;
/** Paths one collection's walk tracks. A wider document is a finding of its own, not this one. */
const MAX_PATHS = 500;
/** Entries each list keeps. */
const MAX_ENTRIES = 20;

const HEX_ID = /^[0-9a-f]{24}$/i;
const ABSENT = new Set(['null', 'undefined']);
const NUMBER_TYPES = new Set(['number', 'Int32', 'Long', 'Double']);

/** The type word a mixed-types finding counts: every number type is one, `number`. */
function familyOf(typeName: string): string {
  return NUMBER_TYPES.has(typeName) ? 'number' : typeName;
}

type PathStats = {
  /** Documents that hold each type at this path. */
  types: Map<string, number>;
  hexStrings: number;
  objectIds: number;
  documents: number;
  /** For an array field: its length in each document that holds it. */
  lengths: number[];
};

type DocSeen = { types: Set<string>; hex: boolean; oid: boolean };

/**
 * What the sample shows, and `fields`: every path it tracked with how many documents held it and
 * each type, which the scan's snapshot keeps (`history.ts`).
 */
export function observeDocuments(
  documents: readonly unknown[]
): CollectionObservations & { fields: Record<string, FieldCounts> } {
  const paths = new Map<string, PathStats>();
  let largest = 0;

  const statsFor = (path: string): PathStats | undefined => {
    let stats = paths.get(path);
    if (!stats) {
      if (paths.size >= MAX_PATHS) return undefined;
      stats = { types: new Map(), hexStrings: 0, objectIds: 0, documents: 0, lengths: [] };
      paths.set(path, stats);
    }
    return stats;
  };

  for (const document of documents) {
    if (typeof document !== 'object' || document === null) continue;
    largest = Math.max(largest, bsonSize(document as Record<string, unknown>));
    const seen = new Map<string, DocSeen>();
    const note = (path: string, value: unknown) => {
      const typeName = getTypeName(value);
      let entry = seen.get(path);
      if (!entry) {
        entry = { types: new Set(), hex: false, oid: false };
        seen.set(path, entry);
      }
      if (!ABSENT.has(typeName)) entry.types.add(familyOf(typeName));
      if (typeName === 'string' && HEX_ID.test(value as string)) entry.hex = true;
      if (typeName === 'ObjectId') entry.oid = true;
    };
    const visit = (value: unknown, path: string) => {
      if (Array.isArray(value)) {
        const stats = statsFor(path);
        stats?.lengths.push(value.length);
        for (const item of value) visitMember(item, path);
        return;
      }
      if (getTypeName(value) === 'object') {
        note(path, value);
        for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
          visit(child, `${path}.${key}`);
        }
        return;
      }
      note(path, value);
    };
    // An array's members count as the array's field, the way a query path reads them.
    const visitMember = (value: unknown, path: string) => {
      if (getTypeName(value) === 'object') {
        for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
          visit(child, `${path}.${key}`);
        }
        return;
      }
      if (!Array.isArray(value)) note(path, value);
    };
    for (const [key, value] of Object.entries(document as Record<string, unknown>)) {
      visit(value, key);
    }
    for (const [path, entry] of seen) {
      const stats = statsFor(path);
      if (!stats) continue;
      stats.documents += 1;
      for (const type of entry.types) stats.types.set(type, (stats.types.get(type) ?? 0) + 1);
      if (entry.hex) stats.hexStrings += 1;
      if (entry.oid) stats.objectIds += 1;
    }
  }

  const out: CollectionObservations = {};
  if (largest >= LARGE_DOCUMENT_BYTES) out.largestDocument = largest;

  const mixed: NonNullable<CollectionObservations['mixed']> = [];
  const hexStrings: NonNullable<CollectionObservations['hexStrings']> = [];
  const arrays: NonNullable<CollectionObservations['arrays']> = [];
  for (const [path, stats] of paths) {
    // An object field and its members are one thing; a field that is sometimes an object and
    // sometimes a scalar is still mixed.
    const kinds = [...stats.types.keys()];
    if (kinds.length > 1 && mixed.length < MAX_ENTRIES) {
      mixed.push({ path, types: Object.fromEntries(stats.types) });
    }
    if (stats.hexStrings > 0 && hexStrings.length < MAX_ENTRIES) {
      hexStrings.push({ path, strings: stats.hexStrings, objectIds: stats.objectIds });
    }
    if (stats.lengths.length > 0 && arrays.length < MAX_ENTRIES) {
      const sorted = [...stats.lengths].sort((a, b) => a - b);
      const max = sorted[sorted.length - 1] ?? 0;
      const median = sorted[Math.floor((sorted.length - 1) / 2)] ?? 0;
      if (max >= LONG_ARRAY_MIN && max >= median * 10) arrays.push({ path, max, median });
    }
  }
  if (mixed.length) out.mixed = mixed;
  if (hexStrings.length) out.hexStrings = hexStrings;
  if (arrays.length) out.arrays = arrays;

  const variants = caseVariants(paths);
  if (variants.length) out.caseVariants = variants;
  const fields: Record<string, FieldCounts> = {};
  for (const [path, stats] of paths) {
    if (stats.documents > 0) {
      fields[path] = { documents: stats.documents, types: Object.fromEntries(stats.types) };
    }
  }
  return { ...out, fields };
}

/** Paths under one parent whose last names differ only by case: `createdAt` and `createdat`. */
function caseVariants(paths: Map<string, PathStats>): { path: string; documents: number }[][] {
  const groups = new Map<string, { path: string; documents: number }[]>();
  for (const [path, stats] of paths) {
    const cut = path.lastIndexOf('.');
    const key = `${path.slice(0, cut + 1)}${path.slice(cut + 1).toLowerCase()}`;
    const group = groups.get(key) ?? [];
    group.push({ path, documents: stats.documents });
    groups.set(key, group);
  }
  return [...groups.values()]
    .filter((group) => group.length > 1)
    .map((group) => group.sort((a, b) => b.documents - a.documents))
    .slice(0, MAX_ENTRIES);
}

/**
 * The indexes `$indexStats` says nothing used, other than `_id_`, once the server has counted for
 * `UNUSED_INDEX_MIN_DAYS`. Counters restart with the server, and each member keeps its own. On a
 * sharded cluster there is one entry per shard, and one shard that used the index is enough.
 */
export function unusedIndexes(
  stats: readonly { name?: unknown; accesses?: { ops?: unknown; since?: unknown } }[],
  now: number
): { name: string; since: string }[] {
  const byName = new Map<string, { used: boolean; since: number }>();
  for (const entry of stats) {
    const name = typeof entry.name === 'string' ? entry.name : '';
    const since = entry.accesses?.since;
    if (!name || name === '_id_' || !(since instanceof Date)) continue;
    const seen = byName.get(name) ?? { used: false, since: since.getTime() };
    seen.used ||= Number(entry.accesses?.ops ?? 0) > 0;
    seen.since = Math.max(seen.since, since.getTime());
    byName.set(name, seen);
  }
  return [...byName]
    .filter(([, seen]) => !seen.used && now - seen.since >= UNUSED_INDEX_MIN_DAYS * 86_400_000)
    .map(([name, seen]) => ({ name, since: new Date(seen.since).toISOString() }))
    .slice(0, MAX_ENTRIES);
}
