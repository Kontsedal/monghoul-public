/**
 * Pass 1 of a Database Map scan, for one collection: the size and the indexes. Every candidate's
 * target reads them, so the scan reads every collection before it samples the first one.
 */

import { SCAN_LIMITS, type ScanGap } from '@shared/databaseMap/databaseMap';
import type { Collection } from 'mongodb';
import type { CollectionInfo } from './candidates';
import { type CollectionObservations, unusedIndexes } from './observations';
import type { CommandResult } from './scanChecks';

/** What pass 1 writes into a collection's facts. */
export type ReadFacts = {
  documents?: number;
  avgSize?: number;
  dataSize?: number;
  indexCount?: number;
  indexSize?: number;
  /** From pass 1, not from the sample, so kept apart from `observations`. */
  unusedIndexes?: CollectionObservations['unusedIndexes'];
  /** Pass 1 read the size and indexes to the end. A resume does not read the collection again. */
  read?: boolean;
  /** The indexes pass 1 listed, for a resume to use. `undefined` when `listIndexes` failed. */
  indexes?: CollectionInfo['indexes'];
};

export type ReadDeps = {
  /** Runs one command, counted and timed by the scan. */
  command: <T>(run: () => Promise<T>) => Promise<CommandResult<T>>;
  gap: (gap: ScanGap) => void;
  now: () => number;
};

/**
 * Read the size and the indexes of one collection into its facts and its `info`. A stop in the
 * middle of the read leaves `read` unset, so a resume reads the collection again.
 */
export async function readCollection(
  collection: Collection,
  facts: ReadFacts,
  info: CollectionInfo | undefined,
  deps: ReadDeps
): Promise<void> {
  const stats = await deps.command(() =>
    collection
      .aggregate([{ $collStats: { storageStats: {} } }], { maxTimeMS: SCAN_LIMITS.commandMs })
      .toArray()
  );
  if (stats.ok) {
    type Storage = {
      count?: number;
      size?: number;
      avgObjSize?: number;
      nindexes?: number;
      totalIndexSize?: number;
    };
    let count = 0;
    let size = 0;
    let indexes = 0;
    let indexSize = 0;
    for (const shard of stats.value as { storageStats?: Storage }[]) {
      const s = shard.storageStats ?? {};
      count += Number(s.count ?? 0);
      size += Number(s.size ?? 0);
      indexes = Math.max(indexes, Number(s.nindexes ?? 0));
      indexSize += Number(s.totalIndexSize ?? 0);
    }
    Object.assign(facts, {
      documents: count,
      dataSize: size,
      avgSize: count > 0 ? Math.round(size / count) : 0,
      indexCount: indexes,
      indexSize
    });
  } else if (stats.kind !== 'stopped') {
    const counted = await deps.command(() =>
      collection.estimatedDocumentCount({ maxTimeMS: SCAN_LIMITS.commandMs })
    );
    if (counted.ok) facts.documents = counted.value;
  }

  const listedIndexes = await deps.command(() =>
    collection.listIndexes({ maxTimeMS: SCAN_LIMITS.commandMs }).toArray()
  );
  if (listedIndexes.ok && info) {
    info.indexes = (
      listedIndexes.value as { key: Record<string, unknown>; unique?: boolean }[]
    ).map((index) => ({ keys: index.key, unique: index.unique === true }));
    facts.indexes = info.indexes;
    facts.indexCount ??= info.indexes.length;
  } else if (!listedIndexes.ok && listedIndexes.kind === 'unauthorized') {
    deps.gap({
      collection: collection.collectionName,
      kind: 'unauthorized',
      command: 'listIndexes',
      message: listedIndexes.message
    });
  }

  // `$indexStats` is not in the `read` role, so a refusal is no gap: the finding is left out.
  const indexStats = await deps.command(() =>
    collection.aggregate([{ $indexStats: {} }], { maxTimeMS: SCAN_LIMITS.commandMs }).toArray()
  );
  if (indexStats.ok) {
    const unused = unusedIndexes(indexStats.value, deps.now());
    facts.unusedIndexes = unused.length ? unused : undefined;
  }
  // A stop is final: every command after it answers `stopped`, the last one too.
  const cut = !indexStats.ok && indexStats.kind === 'stopped';
  if (!cut) facts.read = true;
}
