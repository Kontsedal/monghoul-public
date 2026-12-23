import '../../platform/dnsSetup';
import type { AnyBulkWriteOperation, Collection, CreateIndexesOptions, Document } from 'mongodb';
import { createTargetCollection } from '../../providers/mongodb/catalog/collectionCopy';
import { writeDocumentBatch } from '../documentBatchWriter';
import { openWorkerClient } from './workerClient';
import type { CopyWorkerData } from './workerProtocol';
import { workerUtils } from './workerUtils';

type WriteMode = 'insert' | 'upsert' | 'insertOnly';

async function writeBatch(
  targetCollection: Collection,
  batch: Document[],
  writeMode: WriteMode
): Promise<{ success: number; failed: number }> {
  const outcome = await writeDocumentBatch(batch, (documents) =>
    writeMode === 'upsert'
      ? targetCollection.bulkWrite(
          documents.map(
            (doc): AnyBulkWriteOperation<Document> => ({
              updateOne: { filter: { _id: doc['_id'] }, update: { $set: doc }, upsert: true }
            })
          ),
          { ordered: false }
        )
      : targetCollection.insertMany(documents, { ordered: false })
  );
  // `insertOnly` promises to skip a document the target already holds, so that is no failure.
  const skipped = writeMode === 'insertOnly' ? 0 : outcome.duplicates.length;
  return { success: outcome.written, failed: outcome.failures.length + skipped };
}

async function copyIndexes(
  sourceCollection: Collection,
  targetCollection: Collection
): Promise<{ copied: number; failed: number }> {
  const indexes = await sourceCollection.listIndexes().toArray();
  let copied = 0;
  let failed = 0;

  for (const index of indexes) {
    if (index.name === '_id_') continue;
    const keys = index.key;
    const options: CreateIndexesOptions = { name: index.name };
    if (index.unique) options.unique = true;
    if (index.sparse) options.sparse = true;
    if (index.expireAfterSeconds !== undefined)
      options.expireAfterSeconds = index.expireAfterSeconds;
    if (index.partialFilterExpression)
      options.partialFilterExpression = index.partialFilterExpression;
    if (index.collation) options.collation = index.collation;
    if (index.wildcardProjection) options.wildcardProjection = index.wildcardProjection;
    if (index.hidden) options.hidden = index.hidden;
    try {
      await targetCollection.createIndex(keys, options);
      copied++;
    } catch {
      failed++;
    }
  }

  return { copied, failed };
}

async function copyCollection(
  data: CopyWorkerData
): Promise<{ documentCount: number; skippedCount: number; indexesCopied: number }> {
  const sourceClient = openWorkerClient(data.sourceConnection);
  const targetClient = openWorkerClient(data.targetConnection);
  let documentCount = 0;
  let skippedCount = 0;
  const writeMode: WriteMode = data.options?.writeMode || 'insert';

  try {
    await Promise.all([sourceClient.connect(), targetClient.connect()]);

    const sourceDb = sourceClient.db(data.sourceDbName);
    const sourceCollection = sourceDb.collection(data.sourceCollectionName);

    const targetDb = targetClient.db(data.targetDbName);

    /**
     * Create the target first, with the source's options: the first `insertMany` would create it
     * with server defaults, losing a validator or capped settings. An existing target keeps its own
     * (`createTargetCollection`). A view is not recreated, because its `viewOn` must exist on the
     * target database; its rows are copied into an ordinary collection.
     */
    const sourceInfo = (await sourceDb
      .listCollections({ name: data.sourceCollectionName })
      .next()) as { options?: Document; type?: string } | null;
    if (sourceInfo?.type !== 'view') {
      await createTargetCollection(targetDb, data.targetCollectionName, sourceInfo?.options);
    }

    const targetCollection = targetDb.collection(data.targetCollectionName);

    let filter = {};
    if (data.options?.filter) {
      try {
        filter = JSON.parse(data.options.filter);
      } catch {
        throw new Error(`Invalid filter JSON: ${data.options.filter}`);
      }
    }

    const total = data.options?.limit
      ? Math.min(await sourceCollection.countDocuments(filter), data.options.limit)
      : await sourceCollection.countDocuments(filter);

    // Reserve last 5% for index copying if enabled
    const docProgressMax = data.options?.copyIndexes ? 90 : 95;
    workerUtils.sendProgress(5, `Found ${total.toLocaleString()} documents to copy`);

    const batchSize = 1000;
    const cursor = sourceCollection
      .find(filter)
      .limit(data.options?.limit || 0)
      .batchSize(batchSize);

    let batch: Document[] = [];

    for await (const doc of cursor) {
      batch.push(doc);

      if (batch.length >= batchSize) {
        const result = await writeBatch(targetCollection, batch, writeMode);
        documentCount += result.success;
        skippedCount += result.failed;
        batch = [];

        // Clamped: `total` is counted once before the copy starts, so a source that grows while
        // the cursor is reading it would otherwise walk the bar past its own maximum.
        const percentage =
          5 +
          Math.min(
            docProgressMax,
            Math.floor((documentCount / Math.max(total, 1)) * docProgressMax)
          );
        workerUtils.sendProgress(
          percentage,
          `Copied ${documentCount.toLocaleString()} / ${total.toLocaleString()} documents`
        );
      }
    }

    if (batch.length > 0) {
      const result = await writeBatch(targetCollection, batch, writeMode);
      documentCount += result.success;
      skippedCount += result.failed;
    }

    let indexesCopied = 0;
    if (data.options?.copyIndexes) {
      workerUtils.sendProgress(95, 'Copying indexes...');
      const indexResult = await copyIndexes(sourceCollection, targetCollection);
      indexesCopied = indexResult.copied;
    }

    return { documentCount, skippedCount, indexesCopied };
  } finally {
    await Promise.all([sourceClient.close(), targetClient.close()]);
  }
}

async function main(data: CopyWorkerData) {
  try {
    workerUtils.sendProgress(0, 'Starting collection copy...');

    const { documentCount, skippedCount, indexesCopied } = await copyCollection(data);

    const indexMsg = indexesCopied > 0 ? `, ${indexesCopied} indexes` : '';
    // Without the skipped count, "Insert — append all documents" over a target that already holds
    // some of those `_id`s reports only what landed and says nothing about what did not.
    const skippedMsg = skippedCount > 0 ? `, ${skippedCount} skipped` : '';
    workerUtils.sendProgress(
      100,
      `Copy completed: ${documentCount} documents${skippedMsg}${indexMsg}`
    );
    workerUtils.sendSuccess({ documentCount, skippedCount, indexesCopied });
    process.exit(0);
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    workerUtils.sendError(errorMessage);
    process.exit(1);
  }
}

export { main as run };
