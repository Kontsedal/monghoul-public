/**
 * The history of a database's map: a snapshot of each finished scan's fields, and the
 * "Newly seen since the last scan" findings that come from comparing two of them.
 *
 * A snapshot keeps counts only: per collection, how many documents were sampled and, per field,
 * how many of them held it and each type. No value is in it, so it can live in the scan row.
 * The model keeps the newest `SNAPSHOTS_KEPT` scans of a database.
 *
 * A comparison says only what the newer sample shows and the older one did not. A field the
 * newer sample missed is not reported as gone: a sample that misses a rare field says nothing.
 */
import type { CollectionScanStatus, DatabaseMapFinding } from '@shared/databaseMap/databaseMap';

export type FieldCounts = { documents: number; types: Record<string, number> };

type CollectionSnapshot = {
  documents?: number;
  sampled?: number;
  /** Absent for a collection the scan could not sample, or sampled before snapshots existed. */
  fields?: Record<string, FieldCounts>;
};

export type ScanSnapshot = { collections: Record<string, CollectionSnapshot> };

/** Scans kept per database, snapshot or not. Ten covers weekly scans for two months. */
export const SNAPSHOTS_KEPT = 10;
/** Newly-seen findings one comparison lists, so a changed schema does not bury the rest. */
const MAX_NEWLY_SEEN = 60;

type NewFinding = DatabaseMapFinding extends infer F
  ? F extends DatabaseMapFinding
    ? Omit<F, 'hidden'>
    : never
  : never;

/** The part of a scan's per-collection facts a snapshot reads. `CollectionFacts` has these. */
type SnapshotFacts = {
  kind: string;
  documents?: number;
  sampled?: number;
  status: CollectionScanStatus;
  fieldStats?: Record<string, FieldCounts>;
};

export function buildSnapshot(facts: Readonly<Record<string, SnapshotFacts>>): ScanSnapshot {
  const collections: Record<string, CollectionSnapshot> = {};
  for (const [name, fact] of Object.entries(facts)) {
    if (fact.kind === 'view') continue;
    collections[name] = {
      ...(fact.documents !== undefined ? { documents: fact.documents } : {}),
      ...(fact.sampled !== undefined ? { sampled: fact.sampled } : {}),
      ...(fact.status === 'done' && fact.fieldStats ? { fields: fact.fieldStats } : {})
    };
  }
  return { collections };
}

/** A stored snapshot, or `null` when the column holds something else. */
export function readSnapshot(value: unknown): ScanSnapshot | null {
  if (!value || typeof value !== 'object') return null;
  const collections = (value as { collections?: unknown }).collections;
  return collections && typeof collections === 'object' ? (value as ScanSnapshot) : null;
}

export function newlySeen(
  current: ScanSnapshot,
  baseline: ScanSnapshot,
  baselineAt: string
): NewFinding[] {
  const out: NewFinding[] = [];
  for (const [name, now] of Object.entries(current.collections)) {
    const before = baseline.collections[name];
    if (!before) {
      out.push({
        id: `new-collection:${name}`,
        kind: 'new-collection',
        collection: name,
        ...(now.documents !== undefined ? { documents: now.documents } : {}),
        baseline: baselineAt
      });
      continue;
    }
    if (!now.fields || !before.fields || !now.sampled || !before.sampled) continue;
    for (const [path, counts] of Object.entries(now.fields)) {
      const earlier = before.fields[path];
      if (!earlier) {
        // A field under a parent that is itself new is the parent's news, not its own.
        const parent = path.includes('.') ? path.slice(0, path.lastIndexOf('.')) : null;
        if (parent && !before.fields[parent]) continue;
        out.push({
          id: `new-field:${name}:${path}`,
          kind: 'new-field',
          collection: name,
          path,
          documents: counts.documents,
          sampled: now.sampled,
          baselineSampled: before.sampled,
          baseline: baselineAt
        });
        continue;
      }
      const earlierTypes = Object.keys(earlier.types);
      for (const [type, documents] of Object.entries(counts.types)) {
        if (earlier.types[type]) continue;
        out.push({
          id: `new-type:${name}:${path}:${type}`,
          kind: 'new-type',
          collection: name,
          path,
          type,
          documents,
          sampled: now.sampled,
          baselineTypes: earlierTypes,
          baseline: baselineAt
        });
      }
    }
  }
  return out.slice(0, MAX_NEWLY_SEEN);
}
