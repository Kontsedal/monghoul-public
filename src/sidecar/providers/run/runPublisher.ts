/**
 * Publication of a run that has its verdict: the tab's result, the log row, the telemetry and the
 * operation row. Publication never changes the verdict. It answers what it stored, and the run's
 * record carries both: "the write succeeded, and its result could not be saved".
 */
import type { RunResultTarget } from '@shared/types';
import type { OperationLogsService } from '../../operations/operationLogsService';
import type { OperationsModel } from '../../operations/operationsModel';
import { settleFailedOperation, settleUnknownOperation } from '../../operations/withOperation';
import { logger, serializeError } from '../../platform/logger';
import type { ProviderTabResults } from './providerTabResults';
import type {
  ExecutorOutcome,
  ProviderRequest,
  Publication,
  QueryExecutor,
  QueryRunInput
} from './queryRunTypes';

export interface PublisherDeps {
  operationsModel: OperationsModel;
  operationLogs?: Pick<OperationLogsService, 'finish'>;
}

export interface RunToPublish<R extends ProviderRequest, P, F> {
  executor: QueryExecutor<R, P, F, ExecutorOutcome<unknown>>;
  input: QueryRunInput<R, P, F>;
  /** The executor's verdict and result. */
  verdict: ExecutorOutcome<unknown>;
  /** Where the result goes when the run owns its tab; absent: no tab write. */
  tab?: { tabId: string; results: ProviderTabResults<unknown>; target: RunResultTarget };
  /** The run wrote or may have written, so a result it could not store keeps its verdict. */
  keepsVerdict: boolean;
  /** The failed outcome, in the executor's result type, for a read whose result was lost. */
  failedOutcome: (error: unknown) => ExecutorOutcome<unknown>;
  durationMs: number;
  superseded: boolean;
  logId: string | undefined;
}

export interface PublishedRun {
  /** What the caller, the log row and the operation row report. */
  reported: ExecutorOutcome<unknown>;
  publication: Publication;
}

export async function publishRun<R extends ProviderRequest, P, F>(
  deps: PublisherDeps,
  run: RunToPublish<R, P, F>
): Promise<PublishedRun> {
  const publication = await storeTabResult(run);
  // A run that may have written keeps its verdict, and so does an unknown one. Any other run
  // whose result was lost reports the loss, because the user got nothing.
  const lost =
    publication.failure !== undefined && !run.keepsVerdict && run.verdict.status !== 'unknown';
  const reported = lost
    ? { ...run.verdict, ...run.failedOutcome(new Error(publication.failure?.message)) }
    : run.verdict;
  await finishLogRow(deps, run, reported);
  track(run, reported);
  settleOperation(deps, run.input.operationId, reported);
  return { reported, publication };
}

async function storeTabResult<R extends ProviderRequest, P, F>(
  run: RunToPublish<R, P, F>
): Promise<Publication> {
  if (run.tab === undefined) return { published: false };
  const { operationId } = run.input;
  try {
    const published = await run.tab.results.setResult(run.tab.tabId, run.verdict.result, {
      storeDocuments: run.executor.storesDocuments(run.input),
      operationId,
      target: run.tab.target
    });
    return { published };
  } catch (error) {
    logger.error({ operationId, error: serializeError(error) }, 'Publishing a query result failed');
    const message = (error as Error)?.message || 'Unknown error';
    await endUnsaved(run, message);
    return { published: false, failure: { step: 'tab-result', message } };
  }
}

/** The tab's executing mark ends with what the run did, though its result was lost. */
async function endUnsaved<R extends ProviderRequest, P, F>(
  run: RunToPublish<R, P, F>,
  failure: string
): Promise<void> {
  if (run.tab?.results.setUnsaved === undefined) return;
  const { verdict } = run;
  const did =
    verdict.status === 'success' ? 'The run finished.' : (verdict.message ?? 'The run failed.');
  const text = `${did.replace(/\.?$/, '.')} Its result could not be saved: ${failure.replace(/\.$/, '')}.`;
  try {
    await run.tab.results.setUnsaved(run.tab.tabId, run.input.operationId, text);
  } catch (error) {
    logger.error(
      { operationId: run.input.operationId, error: serializeError(error) },
      'The executing mark of a tab could not end'
    );
  }
}

/** The row ends once; a failed write of it ends it with no detail and does not fail the run. */
async function finishLogRow<R extends ProviderRequest, P, F>(
  deps: PublisherDeps,
  run: RunToPublish<R, P, F>,
  reported: ExecutorOutcome<unknown>
): Promise<void> {
  const finishRow = deps.operationLogs?.finish.bind(deps.operationLogs);
  if (finishRow === undefined || run.logId === undefined) return;
  const { input, durationMs, superseded } = run;
  const { operationId } = input;
  try {
    const finish = await run.executor.logFinish(input, reported, { durationMs, superseded });
    // A tree action's rename names its new name once it completed.
    const renamedTo =
      reported.status === 'success' && typeof input.activity === 'object'
        ? input.activity.renamedTo
        : undefined;
    await finishRow(operationId, renamedTo === undefined ? finish : { ...finish, renamedTo });
  } catch (error) {
    logger.warn({ operationId, error: serializeError(error) }, 'The query log row could not end');
    try {
      await finishRow(operationId, { state: reported.status, durationMs });
    } catch (plain) {
      logger.warn(
        { operationId, error: serializeError(plain) },
        'The query log row could not end with no detail'
      );
    }
  }
}

function track<R extends ProviderRequest, P, F>(
  run: RunToPublish<R, P, F>,
  reported: ExecutorOutcome<unknown>
): void {
  try {
    run.executor.track(run.input, reported, run.durationMs);
  } catch (error) {
    logger.warn(
      { operationId: run.input.operationId, error: serializeError(error) },
      'Query telemetry failed'
    );
  }
}

function settleOperation(
  deps: PublisherDeps,
  operationId: string,
  reported: ExecutorOutcome<unknown>
): void {
  const message = reported.message ?? 'Query failed';
  if (reported.status === 'success') deps.operationsModel.complete(operationId);
  else if (reported.status === 'unknown') {
    settleUnknownOperation(deps.operationsModel, operationId, message);
  } else settleFailedOperation(deps.operationsModel, operationId, message);
}
