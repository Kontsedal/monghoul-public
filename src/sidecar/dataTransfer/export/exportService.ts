import type { EjsonMode, JSONFormat } from '@shared/dataTransfer';
import type { Document, MongoClient } from 'mongodb';
import type { OperationsModel } from '../../operations/operationsModel';
import { logger, serializeError } from '../../platform/logger';
import { createTargetCollection } from '../../providers/mongodb/catalog/collectionCopy';
import type { QueryStream } from '../../providers/mongodb/script/streamFeature';
import { writeDocumentBatch } from '../documentBatchWriter';
import type { ExportOptions } from '../workers/workerProtocol';
import {
  writeCSVFromIterable,
  writeJSONFromIterable,
  writeXLSXFromIterable
} from './exportWriters';
import { writeThroughPart } from './partFile';

export type { ExportOptions };

export interface ExportResult {
  success: number;
  failed: number;
  totalProcessed: number;
}

export class ExportService {
  /**
   * Copy one collection in-process, between two connected clients the caller owns (the database
   * duplication and the MCP clone lease them from the admin role). The caller refuses a copy onto
   * itself, by profile ID. `signal` stops the copy between batches and closes its cursor.
   */
  async exportToCollection(
    sourceClient: MongoClient,
    sourceDbName: string,
    sourceCollectionName: string,
    targetClient: MongoClient,
    targetDbName: string,
    targetCollectionName: string,
    operationsModel: Pick<OperationsModel, 'updateProgress'>,
    operationId: string,
    signal: AbortSignal,
    options?: ExportOptions
  ): Promise<ExportResult> {
    let cancelled = signal.aborted;
    let success = 0;
    let failed = 0;
    let stopCursor: () => void = () => {};
    const onAbort = () => {
      cancelled = true;
      stopCursor();
    };
    signal.addEventListener('abort', onAbort, { once: true });

    try {
      const sourceDb = sourceClient.db(sourceDbName);
      const sourceCol = sourceDb.collection(sourceCollectionName);

      const targetDb = targetClient.db(targetDbName);

      /**
       * Create the target first, with the source collection's options: the `insertMany` below would
       * create it with server defaults, so a copy of a validated or capped collection would
       * silently lose that. Here because every caller (`duplicateDatabase`, the MCP
       * `mongodb_database_copy` tool, the collection-copy procedure) goes through this copy. An
       * existing target keeps its own options. A view is skipped: its `viewOn` resolves only in the
       * target database, which a single-collection copy cannot promise; `duplicateDatabase`
       * recreates views itself.
       */
      const sourceInfo = (await sourceDb
        .listCollections({ name: sourceCollectionName })
        .next()) as { options?: Document; type?: string } | null;
      if (sourceInfo?.type !== 'view') {
        await createTargetCollection(targetDb, targetCollectionName, sourceInfo?.options);
      }

      const targetCol = targetDb.collection(targetCollectionName);

      let filter = {};
      if (options?.filter) {
        try {
          filter = JSON.parse(options.filter);
        } catch {
          throw new Error(`Invalid filter JSON: ${options.filter}`);
        }
      }

      const total = options?.limit
        ? Math.min(await sourceCol.countDocuments(filter), options.limit)
        : await sourceCol.countDocuments(filter);

      let processed = 0;
      const batchSize = 1000;
      const cursor = sourceCol
        .find(filter)
        .limit(options?.limit || 0)
        .batchSize(batchSize);

      stopCursor = () => {
        void cursor.close();
      };
      if (cancelled) stopCursor();

      const flush = async (documents: Document[]) => {
        const outcome = await writeDocumentBatch(documents, (part) =>
          targetCol.insertMany(part, { ordered: false })
        );
        success += outcome.written;
        failed += outcome.duplicates.length + outcome.failures.length;
        processed += documents.length;
      };

      let batch: Document[] = [];

      for await (const doc of cursor) {
        if (cancelled) break;

        batch.push(doc);

        if (batch.length >= batchSize) {
          await flush(batch);
          batch = [];

          const percentage = Math.floor((processed / total) * 100);
          operationsModel.updateProgress(
            operationId,
            percentage,
            `Copied ${processed.toLocaleString()} / ${total.toLocaleString()} (${failed} failed)`
          );
        }
      }

      if (batch.length > 0 && !cancelled) {
        await flush(batch);
      }

      if (!cancelled) {
        operationsModel.updateProgress(
          operationId,
          100,
          `Copy completed: ${success} succeeded, ${failed} failed`
        );
      }

      return { success, failed, totalProcessed: processed };
    } catch (error) {
      if (!cancelled) {
        throw error;
      }
      return { success, failed, totalProcessed: success + failed };
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }

  /**
   * Streaming export of a query.
   *
   * The entry opens the `mongodb.stream` handle, which re-runs the tab's code with the limits
   * dropped, so "all matching" means every document the cursor yields. This writes those
   * documents to the file and reports progress every 100 documents. The entry's outer operation
   * owns the row and its stop: `signal` is its signal, and the handle's close is its cleanup. A
   * failure or a stop leaves no file, and keeps one that was at the chosen name (`partFile.ts`).
   */
  async exportQueryStream(params: {
    stream: QueryStream;
    format: 'csv' | 'json' | 'xlsx';
    filePath: string;
    operationId: string;
    operationsModel: OperationsModel;
    signal: AbortSignal;
    options?: {
      ejsonMode?: EjsonMode;
      jsonFormat?: JSONFormat;
      prettyPrint?: boolean;
      compress?: boolean;
      csvDelimiter?: string;
      csvFlattenArrays?: boolean;
      csvBom?: boolean;
      csvEscapeFormulas?: boolean;
    };
  }): Promise<{ documentCount: number }> {
    const { stream, format, filePath, operationId, operationsModel, signal, options } = params;

    let documentCount = 0;
    const onProgress = (count: number) => {
      documentCount = count;
      // The total is unknown for a stream, so the bar stays at 0 and the text carries the count.
      operationsModel.updateProgress(
        operationId,
        0,
        `Exported ${count.toLocaleString()} documents`
      );
    };
    const write = async (
      part: string
    ): Promise<{ documentCount: number; droppedKeys?: string[] }> => {
      const baseOptions = { filePath: part, signal, onProgress, progressInterval: 100 };
      switch (format) {
        case 'csv':
          return await writeCSVFromIterable(stream.documents, {
            ...baseOptions,
            csvDelimiter: options?.csvDelimiter,
            csvFlattenArrays: options?.csvFlattenArrays,
            csvBom: options?.csvBom,
            csvEscapeFormulas: options?.csvEscapeFormulas,
            compress: options?.compress
          });
        case 'json':
          return await writeJSONFromIterable(stream.documents, {
            ...baseOptions,
            ejsonMode: options?.ejsonMode,
            jsonFormat: options?.jsonFormat,
            prettyPrint: options?.prettyPrint,
            compress: options?.compress
          });
        case 'xlsx':
          return await writeXLSXFromIterable(stream.documents, {
            ...baseOptions,
            sheetName: stream.collectionName ?? 'Sheet1'
          });
        default:
          throw new Error(`Unsupported format: ${format}`);
      }
    };

    try {
      const result = await writeThroughPart(filePath, write, signal);
      const dropped = result.droppedKeys ?? [];
      // 99, not 100: the entry's outer operation completes the row, sends the success toast and
      // schedules its removal.
      operationsModel.updateProgress(
        operationId,
        99,
        dropped.length > 0
          ? `Exported ${result.documentCount.toLocaleString()} documents — ${dropped.length} late field${dropped.length === 1 ? '' : 's'} had no column: ${dropped.slice(0, 5).join(', ')}`
          : `Exported ${result.documentCount.toLocaleString()} documents`
      );
      return result;
    } catch (err) {
      const isAbort =
        signal.aborted ||
        (err instanceof DOMException && err.name === 'AbortError') ||
        (err instanceof Error && err.name === 'AbortError');
      if (!isAbort) {
        logger.error(
          { operationId, error: serializeError(err), documentCount },
          'Streaming query export failed'
        );
      }
      throw err;
    }
  }
}
