import '../../platform/dnsSetup';
import { generateDocumentFromTree } from '../generate/dataGenerator';
import { openWorkerClient } from './workerClient';
import type { GenerateWorkerData } from './workerProtocol';
import { workerUtils } from './workerUtils';

/** A thrown `insertMany` error. The driver nests a code in `err` or puts it on the entry. */
interface InsertFailure {
  message?: string;
  code?: number | string;
  writeErrors?: WriteFailure | WriteFailure[];
  result?: { insertedCount?: number };
  insertedCount?: number;
}

type WriteFailure = { code?: number; err?: { code?: number } };

/**
 * Did an `insertMany` fail ONLY on duplicate keys?
 *
 * `ordered: false` tells the driver to insert everything it can and report the rest — but it still
 * THROWS a `MongoBulkWriteError` at the end, so an unguarded `await` turns "996 of 1000 inserted"
 * into a failed run that reports nothing inserted at all. A duplicate is a survivable outcome here
 * (see `generateData`'s note on the sequence); anything else is not, and has to keep propagating.
 */
export function duplicateWriteErrors(
  error: InsertFailure | undefined
): { count: number; inserted: number } | null {
  const raw = error?.writeErrors;
  if (!raw) return null;
  const writeErrors = Array.isArray(raw) ? raw : [raw];
  if (writeErrors.length === 0) return null;
  // `err.err.code` is where the driver nests it on a `WriteError`; `err.code` is the flat shape.
  const allDuplicates = writeErrors.every((e) => (e?.err?.code ?? e?.code) === 11000);
  if (!allDuplicates) return null;
  return {
    count: writeErrors.length,
    inserted: error.result?.insertedCount ?? error.insertedCount ?? 0
  };
}

async function generateData(
  data: GenerateWorkerData
): Promise<{ generatedCount: number; duplicateCount: number; stopped: boolean }> {
  // A Stop asks; the worker ends before its next batch, so its last count is exact.
  const stopAsked = workerUtils.listenForStop();
  const client = openWorkerClient(data.connection);
  /** How many documents have been BUILT — the sequence, which must advance even when an insert is rejected. */
  let builtCount = 0;
  let insertedCount = 0;
  let duplicateCount = 0;

  // Guard against a config that somehow arrived without its field tree.
  const isTreeConfig = data.documentConfig && 'fields' in data.documentConfig;

  try {
    await client.connect();
    const db = client.db(data.dbName);
    const collection = db.collection(data.collectionName);

    /*
     * Start the sequence past what is already there: `makeUnique` derives unique values from the
     * document's position, so a second run into the same collection would repeat every value of the
     * first. `estimatedDocumentCount` reads metadata, so it is free, but it is an estimate, so the
     * insert below must still tolerate duplicates.
     */
    const seqOffset = await collection.estimatedDocumentCount().catch(() => 0);

    const batchSize = 1000;
    const totalBatches = Math.ceil(data.count / batchSize);

    workerUtils.sendProgress(0, 'Starting data generation...');

    for (let batch = 0; batch < totalBatches; batch++) {
      if (stopAsked()) return { generatedCount: insertedCount, duplicateCount, stopped: true };
      const batchCount = Math.min(batchSize, data.count - builtCount);
      const documents: ReturnType<typeof generateDocumentFromTree>[] = [];

      // Generate documents for this batch
      for (let i = 0; i < batchCount; i++) {
        if (isTreeConfig) {
          // `builtCount + i`, not `i`: the sequence is what keeps a unique-indexed field unique,
          // and it has to keep climbing across batch boundaries or document 0 of every batch
          // after the first collides with document 0 of the first.
          documents.push(
            generateDocumentFromTree(data.documentConfig!, seqOffset + builtCount + i)
          );
        }
      }

      // Insert batch. The sidecar hears the count before and after it, so a stop or a failure
      // keeps the documents already written in the log row.
      if (documents.length > 0) {
        workerUtils.sendWritten(insertedCount, true);
        try {
          const result = await collection.insertMany(documents, { ordered: false });
          insertedCount += result.insertedCount;
        } catch (error) {
          const duplicates = duplicateWriteErrors(error as InsertFailure);
          // Only duplicates are survivable — a failed connection or a validation rule is not.
          if (!duplicates) throw error;
          insertedCount += duplicates.inserted;
          duplicateCount += duplicates.count;
        }
        workerUtils.sendWritten(insertedCount, false);
        builtCount += documents.length;
      }

      const progress = Math.floor((builtCount / data.count) * 100);
      workerUtils.sendProgress(
        progress,
        `Generated ${insertedCount.toLocaleString()} / ${data.count.toLocaleString()} documents`
      );
    }

    return { generatedCount: insertedCount, duplicateCount, stopped: false };
  } finally {
    await client.close();
  }
}

export async function run(data: GenerateWorkerData) {
  try {
    const { generatedCount, duplicateCount, stopped } = await generateData(data);
    // The last `written` went out after the last batch, so `stopped` follows an exact count.
    if (stopped) workerUtils.sendStopped();
    else workerUtils.sendSuccess({ generatedCount, duplicateCount });
  } catch (error) {
    workerUtils.sendError((error as Error).message, (error as Error).stack);
  }
}
