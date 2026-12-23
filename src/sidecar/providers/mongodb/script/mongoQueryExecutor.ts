import type { SafeActivityTarget } from '@shared/activity';
import { MONGODB_PROVIDER_ID } from '@shared/providers/providerTypes';
import type {
  MongoRequest,
  MongoRunPolicy,
  RunAuthorization,
  RunOwner
} from '@shared/providers/queryRun';
import { storesResultDocuments } from '@shared/query/queryResultStorage';
import type { QuerySelection } from '@shared/query/querySelection';
import { checkWriteProtection } from '@shared/writeProtection';
import { type ConnectionData, DEFAULT_TIMEOUT_MS } from '../../../connections/connectionsModel';
import { mongoTarget } from '../../../operations/activity/mongoTarget';
import type { OperationLogsModel } from '../../../operations/operationLogsModel';
import { logger, serializeError } from '../../../platform/logger';
import { watchQuery } from '../../../query/eventLoopStall';
import {
  docCountBucket,
  durationBucket,
  errorCategory,
  getTelemetry,
  queryShape,
  TelemetryEvents
} from '../../../telemetry';
import { abortOutcome } from '../../run/abortReasons';
import type { ExecutorOutcome, QueryExecutor, QueryRunInput } from '../../run/queryRunCoordinator';
import { mongoExecutionDigest } from '../../run/requestDigest';
import type { ConnectionPool } from '../client/connectionPool';
import { type MongoKernelObservations, runMongoKernel } from './mongoKernel';
import { DEFAULT_RESULT_CAP } from './sandbox';
import { AUTO_RUN_NETWORK_DENIED_MESSAGE } from './sandboxGlobals';

/**
 * The MongoDB query executor of the run coordinator.
 *
 * It owns the MongoDB half of a run: the source-text protection scan before registration, the
 * pooled client, the kernel (`mongoKernel.ts`), the tab payload, the log row with its stored
 * response, the telemetry and the report of written collections. The coordinator owns the
 * lifecycle around it.
 */

export type MongoRunInput = QueryRunInput<MongoRequest, MongoRunPolicy, ConnectionData>;

export interface MongoExecutorOutcome extends ExecutorOutcome {
  observations: MongoKernelObservations;
}

/** The message of the auto-run stopped state. */
export const AUTO_RUN_STOPPED_TEXT =
  'Auto-run stopped before a command that can change data. Press Run to run the query.';

/** Every target protected: an auto-run's guard, whatever the connection's setting. */
const PROTECT_EVERYTHING = { enabled: true } as const;

function isAutoRun(input: MongoRunInput): boolean {
  return input.policy.sandboxOrigin === 'autoRun';
}

/** The run's log target: the collection once the run names it. */
function runTarget(input: MongoRunInput, collection?: string): SafeActivityTarget {
  return mongoTarget(
    { id: input.profile.id, name: input.profile.name, configRevision: input.configRevision },
    input.request.database,
    collection
  );
}

function protectionOf(input: MongoRunInput) {
  return isAutoRun(input) ? PROTECT_EVERYTHING : input.profile.writeProtection;
}

function autoRunStoppedResult(text: string = AUTO_RUN_STOPPED_TEXT) {
  return {
    error: text,
    executedAt: new Date().toISOString(),
    autoRunStopped: true
  };
}

/** Told which collections a run wrote to, after it ends. */
type CollectionsWritten = (
  connectionId: string,
  written: readonly { dbName: string; collectionName: string }[]
) => void;

export interface MongoQueryExecutorDeps {
  connectionPool: Pick<ConnectionPool, 'getOrCreate'>;
  operationLogsModel?: Pick<OperationLogsModel, 'prepareQueryResponse'>;
  onCollectionsWritten?: CollectionsWritten;
}

export function createMongoQueryExecutor(
  deps: MongoQueryExecutorDeps
): QueryExecutor<MongoRequest, MongoRunPolicy, ConnectionData, MongoExecutorOutcome> {
  return {
    providerId: 'mongodb',

    describe: (input) => ({
      title: `Query on ${input.request.database}`,
      progress: 'Executing query…'
    }),

    digest: (input) =>
      mongoExecutionDigest({
        connectionId: input.profile.id,
        configRevision: input.configRevision,
        request: input.request,
        resultLimit: input.executionOptions.resultLimit,
        policy: input.policy
      }),

    refuse(input) {
      // The source-text scan: a warning the user already saw, enforced here again because the
      // server does not trust the renderer's copy of it. The driver guard in the kernel refuses
      // what the text never spelled.
      const destructive = checkWriteProtection(
        protectionOf(input),
        input.request.database,
        input.request.text
      );
      if (destructive.length === 0) return undefined;
      if (isAutoRun(input)) {
        return { message: AUTO_RUN_STOPPED_TEXT, result: autoRunStoppedResult() };
      }
      if (input.policy.bypassWriteProtection) return undefined;
      return { message: `Write protection blocked: ${destructive.join(', ')}` };
    },

    storesDocuments: (input) => storesResultDocuments(input.profile.storeResultDocs),

    // The text does not say whether a script writes, so the proxy reports what it sent.
    wrote: (_input, outcome) => outcome.observations?.mayHaveWritten === true,

    async execute(input, ctx) {
      const { profile, request, policy } = input;
      // Name this query while it runs, so a blocked event loop can be attributed to it after the
      // loop comes back. `eventLoopStall.ts` says why that is a report rather than a repair.
      const stopWatchingForStall = watchQuery({
        operationId: ctx.operationId,
        connectionId: profile.id,
        dbName: request.database,
        startedAt: ctx.startedAt
      });
      let observations: MongoKernelObservations = {
        operations: [],
        written: [],
        refusedWrite: false,
        mayHaveWritten: false
      };
      try {
        const connectStart = Date.now();
        let client: Awaited<ReturnType<ConnectionPool['getOrCreate']>>;
        // The connect ends on its own server selection timeout, which names a refused or an
        // unreachable server. The run's deadline would end it first and call it a slow query.
        const connectSignal = ctx.stopSignal ?? ctx.signal;
        try {
          client = await deps.connectionPool.getOrCreate(profile, connectSignal);
        } catch (error) {
          const { message, cancelled } = abortOutcome(connectSignal, error);
          const status = cancelled ? 'cancelled' : 'error';
          return failure(input, ctx.operationId, status, message, error, [], observations);
        }
        const connectionTimeMs = Date.now() - connectStart;
        // Connected after the deadline: the query has no time left, so it does not start.
        if (ctx.signal.aborted) {
          const { message, cancelled } = abortOutcome(ctx.signal, undefined);
          const status = cancelled ? 'cancelled' : 'error';
          return failure(input, ctx.operationId, status, message, undefined, [], observations);
        }

        const kernel = await runMongoKernel({
          client,
          database: request.database,
          text: request.text,
          ...(request.readPreference ? { readPreference: request.readPreference } : {}),
          signal: ctx.signal,
          timeoutMs: input.executionOptions.timeoutMs,
          deadlineAt: ctx.deadlineAt,
          policy: {
            sandboxOrigin: policy.sandboxOrigin,
            connectionName: profile.name,
            writeProtection: protectionOf(input),
            // An auto-run never bypasses: nobody confirmed anything.
            bypassWriteProtection: !isAutoRun(input) && policy.bypassWriteProtection
          },
          resultLimit: input.executionOptions.resultLimit,
          autoExplain: profile.autoExplain,
          // From the first write on, a newer run of the tab is refused and does not stop this one.
          onWrite: () => ctx.writing?.()
        });
        observations = kernel.observations;
        // An auto-run that met a refusal stops, even when its code caught the error and went
        // on: what it did after the refusal is not what opening the tab should show.
        if (isAutoRun(input) && kernel.observations.refusedWrite) {
          return {
            status: 'error',
            message: AUTO_RUN_STOPPED_TEXT,
            observations,
            result: {
              ...autoRunStoppedResult(),
              ...(kernel.logs.length > 0 ? { logs: kernel.logs } : {})
            }
          };
        }
        // An auto-run that reached for the network stops the same way, so the tab offers its Run
        // button: its text already says to press Run.
        if (
          isAutoRun(input) &&
          kernel.status !== 'success' &&
          kernel.message.includes(AUTO_RUN_NETWORK_DENIED_MESSAGE)
        ) {
          return {
            status: 'error',
            message: AUTO_RUN_NETWORK_DENIED_MESSAGE,
            observations,
            result: {
              ...autoRunStoppedResult(AUTO_RUN_NETWORK_DENIED_MESSAGE),
              ...(kernel.logs.length > 0 ? { logs: kernel.logs } : {})
            }
          };
        }
        if (kernel.status !== 'success') {
          return failure(
            input,
            ctx.operationId,
            kernel.status,
            kernel.message,
            kernel.error,
            kernel.logs,
            observations
          );
        }

        const executionTimeMs = Date.now() - ctx.startedAt;
        logger.info(
          {
            operationId: ctx.operationId,
            connectionId: profile.id,
            dbName: request.database,
            mode: 'query',
            executionTimeMs,
            connectionTimeMs,
            collectionName: kernel.collectionName,
            hasMore: kernel.hasMore
          },
          'Query executed successfully (fast mode)'
        );
        return {
          status: 'success',
          observations,
          result: {
            value: kernel.value,
            ...(kernel.exactTypes ? { exactTypes: kernel.exactTypes } : {}),
            ...(kernel.exactTypesTruncated ? { exactTypesTruncated: true } : {}),
            executedAt: new Date().toISOString(),
            executionTimeMs,
            connectionTimeMs,
            collectionName: kernel.collectionName,
            // Where the rows came from: the result's actions write
            // there, and its operation ID is the result's generation.
            source: {
              connectionId: profile.id,
              database: kernel.source?.database ?? request.database,
              operationId: ctx.operationId,
              configRevision: input.configRevision,
              documents: kernel.source?.documents ?? false
            },
            hasMore: kernel.hasMore,
            resultLimit: input.executionOptions.resultLimit,
            ...(request.selection
              ? { selection: { ...request.selection, text: request.text } }
              : {}),
            explainStats: kernel.explainStats,
            logs: kernel.logs.length > 0 ? kernel.logs : undefined
          }
        };
      } finally {
        stopWatchingForStall();
        // A run that throws after a write still changed the documents.
        if (observations.written.length > 0) {
          deps.onCollectionsWritten?.(profile.id, observations.written);
        }
      }
    },

    logStart(input) {
      return {
        providerId: MONGODB_PROVIDER_ID,
        origin: input.policy.logOrigin,
        target: runTarget(input),
        request: input.request
      };
    },

    async logFinish(input, outcome, { durationMs, superseded }) {
      if (outcome.status === 'success') {
        const value = outcome.result.value;
        // A non-array result counts as one document.
        const documentCount = Array.isArray(value) ? value.length : 1;
        // The connection's own setting, which can only make this stricter than the global mode.
        const response = deps.operationLogsModel
          ? await deps.operationLogsModel.prepareQueryResponse(value, input.profile.storeResultDocs)
          : undefined;
        return {
          state: 'success',
          durationMs,
          counts: { returned: String(documentCount) },
          ...(response === undefined ? { responseCapture: 'suppressed' } : { response }),
          target: runTarget(input, outcome.result.collectionName)
        };
      }
      return {
        state: outcome.status,
        durationMs,
        ...(outcome.message === undefined
          ? {}
          : {
              error: {
                code: outcome.status === 'cancelled' ? 'OPERATION_CANCELLED' : 'QUERY_FAILED',
                message: outcome.message
              }
            }),
        // `superseded` is a reason, not a status: the row is `cancelled`.
        ...(superseded ? { reason: 'superseded' } : {})
      };
    },

    track(input, outcome, durationMs) {
      const origin = input.policy.sandboxOrigin;
      // Absent when the executor threw and the coordinator built the failure itself.
      const shape = {
        provider: MONGODB_PROVIDER_ID,
        ...queryShape(outcome.observations?.operations ?? [])
      };
      if (outcome.status === 'success') {
        const value = outcome.result.value;
        getTelemetry().track(TelemetryEvents.QUERY_EXECUTED, {
          success: true,
          duration_bucket: durationBucket(durationMs),
          doc_count_bucket: docCountBucket(Array.isArray(value) ? value.length : 1),
          // A human or an assistant: an AI-driven query is not evidence of what a person does.
          origin,
          ...shape
        });
      } else if (outcome.status === 'cancelled') {
        // A query people stop is a query that took too long, and the bucket says how long they
        // waited. Counting it as a failure would put it beside an auth error.
        getTelemetry().track(TelemetryEvents.QUERY_CANCELLED, {
          duration_bucket: durationBucket(durationMs),
          origin,
          ...shape
        });
      } else {
        getTelemetry().track(TelemetryEvents.QUERY_FAILED, {
          error_category: errorCategory(outcome.message ?? ''),
          duration_bucket: durationBucket(durationMs),
          origin,
          ...shape
        });
      }
    }
  };
}

function failure(
  input: MongoRunInput,
  operationId: string,
  status: 'error' | 'cancelled' | 'unknown',
  message: string,
  error: unknown,
  logs: MongoExecutorOutcome['result']['logs'] & object,
  observations: MongoKernelObservations
): MongoExecutorOutcome {
  logger.error(
    {
      operationId,
      connectionId: input.profile.id,
      dbName: input.request.database,
      mode: 'query',
      error: serializeError(error),
      status
    },
    'Query execution failed (fast mode)'
  );
  return {
    status,
    message,
    error,
    observations,
    result: {
      error: message,
      ...(status === 'unknown' ? { outcome: 'unknown' as const } : {}),
      executedAt: new Date().toISOString(),
      logs: logs.length > 0 ? logs : undefined
    }
  };
}

/** The parts of a MongoDB run a route or MCP tool decides. Everything else comes from them. */
export interface MongoRunRequest {
  operationId: string;
  tabId?: string;
  connection: ConnectionData;
  database: string;
  text: string;
  readPreference?: string;
  /** The place of `text` in the tab's code, for a selection Run. */
  selection?: QuerySelection;
  /** The caller's cap, when it asked for one; else the connection's, else 1000. */
  resultLimit?: number;
  owner: RunOwner;
  authorization: RunAuthorization;
  policy: MongoRunPolicy;
}

/** Build the coordinator input of a MongoDB run, on the server. */
export function mongoRunInput(run: MongoRunRequest): MongoRunInput {
  const { connection } = run;
  return {
    operationId: run.operationId,
    ...(run.tabId === undefined ? {} : { tabId: run.tabId }),
    profile: { ...connection, providerId: 'mongodb' },
    configRevision: connection.configRevision ?? 1,
    request: {
      version: 1,
      providerId: 'mongodb',
      kind: 'javascript',
      database: run.database,
      text: run.text,
      ...(run.readPreference === undefined ? {} : { readPreference: run.readPreference }),
      ...(run.selection === undefined ? {} : { selection: run.selection })
    },
    origin: run.policy.logOrigin,
    owner: run.owner,
    policy: run.policy,
    authorization: run.authorization,
    executionOptions: {
      resultLimit: run.resultLimit ?? connection.resultCap ?? DEFAULT_RESULT_CAP,
      timeoutMs: connection.timeout ?? DEFAULT_TIMEOUT_MS
    },
    publication: 'query-result'
  };
}
