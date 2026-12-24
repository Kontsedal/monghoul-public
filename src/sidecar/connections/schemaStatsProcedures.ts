import { MONGO_SCHEMA_MAX_DOCUMENTS } from '@shared/providers/mongodb/mongodbLimits';
import { TRPCError } from '@trpc/server';
import z from 'zod';
import type { OperationsModel } from '../operations/operationsModel';
import { runOuterOperation } from '../operations/outerOperation';
import {
  type FeatureEntryDeps,
  featureProfile,
  revisionOf
} from '../providers/mongodb/client/featureEntry';
import type { MongoFeatures } from '../providers/mongodb/mongodbFeatures';
import { SchemaSkippedError } from '../providers/mongodb/schema/schemaService';
import { ProfileNotFoundError } from '../providers/providerUnavailable';
import { procedure } from '../trpc';

export interface SchemaStatsDeps extends FeatureEntryDeps {
  operationsModel: OperationsModel;
}

const USER = { kind: 'user' } as const;

/** The not-found answer the other `connectionTree` procedures give. */
function notFound(error: unknown): never {
  if (error instanceof ProfileNotFoundError) {
    throw new TRPCError({ code: 'NOT_FOUND', message: error.message, cause: error });
  }
  throw error;
}

/**
 * The schema analysis, the sizes and the replica set status. Each resolves its
 * feature before any client work, then runs through the outer operation with the
 * connection, the configuration revision and a user owner, so a Cancel, a disconnect, a delete or
 * an edit of the client stops it. Two reads register no operation: a background analysis
 * and the replica set status, which takes the request's signal.
 *
 * The caller merges these into the `connectionTree.*` namespace.
 */
export function createSchemaStatsProcedures(deps: SchemaStatsDeps) {
  const { operationsModel } = deps;

  const resolve = <K extends keyof MongoFeatures>(connectionId: string, name: K) =>
    featureProfile(deps, connectionId, name).catch(notFound);

  return {
    analyzeSchema: procedure
      .input(
        z.object({
          connectionId: z.string(),
          dbName: z.string(),
          collectionName: z.string(),
          sampleSize: z.number().int().min(1).max(MONGO_SCHEMA_MAX_DOCUMENTS).default(100),
          operationId: z.string().optional(),
          // The tab that asked for the analysis, when one did, so closing it stops the
          // analysis the same way the footer's Cancel does (`OperationsModel.stopByTabId`).
          tabId: z.string().optional(),
          // Who asked. `editor` is the query tab, which analyzes on its own when a referenced
          // collection has no schema or an old one; those runs also set `background`.
          origin: z.enum(['modal', 'editor']).default('modal'),
          background: z.boolean().optional()
        })
      )
      .mutation(async ({ input }) => {
        const { connection, feature } = await resolve(input.connectionId, 'schema');
        const request = {
          sampleSize: input.sampleSize,
          origin: input.origin,
          ...(input.background ? { background: true } : {})
        };
        const { dbName, collectionName, operationId } = input;
        try {
          if (!operationId) {
            return await feature.analyzeSchema(connection, dbName, collectionName, request);
          }
          return await runOuterOperation(
            operationsModel,
            {
              id: operationId,
              kind: 'schemaAnalysis',
              // Named after its target: the editor's schema banner registers one of these per
              // referenced collection, so several can sit in the footer at once.
              title: `Schema analysis: ${dbName}.${collectionName}`,
              connectionId: connection.id,
              ...revisionOf(connection),
              ...(input.tabId ? { tabId: input.tabId } : {}),
              progressDescription: 'Starting schema analysis...',
              determinate: true,
              // The footer shows the cancel toast. The modal and the query tab show a failure
              // themselves.
              quiet: false,
              failureToast: false,
              onSuccess: [
                {
                  type: 'toast:show',
                  payload: {
                    message: `Schema analysis completed for ${collectionName}`,
                    level: 'success'
                  }
                },
                { type: 'connectionTree:invalidate' }
              ],
              owner: USER
            },
            (context) => feature.analyzeSchema(connection, dbName, collectionName, request, context)
          );
        } catch (error) {
          const message = (error as Error)?.message;
          if (message === 'Schema analysis cancelled' || message === 'Operation cancelled') {
            throw new TRPCError({
              code: 'PRECONDITION_FAILED',
              message: 'Schema analysis cancelled'
            });
          }
          if (message === 'No documents found in collection') {
            throw new TRPCError({ code: 'NOT_FOUND', message: 'No documents found in collection' });
          }
          if (error instanceof SchemaSkippedError) {
            throw new TRPCError({ code: 'TOO_MANY_REQUESTS', message: error.message });
          }
          throw error;
        }
      }),

    calculateDbSize: procedure
      .input(z.object({ connectionId: z.string(), dbName: z.string() }))
      .mutation(async ({ input }) => {
        const { connection, feature } = await resolve(input.connectionId, 'stats');
        return runOuterOperation(
          operationsModel,
          {
            kind: 'stats',
            title: `Calculating size: ${input.dbName}`,
            connectionId: connection.id,
            ...revisionOf(connection),
            owner: USER
          },
          (context) => feature.calculateDbSize(connection, input.dbName, context.signal)
        );
      }),

    calculateCollectionStats: procedure
      .input(z.object({ connectionId: z.string(), dbName: z.string(), collectionName: z.string() }))
      .mutation(async ({ input }) => {
        const { connection, feature } = await resolve(input.connectionId, 'stats');
        return runOuterOperation(
          operationsModel,
          {
            kind: 'stats',
            title: `Calculating stats: ${input.dbName}.${input.collectionName}`,
            connectionId: connection.id,
            ...revisionOf(connection),
            owner: USER
          },
          (context) =>
            feature.calculateCollectionStats(
              connection,
              input.dbName,
              input.collectionName,
              context.signal
            )
        );
      }),

    getReplicaSetStatus: procedure
      .input(z.object({ connectionId: z.string() }))
      .query(async ({ input, signal }) => {
        const { connection, feature } = await resolve(input.connectionId, 'stats');
        return feature.replicaSetStatus(connection, signal ?? new AbortController().signal);
      })
  };
}
