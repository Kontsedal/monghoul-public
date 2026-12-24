import type { AtomicEvent } from '@shared/events';
import type { RunOwner } from '@shared/providers/queryRun';
import { TRPCError } from '@trpc/server';
import z from 'zod';
import { type GrantRedeemer, redeemGrant } from '../dataTransfer/grantedPaths';
import { mongoActivity } from '../operations/activity/mongoTarget';
import { transferFacts } from '../operations/activity/transferFacts';
import type { OperationLogsModel } from '../operations/operationLogsModel';
import type { OperationsModel } from '../operations/operationsModel';
import { runOuterOperation } from '../operations/outerOperation';
import { logger, serializeError } from '../platform/logger';
import type { ConnectionService } from '../providers/mongodb/catalog/connectionService';
import type { MongoCatalogModel } from '../providers/mongodb/catalog/mongoCatalogModel';
import { type FeatureEntryDeps, revisionOf } from '../providers/mongodb/client/featureEntry';
import type { MongoTransferFeature } from '../providers/mongodb/mongodbFeatures';
import { procedure, requireFeatureProfile } from '../trpc';
import type { ConnectionData } from './connectionsModel';
import { assertNotWriteProtected, bypassWriteProtection } from './writeProtectionGuard';

export interface DatabaseTransferDeps {
  connectionService: ConnectionService;
  operationsModel: OperationsModel;
  operationLogsModel: OperationLogsModel;
  /** The MongoDB features and the provider lookup the routes resolve `transfer` through. */
  features: FeatureEntryDeps['features'];
  providerOf: FeatureEntryDeps['providerOf'];
  /** A written collection: a duplication's targets turn stale. */
  catalog?: Pick<MongoCatalogModel, 'collectionWritten'>;
  /** The dialog grants the routes redeem for a path. */
  dialogGrants: GrantRedeemer;
}

/** The text a duplication of a database onto itself answers. */
export const SELF_COPY_TEXT = 'Cannot copy a collection to itself';

/**
 * A copy onto itself: the same profile, or two profiles with the same URI, and the same database
 * (and collection, for a collection copy).
 */
export function copiesOntoItself(
  source: { id: string; uri: string },
  target: { id: string; uri: string },
  sourcePlace: string,
  targetPlace: string
): boolean {
  return (source.id === target.id || source.uri === target.uri) && sourcePlace === targetPlace;
}

/**
 * Database-level export and duplication: long, cancellable background tasks,
 * each one outer operation that the `transfer` feature borrows, started without waiting. The
 * caller merges these into the `connectionTree.*` tRPC namespace.
 */
export function createDatabaseTransferProcedures(deps: DatabaseTransferDeps) {
  const { connectionService, operationsModel, operationLogsModel } = deps;
  const entry = (connectionId: string) =>
    requireFeatureProfile(
      { features: deps.features, providerOf: deps.providerOf, connectionService },
      connectionId,
      'transfer'
    );

  return {
    exportDatabase: procedure
      .input(
        z.object({
          connectionId: z.string(),
          dbName: z.string(),
          grant: z.string(),
          operationId: z.string(),
          format: z.enum(['json', 'csv']),
          collections: z.array(z.string()).optional()
        })
      )
      .mutation(async (req) => {
        const { input } = req;
        const { connection, feature } = await entry(input.connectionId);
        const dirPath = redeemGrant(deps.dialogGrants, input.grant, 'directory');
        let collectionsExported = 0;
        void runOuterOperation(
          operationsModel,
          {
            id: input.operationId,
            kind: 'export',
            title: `Export database ${input.dbName}`,
            connectionId: connection.id,
            ...revisionOf(connection),
            progressDescription: 'Starting database export...',
            determinate: true,
            quiet: false,
            onSuccess: [
              {
                type: 'toast:show',
                payload: {
                  message: `Exported database ${input.dbName} to ${input.format.toUpperCase()} files`,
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
                database: input.dbName
              }),
              // A cancelled export keeps its facts: it is not one that never started. The row
              // names the folder, never the path to it.
              finish: ({ status }) =>
                status === 'failed'
                  ? {}
                  : {
                      transfer: transferFacts({
                        format: input.format,
                        path: dirPath,
                        collections: collectionsExported
                      })
                    }
            },
            log: ({ status, error }) => {
              if (status === 'failed') {
                logger.error(
                  { operationId: input.operationId, error: serializeError(error) },
                  'Database export failed'
                );
              }
            }
          },
          (context) =>
            feature.exportDatabase(
              connection,
              {
                dbName: input.dbName,
                dirPath: dirPath,
                format: input.format,
                ...(input.collections ? { collections: input.collections } : {}),
                onCollectionDone: () => {
                  collectionsExported += 1;
                }
              },
              context
            )
        ).catch(() => {});
      }),

    duplicateDatabase: procedure
      .input(
        z.object({
          sourceConnectionId: z.string(),
          sourceDbName: z.string(),
          targetConnectionId: z.string(),
          targetDbName: z.string(),
          operationId: z.string(),
          collections: z.array(z.string()).optional(),
          bypassWriteProtection
        })
      )
      .mutation(async (req) => {
        const { input } = req;
        // Both profiles by ID, before any client.
        const { connection: source, feature } = await entry(input.sourceConnectionId);
        const { connection: target } = await entry(input.targetConnectionId);
        if (copiesOntoItself(source, target, input.sourceDbName, input.targetDbName)) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: SELF_COPY_TEXT });
        }
        // The TARGET only: a copy reads the source. Database-wide, so no collection name:
        // `isProtectedTarget` fails safe there.
        assertNotWriteProtected(
          target,
          'duplicate database into',
          input.targetDbName,
          undefined,
          input.bypassWriteProtection
        );
        startDatabaseCopy(deps, {
          source,
          target,
          feature,
          operationId: input.operationId,
          request: {
            sourceDbName: input.sourceDbName,
            targetDbName: input.targetDbName,
            ...(input.collections ? { collections: input.collections } : {})
          },
          owner: { kind: 'user' },
          origin: 'user'
        });
      })
  };
}

/**
 * A database duplication or an assistant's clone: one outer operation, started without
 * waiting, that names both connections, so a delete of either stops it. Its log hook
 * writes one row for done, failed and cancelled, and marks every target collection the run
 * started written, on every outcome.
 */
export function startDatabaseCopy(
  deps: Pick<DatabaseTransferDeps, 'operationsModel' | 'operationLogsModel' | 'catalog'>,
  params: {
    source: ConnectionData;
    target: ConnectionData;
    feature: MongoTransferFeature;
    operationId: string;
    request: { sourceDbName: string; targetDbName: string; collections?: string[] };
    owner: RunOwner;
    origin: 'user' | 'mcp';
  }
): void {
  const { source, target, feature, operationId, request, owner, origin } = params;
  const started: string[] = [];
  let collectionsCopied = 0;
  const mcp = origin === 'mcp';
  const destination = { profileId: target.id, label: target.name, database: request.targetDbName };
  /** The toast of a copy that ended. The target can refuse a document, such as a duplicate `_id`. */
  const copiedEvents = (documentsRefused: number): AtomicEvent[] => [
    {
      type: 'toast:show',
      payload: {
        message:
          (mcp
            ? `Cloned database ${request.sourceDbName} to ${request.targetDbName}`
            : `Duplicated database ${request.sourceDbName} to ${request.targetDbName}`) +
          (documentsRefused > 0
            ? `. The target refused ${documentsRefused.toLocaleString('en-US')} document${documentsRefused === 1 ? '' : 's'}.`
            : ''),
        level: documentsRefused > 0 ? 'warning' : 'success',
        // The user did not ask for an assistant's clone, so its toast says where it came from.
        ...(mcp ? { source: 'mcp' as const } : {})
      }
    },
    { type: 'connectionTree:invalidate' }
  ];
  void runOuterOperation(
    deps.operationsModel,
    {
      id: operationId,
      kind: 'copy',
      connectionId: source.id,
      targetConnectionId: target.id,
      title: mcp
        ? `Clone database ${request.sourceDbName} → ${request.targetDbName}`
        : `Duplicate database ${request.sourceDbName}`,
      ...revisionOf(source),
      progressDescription: mcp ? 'Starting database clone...' : 'Starting database duplication...',
      determinate: true,
      quiet: false,
      onSuccess: copiedEvents(0),
      owner,
      activity: {
        logs: deps.operationLogsModel.owner,
        begin: mongoActivity(source, {
          category: 'transfer',
          action: 'copy',
          origin,
          source: mcp ? 'mcp' : 'sidebar',
          database: request.sourceDbName
        }),
        // A cancelled run must not claim the whole database was copied: the count says how much.
        // A failed user copy writes no tally; an assistant's clone does.
        finish: ({ status }) =>
          status === 'failed' && !mcp
            ? {}
            : { transfer: transferFacts({ collections: collectionsCopied, destination }) }
      },
      log: ({ status, error }) => {
        for (const collectionName of started) {
          void deps.catalog
            ?.collectionWritten({
              connectionId: target.id,
              dbName: request.targetDbName,
              collectionName
            })
            .catch(() => {});
        }
        if (status === 'failed') {
          logger.error(
            { operationId, error: serializeError(error) },
            mcp ? 'MCP database clone failed' : 'Database duplication failed'
          );
        }
      }
    },
    async (context) => {
      const copied = await feature.duplicateDatabase(
        source,
        target,
        {
          ...request,
          onCollectionStart: (collectionName) => {
            started.push(collectionName);
          },
          onCollectionDone: () => {
            collectionsCopied += 1;
          }
        },
        context
      );
      if (copied.documentsRefused > 0) {
        deps.operationsModel.setOnSuccess(operationId, copiedEvents(copied.documentsRefused));
      }
      return copied;
    }
  ).catch(() => {});
}
