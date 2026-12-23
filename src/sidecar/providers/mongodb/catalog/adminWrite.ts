import type { ActivityRenamed } from '@shared/activity';
import type { ConnectionData } from '@shared/connectionTypes';
import { TRPCError } from '@trpc/server';
import { mongoActivity } from '../../../operations/activity/mongoTarget';
import type { OperationLogsModel } from '../../../operations/operationLogsModel';
import type { OperationsModel } from '../../../operations/operationsModel';
import { type FeatureContext, runOuterOperation } from '../../../operations/outerOperation';
import { requireFeatureProfile } from '../../../trpc';
import type { ProviderCatalogService } from '../../catalog/providerCatalogService';
import { type FeatureEntryDeps, revisionOf } from '../client/featureEntry';

export interface AdminWriteDeps extends FeatureEntryDeps {
  operationsModel: OperationsModel;
  operationLogsModel: OperationLogsModel;
}

export interface CollectionAdminDeps extends AdminWriteDeps {
  catalogService: ProviderCatalogService;
}

/**
 * The profile and its `collectionAdmin` feature, before any client work.
 * A missing profile answers NOT_FOUND, as `requireConnection` does.
 */
export function adminProfile(deps: AdminWriteDeps, connectionId: string) {
  return requireFeatureProfile(deps, connectionId, 'collectionAdmin');
}

/**
 * What a stopped write of several commands answers once its first write command went out: part of
 * it may be applied.
 */
export const ADMIN_WRITE_PARTLY_APPLIED_TEXT =
  'Monghoul stopped part way through this change because the connection closed or changed. It may be partly applied; check it and run it again.';

/** What a stopped admin write answers: the app stopped waiting, nothing more. */
export const ADMIN_WRITE_STOPPED_TEXT =
  'Monghoul stopped waiting for this change because the connection closed or changed. The server may still finish it.';

/**
 * The log row of an administration write: its action, the surface it
 * came from, its database and collection, and a short description of the command. No value, no
 * password: a users write names the user, never its password.
 */
export interface AdminLog {
  action: 'create' | 'drop' | 'rename' | 'index' | 'users' | 'other';
  source: 'sidebar' | 'tab';
  database?: string;
  collection?: string;
  command?: string;
  /** A rename's new name, stored when the write completes. */
  renamedTo?: ActivityRenamed;
}

/**
 * One collection, index or validation write. It registers
 * one `admin` operation with the connection and the configuration revision. The row has no
 * Cancel, because closing the client does not stop a command the server already runs. A
 * disconnect, a delete or an edit of the client stops the app waiting: the row ends cancelled,
 * and the route answers ADMIN_WRITE_STOPPED_TEXT. The outer operation writes the one log row
 * through the log owner: success, error or cancelled.
 */
export async function runAdminWrite<T>(
  deps: AdminWriteDeps,
  connection: ConnectionData,
  title: string,
  log: AdminLog,
  run: (context: FeatureContext) => Promise<T>,
  /** For a write of several commands: whether its first write command went out. */
  partlyApplied: () => boolean = () => false
): Promise<T> {
  const { renamedTo, ...identity } = log;
  return runOuterOperation(
    deps.operationsModel,
    {
      kind: 'admin',
      title,
      connectionId: connection.id,
      ...revisionOf(connection),
      cancellable: false,
      owner: { kind: 'user' },
      activity: {
        logs: deps.operationLogsModel.owner,
        begin: mongoActivity(connection, {
          category: 'administration',
          origin: 'user',
          ...identity
        }),
        // A rename names its new name once the write completes.
        finish: ({ status }) => (status === 'completed' && renamedTo ? { renamedTo } : {})
      }
    },
    run
  ).catch((error: unknown) => {
    if (error instanceof Error && error.message === 'Operation cancelled') {
      throw new TRPCError({
        code: 'PRECONDITION_FAILED',
        message: partlyApplied() ? ADMIN_WRITE_PARTLY_APPLIED_TEXT : ADMIN_WRITE_STOPPED_TEXT
      });
    }
    throw error;
  });
}
