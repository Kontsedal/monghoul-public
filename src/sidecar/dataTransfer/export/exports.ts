import type { EjsonMode, JSONFormat } from '@shared/dataTransfer';
import { MONGODB_PROVIDER_ID } from '@shared/providers/providerTypes';
import type { SerializedMongoValue } from '@shared/types';
import { TRPCError } from '@trpc/server';
import z from 'zod';
import type { ConnectionData } from '../../connections/connectionsModel';
import { copiesOntoItself } from '../../connections/databaseTransfer';
import {
  assertNotWriteProtected,
  bypassWriteProtection
} from '../../connections/writeProtectionGuard';
import type { ApprovalBroker } from '../../mcp/approval/approvalContract';
import { mongoActivity } from '../../operations/activity/mongoTarget';
import { transferFacts } from '../../operations/activity/transferFacts';
import type { OperationLogsModel } from '../../operations/operationLogsModel';
import type { OperationsModel } from '../../operations/operationsModel';
import { runOuterOperation } from '../../operations/outerOperation';
import { logger, serializeError } from '../../platform/logger';
import type { ConnectionService } from '../../providers/mongodb/catalog/connectionService';
import type { MongoCatalogModel } from '../../providers/mongodb/catalog/mongoCatalogModel';
import { featureProfile, revisionOf } from '../../providers/mongodb/client/featureEntry';
import type {
  MongoFeatures,
  MongoStreamFeature,
  MongoTransferFeature
} from '../../providers/mongodb/mongodbFeatures';
import { ProfileNotFoundError } from '../../providers/providerUnavailable';
import { UNDER_REVIEW_TEXT } from '../../query/previewProcedures';
import { docCountBucket, durationBucket, getTelemetry, TelemetryEvents } from '../../telemetry';
import { procedure, requireFeatureProfile, router } from '../../trpc';
import type { WorkspaceModel } from '../../workspace/workspaceModel';
import { startCollectionCopy } from '../collectionCopyEntry';
import { type GrantRedeemer, redeemGrant } from '../grantedPaths';
import type { ExportOptions, ExportService } from './exportService';
import { writeThroughPart } from './partFile';
import type { QueryExportResult, QueryResultExportService } from './queryResultExportService';
import { exportRedisResult } from './redisResultExport';
import { exportLoadedRows, resultExportSourceSchema } from './resultExportSource';
import { exportSqlResult, sqlResultExportInput } from './sqlResultExport';

export interface ExportsDeps {
  connectionService: ConnectionService;
  exportService: ExportService;
  queryResultExportService: QueryResultExportService;
  operationsModel: OperationsModel;
  operationLogsModel: OperationLogsModel;
  workspaceModel: WorkspaceModel;
  /** The MongoDB features and the provider lookup the query export resolves through. */
  features: MongoFeatures;
  providerOf(connectionId: string): Promise<string | undefined>;
  /** The runtime's broker: a tab under an assistant's review is not exported. */
  approvalBroker: Pick<ApprovalBroker, 'findByTabId'>;
  /** A written collection: a copy's target listing turns stale. */
  catalog?: Pick<MongoCatalogModel, 'collectionWritten'>;
  /** The dialog grants the routes redeem for a path. */
  dialogGrants: GrantRedeemer;
  /**
   * A SQL profile's name and revision, for the log row of a SQL result's export, on any SQL
   * engine. A profile that is gone answers nothing.
   */
  sqlProfileOf?: (connectionId: string) => Promise<
    | {
        name: string;
        configRevision: number;
      }
    | undefined
  >;
  /** A Redis profile's name and revision, for a console export's log row. */
  redisProfileOf?: (
    connectionId: string
  ) => Promise<{ name: string; configRevision: number } | undefined>;
}

/** A transfer route's feature entry: the profile and its `transfer` feature, or NOT_FOUND. */
function transferEntry(deps: ExportsDeps, connectionId: string) {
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
 * A collection export: one outer operation, started without waiting, that the
 * `transfer` feature borrows. Its log hook writes one row for done, failed and cancelled.
 */
function startCollectionExport(
  deps: ExportsDeps,
  connection: ConnectionData,
  feature: MongoTransferFeature,
  params: {
    dbName: string;
    collectionName: string;
    filePath: string;
    operationId: string;
    format: 'csv' | 'json' | 'xlsx';
  },
  exportOptions: ExportOptions
) {
  const { operationsModel, operationLogsModel } = deps;
  let result: { documentCount: number } | undefined;
  // The row names the file, never its folder.
  const facts = transferFacts({ format: params.format, path: params.filePath });
  void runOuterOperation(
    operationsModel,
    {
      id: params.operationId,
      kind: 'export',
      title: `Export ${params.collectionName} to ${params.format.toUpperCase()}`,
      connectionId: connection.id,
      ...revisionOf(connection),
      progressDescription: 'Starting export...',
      determinate: true,
      quiet: false,
      onSuccess: [
        {
          type: 'toast:show',
          payload: {
            message: `Exported ${params.collectionName} to ${params.format.toUpperCase()}`,
            level: 'success'
          }
        }
      ],
      owner: { kind: 'user' },
      activity: {
        logs: operationLogsModel.owner,
        begin: mongoActivity(connection, {
          category: 'transfer',
          action: 'export',
          origin: 'user',
          source: 'sidebar',
          database: params.dbName,
          collection: params.collectionName
        }),
        finish: ({ status }) =>
          status === 'completed' && result
            ? {
                counts: { returned: String(result.documentCount) },
                transfer: facts
              }
            : status === 'cancelled'
              ? { transfer: facts }
              : {}
      },
      // The log row ends first; a log write that fails changes nothing here.
      log: async ({ status, durationMs, error }) => {
        if (status === 'completed' && result) {
          getTelemetry().track(TelemetryEvents.EXPORT_COMPLETED, {
            provider: MONGODB_PROVIDER_ID,
            format: params.format,
            doc_count_bucket: docCountBucket(result.documentCount),
            duration_bucket: durationBucket(durationMs)
          });
        } else if (status !== 'cancelled') {
          logger.error(
            {
              operationId: params.operationId,
              format: params.format,
              error: serializeError(error)
            },
            `${params.format.toUpperCase()} export failed`
          );
        }
      }
    },
    async (context) => {
      result = await feature.exportCollection(
        connection,
        { ...params, options: exportOptions },
        context
      );
      return result;
    }
  ).catch(() => {});
}

export function createExportRouter(deps: ExportsDeps) {
  const { queryResultExportService } = deps;
  /** Loaded rows written to the granted path, which gets a whole file or none. */
  const toGrantedFile = async (
    grant: string,
    write: (part: string) => Promise<QueryExportResult>
  ): Promise<QueryExportResult> => {
    const filePath = redeemGrant(deps.dialogGrants, grant, 'write');
    return { ...(await writeThroughPart(filePath, write)), filePath };
  };

  return router({
    exportToCSV: procedure
      .input(
        z.object({
          connectionId: z.string(),
          dbName: z.string(),
          collectionName: z.string(),
          grant: z.string(),
          operationId: z.string(),
          limit: z.number().optional(),
          filter: z.string().optional(),
          csvDelimiter: z.string().optional(),
          csvFlattenArrays: z.boolean().optional(),
          csvBom: z.boolean().optional(),
          csvEscapeFormulas: z.boolean().optional(),
          compress: z.boolean().optional()
        })
      )
      .mutation(async (req) => {
        const { connection, feature } = await transferEntry(deps, req.input.connectionId);
        const { connectionId, dbName, collectionName, grant, operationId, ...options } = req.input;
        const filePath = redeemGrant(deps.dialogGrants, grant, 'write');
        startCollectionExport(
          deps,
          connection,
          feature,
          { dbName, collectionName, filePath, operationId, format: 'csv' },
          options
        );
      }),

    exportToJSON: procedure
      .input(
        z.object({
          connectionId: z.string(),
          dbName: z.string(),
          collectionName: z.string(),
          grant: z.string(),
          operationId: z.string(),
          limit: z.number().optional(),
          filter: z.string().optional(),
          ejsonMode: z.enum(['canonical', 'relaxed']).optional(),
          jsonFormat: z.enum(['array', 'ndjson']).optional(),
          prettyPrint: z.boolean().optional(),
          compress: z.boolean().optional()
        })
      )
      .mutation(async (req) => {
        const { connection, feature } = await transferEntry(deps, req.input.connectionId);
        const { connectionId, dbName, collectionName, grant, operationId, ...options } = req.input;
        const filePath = redeemGrant(deps.dialogGrants, grant, 'write');
        startCollectionExport(
          deps,
          connection,
          feature,
          { dbName, collectionName, filePath, operationId, format: 'json' },
          options
        );
      }),

    exportToExcel: procedure
      .input(
        z.object({
          connectionId: z.string(),
          dbName: z.string(),
          collectionName: z.string(),
          grant: z.string(),
          operationId: z.string(),
          limit: z.number().optional(),
          filter: z.string().optional()
        })
      )
      .mutation(async (req) => {
        const { connection, feature } = await transferEntry(deps, req.input.connectionId);
        const { connectionId, dbName, collectionName, grant, operationId, ...options } = req.input;
        const filePath = redeemGrant(deps.dialogGrants, grant, 'write');
        startCollectionExport(
          deps,
          connection,
          feature,
          { dbName, collectionName, filePath, operationId, format: 'xlsx' },
          options
        );
      }),

    exportToCollection: procedure
      .input(
        z.object({
          sourceConnectionId: z.string(),
          sourceDbName: z.string(),
          sourceCollectionName: z.string(),
          targetConnectionId: z.string(),
          targetDbName: z.string(),
          targetCollectionName: z.string(),
          operationId: z.string(),
          limit: z.number().optional(),
          filter: z.string().optional(),
          writeMode: z.enum(['insert', 'upsert', 'insertOnly']).optional(),
          copyIndexes: z.boolean().optional(),
          bypassWriteProtection
        })
      )
      .mutation(async (req) => {
        const { input } = req;
        // Both profiles by ID, before any client, worker, tunnel or file.
        const { connection: sourceConnection, feature } = await transferEntry(
          deps,
          input.sourceConnectionId
        );
        const { connection: targetConnection } = await transferEntry(
          deps,
          input.targetConnectionId
        );
        if (
          copiesOntoItself(
            sourceConnection,
            targetConnection,
            `${input.sourceDbName}.${input.sourceCollectionName}`,
            `${input.targetDbName}.${input.targetCollectionName}`
          )
        ) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: 'Cannot copy a collection to itself'
          });
        }

        /*
         * The target, and only the target. A copy reads the source and writes the target, and
         * protecting a connection does not mean "nothing may be copied out of it": copying
         * production down to a scratch instance is a main use of this feature. The copy runs in a
         * worker thread on the raw driver, so the sandbox's write guard never sees it.
         */
        assertNotWriteProtected(
          targetConnection,
          'copy into collection',
          input.targetDbName,
          input.targetCollectionName,
          input.bypassWriteProtection
        );
        startCollectionCopy(deps, {
          source: sourceConnection,
          target: targetConnection,
          feature,
          operationId: input.operationId,
          request: {
            sourceDbName: input.sourceDbName,
            sourceCollectionName: input.sourceCollectionName,
            targetDbName: input.targetDbName,
            targetCollectionName: input.targetCollectionName,
            options: {
              limit: input.limit,
              filter: input.filter,
              writeMode: input.writeMode,
              copyIndexes: input.copyIndexes
            }
          },
          owner: { kind: 'user' }
        });
      }),

    // The export of loaded rows names its source, which the sidecar checks before it writes, and
    // leaves a history row: `resultExportSource.ts`.
    exportQueryResultToJSON: procedure
      .input(
        z.object({
          source: resultExportSourceSchema,
          data: z.any() as z.ZodType<SerializedMongoValue>,
          grant: z.string(),
          prettyPrint: z.boolean().optional()
        })
      )
      .mutation((req) =>
        exportLoadedRows(deps, req.input.source, 'json', () =>
          toGrantedFile(req.input.grant, (part) =>
            queryResultExportService.exportToJSON(req.input.data, part, {
              prettyPrint: req.input.prettyPrint
            })
          )
        )
      ),

    exportQueryResultToCSV: procedure
      .input(
        z.object({
          source: resultExportSourceSchema,
          data: z.any() as z.ZodType<SerializedMongoValue>,
          grant: z.string(),
          csvDelimiter: z.string().optional(),
          csvFlattenArrays: z.boolean().optional(),
          csvBom: z.boolean().optional(),
          csvEscapeFormulas: z.boolean().optional()
        })
      )
      .mutation((req) =>
        exportLoadedRows(deps, req.input.source, 'csv', () =>
          toGrantedFile(req.input.grant, (part) =>
            queryResultExportService.exportToCSV(req.input.data, part, {
              csvDelimiter: req.input.csvDelimiter,
              csvFlattenArrays: req.input.csvFlattenArrays,
              csvBom: req.input.csvBom,
              csvEscapeFormulas: req.input.csvEscapeFormulas
            })
          )
        )
      ),

    /**
     * A PostgreSQL draft's loaded result: the sidecar reads it by the
     * draft and its operation, and never takes rows from the window.
     */
    exportSqlResult: procedure.input(sqlResultExportInput).mutation((req) => {
      return exportSqlResult(
        {
          workspaceModel: deps.workspaceModel,
          operationLogsModel: deps.operationLogsModel,
          profileOf: async (id) => deps.sqlProfileOf?.(id)
        },
        req.input,
        () => redeemGrant(deps.dialogGrants, req.input.grant, 'write')
      );
    }),

    /**
     * A Redis console's stored result: the sidecar reads the
     * stored reply by the console and its operation, and never runs the command again.
     */
    exportRedisResult: procedure.input(sqlResultExportInput).mutation((req) => {
      return exportRedisResult(
        {
          workspaceModel: deps.workspaceModel,
          operationLogsModel: deps.operationLogsModel,
          profileOf: async (id) => deps.redisProfileOf?.(id)
        },
        req.input,
        () => redeemGrant(deps.dialogGrants, req.input.grant, 'write')
      );
    }),

    exportQueryResultToExcel: procedure
      .input(
        z.object({
          source: resultExportSourceSchema,
          data: z.any() as z.ZodType<SerializedMongoValue>,
          grant: z.string(),
          csvFlattenArrays: z.boolean().optional()
        })
      )
      .mutation((req) => {
        return exportLoadedRows(deps, req.input.source, 'xlsx', () =>
          toGrantedFile(req.input.grant, (part) =>
            queryResultExportService.exportToExcel(req.input.data, part, {
              csvFlattenArrays: req.input.csvFlattenArrays
            })
          )
        );
      }),

    /**
     * Stream export of an arbitrary query. It re-runs the tab's saved code on the sidecar,
     * ignores `.limit()` / `.skip()` and outer `$limit` / `$skip` aggregation stages, and writes
     * every document directly to disk. It reports progress through the operations bus.
     */
    exportQuery: procedure
      .input(
        z.object({
          tabId: z.string(),
          format: z.enum(['json', 'csv', 'xlsx']),
          grant: z.string(),
          operationId: z.string(),
          ejsonMode: z.enum(['canonical', 'relaxed']).optional(),
          jsonFormat: z.enum(['array', 'ndjson']).optional(),
          prettyPrint: z.boolean().optional(),
          csvDelimiter: z.string().optional(),
          csvFlattenArrays: z.boolean().optional(),
          csvBom: z.boolean().optional(),
          csvEscapeFormulas: z.boolean().optional(),
          compress: z.boolean().optional()
        })
      )
      .mutation(async (req) => {
        const tab = await deps.workspaceModel.getTab(req.input.tabId);
        if (tab?.type !== 'query') {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: `Query tab ${req.input.tabId} not found`
          });
        }
        // An assistant's query under review runs only through its claim, as `tab.execute`
        // refuses a Run: an export here would run code nobody approved.
        if (deps.approvalBroker.findByTabId(tab.id)?.status === 'pending') {
          throw new TRPCError({ code: 'FORBIDDEN', message: UNDER_REVIEW_TEXT });
        }
        const { connection, feature } = await featureProfile(
          deps,
          tab.connectionId,
          'stream'
        ).catch((error: unknown) => {
          if (error instanceof ProfileNotFoundError) {
            throw new TRPCError({ code: 'NOT_FOUND', message: error.message, cause: error });
          }
          throw error;
        });
        const { grant, ...input } = req.input;
        const filePath = redeemGrant(deps.dialogGrants, grant, 'write');
        startQueryStreamExport(deps, connection, feature, tab, { ...input, filePath });
      })
  });
}

/**
 * The query export. The route owns one outer operation with the
 * caller's operation ID, the title and toasts, the connection and the revision. The feature's
 * handle closes in a registered cleanup on every exit, and the outer operation writes one log row
 * for done, failed and cancelled. The route answers at once; the export runs on.
 */
function startQueryStreamExport(
  deps: ExportsDeps,
  connection: ConnectionData,
  feature: MongoStreamFeature,
  tab: { id: string; code: string; dbName: string; readPreference?: string; title?: string },
  input: {
    operationId: string;
    format: 'csv' | 'json' | 'xlsx';
    filePath: string;
    ejsonMode?: EjsonMode;
    jsonFormat?: JSONFormat;
    prettyPrint?: boolean;
    csvDelimiter?: string;
    csvFlattenArrays?: boolean;
    csvBom?: boolean;
    csvEscapeFormulas?: boolean;
    compress?: boolean;
  }
) {
  const { exportService, operationsModel, operationLogsModel } = deps;
  // A CSV with tabs is a TSV file: its title and toast say so.
  const label =
    input.format === 'csv' && input.csvDelimiter === '\t' ? 'TSV' : input.format.toUpperCase();
  let documentCount: number | undefined;

  void runOuterOperation(
    operationsModel,
    {
      id: input.operationId,
      kind: 'export',
      title: `Export query results to ${label}`,
      connectionId: connection.id,
      ...revisionOf(connection),
      progressDescription: 'Starting export…',
      determinate: true,
      // A background run: its cancel and failure toasts are the user's only report.
      quiet: false,
      onSuccess: [
        {
          type: 'toast:show',
          payload: { message: `Export to ${label} completed`, level: 'success' }
        }
      ],
      owner: { kind: 'user' },
      activity: {
        logs: operationLogsModel.owner,
        begin: mongoActivity(connection, {
          category: 'transfer',
          action: 'export',
          origin: 'user',
          source: 'tab',
          database: tab.dbName
        }),
        finish: ({ status }) =>
          status === 'completed'
            ? {
                ...(documentCount === undefined
                  ? {}
                  : { counts: { returned: String(documentCount) } }),
                transfer: transferFacts({ format: input.format, path: input.filePath })
              }
            : {}
      }
    },
    async (context) => {
      // From the start, so the duration counts the connect and the code run.
      const startedAt = Date.now();
      const stream = await feature.open(
        connection,
        {
          database: tab.dbName,
          code: tab.code,
          ...(tab.readPreference ? { readPreference: tab.readPreference } : {})
        },
        context
      );
      context.registerResourceCleanup(() => stream.close());
      const result = await exportService.exportQueryStream({
        stream,
        format: input.format,
        filePath: input.filePath,
        operationId: input.operationId,
        operationsModel,
        signal: context.signal,
        options: {
          ejsonMode: input.ejsonMode,
          jsonFormat: input.jsonFormat,
          prettyPrint: input.prettyPrint,
          csvDelimiter: input.csvDelimiter,
          csvFlattenArrays: input.csvFlattenArrays,
          csvBom: input.csvBom,
          csvEscapeFormulas: input.csvEscapeFormulas,
          compress: input.compress
        }
      });
      documentCount = result.documentCount;
      getTelemetry().track(TelemetryEvents.EXPORT_COMPLETED, {
        provider: MONGODB_PROVIDER_ID,
        format: input.format,
        doc_count_bucket: docCountBucket(result.documentCount),
        duration_bucket: durationBucket(Date.now() - startedAt)
      });
      return result;
    }
  ).catch((error: unknown) => {
    // The outer operation settled the row and wrote the log row. This keeps the rejection from
    // escaping and puts a failure in the file log.
    if (error instanceof Error && error.message === 'Operation cancelled') return;
    logger.error(
      { operationId: input.operationId, format: input.format, error: serializeError(error) },
      `${label} query stream export failed`
    );
  });
}
