/**
 * The source of an export of loaded rows.
 *
 * `export.exportQueryResultTo*` write rows the window holds: the result a query tab shows, with
 * the user's inline edits and deletes, or the profiler's entries. The window names where the rows
 * come from, and the sidecar checks it before it writes. A tab's rows are bound to their result by
 * the operation that wrote it: when a run replaced the result after the window read it, the export
 * is refused and nothing is written. Each export writes one log row through the log owner.
 */
import { MONGODB_PROVIDER_ID } from '@shared/providers/providerTypes';
import { TRPCError } from '@trpc/server';
import { nanoid } from 'nanoid';
import z from 'zod';
import { mongoActivity } from '../../operations/activity/mongoTarget';
import type { ActivityFinish, OperationLogsService } from '../../operations/operationLogsService';
import { logger, serializeError } from '../../platform/logger';
import type { ConnectionService } from '../../providers/mongodb/catalog/connectionService';
import { docCountBucket, durationBucket, getTelemetry, TelemetryEvents } from '../../telemetry';
import type { WorkspaceModel } from '../../workspace/workspaceModel';
import type { QueryExportResult } from './queryResultExportService';

/**
 * A tab's result names its operation; `null` is a result with none (one stored before operation
 * IDs). The profiler's rows name their connection.
 */
export const resultExportSourceSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('tab'),
    tabId: z.string().min(1),
    operationId: z.string().min(1).nullable()
  }),
  z.strictObject({ kind: z.literal('profiler'), connectionId: z.string().min(1) })
]);

export type ResultExportSource = z.infer<typeof resultExportSourceSchema>;

/** The sentence of a refused export whose result a later run replaced. */
export const RESULT_CHANGED_TEXT =
  'The result changed after the export started: the query ran again. Export again to write the new result.';

interface SourceDeps {
  workspaceModel: Pick<WorkspaceModel, 'getQueryTab' | 'isTabOpen'>;
  connectionService: Pick<ConnectionService, 'getById'>;
  operationLogsModel: { owner: Pick<OperationLogsService, 'begin' | 'finish'> };
}

/** The connection and database the rows belong to, or a refusal before anything is written. */
async function targetOf(
  deps: SourceDeps,
  source: ResultExportSource
): Promise<{ connectionId: string; dbName?: string; collectionName?: string }> {
  if (source.kind === 'profiler') {
    const connection = await deps.connectionService.getById(source.connectionId);
    if (!connection) {
      throw new TRPCError({ code: 'NOT_FOUND', message: 'The connection no longer exists.' });
    }
    return { connectionId: connection.id };
  }
  const tab = await deps.workspaceModel.getQueryTab(source.tabId);
  // A tab closed while the save dialog was open, from another window or by an assistant, keeps
  // no result to export.
  if (!tab || !(await deps.workspaceModel.isTabOpen(tab.id))) {
    throw new TRPCError({ code: 'NOT_FOUND', message: 'The query tab was closed.' });
  }
  if ((tab.result?.operationId ?? null) !== source.operationId) {
    throw new TRPCError({ code: 'CONFLICT', message: RESULT_CHANGED_TEXT });
  }
  // Where the rows came from: the run's own target, which a tab moved to another database after
  // the run does not change.
  const run = tab.result?.runTarget;
  const collectionName = tab.result?.collectionName;
  return {
    connectionId: run?.connectionId ?? tab.connectionId,
    dbName: run ? run.database : tab.dbName,
    ...(collectionName ? { collectionName } : {})
  };
}

/**
 * Check the source, run the write, and record it: one log row, `transfer` / `export` from the
 * tab, with the document count on success and the message on failure. A refused source writes no
 * row: nothing was exported. A log row that cannot be written does not turn a written file into a
 * failed export.
 */
export async function exportLoadedRows(
  deps: SourceDeps,
  source: ResultExportSource,
  format: 'json' | 'csv' | 'xlsx',
  write: () => Promise<QueryExportResult>
): Promise<QueryExportResult> {
  const target = await targetOf(deps, source);
  // The label is the profile's name; a profile that is gone keeps its ID and no name.
  const profile = await deps.connectionService.getById(target.connectionId).catch(() => undefined);
  const logs = deps.operationLogsModel.owner;
  const operationId = nanoid();
  const started = performance.now();
  let logBegun = false;
  try {
    logs.begin({
      ...mongoActivity(
        {
          id: target.connectionId,
          name: profile?.name ?? '',
          ...(profile?.configRevision === undefined
            ? {}
            : { configRevision: profile.configRevision })
        },
        {
          category: 'transfer',
          action: 'export',
          origin: 'user',
          source: 'tab',
          ...(target.dbName === undefined ? {} : { database: target.dbName }),
          ...(target.collectionName === undefined ? {} : { collection: target.collectionName })
        }
      ),
      operationId,
      state: 'running'
    });
    logBegun = true;
  } catch (error) {
    logger.warn({ error: serializeError(error) }, 'Could not record a result export');
  }
  const end = async (fields: Omit<ActivityFinish, 'durationMs'>) => {
    if (!logBegun) return;
    await logs
      .finish(operationId, { ...fields, durationMs: performance.now() - started })
      .catch((error: unknown) => {
        logger.warn({ error: serializeError(error) }, 'Could not record a result export');
      });
  };
  try {
    const result = await write();
    await end({
      state: 'success',
      counts: { returned: String(result.documentCount) },
      transfer: { format }
    });
    getTelemetry().track(TelemetryEvents.EXPORT_COMPLETED, {
      provider: MONGODB_PROVIDER_ID,
      format,
      doc_count_bucket: docCountBucket(result.documentCount),
      duration_bucket: durationBucket(performance.now() - started)
    });
    return result;
  } catch (error) {
    await end({
      state: 'error',
      error: {
        code: 'OPERATION_FAILED',
        message: error instanceof Error ? error.message : String(error)
      }
    });
    throw error;
  }
}
