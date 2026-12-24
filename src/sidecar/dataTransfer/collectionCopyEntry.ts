/**
 * The collection copy's entry: the copy route and the MCP
 * `mongodb_collection_copy` tool both start a copy here. One outer operation, started without waiting,
 * names both connections, so a delete of either stops the copy, and carries the source's
 * revision. Its log hook writes one row for done, failed and cancelled, and marks the target
 * collection written on every outcome: a copy that failed or stopped may have created it.
 */
import type { RunOwner } from '@shared/providers/queryRun';
import type { ConnectionData } from '../connections/connectionsModel';
import { mongoActivity } from '../operations/activity/mongoTarget';
import { transferFacts } from '../operations/activity/transferFacts';
import type { OperationLogsModel } from '../operations/operationLogsModel';
import type { OperationsModel } from '../operations/operationsModel';
import { runOuterOperation } from '../operations/outerOperation';
import { logger, serializeError } from '../platform/logger';
import type { MongoCatalogModel } from '../providers/mongodb/catalog/mongoCatalogModel';
import { revisionOf } from '../providers/mongodb/client/featureEntry';
import type { MongoTransferFeature } from '../providers/mongodb/mongodbFeatures';
import type { CopyRequest } from './transferFeature';

export interface CollectionCopyDeps {
  operationsModel: OperationsModel;
  operationLogsModel: OperationLogsModel;
  /** A written collection: its schema may have changed, and its listing turns stale. */
  catalog?: Pick<MongoCatalogModel, 'collectionWritten'>;
}

export function startCollectionCopy(
  deps: CollectionCopyDeps,
  params: {
    source: ConnectionData;
    target: ConnectionData;
    feature: MongoTransferFeature;
    operationId: string;
    request: CopyRequest;
    owner: RunOwner;
    /** `mcp` for an assistant's clone: the log row and the toast say so. */
    origin?: 'user' | 'mcp';
  }
): void {
  const { operationsModel, operationLogsModel } = deps;
  const { source, target, feature, operationId, request, owner, origin = 'user' } = params;
  const destination = {
    profileId: target.id,
    label: target.name,
    database: request.targetDbName,
    collection: request.targetCollectionName
  };
  let result: { documentCount: number } | undefined;
  void runOuterOperation(
    operationsModel,
    {
      id: operationId,
      kind: 'copy',
      connectionId: source.id,
      targetConnectionId: target.id,
      title:
        origin === 'mcp'
          ? `Copy ${request.sourceCollectionName} → ${request.targetCollectionName}`
          : `Copy ${request.sourceCollectionName} to ${request.targetCollectionName}`,
      ...revisionOf(source),
      progressDescription: 'Starting copy...',
      determinate: true,
      quiet: false,
      onSuccess: [
        {
          type: 'toast:show',
          payload: {
            message: `Copied ${request.sourceCollectionName} to ${request.targetCollectionName}`,
            level: 'success',
            // The user did not ask for an assistant's clone, so its toast says where it came from.
            ...(origin === 'mcp' ? { source: 'mcp' as const } : {})
          }
        },
        { type: 'connectionTree:invalidate' },
        {
          type: 'navigate-to-collection',
          payload: {
            connectionId: target.id,
            dbName: request.targetDbName,
            collectionName: request.targetCollectionName
          }
        }
      ],
      owner,
      activity: {
        logs: operationLogsModel.owner,
        begin: mongoActivity(source, {
          category: 'transfer',
          action: 'copy',
          origin,
          source: origin === 'mcp' ? 'mcp' : 'sidebar',
          database: request.sourceDbName,
          collection: request.sourceCollectionName
        }),
        // Documents already copied stay on the target after a stop.
        finish: ({ status }) =>
          status === 'completed' && result
            ? {
                counts: { affected: String(result.documentCount) },
                transfer: transferFacts({ destination })
              }
            : status === 'cancelled'
              ? { transfer: transferFacts({ destination }) }
              : {}
      },
      log: ({ status, error }) => {
        void deps.catalog
          ?.collectionWritten({
            connectionId: target.id,
            dbName: request.targetDbName,
            collectionName: request.targetCollectionName
          })
          .catch(() => {});
        if (status === 'failed') {
          logger.error({ operationId, error: serializeError(error) }, 'Collection copy failed');
        }
      }
    },
    async (context) => {
      result = await feature.copyCollection(
        source,
        target,
        origin === 'mcp' ? { ...request, origin } : request,
        context
      );
      return result;
    }
  ).catch(() => {});
}
