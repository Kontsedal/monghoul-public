import '../../platform/dnsSetup';
import type { AbstractCursor, Document, MongoClient } from 'mongodb';
import {
  writeCSVFromIterable,
  writeJSONFromIterable,
  writeXLSXFromIterable
} from '../export/exportWriters';
import { openWorkerClient } from './workerClient';
import type { ExportWorkerData } from './workerProtocol';
import { workerUtils } from './workerUtils';

/**
 * Open the cursor this export reads from, and count what it will produce.
 *
 * The three formats differ only in the writer they hand this cursor to, so everything up to that
 * point — the filter, the projection, the limit, the total for the progress bar — lives here.
 */
async function openExportCursor(
  client: MongoClient,
  data: ExportWorkerData
): Promise<{ cursor: AbstractCursor<Document>; total: number }> {
  const collection = client.db(data.dbName).collection(data.collectionName);

  let filter = {};
  if (data.options?.filter) {
    try {
      filter = JSON.parse(data.options.filter);
    } catch {
      throw new Error(`Invalid filter JSON: ${data.options.filter}`);
    }
  }

  const matching = await collection.countDocuments(filter);
  const total = data.options?.limit ? Math.min(matching, data.options.limit) : matching;

  const cursor = collection
    .find(filter, { projection: data.options?.projection || undefined })
    .limit(data.options?.limit || 0)
    .batchSize(1000);

  return { cursor, total };
}

/**
 * Export a collection to a file.
 *
 * The writing itself is `../exportWriters`, shared with the query-result export. One
 * implementation of the writers cannot drift from itself.
 */
async function runExport(data: ExportWorkerData): Promise<{
  documentCount: number;
  droppedKeys?: string[];
}> {
  const client = openWorkerClient(data.connection);
  try {
    await client.connect();
    const { cursor, total } = await openExportCursor(client, data);

    const onProgress = (documentCount: number) => {
      const percentage = total > 0 ? Math.floor((documentCount / total) * 100) : 0;
      workerUtils.sendProgress(
        percentage,
        `Exported ${documentCount.toLocaleString()} / ${total.toLocaleString()}`
      );
    };
    const baseOptions = { filePath: data.filePath, onProgress, progressInterval: 100 };

    switch (data.format) {
      case 'csv':
        return await writeCSVFromIterable(cursor, {
          ...baseOptions,
          csvDelimiter: data.options?.csvDelimiter,
          csvFlattenArrays: data.options?.csvFlattenArrays,
          csvBom: data.options?.csvBom,
          csvEscapeFormulas: data.options?.csvEscapeFormulas,
          compress: data.options?.compress
        });
      case 'json':
        return await writeJSONFromIterable(cursor, {
          ...baseOptions,
          ejsonMode: data.options?.ejsonMode,
          jsonFormat: data.options?.jsonFormat,
          prettyPrint: data.options?.prettyPrint,
          compress: data.options?.compress
        });
      case 'xlsx':
        return await writeXLSXFromIterable(cursor, {
          ...baseOptions,
          sheetName: data.collectionName
        });
      default:
        throw new Error(`Unsupported format: ${data.format}`);
    }
  } finally {
    await client.close();
  }
}

async function main(data: ExportWorkerData) {
  try {
    workerUtils.sendProgress(0, 'Starting export...');

    const { documentCount, droppedKeys } = await runExport(data);

    // Send success with document count - onSuccess callback will handle final progress update.
    // `droppedKeys` is only ever non-empty for a tabular export whose fields kept changing past
    // the header sample; the caller turns it into a warning rather than letting it pass.
    workerUtils.sendSuccess({
      documentCount,
      ...(droppedKeys && droppedKeys.length > 0 ? { droppedKeys } : {})
    });
    process.exit(0);
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    workerUtils.sendError(errorMessage);
    process.exit(1);
  }
}

export { main as run };
