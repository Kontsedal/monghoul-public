import { MONGODB_PROVIDER_ID } from '@shared/providers/providerTypes';
import type { WriteProtectionInput } from '@shared/writeProtection';
import z from 'zod';
import type { ConnectionData } from '../../connections/connectionsModel';
import {
  assertNotWriteProtected,
  bypassWriteProtection
} from '../../connections/writeProtectionGuard';
import { mongoActivity } from '../../operations/activity/mongoTarget';
import { transferFacts } from '../../operations/activity/transferFacts';
import type { OperationLogsModel } from '../../operations/operationLogsModel';
import type { OperationsModel } from '../../operations/operationsModel';
import { runOuterOperation } from '../../operations/outerOperation';
import { logger, serializeError } from '../../platform/logger';
import type { ConnectionService } from '../../providers/mongodb/catalog/connectionService';
import type { MongoCatalogModel } from '../../providers/mongodb/catalog/mongoCatalogModel';
import { type FeatureEntryDeps, revisionOf } from '../../providers/mongodb/client/featureEntry';
import type { MongoTransferFeature } from '../../providers/mongodb/mongodbFeatures';
import {
  docCountBucket,
  durationBucket,
  errorCategory,
  getTelemetry,
  TelemetryEvents
} from '../../telemetry';
import { procedure, requireFeatureProfile, router } from '../../trpc';
import { type GrantRedeemer, redeemGrant } from '../grantedPaths';
import { type ImportOptions, importOptionsSchema } from '../workers/workerProtocol';
import { type DatabaseImportResult, listImportFiles } from './importService';

export interface ImportsDeps {
  connectionService: ConnectionService;
  operationsModel: OperationsModel;
  operationLogsModel: OperationLogsModel;
  /** A written collection: its schema may have changed, and its list. */
  catalog?: Pick<MongoCatalogModel, 'collectionWritten'>;
  /** The MongoDB features and the provider lookup a transfer resolves through. */
  features: FeatureEntryDeps['features'];
  providerOf: FeatureEntryDeps['providerOf'];
  /** The dialog grants the routes redeem for a path. */
  dialogGrants: GrantRedeemer;
}

/** A transfer route's feature entry: the profile and its `transfer` feature, or NOT_FOUND. */
function transferEntry(deps: ImportsDeps, connectionId: string) {
  return requireFeatureProfile(
    {
      features: deps.features,
      providerOf: deps.providerOf,
      connectionService: deps.connectionService
    },
    connectionId,
    'transfer'
  );
}

/**
 * A collection import: one outer operation, started without waiting, that the
 * `transfer` feature borrows. Its log hook writes one row for done, failed and cancelled, and
 * marks the collection written on every outcome: a failed or stopped import may have created it.
 */
function startCollectionImport(
  deps: ImportsDeps,
  connection: ConnectionData,
  feature: MongoTransferFeature,
  params: {
    dbName: string;
    collectionName: string;
    filePath: string;
    operationId: string;
    format: 'json' | 'csv' | 'xlsx';
  },
  importOptions: ImportOptions
) {
  const { operationsModel, operationLogsModel } = deps;
  let result: { success: number; failed: number; duplicates?: number } | undefined;
  void runOuterOperation(
    operationsModel,
    {
      id: params.operationId,
      kind: 'import',
      title: `Import to ${params.collectionName}`,
      connectionId: connection.id,
      ...revisionOf(connection),
      progressDescription: 'Starting import...',
      determinate: true,
      quiet: false,
      owner: { kind: 'user' },
      activity: {
        logs: operationLogsModel.owner,
        begin: mongoActivity(connection, {
          category: 'transfer',
          action: 'import',
          origin: 'user',
          source: 'sidebar',
          database: params.dbName,
          collection: params.collectionName
        }),
        // Documents the worker already inserted stay in the collection after a stop: the row
        // says the run was cut short rather than pretending it failed or finished.
        finish: ({ status }) =>
          status === 'completed' && result
            ? {
                counts: { affected: String(result.success) },
                transfer: transferFacts({
                  format: params.format,
                  path: params.filePath,
                  failed: result.failed,
                  ...(result.duplicates ? { duplicates: result.duplicates } : {})
                })
              }
            : status === 'cancelled'
              ? { transfer: transferFacts({ format: params.format, path: params.filePath }) }
              : {}
      },
      log: async ({ status, durationMs, error }) => {
        void deps.catalog
          ?.collectionWritten({
            connectionId: connection.id,
            dbName: params.dbName,
            collectionName: params.collectionName
          })
          .catch(() => {});
        if (status === 'completed' && result) {
          getTelemetry().track(TelemetryEvents.IMPORT_COMPLETED, {
            provider: MONGODB_PROVIDER_ID,
            format: params.format,
            doc_count_bucket: docCountBucket(result.success),
            duration_bucket: durationBucket(durationMs)
          });
        } else if (status !== 'cancelled') {
          const message = error instanceof Error ? error.message : String(error);
          logger.error(
            {
              operationId: params.operationId,
              format: params.format,
              error: serializeError(error)
            },
            `${params.format.toUpperCase()} import failed`
          );
          // A format that fails shows only here: counting successes alone hides it.
          getTelemetry().track(TelemetryEvents.IMPORT_FAILED, {
            provider: MONGODB_PROVIDER_ID,
            format: params.format,
            error_category: errorCategory(message)
          });
        }
      }
    },
    async (context) => {
      result = await feature.importCollection(
        connection,
        { ...params, options: importOptions },
        context
      );
      return result;
    }
  ).catch(() => {});
}

/**
 * A `drop-insert` import deletes every document in the target before it writes one, which is
 * the one destructive data path that does not go through the query path's scan or the
 * connection tree's administration guard. The other two strategies only add or overwrite by
 * `_id`, so they are left to the ordinary write path.
 *
 * `collectionName` is undefined for a whole-directory import: it targets every collection in
 * the database, so the broader question is the right one to ask.
 */
function assertImportNotProtected(
  connection: { name: string; writeProtection?: WriteProtectionInput },
  input: {
    dbName: string;
    collectionName?: string;
    writeStrategy?: string;
    bypassWriteProtection?: boolean;
  }
): void {
  if (input.writeStrategy !== 'drop-insert') return;
  assertNotWriteProtected(
    connection,
    'drop-then-insert import',
    input.dbName,
    input.collectionName,
    input.bypassWriteProtection
  );
}

/** What a database import did, with its first problem when it had one. */
function databaseImportToast(result: DatabaseImportResult, dbName: string) {
  const { collections, filesFailed, totalFailed, duplicates } = result;
  const parts = [
    `Imported ${collections} collection${collections === 1 ? '' : 's'} into database ${dbName}`
  ];
  if (duplicates > 0) {
    parts.push(`${duplicates.toLocaleString('en-US')} documents skipped as duplicates`);
  }
  if (filesFailed > 0) {
    parts.push(
      `${filesFailed} file${filesFailed === 1 ? '' : 's'} could not be imported to the end`
    );
  }
  if (totalFailed > 0) parts.push(`${totalFailed.toLocaleString('en-US')} documents failed`);
  if (result.firstError) parts.push(`First error: ${result.firstError}`);
  const level = filesFailed > 0 || totalFailed > 0 ? ('warning' as const) : ('success' as const);
  return { message: parts.join('. '), level };
}

export function createImportRouter(deps: ImportsDeps) {
  const { operationsModel, operationLogsModel } = deps;

  return router({
    importFromJSON: procedure
      .input(
        z.object({
          connectionId: z.string(),
          dbName: z.string(),
          collectionName: z.string(),
          grant: z.string(),
          operationId: z.string(),
          writeStrategy: z.enum(['insert', 'upsert', 'drop-insert']).optional(),
          stopOnError: z.boolean().optional(),
          typeInference: z.boolean().optional(),
          bypassWriteProtection
        })
      )
      .mutation(async (req) => {
        const { connection, feature } = await transferEntry(deps, req.input.connectionId);
        assertImportNotProtected(connection, req.input);
        const {
          connectionId,
          dbName,
          collectionName,
          grant,
          operationId,
          bypassWriteProtection: _bypass,
          ...options
        } = req.input;
        const filePath = redeemGrant(deps.dialogGrants, grant, 'read');
        startCollectionImport(
          deps,
          connection,
          feature,
          { dbName, collectionName, filePath, operationId, format: 'json' },
          options
        );
      }),

    importFromCSV: procedure
      .input(
        z.object({
          connectionId: z.string(),
          dbName: z.string(),
          collectionName: z.string(),
          grant: z.string(),
          operationId: z.string(),
          writeStrategy: z.enum(['insert', 'upsert', 'drop-insert']).optional(),
          stopOnError: z.boolean().optional(),
          typeInference: z.boolean().optional(),
          csvDelimiter: z.string().optional(),
          csvHasHeader: z.boolean().optional(),
          columnMapping: z.record(z.string(), z.string()).optional(),
          typeMapping: importOptionsSchema.shape.typeMapping,
          bypassWriteProtection
        })
      )
      .mutation(async (req) => {
        const { connection, feature } = await transferEntry(deps, req.input.connectionId);
        assertImportNotProtected(connection, req.input);
        const {
          connectionId,
          dbName,
          collectionName,
          grant,
          operationId,
          bypassWriteProtection: _bypass,
          ...options
        } = req.input;
        const filePath = redeemGrant(deps.dialogGrants, grant, 'read');
        startCollectionImport(
          deps,
          connection,
          feature,
          { dbName, collectionName, filePath, operationId, format: 'csv' },
          options
        );
      }),

    importFromExcel: procedure
      .input(
        z.object({
          connectionId: z.string(),
          dbName: z.string(),
          collectionName: z.string(),
          grant: z.string(),
          operationId: z.string(),
          writeStrategy: z.enum(['insert', 'upsert', 'drop-insert']).optional(),
          stopOnError: z.boolean().optional(),
          typeInference: z.boolean().optional(),
          bypassWriteProtection
        })
      )
      .mutation(async (req) => {
        const { connection, feature } = await transferEntry(deps, req.input.connectionId);
        assertImportNotProtected(connection, req.input);
        const {
          connectionId,
          dbName,
          collectionName,
          grant,
          operationId,
          bypassWriteProtection: _bypass,
          ...options
        } = req.input;
        const filePath = redeemGrant(deps.dialogGrants, grant, 'read');
        startCollectionImport(
          deps,
          connection,
          feature,
          { dbName, collectionName, filePath, operationId, format: 'xlsx' },
          options
        );
      }),

    scanDirectory: procedure
      .input(
        z.object({
          grant: z.string(),
          format: z.enum(['json', 'csv', 'excel'])
        })
      )
      .query(async (req) => {
        // A refused grant fails the scan; an unreadable directory still answers no files.
        const dirPath = redeemGrant(deps.dialogGrants, req.input.grant, 'directory');
        try {
          const files = (await listImportFiles(dirPath, req.input.format)).map((file) => file.name);
          return { count: files.length, files };
        } catch {
          return { count: 0, files: [] };
        }
      }),

    importDatabase: procedure
      .input(
        z.object({
          connectionId: z.string(),
          dbName: z.string(),
          grant: z.string(),
          operationId: z.string(),
          format: z.enum(['json', 'csv', 'excel']),
          writeStrategy: z.enum(['insert', 'upsert', 'drop-insert']).optional(),
          stopOnError: z.boolean().optional(),
          typeInference: z.boolean().optional(),
          csvDelimiter: z.string().optional(),
          csvHasHeader: z.boolean().optional(),
          bypassWriteProtection
        })
      )
      .mutation(async (req) => {
        const { input } = req;
        const { connection, feature } = await transferEntry(deps, input.connectionId);
        assertImportNotProtected(connection, input);
        const dirPath = redeemGrant(deps.dialogGrants, input.grant, 'directory');
        const started: string[] = [];
        let result: DatabaseImportResult | undefined;
        void runOuterOperation(
          operationsModel,
          {
            id: input.operationId,
            kind: 'import',
            title: `Import database ${input.dbName}`,
            connectionId: connection.id,
            ...revisionOf(connection),
            progressDescription: 'Starting database import...',
            determinate: true,
            quiet: false,
            owner: { kind: 'user' },
            activity: {
              logs: operationLogsModel.owner,
              begin: mongoActivity(connection, {
                category: 'transfer',
                action: 'import',
                origin: 'user',
                source: 'sidebar',
                database: input.dbName
              }),
              // Collections imported before a stop stay; the row says the run was cut short.
              finish: ({ status }) =>
                status === 'completed' && result
                  ? {
                      counts: { affected: String(result.totalSuccess) },
                      transfer: transferFacts({
                        format: input.format,
                        path: dirPath,
                        collections: result.collections,
                        failed: result.totalFailed,
                        ...(result.duplicates ? { duplicates: result.duplicates } : {})
                      })
                    }
                  : status === 'cancelled'
                    ? { transfer: transferFacts({ format: input.format, path: dirPath }) }
                    : {}
            },
            log: ({ status, error }) => {
              // Every collection the run started may exist now.
              for (const collectionName of started) {
                void deps.catalog
                  ?.collectionWritten({
                    connectionId: connection.id,
                    dbName: input.dbName,
                    collectionName
                  })
                  .catch(() => {});
              }
              if (status === 'failed') {
                logger.error(
                  { operationId: input.operationId, error: serializeError(error) },
                  'Database import failed'
                );
              }
            }
          },
          async (context) => {
            result = await feature.importDatabase(
              connection,
              {
                dbName: input.dbName,
                dirPath: dirPath,
                format: input.format,
                options: {
                  writeStrategy: input.writeStrategy,
                  stopOnError: input.stopOnError,
                  typeInference: input.typeInference,
                  csvDelimiter: input.csvDelimiter,
                  csvHasHeader: input.csvHasHeader
                },
                onCollectionStart: (collectionName) => {
                  started.push(collectionName);
                }
              },
              context
            );
            operationsModel.setOnSuccess(context.operationId, [
              {
                type: 'toast:show',
                payload: databaseImportToast(result, input.dbName)
              },
              { type: 'connectionTree:invalidate' }
            ]);
            return result;
          }
        ).catch(() => {});
      })
  });
}
