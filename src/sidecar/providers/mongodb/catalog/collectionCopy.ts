import type { Collection, CreateCollectionOptions, Db, Document, IndexDescription } from 'mongodb';

/** Documents per round trip when copying a collection. Matches `ExportService`. */
export const COPY_BATCH_SIZE = 1000;

/**
 * The `createCollection` options carried from a source collection to its copy. An allowlist, not a
 * spread: `listCollections()` also reports read-only `uuid`, `info`, `idIndex` and a server-filled
 * `collation.version`. Dropping one silently is costly: without `validator` the copy accepts writes
 * the original refused, without `capped` it grows without bound, and "rename database" deletes the
 * source, so nothing is left to compare.
 */
export function createCollectionOptionsFrom(
  options: Document | undefined
): CreateCollectionOptions {
  if (!options) return {};
  const carried: Record<string, unknown> = {};
  for (const key of [
    'capped',
    'size',
    'max',
    'validator',
    'validationLevel',
    'validationAction',
    'storageEngine',
    'indexOptionDefaults',
    'timeseries',
    'expireAfterSeconds',
    'clusteredIndex',
    'changeStreamPreAndPostImages'
  ]) {
    if (options[key] !== undefined) carried[key] = options[key];
  }
  if (options['collation']) {
    // The server reports the collation it resolved, `version` included; `createCollection`
    // rejects that field.
    const { version: _version, ...collation } = options['collation'] as Record<string, unknown>;
    carried['collation'] = collation;
  }
  return carried as CreateCollectionOptions;
}

/**
 * Create `name` on `targetDb` with the source collection's options, and report whether it was
 * created. An `insertMany` into a missing name would create it with server defaults, losing the
 * validator, capped settings, collation and TTL. `NamespaceExists` (48) is fine: copying into an
 * existing collection is supported, and it keeps its own options (changing them is `collMod`,
 * another operation). Creating it also carries an empty source collection across.
 */
export async function createTargetCollection(
  targetDb: Db,
  name: string,
  sourceOptions: Document | undefined
): Promise<boolean> {
  try {
    await targetDb.createCollection(name, createCollectionOptionsFrom(sourceOptions));
    return true;
  } catch (error) {
    if ((error as { code?: number } | null)?.code === 48) return false;
    throw error;
  }
}

/** A view's definition, or undefined when the collection is not a view. */
export function viewDefinitionFrom(info: {
  options?: Document;
}): { viewOn: string; pipeline: Document[] } | undefined {
  const viewOn = info.options?.['viewOn'];
  if (typeof viewOn !== 'string') return undefined;
  return { viewOn, pipeline: (info.options?.['pipeline'] as Document[]) ?? [] };
}

/**
 * The options to recreate one index with, minus the ones the server owns.
 *
 * `v` and `ns` are reported by `indexes()` and are not accepted back — and they cannot simply be
 * set to `undefined` and spread, because the driver serialises a present-but-undefined key as
 * null rather than dropping it.
 */
export function createIndexOptionsFrom(index: Document): Record<string, unknown> {
  const carried: Record<string, unknown> = {};
  for (const key of [
    'name',
    'unique',
    'sparse',
    'partialFilterExpression',
    'expireAfterSeconds',
    'collation',
    'wildcardProjection',
    'hidden',
    'weights',
    'default_language',
    'language_override',
    'textIndexVersion',
    '2dsphereIndexVersion',
    'bits',
    'min',
    'max',
    'bucketSize'
  ]) {
    if (index[key] !== undefined) carried[key] = index[key];
  }
  if (carried['collation']) {
    const { version: _version, ...collation } = carried['collation'] as Record<string, unknown>;
    carried['collation'] = collation;
  }
  return carried;
}

/**
 * Copy every document from one collection to another, a batch at a time.
 *
 * Streamed rather than `find({}).toArray()`: a collection bigger than the sidecar's heap would
 * otherwise kill the process partway through a database rename, after some collections had been
 * copied and before the source was dropped.
 */
export async function copyDocuments(
  source: Collection,
  target: Collection,
  options?: { signal?: AbortSignal }
): Promise<number> {
  const cursor = source.find({}).batchSize(COPY_BATCH_SIZE);
  let copied = 0;
  let batch: Document[] = [];
  try {
    for await (const doc of cursor) {
      if (options?.signal?.aborted) break;
      batch.push(doc);
      if (batch.length >= COPY_BATCH_SIZE) {
        await target.insertMany(batch, { ordered: false });
        copied += batch.length;
        batch = [];
      }
    }
    if (batch.length > 0) {
      await target.insertMany(batch, { ordered: false });
      copied += batch.length;
    }
  } finally {
    await cursor.close().catch(() => {});
  }
  return copied;
}

/** Recreate every index of `source` on `target`, skipping the `_id_` one the server makes. */
export async function copyIndexes(source: Collection, target: Collection): Promise<number> {
  const indexes = (await source.indexes()) as unknown as IndexDescription[];
  let created = 0;
  for (const index of indexes as unknown as Document[]) {
    if (index['name'] === '_id_') continue;
    await target.createIndex(index['key'], createIndexOptionsFrom(index));
    created += 1;
  }
  return created;
}
