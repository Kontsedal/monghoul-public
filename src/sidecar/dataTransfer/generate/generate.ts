import { MONGODB_PROVIDER_ID } from '@shared/providers/providerTypes';
import { TRPCError } from '@trpc/server';
import z from 'zod';
import type { ConnectionData } from '../../connections/connectionsModel';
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
import { documentConfigSchema } from '../../schema/schemas';
import { docCountBucket, getTelemetry, TelemetryEvents } from '../../telemetry';
import { procedure, requireFeatureProfile, router } from '../../trpc';
import type { GenerateOptions, GenerateService } from './generateService';

export interface GenerateDeps {
  connectionService: ConnectionService;
  generateService: GenerateService;
  operationsModel: OperationsModel;
  /** The `transfer` `generate` log row of each run. */
  operationLogsModel: Pick<OperationLogsModel, 'owner'>;
  /** A written collection: its schema may have changed, and its list. */
  catalog?: Pick<MongoCatalogModel, 'collectionWritten'>;
  /** The MongoDB features and the provider lookup a transfer resolves through. */
  features: FeatureEntryDeps['features'];
  providerOf: FeatureEntryDeps['providerOf'];
}

/**
 * A data generation: one outer operation, started without waiting, that the
 * `transfer` feature borrows. It writes one `transfer` `generate` log row from the sidebar, as a
 * SQL generation does, and marks the collection written on every outcome: a failed or stopped
 * run may have created it.
 *
 * A stopped or failed run keeps the documents it wrote, so its row names the count the worker
 * reported as acknowledged. A batch sent with no answer when the run ended may or may not be
 * saved: the row's write outcome is then `unknown`.
 */
function startGeneration(
  deps: GenerateDeps,
  connection: ConnectionData,
  feature: MongoTransferFeature,
  params: { dbName: string; collectionName: string; operationId: string; count: number },
  generateOptions: GenerateOptions
) {
  let result: { generatedCount: number; duplicateCount?: number } | undefined;
  const written = { count: 0, inFlight: false };
  void runOuterOperation(
    deps.operationsModel,
    {
      id: params.operationId,
      kind: 'generate',
      title: `Generate ${params.count.toLocaleString()} documents in ${params.collectionName}`,
      connectionId: connection.id,
      ...revisionOf(connection),
      progressDescription: 'Starting data generation...',
      determinate: true,
      quiet: false,
      onSuccess: [
        {
          type: 'toast:show',
          payload: {
            message: `Generated ${params.count.toLocaleString()} documents in ${params.collectionName}`,
            level: 'success'
          }
        },
        { type: 'connectionTree:invalidate' }
      ],
      owner: { kind: 'user' },
      activity: {
        logs: deps.operationLogsModel.owner,
        begin: mongoActivity(connection, {
          category: 'transfer',
          action: 'generate',
          origin: 'user',
          source: 'sidebar',
          database: params.dbName,
          collection: params.collectionName
        }),
        // A skipped duplicate is named, as in the toast; documents written before a stop stay.
        finish: ({ status }) =>
          status === 'completed' && result
            ? {
                counts: { affected: String(result.generatedCount) },
                ...(result.duplicateCount
                  ? { transfer: transferFacts({ duplicates: result.duplicateCount }) }
                  : {})
              }
            : {
                counts: { affected: String(written.count) },
                ...(written.inFlight ? { writeOutcome: 'unknown' as const } : {})
              }
      },
      log: ({ status, error }) => {
        void deps.catalog
          ?.collectionWritten({
            connectionId: connection.id,
            dbName: params.dbName,
            collectionName: params.collectionName
          })
          .catch(() => {});
        if (status === 'completed') {
          getTelemetry().track(TelemetryEvents.DATA_GENERATED, {
            provider: MONGODB_PROVIDER_ID,
            doc_count_bucket: docCountBucket(params.count)
          });
        } else if (status === 'failed') {
          logger.error(
            { operationId: params.operationId, error: serializeError(error) },
            'Data generation failed'
          );
        }
      }
    },
    async (context) => {
      result = await feature.generate(
        connection,
        {
          dbName: params.dbName,
          collectionName: params.collectionName,
          count: generateOptions.count,
          ...(generateOptions.documentConfig
            ? { documentConfig: generateOptions.documentConfig }
            : {}),
          onWritten: (count, inFlight) => {
            written.count = count;
            written.inFlight = inFlight;
          }
        },
        context
      );
      return result;
    }
  ).catch(() => {});
}

export function createGenerateRouter(deps: GenerateDeps) {
  const { connectionService, generateService } = deps;

  return router({
    generateDataV2: procedure
      .input(
        z.object({
          connectionId: z.string(),
          dbName: z.string(),
          collectionName: z.string(),
          operationId: z.string(),
          count: z.number().int().min(1).max(100000),
          documentConfig: documentConfigSchema
        })
      )
      .mutation(async (req) => {
        const { connection, feature } = await requireFeatureProfile(
          { features: deps.features, providerOf: deps.providerOf, connectionService },
          req.input.connectionId,
          'transfer'
        );
        const { dbName, collectionName, operationId, documentConfig, count } = req.input;
        startGeneration(
          deps,
          connection,
          feature,
          { dbName, collectionName, operationId, count },
          { count, documentConfig }
        );
      }),

    generatePreviewV2: procedure
      .input(z.object({ count: z.number().min(1).max(100), documentConfig: documentConfigSchema }))
      .mutation(async (req) => {
        try {
          // Async because faker is loaded on demand — see `GenerateService.generatePreview`.
          const documents = await generateService.generatePreview(
            req.input.documentConfig,
            req.input.count
          );
          return { success: true, documents, count: documents.length };
        } catch (error) {
          logger.error({ error: serializeError(error) }, 'Preview generation failed');
          throw new TRPCError({
            code: 'INTERNAL_SERVER_ERROR',
            message: `Failed to generate preview: ${(error as Error).message}`
          });
        }
      })
  });
}
