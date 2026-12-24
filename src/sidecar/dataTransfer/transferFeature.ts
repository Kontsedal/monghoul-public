/**
 * The `mongodb.transfer` feature: export, import, generate and copy in a worker thread, inside the
 * route's outer operation. It reports progress, but never registers or completes the operation.
 */
import { join } from 'node:path';
import type { ImportFormat } from '@shared/dataTransfer';
import type { DocumentGenerationConfig } from '@shared/types';
import type { Document, MongoClient } from 'mongodb';
import type { ConnectionData } from '../connections/connectionsModel';
import type { OperationsModel } from '../operations/operationsModel';
import type { FeatureContext } from '../operations/outerOperation';
import { logger, serializeError } from '../platform/logger';
import {
  createIndexOptionsFrom,
  viewDefinitionFrom
} from '../providers/mongodb/catalog/collectionCopy';
import type { AdminClients } from '../providers/mongodb/client/adminClients';
import { docCountBucket, getTelemetry, TelemetryEvents } from '../telemetry';
import { fileNameOfCollection } from './collectionFileNames';
import type { ExportService } from './export/exportService';
import { writeThroughPart } from './export/partFile';
import { firstFailureText } from './import/importFile';
import type { ImportService } from './import/importService';
import type { CollectionImportResult } from './workers/importCollection';
import type {
  CopyOptions,
  ExportOptions,
  ImportOptions,
  WorkerData,
  WorkerTarget
} from './workers/workerProtocol';
import { createWorker } from './workers/workerUtils';

/**
 * A Stop's wait for the worker's batch; past it the worker is terminated and the outcome unknown.
 */
const GENERATE_STOP_GRACE_MS = 3000;

import type { WorkerTargets } from './workerTargets';

/** What a transfer reports to its operation's row. */
type RowReports = Pick<OperationsModel, 'updateProgress' | 'setOnSuccess'>;

export interface ExportRequest {
  dbName: string;
  collectionName: string;
  filePath: string;
  format: 'csv' | 'json' | 'xlsx';
  options?: ExportOptions;
}

export interface ImportRequest {
  dbName: string;
  collectionName: string;
  filePath: string;
  format: 'json' | 'csv' | 'xlsx';
  options?: ImportOptions;
}

export interface GenerateRequest {
  dbName: string;
  collectionName: string;
  count: number;
  documentConfig?: DocumentGenerationConfig;
  /** Acknowledged count, and whether a batch awaits its answer. */
  onWritten?: (count: number, inFlight: boolean) => void;
}

export interface CopyRequest {
  sourceDbName: string;
  sourceCollectionName: string;
  targetDbName: string;
  targetCollectionName: string;
  options?: CopyOptions;
  /** `mcp` for an assistant's clone: its toast says where it came from. */
  origin?: 'user' | 'mcp';
}

export interface DatabaseExportRequest {
  dbName: string;
  dirPath: string;
  format: 'json' | 'csv';
  /** Only these collections; every one but `system.*` when absent. */
  collections?: string[];
  /** Told after each collection's file is written. */
  onCollectionDone?: () => void;
}

export interface DatabaseCopyRequest {
  sourceDbName: string;
  targetDbName: string;
  collections?: string[];
  /** Told each collection before it is copied, so the entry can mark it written. */
  onCollectionStart?: (collectionName: string) => void;
  /** Told after each collection is copied. */
  onCollectionDone?: () => void;
}

export interface DatabaseImportRequest {
  dbName: string;
  dirPath: string;
  format: ImportFormat;
  options?: ImportOptions;
  onCollectionStart?: (collectionName: string) => void;
}

/** What an import did: a duplicate that Insert Only skipped is no failure, and is named apart. */
function importedText(result: CollectionImportResult, collectionName: string): string {
  const { success, failed, duplicates } = result;
  const skipped = duplicates > 0 ? `, ${duplicates.toLocaleString()} skipped as duplicates` : '';
  const problems =
    failed > 0 ? `. ${failed.toLocaleString()} failed.${firstFailureText(result)}` : '';
  return `Imported ${success.toLocaleString()} document${success === 1 ? '' : 's'} into ${collectionName}${skipped}${problems}`;
}

export class TransferFeature {
  private readonly workerTargets: Pick<WorkerTargets, 'open'>;
  private readonly rows: RowReports;
  /** The worker bundle's path: the compiled sidecar, or the source entry in development. */
  private readonly workerPath: () => string;
  private readonly spawn: typeof createWorker;
  private readonly adminClients: Pick<AdminClients, 'acquire'>;
  private readonly exportService: Pick<ExportService, 'exportToCollection'>;
  private readonly importService: Pick<ImportService, 'importDatabase'>;

  constructor(deps: {
    workerTargets: Pick<WorkerTargets, 'open'>;
    rows: RowReports;
    workerPath: () => string;
    /** The in-process database transfers' clients. */
    adminClients: Pick<AdminClients, 'acquire'>;
    exportService: Pick<ExportService, 'exportToCollection'>;
    importService: Pick<ImportService, 'importDatabase'>;
    /** Starts the worker; `createWorker` outside tests. */
    spawn?: typeof createWorker;
  }) {
    this.workerTargets = deps.workerTargets;
    this.rows = deps.rows;
    this.workerPath = deps.workerPath;
    this.adminClients = deps.adminClients;
    this.exportService = deps.exportService;
    this.importService = deps.importService;
    this.spawn = deps.spawn ?? createWorker;
  }

  /** The row's progress at 99 at most: only the outer operation completes the row. */
  private readonly capped: Pick<OperationsModel, 'updateProgress'> = {
    updateProgress: (id, progress, description) =>
      this.rows.updateProgress(id, progress === null ? null : Math.min(progress, 99), description)
  };

  /** An admin client released as a cleanup; a stop closes it at once. */
  private async lease(connection: ConnectionData, context: FeatureContext): Promise<MongoClient> {
    const lease = await this.adminClients.acquire(connection, context.signal);
    context.registerResourceCleanup(() => lease.release());
    return lease.client;
  }

  /** One collection with its own cleanups, so tunnels close per collection. */
  private async scoped<T>(
    context: FeatureContext,
    operationId: string,
    run: (scoped: FeatureContext) => Promise<T>
  ): Promise<T> {
    const cleanups: (() => void | Promise<void>)[] = [];
    try {
      return await run({
        ...context,
        operationId,
        registerResourceCleanup: (cleanup) => {
          cleanups.push(cleanup);
        }
      });
    } finally {
      for (let cleanup = cleanups.pop(); cleanup; cleanup = cleanups.pop()) {
        await Promise.resolve()
          .then(cleanup)
          .catch(() => {});
      }
    }
  }

  /** Export each collection to a file; a stop ends it between or within collections. */
  async exportDatabase(
    connection: ConnectionData,
    request: DatabaseExportRequest,
    context: FeatureContext
  ): Promise<{ collectionsExported: number; total: number }> {
    const client = await this.lease(connection, context);
    const listed = await client.db(request.dbName).listCollections().toArray();
    // `system.*` (view definitions) is not importable.
    const exportable = listed.filter((info) => !info.name.startsWith('system.'));
    const collections = request.collections
      ? exportable.filter((info) => request.collections?.includes(info.name))
      : exportable;
    const total = collections.length;
    this.rows.updateProgress(context.operationId, 5, `Found ${total} collections to export`);
    let collectionsExported = 0;
    // The run's file names, without case: `Users` and `users` must not share a file.
    const taken = new Set<string>();
    for (let i = 0; i < total; i++) {
      context.signal.throwIfAborted();
      const collectionName = (collections[i] as { name: string }).name;
      this.rows.updateProgress(
        context.operationId,
        5 + Math.floor(((i + 1) / total) * 90),
        `Exporting ${collectionName} (${i + 1}/${total})...`
      );
      await this.scoped(context, `${context.operationId}-${collectionName}`, (scoped) =>
        this.exportCollection(
          connection,
          {
            dbName: request.dbName,
            collectionName,
            filePath: join(
              request.dirPath,
              `${fileNameOfCollection(collectionName, taken)}.${request.format}`
            ),
            format: request.format
          },
          scoped
        )
      );
      collectionsExported += 1;
      request.onCollectionDone?.();
    }
    this.rows.updateProgress(context.operationId, 99, `Exported ${total} collections`);
    return { collectionsExported, total };
  }

  /** Duplicate or clone a database: views recreated, collections copied, then indexes. */
  async duplicateDatabase(
    source: ConnectionData,
    target: ConnectionData,
    request: DatabaseCopyRequest,
    context: FeatureContext
  ): Promise<{ collectionsCopied: number; total: number; documentsRefused: number }> {
    const sourceClient = await this.lease(source, context);
    const targetClient = await this.lease(target, context);
    const sourceDb = sourceClient.db(request.sourceDbName);
    const targetDb = targetClient.db(request.targetDbName);
    const listed = await sourceDb.listCollections().toArray();
    // `system.views` cannot be written directly: recreating each view puts it on the target.
    const copyable = listed.filter((info) => !info.name.startsWith('system.'));
    const collections = (
      request.collections
        ? copyable.filter((info) => request.collections?.includes(info.name))
        : copyable
    ) as { name: string; options?: Document }[];
    const total = collections.length;
    this.rows.updateProgress(context.operationId, 5, `Found ${total} collections to copy`);
    let collectionsCopied = 0;
    let documentsRefused = 0;
    for (let i = 0; i < total; i++) {
      context.signal.throwIfAborted();
      const info = collections[i] as { name: string; options?: Document };
      this.rows.updateProgress(
        context.operationId,
        5 + Math.floor(((i + 1) / total) * 70),
        `Copying ${info.name} (${i + 1}/${total})...`
      );
      request.onCollectionStart?.(info.name);
      const view = viewDefinitionFrom(info);
      if (view) {
        // A view has no documents of its own; copying its rows would land an ordinary collection.
        await targetDb.createCollection(info.name, view);
      } else {
        // This creates the target with the source's options, empty collections too.
        const copied = await this.exportService.exportToCollection(
          sourceClient,
          request.sourceDbName,
          info.name,
          targetClient,
          request.targetDbName,
          info.name,
          this.capped,
          `${context.operationId}-${info.name}`,
          context.signal
        );
        documentsRefused += copied.failed;
        // The copy returns what it copied when a stop ends it; that collection is not done.
        context.signal.throwIfAborted();
      }
      collectionsCopied += 1;
      request.onCollectionDone?.();
    }
    this.rows.updateProgress(context.operationId, 80, 'Copying indexes...');
    for (let i = 0; i < total; i++) {
      context.signal.throwIfAborted();
      const info = collections[i] as { name: string; options?: Document };
      // A view has no indexes of its own, and `listIndexes` on one errors.
      if (viewDefinitionFrom(info)) continue;
      this.rows.updateProgress(
        context.operationId,
        80 + Math.floor(((i + 1) / total) * 15),
        `Copying indexes for ${info.name} (${i + 1}/${total})...`
      );
      const indexes = await sourceDb.collection(info.name).listIndexes().toArray();
      for (const index of indexes) {
        if (index.name === '_id_') continue;
        try {
          await targetDb
            .collection(info.name)
            .createIndex(index.key, createIndexOptionsFrom(index));
        } catch (error) {
          logger.warn(
            { collectionName: info.name, indexName: index.name, error: serializeError(error) },
            `Failed to create index ${index.name} on ${info.name}`
          );
        }
      }
    }
    this.rows.updateProgress(
      context.operationId,
      99,
      `Database duplication completed: ${total} collections and indexes copied`
    );
    return { collectionsCopied, total, documentsRefused };
  }

  /** Import every file of a directory on an admin client. */
  async importDatabase(
    connection: ConnectionData,
    request: DatabaseImportRequest,
    context: FeatureContext
  ) {
    const client = await this.lease(connection, context);
    return this.importService.importDatabase(
      client,
      request.dbName,
      request.dirPath,
      this.capped,
      context.operationId,
      request.format,
      request.options,
      context.signal,
      request.onCollectionStart
    );
  }

  /** Run the payload's worker under the operation's signal; tunnel closes are cleanups. */
  private async runWorker<T>(
    connections: readonly ConnectionData[],
    context: FeatureContext,
    payload: (targets: WorkerTarget[]) => WorkerData,
    label: string,
    onSuccess: (result: T) => void,
    onWritten?: (count: number, inFlight: boolean) => void,
    stopGraceMs?: number
  ): Promise<T> {
    // Read first, so a bundle path that was never set opens no tunnel.
    const workerPath = this.workerPath();
    const targets: WorkerTarget[] = [];
    for (const connection of connections) {
      const { target, close } = await this.workerTargets.open(connection, context.signal);
      context.registerResourceCleanup(close);
      targets.push(target);
    }
    context.signal.throwIfAborted();
    let failure: { error: string; details?: string } | undefined;
    // Removed when the worker ends: a database export shares one signal across its collections.
    let onAbort: (() => void) | undefined;
    try {
      return await this.spawn<T>({
        workerPath,
        workerData: payload(targets),
        // A stop terminates the worker; what it already wrote stays.
        onSpawn: (cancel) => {
          if (context.signal.aborted) cancel();
          else {
            onAbort = cancel;
            context.signal.addEventListener('abort', cancel, { once: true });
          }
        },
        // At most 99: only the outer operation completes the row.
        onProgress: (progress, description) => {
          this.rows.updateProgress(context.operationId, Math.min(progress, 99), description);
        },
        ...(onWritten ? { onWritten } : {}),
        ...(stopGraceMs === undefined ? {} : { stopGraceMs }),
        onSuccess: (result) => onSuccess(result as T),
        onError: (error, details) => {
          failure = details === undefined ? { error } : { error, details };
          logger.error(
            { operationId: context.operationId, error, details },
            `${label} worker error`
          );
        }
      });
    } catch (error) {
      if (failure?.details && !context.signal.aborted) {
        throw new Error(`${failure.error}: ${failure.details}`, { cause: error });
      }
      throw error;
    } finally {
      if (onAbort) context.signal.removeEventListener('abort', onAbort);
    }
  }

  /** The chosen name gets the whole file; a failure or a stop leaves none (`partFile.ts`). */
  exportCollection(
    connection: ConnectionData,
    request: ExportRequest,
    context: FeatureContext
  ): Promise<{ documentCount: number; droppedKeys?: string[] }> {
    const { dbName, collectionName, filePath, format, options } = request;
    return writeThroughPart(
      filePath,
      (part) =>
        this.runWorker(
          [connection],
          context,
          ([target]) => ({
            workerType: 'exportCollection',
            taskId: context.operationId,
            connection: target as WorkerTarget,
            dbName,
            collectionName,
            filePath: part,
            format,
            ...(options ? { options } : {})
          }),
          'Export',
          (result: { documentCount: number; droppedKeys?: string[] }) => {
            // Fields first seen late have no column, so the toast names them.
            const dropped = result.droppedKeys ?? [];
            this.rows.setOnSuccess(context.operationId, [
              {
                type: 'toast:show',
                payload: {
                  message:
                    dropped.length > 0
                      ? `Exported ${result.documentCount.toLocaleString()} documents from ${collectionName} to ${format.toUpperCase()}. ${dropped.length} field${dropped.length === 1 ? '' : 's'} appeared too late to be given a column and were not written: ${dropped.slice(0, 5).join(', ')}${dropped.length > 5 ? '…' : ''}`
                      : `Exported ${result.documentCount.toLocaleString()} documents from ${collectionName} to ${format.toUpperCase()}`,
                  level: dropped.length > 0 ? 'info' : 'success'
                }
              }
            ]);
            this.rows.updateProgress(
              context.operationId,
              99,
              `Export completed: ${result.documentCount} documents`
            );
          }
        ),
      context.signal
    );
  }

  importCollection(
    connection: ConnectionData,
    request: ImportRequest,
    context: FeatureContext
  ): Promise<CollectionImportResult> {
    const { dbName, collectionName, filePath, format, options } = request;
    return this.runWorker(
      [connection],
      context,
      ([target]) => ({
        workerType: 'importCollection',
        taskId: context.operationId,
        connection: target as WorkerTarget,
        dbName,
        collectionName,
        filePath,
        format,
        ...(options ? { options } : {})
      }),
      'Import',
      (result: CollectionImportResult) => {
        const events: Parameters<RowReports['setOnSuccess']>[1] = [
          {
            type: 'toast:show',
            payload: {
              message: importedText(result, collectionName),
              level: result.failed > 0 ? 'warning' : 'success'
            }
          },
          { type: 'connectionTree:invalidate' }
        ];
        if (result.isNewCollection) {
          events.push({
            type: 'navigate-to-collection',
            payload: { connectionId: connection.id, dbName, collectionName }
          });
        }
        this.rows.setOnSuccess(context.operationId, events);
        this.rows.updateProgress(
          context.operationId,
          99,
          `Import completed: ${result.success} succeeded, ${result.failed} failed`
        );
      }
    );
  }

  generate(
    connection: ConnectionData,
    request: GenerateRequest,
    context: FeatureContext
  ): Promise<{ generatedCount: number; duplicateCount?: number }> {
    const { dbName, collectionName, count, documentConfig, onWritten } = request;
    return this.runWorker(
      [connection],
      context,
      ([target]) => ({
        workerType: 'generateData',
        taskId: context.operationId,
        connection: target as WorkerTarget,
        dbName,
        collectionName,
        count,
        ...(documentConfig ? { documentConfig } : {})
      }),
      'Generate data',
      (result: { generatedCount: number; duplicateCount?: number }) => {
        // Skipped duplicates are reported, so the count is explainable.
        const duplicates = result.duplicateCount ?? 0;
        const skipped =
          duplicates > 0 ? ` — ${duplicates.toLocaleString()} skipped (duplicate key)` : '';
        this.rows.setOnSuccess(context.operationId, [
          {
            type: 'toast:show',
            payload: {
              message: `Generated ${result.generatedCount.toLocaleString()} documents in ${collectionName}${skipped}`,
              level: duplicates > 0 ? 'info' : 'success'
            }
          },
          { type: 'connectionTree:invalidate' }
        ]);
        this.rows.updateProgress(
          context.operationId,
          99,
          `Generation completed: ${result.generatedCount.toLocaleString()} documents${skipped}`
        );
      },
      onWritten,
      GENERATE_STOP_GRACE_MS
    );
  }

  copyCollection(
    source: ConnectionData,
    target: ConnectionData,
    request: CopyRequest,
    context: FeatureContext
  ): Promise<{ documentCount: number; skippedCount?: number; indexesCopied?: number }> {
    const { sourceDbName, sourceCollectionName, targetDbName, targetCollectionName, options } =
      request;
    return this.runWorker(
      [source, target],
      context,
      ([sourceTarget, targetTarget]) => ({
        workerType: 'copyCollection',
        taskId: context.operationId,
        sourceConnection: sourceTarget as WorkerTarget,
        targetConnection: targetTarget as WorkerTarget,
        sourceDbName,
        sourceCollectionName,
        targetDbName,
        targetCollectionName,
        ...(options ? { options } : {})
      }),
      'Copy',
      (result: { documentCount: number; skippedCount?: number }) => {
        // Documents the target refused, most often a duplicate `_id`.
        const skipped = Number(result.skippedCount ?? 0);
        // Not from the worker, whose `getTelemetry()` is an uninitialised stub.
        getTelemetry().track(TelemetryEvents.COLLECTION_COPIED, {
          cross_connection: source.id !== target.id,
          doc_count_bucket: docCountBucket(Number(result.documentCount ?? 0)),
          had_skipped: skipped > 0
        });
        const skippedMsg = skipped > 0 ? ` (${skipped.toLocaleString()} skipped)` : '';
        this.rows.setOnSuccess(context.operationId, [
          {
            type: 'toast:show',
            payload: {
              message: `Copied ${result.documentCount.toLocaleString()} documents to ${targetCollectionName}${skippedMsg}`,
              level: skipped > 0 ? 'info' : 'success',
              ...(request.origin === 'mcp' ? { source: 'mcp' as const } : {})
            }
          },
          { type: 'connectionTree:invalidate' },
          {
            type: 'navigate-to-collection',
            payload: {
              connectionId: target.id,
              dbName: targetDbName,
              collectionName: targetCollectionName
            }
          }
        ]);
        this.rows.updateProgress(
          context.operationId,
          99,
          `Copy completed: ${result.documentCount} documents${skippedMsg}`
        );
      }
    );
  }
}
