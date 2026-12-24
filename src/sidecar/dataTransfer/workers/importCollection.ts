import '../../platform/dnsSetup';
import { type ImportCounts, importFile } from '../import/importFile';
import { openWorkerClient } from './workerClient';
import type { ImportWorkerData } from './workerProtocol';
import { workerUtils } from './workerUtils';

export interface CollectionImportResult extends ImportCounts {
  /** The import created the collection, so the app opens it. */
  isNewCollection: boolean;
}

async function importCollection(data: ImportWorkerData): Promise<CollectionImportResult> {
  const client = openWorkerClient(data.connection);
  try {
    await client.connect();
    const db = client.db(data.dbName);
    const existing = await db.listCollections({ name: data.collectionName }).toArray();
    const counts = await importFile({
      collection: db.collection(data.collectionName),
      filePath: data.filePath,
      format: data.format,
      ...(data.options ? { options: data.options } : {}),
      onProgress: (percent, text) => workerUtils.sendProgress(percent, text)
    });
    return { ...counts, isNewCollection: existing.length === 0 };
  } finally {
    await client.close();
  }
}

async function main(data: ImportWorkerData) {
  try {
    workerUtils.sendProgress(0, 'Starting import...');
    const result = await importCollection(data);
    const skipped = result.duplicates > 0 ? `, ${result.duplicates} skipped as duplicates` : '';
    workerUtils.sendProgress(
      100,
      `Import completed: ${result.success} succeeded, ${result.failed} failed${skipped}`
    );
    workerUtils.sendSuccess(result);
    process.exit(0);
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    workerUtils.sendError(errorMessage);
    process.exit(1);
  }
}

export { main as run };
