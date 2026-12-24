import type { RunAuthorization } from '@shared/providers/queryRun';
import type { QueryResult, RunResultTarget } from '@shared/types';
import { type AttemptScope, withAttemptScope } from '../../operations/attemptScope';
import type { OperationLogsService } from '../../operations/operationLogsService';
import type { OperationsModel, StopCause } from '../../operations/operationsModel';
import { settleFailedOperation } from '../../operations/withOperation';
import { logger, serializeError } from '../../platform/logger';
import type { WorkspaceModel } from '../../workspace/workspaceModel';
import {
  OperationExpiredError,
  RequestConflictError,
  WRITE_BUSY_TEXT
} from '../providerUnavailable';
import { type CancelReason, QueryCancelledError, QueryTimeoutError } from './abortReasons';
import { admissionWaitOf, unwatchAdmission, watchAdmission } from './admissionWait';
import { OperationRegistry } from './operationRegistry';
import type { ProviderTabResults } from './providerTabResults';
import { EarlyStops } from './queryRunEarlyStops';
import { RunPhases } from './queryRunPhases';
import type {
  AnyCoordinatedOutcome,
  AnyQueryExecutor,
  CoordinatedOutcome,
  ExecutorOutcome,
  ProviderRequest,
  ProviderRunContext,
  QueryExecutor,
  QueryRunInput,
  RunTarget
} from './queryRunTypes';
import type { RunAuthorizer } from './runAuthorization';
import { admitRun, advance, type RunLifecycle, stoppable } from './runLifecycle';
import { publishRun } from './runPublisher';

/**
 * The one owner of a query run's lifecycle; executors own the native work. Only the newest run of a
 * tab writes the tab, and an older run still settles and answers its caller.
 */

export type {
  AnyCoordinatedOutcome,
  CoordinatedOutcome,
  ExecutorOutcome,
  ProviderRequest,
  ProviderRunContext,
  ProviderTabResults,
  QueryExecutor,
  QueryRunInput,
  RunTarget
} from './queryRunTypes';

/** The text of a run whose provider is not registered, or whose profile names another one. */
export const PROVIDER_MISMATCH_TEXT =
  'This connection belongs to a database type this version of Monghoul cannot run.';

export interface QueryRunCoordinatorDeps {
  workspaceModel: Pick<WorkspaceModel, 'setTabExecuting' | 'setTabResult'> &
    Partial<Pick<WorkspaceModel, 'setTabUnsaved'>>;
  operationsModel: OperationsModel;
  /** The log owner. A run begins its row when it registers. */
  operationLogs?: Pick<OperationLogsService, 'begin' | 'finish'> &
    Partial<Pick<OperationLogsService, 'phase' | 'markWriteSent'>>;
  /** The operation identities; the coordinator makes its own when none is passed (tests pass one). */
  registry?: OperationRegistry<AnyCoordinatedOutcome>;
  /** Why a run's authorization no longer holds (`runAuthorization.ts`); absent allows every run. */
  authorize?: RunAuthorizer;
}

export class QueryRunCoordinator {
  private readonly executors = new Map<string, AnyQueryExecutor>();
  /** The newest run of each tab, by operation ID. Only that run may write the tab's result. */
  private readonly newestRunByTab = new Map<string, string>();
  /** The queued, cancelling and committing phases of each logged run. */
  private readonly phases = new Map<string, RunPhases>();
  /** Runs a newer run of their tab stopped; they settle `cancelled` with reason `superseded`. */
  private readonly superseded = new Set<string>();
  /** The write that runs on each tab: it is never superseded, and blocks another run. */
  private readonly writeByTab = new Map<string, string>();
  /** Stops for runs not registered yet; each stops when it registers. */
  readonly earlyStops = new EarlyStops();
  /** Each running target, for the scope check of an operation id. */
  private readonly runningTargets = new Map<string, RunTarget>();
  private readonly deps: QueryRunCoordinatorDeps;
  /** The operation identities of this runtime generation. */
  readonly registry: OperationRegistry<AnyCoordinatedOutcome>;
  /** The MongoDB query tab's writes: the default for an executor with no `tabResults`. */
  private readonly queryTabResults: ProviderTabResults<QueryResult>;

  constructor(deps: QueryRunCoordinatorDeps) {
    this.deps = deps;
    this.registry = deps.registry ?? new OperationRegistry<AnyCoordinatedOutcome>();
    this.queryTabResults = {
      setExecuting: (tabId, operationId) => deps.workspaceModel.setTabExecuting(tabId, operationId),
      setResult: (tabId, result, options) =>
        deps.workspaceModel.setTabResult(tabId, result, options),
      setUnsaved: async (tabId, operationId, text) =>
        deps.workspaceModel.setTabUnsaved?.(tabId, operationId, text)
    };
  }

  /** Drop a closed tab's or deleted profile's kept outcomes; their ids then answer `expired`. */
  forgetResults(of: { tabId: string } | { connectionId: string }): number {
    return this.registry.dropKept((outcome) =>
      'tabId' in of
        ? outcome.target.tabId === of.tabId
        : outcome.target.connectionId === of.connectionId
    );
  }

  /** A new ID for a gated MCP call that is not a query: no client ID can take it. */
  newToolOperationId(): string {
    return this.registry.newToolOperationId();
  }

  /** A new operation ID of this runtime's generation, for a run the server starts. */
  newOperationId(): string {
    return this.registry.newOperationId();
  }

  /** An id reserved for a review; `releaseReview` gives it up. */
  reserveReview(): string {
    const operationId = this.registry.newOperationId();
    this.registry.reserveReview(operationId);
    return operationId;
  }

  /** `existing` for the same submission; another throws RequestConflictError. */
  reserveClientReview(operationId: string, submission: string): 'reserved' | 'existing' {
    this.registry.checkClientId(operationId);
    return this.registry.reserveReview(operationId, submission);
  }

  /** Why the run may not start now, or `undefined`; asked at the claim and again at admission. */
  authorize(authorization: RunAuthorization): string | undefined {
    return this.deps.authorize?.(authorization);
  }

  /** Hold the form of an ID an MCP client chose for a run with no review. */
  checkClientId(operationId: string): void {
    this.registry.checkClientId(operationId);
  }

  releaseReview(operationId: string): void {
    this.registry.release(operationId);
  }

  /** One executor per provider and request kind. */
  register<R extends ProviderRequest, P, F, O extends ExecutorOutcome<unknown>>(
    executor: QueryExecutor<R, P, F, O>
  ): void {
    const key = executorKey(executor.providerId, executor.requestKind);
    if (this.executors.has(key)) {
      throw new Error(`A query executor for ${key} is already registered.`);
    }
    this.executors.set(key, executor);
  }

  /** False for unknown or settled; an unregistered run stops when it registers. */
  stop(operationId: string): boolean {
    if (this.deps.operationsModel.stop(operationId)) return true;
    return this.earlyStops.keep(operationId);
  }

  /**
   * Once per id: the same digest answers its own run, another throws RequestConflictError.
   *
   * The one typed boundary of the registry: the caller names `T`, the result of the executor that
   * the request's provider and kind select. Each engine's run adapter names its own engine's
   * result, and `queryRunCoordinator.unit.test.ts` checks that a run answers its executor's result.
   */
  async run<R extends ProviderRequest, P, F, T = QueryResult>(
    input: QueryRunInput<R, P, F>
  ): Promise<CoordinatedOutcome<T>> {
    return (await this.runAny(input)) as CoordinatedOutcome<T>;
  }

  private async runAny<R extends ProviderRequest, P, F>(
    input: QueryRunInput<R, P, F>
  ): Promise<AnyCoordinatedOutcome> {
    const { providerId, kind } = input.request;
    const executor =
      this.executors.get(executorKey(providerId, kind)) ??
      this.executors.get(executorKey(providerId));
    const profileProvider = input.profile.providerId ?? input.request.providerId;
    if (executor === undefined || profileProvider !== input.request.providerId) {
      // Nothing to admit; release a review's reserved id.
      this.registry.release(input.operationId);
      return this.refuse(input, { message: PROVIDER_MISMATCH_TEXT });
    }
    // Authorization before admission, except for an id that already ran: it answers its own run.
    const known = this.registry.lookup(input.operationId).kind;
    const fresh = known === 'unknown' || known === 'pending';
    const denied = fresh ? this.authorize(input.authorization) : undefined;
    if (denied !== undefined) {
      this.registry.release(input.operationId);
      return this.refuse(input, { message: denied }, executor);
    }

    // A forgotten id answers from the executor's durable record, running nothing.
    if ((known === 'unknown' || known === 'expired') && executor.recorded) {
      if (known === 'expired' && this.authorize(input.authorization) !== undefined) {
        throw new OperationExpiredError(input.operationId);
      }
      const recorded = executor.recorded(input);
      if (recorded === 'conflict') throw new RequestConflictError(input.operationId);
      if (recorded !== undefined) {
        return {
          state: 'completed',
          operationId: input.operationId,
          target: targetOf(input),
          status: recorded.status,
          verdict: recorded.status,
          result: recorded.result,
          published: false,
          publication: { published: false }
        };
      }
    }

    const admission = this.registry.admit(input.operationId, executor.digest(input), {
      claim: input.reviewClaim === true
    });
    if (admission.kind === 'running') return admission.promise;
    if (admission.kind === 'settled') return admission.outcome;

    const running = this.runAdmitted(executor, input);
    this.registry.attach(input.operationId, running);
    this.runningTargets.set(input.operationId, targetOf(input));
    try {
      const outcome = await running;
      // Every run keeps its outcome for `result_get`; a tab run's goes first, as its row has it.
      this.registry.settle(
        input.operationId,
        outcome,
        input.ephemeral !== true,
        input.tabId !== undefined && input.publication === 'query-result'
      );
      // An ephemeral run frees its identity: its receipt answers a repeat.
      if (input.ephemeral === true) this.registry.forget(input.operationId);
      return outcome;
    } catch (error) {
      // The run settled its operation as failed; the ID stays a tombstone with no outcome.
      this.registry.settleWithoutOutcome(input.operationId);
      throw error;
    } finally {
      this.runningTargets.delete(input.operationId);
    }
  }

  /** Whether a write runs on `tabId` now: a target move waits until it ends. */
  writeRunning(tabId: string): boolean {
    return this.writeByTab.has(tabId);
  }

  /** The target of a run in flight; undefined for any other ID. */
  runningTarget(operationId: string): RunTarget | undefined {
    return this.runningTargets.get(operationId);
  }

  /** The tab writes of `executor`'s runs: its own, else the MongoDB query tab's. */
  private tabResultsOf(executor: AnyQueryExecutor | undefined): ProviderTabResults<unknown> {
    return executor?.tabResults ?? this.queryTabResults;
  }

  /** A refusal before registration: the denial, and on the tab only when it is free. */
  private async refuse<R extends ProviderRequest, P, F>(
    input: QueryRunInput<R, P, F>,
    refusal: { message: string; result?: unknown },
    executor?: QueryExecutor<R, P, F, ExecutorOutcome<unknown>>
  ): Promise<AnyCoordinatedOutcome> {
    const { operationId, tabId } = input;
    const { message } = refusal;
    logger.warn({ operationId, tabId }, `Query run refused before registration: ${message}`);
    const result: unknown =
      refusal.result ??
      executor?.refusalResult?.(input, message) ??
      ({ error: message, executedAt: new Date().toISOString() } satisfies QueryResult);
    // The tab shows the refusal unless a run of it is in flight; a grid apply never shows there.
    let published = false;
    if (
      tabId !== undefined &&
      input.publication === 'query-result' &&
      !this.newestRunByTab.has(tabId) &&
      !this.writeByTab.has(tabId)
    ) {
      published = await this.tabResultsOf(executor).setResult(tabId, result, {
        operationId,
        target: resultTargetOf(input)
      });
    }
    return { state: 'rejected', operationId, target: targetOf(input), message, result, published };
  }

  /** One failed outcome for a thrown `error`, in the executor's result type. */
  private failed<R extends ProviderRequest, P, F>(
    executor: QueryExecutor<R, P, F, ExecutorOutcome<unknown>>,
    input: QueryRunInput<R, P, F>,
    error: unknown,
    prior?: ExecutorOutcome<unknown>
  ): ExecutorOutcome<unknown> {
    if (!executor.failedResult) {
      return failedOutcome(error, (prior?.result as QueryResult | undefined)?.logs);
    }
    const message = (error as Error)?.message || 'Unknown error';
    return { status: 'error', message, error, result: executor.failedResult(input, message) };
  }

  /**
   * One admitted run, top to bottom: take the tab, register and run, then publish. The states are
   * `runLifecycle.ts`'s, and `advance` throws on a move out of order.
   */
  private async runAdmitted<R extends ProviderRequest, P, F>(
    executor: QueryExecutor<R, P, F, ExecutorOutcome<unknown>>,
    input: QueryRunInput<R, P, F>
  ): Promise<AnyCoordinatedOutcome> {
    // Nothing is registered, no older run is stopped and no log row exists before this passes.
    const refusal = executor.refuse(input) ?? this.takeTab(executor, input);
    if (refusal !== undefined) return this.refuse(input, refusal, executor);

    const lifecycle = admitRun(input.operationId);
    await this.markExecuting(executor, input, lifecycle);
    const run = this.registerRun(executor, input, lifecycle);
    try {
      const verdict = await this.executeRun(executor, input, run);
      advance(lifecycle, 'ran');
      // The verdict is in: a Stop or a newer run from here changes nothing.
      this.settling(input.operationId);
      advance(lifecycle, 'publishing');
      const done = await this.publish(executor, input, verdict, run);
      advance(lifecycle, 'settled');
      return done;
    } finally {
      run.release();
      // The run never stays running.
      if (lifecycle.state !== 'settled') {
        settleFailedOperation(this.deps.operationsModel, input.operationId, 'Query failed');
      }
    }
  }

  /**
   * Take the run's tab, or answer why not. A write, and a grid apply, are never superseded:
   * another run of their tab is refused while they run. Any other run supersedes the older one.
   */
  private takeTab<R extends ProviderRequest, P, F>(
    executor: QueryExecutor<R, P, F, ExecutorOutcome<unknown>>,
    input: QueryRunInput<R, P, F>
  ): { message: string; result?: unknown } | undefined {
    const { operationId, tabId } = input;
    if (tabId === undefined) return undefined;
    const busy = () => executor.writeBusy?.(input) ?? { message: WRITE_BUSY_TEXT };
    if (input.publication === 'mutation-receipt') {
      // A grid apply holds its tab like a write but takes no result ownership.
      if (this.writeByTab.has(tabId) || this.newestRunByTab.has(tabId)) return busy();
      this.writeByTab.set(tabId, operationId);
      return undefined;
    }
    if (this.writeByTab.has(tabId)) return busy();
    const older = this.newestRunByTab.get(tabId);
    this.newestRunByTab.set(tabId, operationId);
    if (executor.isWrite?.(input) === true) this.writeByTab.set(tabId, operationId);
    // A run that has not registered yet is not stopped here. It checks when it registers.
    if (older !== undefined) this.supersede(older);
    this.earlyStops.expect(operationId);
    return undefined;
  }

  /** The tab's executing mark. A failed mark gives the tab back, so later refusals still show. */
  private async markExecuting<R extends ProviderRequest, P, F>(
    executor: QueryExecutor<R, P, F, ExecutorOutcome<unknown>>,
    input: QueryRunInput<R, P, F>,
    lifecycle: RunLifecycle
  ): Promise<void> {
    const { operationId, tabId } = input;
    if (tabId === undefined || input.publication === 'mutation-receipt') return;
    try {
      await this.tabResultsOf(executor).setExecuting(
        tabId,
        operationId,
        executor.executionMark?.(input)
      );
    } catch (error) {
      this.earlyStops.take(operationId);
      this.releaseTab(tabId, operationId);
      advance(lifecycle, 'settled');
      throw error;
    }
  }

  private releaseTab(tabId: string, operationId: string): void {
    if (this.newestRunByTab.get(tabId) === operationId) this.newestRunByTab.delete(tabId);
    if (this.writeByTab.get(tabId) === operationId) this.writeByTab.delete(tabId);
  }

  /**
   * Register the operation, its deadline and its log row, and build the executor's context. The
   * stop callback moves the run to `stopping` only while it runs.
   */
  private registerRun<R extends ProviderRequest, P, F>(
    executor: QueryExecutor<R, P, F, ExecutorOutcome<unknown>>,
    input: QueryRunInput<R, P, F>,
    lifecycle: RunLifecycle
  ): AdmittedRun {
    const { operationId, tabId } = input;
    const startedAt = Date.now();
    const clockStart = performance.now();
    const { timeoutMs } = input.executionOptions;
    const controller = new AbortController();
    // Every stop but the deadline, for the connect (`ProviderRunContext.stopSignal`).
    const stopper = new AbortController();
    const stop = (reason: unknown) => {
      stopper.abort(reason);
      controller.abort(reason);
    };
    const deadline = setTimeout(
      () => controller.abort(new QueryTimeoutError(timeoutMs)),
      timeoutMs
    );
    // A run its parent owns stops with the parent, for the parent's reason.
    const parent = input.parentSignal;
    const stopWithParent = () => stop(parent?.reason);
    if (parent?.aborted) stopWithParent();
    else parent?.addEventListener('abort', stopWithParent, { once: true });

    advance(lifecycle, 'running');
    const { title, progress } = executor.describe(input);
    // `quiet`: tab runs show errors in their panel; headless runs go to the AI activity trail.
    this.deps.operationsModel.register(
      operationId,
      (cause) => {
        // Kept although `stop` checks the row: `stopAll` at shutdown calls this in any state.
        if (!stoppable(lifecycle)) return;
        advance(lifecycle, 'stopping');
        this.phases.get(operationId)?.cancelling();
        const reason = this.superseded.has(operationId) ? 'superseded' : cancelReasonOf(cause);
        stop(new QueryCancelledError(reason));
      },
      {
        kind: 'query',
        title,
        connectionId: input.profile.id,
        configRevision: input.configRevision,
        progressDescription: progress,
        quiet: true,
        owner: input.owner,
        ...(tabId === undefined ? {} : { tabId })
      }
    );
    // A newer run of this tab started while this one marked the tab, so it stopped nothing.
    const mutation = input.publication === 'mutation-receipt';
    if (!mutation && tabId !== undefined && this.newestRunByTab.get(tabId) !== operationId) {
      this.supersede(operationId);
    }
    // A stop that arrived before registration.
    if (this.earlyStops.take(operationId)) this.deps.operationsModel.stop(operationId);
    this.watchWait(operationId, controller.signal, parent);
    const { logId, scope } = this.beginLog(executor, input);
    const logs = this.deps.operationLogs;
    if (logId !== undefined && logs?.phase) {
      this.phases.set(operationId, new RunPhases({ phase: logs.phase.bind(logs) }, operationId));
    }
    return {
      ctx: this.contextOf(
        input,
        { signal: controller.signal, stopSignal: stopper.signal },
        startedAt
      ),
      scope,
      logId,
      clockStart,
      release: () => {
        clearTimeout(deadline);
        parent?.removeEventListener('abort', stopWithParent);
        unwatchAdmission(controller.signal);
        this.phases.delete(operationId);
        this.superseded.delete(operationId);
        if (tabId !== undefined && this.writeByTab.get(tabId) === operationId) {
          this.writeByTab.delete(tabId);
        }
      }
    };
  }

  private settling(operationId: string): void {
    try {
      this.deps.operationsModel.setSettling(operationId);
    } catch (error) {
      logger.warn({ operationId, error: serializeError(error) }, 'The settling run was not marked');
    }
  }

  /** What the executor sees while it runs. Each hook never throws. */
  private contextOf<R extends ProviderRequest, P, F>(
    input: QueryRunInput<R, P, F>,
    { signal, stopSignal }: { signal: AbortSignal; stopSignal: AbortSignal },
    startedAt: number
  ): ProviderRunContext {
    const { operationId, tabId } = input;
    const operations = this.deps.operationsModel;
    let wroteOnce = false;
    const quietly = (what: string, act: () => void) => {
      try {
        act();
      } catch (error) {
        logger.warn({ operationId, error: serializeError(error) }, what);
      }
    };
    return {
      operationId,
      signal,
      stopSignal,
      deadlineAt: startedAt + input.executionOptions.timeoutMs,
      startedAt,
      owner: input.owner,
      committing: () => {
        this.phases.get(operationId)?.committing();
        quietly('Committing was not shown', () => operations.setNotCancellable(operationId));
      },
      sent: () => {
        quietly('The sent write was not marked', () =>
          operations.setStopOnRequestOnly(operationId)
        );
      },
      writing: () => {
        if (wroteOnce) return;
        wroteOnce = true;
        // The log row says so before the call goes out, so a restart can call it unknown.
        this.deps.operationLogs?.markWriteSent?.(operationId);
        // A run that is still its tab's newest now holds the tab as a write does.
        if (tabId === undefined || input.publication === 'mutation-receipt') return;
        if (this.newestRunByTab.get(tabId) !== operationId) return;
        if (!this.writeByTab.has(tabId)) this.writeByTab.set(tabId, operationId);
      },
      progress: (done, total, text) => {
        // 100 settles the row (dataTransfer/import/progress.ts), and only the outcome settles a run.
        const percent = total > 0 ? Math.min(99, Math.floor((done * 100) / total)) : 0;
        quietly('The progress was not shown', () =>
          operations.updateProgress(operationId, percent, text)
        );
      }
    };
  }

  /** The executor's verdict. Its contract is "never throws"; a throw is one failed outcome. */
  private async executeRun<R extends ProviderRequest, P, F>(
    executor: QueryExecutor<R, P, F, ExecutorOutcome<unknown>>,
    input: QueryRunInput<R, P, F>,
    run: AdmittedRun
  ): Promise<ExecutorOutcome<unknown>> {
    try {
      // A connection the executor opens is one attempt row under this run's.
      return await withAttemptScope(run.scope, () => executor.execute(input, run.ctx));
    } catch (error) {
      return this.failed(executor, input, error);
    }
  }

  /** Hand the verdict to the publisher, and answer the caller with both. */
  private async publish<R extends ProviderRequest, P, F>(
    executor: QueryExecutor<R, P, F, ExecutorOutcome<unknown>>,
    input: QueryRunInput<R, P, F>,
    verdict: ExecutorOutcome<unknown>,
    run: AdmittedRun
  ): Promise<AnyCoordinatedOutcome> {
    const { operationId, tabId } = input;
    // The phases go in before the row ends.
    this.phases.get(operationId)?.write(verdict.status);
    const ownsTab = tabId !== undefined && this.newestRunByTab.get(tabId) === operationId;
    // Released before the write, so a run started meanwhile is not stopped as older.
    if (ownsTab) this.newestRunByTab.delete(tabId);
    const { reported, publication } = await publishRun(this.deps, {
      executor,
      input,
      verdict,
      ...(ownsTab
        ? {
            tab: { tabId, results: this.tabResultsOf(executor), target: resultTargetOf(input) }
          }
        : {}),
      keepsVerdict: executor.isWrite?.(input) === true || executor.wrote?.(input, verdict) === true,
      failedOutcome: (error) => this.failed(executor, input, error, verdict),
      durationMs: Math.round(performance.now() - run.clockStart),
      superseded: this.superseded.has(operationId),
      logId: run.logId
    });
    return {
      state: 'completed',
      operationId,
      target: targetOf(input),
      status: reported.status,
      verdict: verdict.status,
      result: reported.result,
      ...(run.logId === undefined ? {} : { operationLogId: run.logId }),
      published: publication.published,
      publication
    };
  }

  /** Begin the `running` log row; a failing log store does not stop the run. */
  private beginLog<R extends ProviderRequest, P, F>(
    executor: QueryExecutor<R, P, F, ExecutorOutcome<unknown>>,
    input: QueryRunInput<R, P, F>
  ): { logId: string | undefined; scope: AttemptScope } {
    const activity = input.activity;
    const parentOperationId = input.owner.kind === 'job' ? input.owner.operationId : null;
    // A grid apply is one `mutation` row from the grid.
    const identity =
      activity !== undefined && activity !== 'none'
        ? { category: activity.category, action: activity.action, source: activity.source }
        : input.publication === 'mutation-receipt'
          ? { category: 'mutation' as const, action: 'apply', source: 'grid' as const }
          : {
              category: 'query' as const,
              action: 'execute',
              source:
                input.owner.kind === 'mcp'
                  ? ('mcp' as const)
                  : input.tabId !== undefined
                    ? ('editor' as const)
                    : ('background' as const)
            };
    // A connection the run opens is a child of its row; with no row, of the row's parent.
    let scope: AttemptScope = { parentOperationId, origin: input.origin, source: identity.source };
    if (!this.deps.operationLogs || activity === 'none') return { logId: undefined, scope };
    try {
      const start = executor.logStart(input);
      const { logId } = this.deps.operationLogs.begin({
        ...start,
        operationId: input.operationId,
        parentOperationId,
        ...identity,
        connectionId: input.profile.id,
        state: 'running'
      });
      scope = {
        parentOperationId: input.operationId,
        origin: start.origin,
        source: identity.source
      };
      return { logId, scope };
    } catch (error) {
      logger.warn(
        { operationId: input.operationId, error: serializeError(error) },
        'The query log row could not begin'
      );
      return { logId: undefined, scope };
    }
  }

  /** Stop an older run of the tab; its row says "Replaced by a newer run". */
  private supersede(operationId: string): void {
    this.superseded.add(operationId);
    this.deps.operationsModel.stop(operationId, 'superseded');
  }

  /** Report a slot wait to the run's row, and to its parent's, which the tab reads. */
  private watchWait(operationId: string, signal: AbortSignal, parent?: AbortSignal): void {
    const parentWait = admissionWaitOf(parent);
    const show = (waiting: boolean) => {
      try {
        this.deps.operationsModel.setWaitingForSlot(operationId, waiting);
      } catch (error) {
        logger.warn({ operationId, error: serializeError(error) }, 'The slot wait was not shown');
      }
    };
    watchAdmission(signal, {
      start: () => {
        show(true);
        this.phases.get(operationId)?.queued();
        parentWait?.start();
      },
      end: () => {
        show(false);
        this.phases.get(operationId)?.dequeued(signal.aborted);
        parentWait?.end();
      }
    });
  }
}

/** A registered run: its context, its log row, and the release of what it holds. */
interface AdmittedRun {
  ctx: ProviderRunContext;
  scope: AttemptScope;
  logId: string | undefined;
  /** `performance.now()` when the run started. */
  clockStart: number;
  release(): void;
}

/** The registry key of an executor: its provider, and its request kind when it has one. */
function executorKey(providerId: string, requestKind?: string): string {
  return requestKind === undefined ? providerId : `${providerId}\u0000${requestKind}`;
}

/** The cancel reason of an operations stop cause. */
function cancelReasonOf(cause: StopCause | undefined): CancelReason {
  if (cause === 'profile-changed' || cause === 'protection-changed') return 'profile-change';
  if (cause === 'shutdown') return 'shutdown';
  if (cause === 'superseded') return 'superseded';
  return 'user';
}

/** Where `input` ran, as its tab result keeps it. */
function resultTargetOf<R extends ProviderRequest, P, F>(
  input: QueryRunInput<R, P, F>
): RunResultTarget {
  return {
    connectionId: input.profile.id,
    ...(input.request.database === undefined ? {} : { database: input.request.database }),
    configRevision: input.configRevision
  };
}

/** Where `input` runs, for its outcome. */
function targetOf<R extends ProviderRequest, P, F>(input: QueryRunInput<R, P, F>): RunTarget {
  return {
    providerId: input.request.providerId,
    connectionId: input.profile.id,
    configRevision: input.configRevision,
    ...(input.request.database === undefined ? {} : { database: input.request.database }),
    ...(input.tabId === undefined ? {} : { tabId: input.tabId })
  };
}

function failedOutcome(error: unknown, logs?: QueryResult['logs']): ExecutorOutcome {
  const message = (error as Error)?.message || 'Unknown error';
  return {
    status: 'error',
    message,
    error,
    result: {
      error: message,
      executedAt: new Date().toISOString(),
      ...(logs && logs.length > 0 ? { logs } : {})
    }
  };
}
