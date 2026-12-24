/**
 * The `mongodb.preview` and `mongodb.generated` features: the builder's stage preview and the
 * toolbar's Explain run caller code inline; the result viewer's document actions and inline edit
 * run generated code. Both borrow the entry's operation and run through the query kernel on the
 * runtime's pool. The entry builds the policy, not the renderer: the bypass holds only for a write
 * confirmed by digest. A failed or stopped run throws `AdhocRunFailed` with its answer, so the
 * outer operation settles failed or cancelled and the entry still answers inline.
 */
import type { QueryLogEntry } from '@shared/types';
import { type ConnectionData, DEFAULT_TIMEOUT_MS } from '../../../connections/connectionsModel';
import type { FeatureContext } from '../../../operations/outerOperation';
import { logger, serializeError } from '../../../platform/logger';
import { abortOutcome, QueryTimeoutError } from '../../run/abortReasons';
import type { MongoCatalogModel } from '../catalog/mongoCatalogModel';
import type { ConnectionPool } from '../client/connectionPool';
import { runMongoKernel } from './mongoKernel';
import { DEFAULT_RESULT_CAP, PREVIEW_RESULT_CAP } from './sandbox';

/** What a preview, an Explain or a generated write answers. */
export interface AdhocAnswer {
  success: boolean;
  result?: unknown;
  error?: string;
  collectionName?: string;
  connectionTimeMs?: number;
  hasMore?: boolean;
  /** console.log, print and printjson output captured during the run. */
  logs?: QueryLogEntry[];
}

/** The answer and what the run touched, for the entry's log row. */
export interface AdhocRun {
  answer: AdhocAnswer;
  /** The collection methods that ran. */
  operations: string[];
  /** The collections the run wrote to. */
  written: readonly { dbName: string; collectionName: string }[];
  /** The run stopped after it sent a write, so some changes may be saved. */
  unknown?: true;
}

/** A run that failed or stopped. The entry answers `run.answer` inline. */
export class AdhocRunFailed extends Error {
  readonly run: AdhocRun;
  constructor(run: AdhocRun) {
    super(run.answer.error ?? 'Unknown error');
    this.name = 'AdhocRunFailed';
    this.run = run;
  }
}

export interface PreviewRequest {
  database: string;
  code: string;
  /** Answer the plan of the cursor the code returned. */
  explain?: boolean;
  explainVerbosity?: 'queryPlanner' | 'executionStats' | 'allPlansExecution';
  /** The standard cap in place of the preview cap. */
  noLimit?: boolean;
  /** True only for a write the user confirmed by digest. */
  bypassWriteProtection: boolean;
}

export interface GeneratedRequest {
  database: string;
  code: string;
  /** True only for a write the user confirmed by digest. */
  bypassWriteProtection: boolean;
}

export class PreviewFeatures {
  private readonly pool: Pick<ConnectionPool, 'getOrCreate'>;
  private readonly catalog: Pick<MongoCatalogModel, 'collectionWritten'>;

  constructor(deps: {
    pool: Pick<ConnectionPool, 'getOrCreate'>;
    catalog: Pick<MongoCatalogModel, 'collectionWritten'>;
  }) {
    this.pool = deps.pool;
    this.catalog = deps.catalog;
  }

  /** The stage preview and Explain (`mongodb.preview`). */
  preview(
    connection: ConnectionData,
    request: PreviewRequest,
    context: FeatureContext
  ): Promise<AdhocRun> {
    return this.run(connection, context, {
      database: request.database,
      code: request.code,
      bypassWriteProtection: request.bypassWriteProtection,
      resultLimit: request.noLimit ? DEFAULT_RESULT_CAP : PREVIEW_RESULT_CAP,
      ...(request.explain ? { explainVerbosity: request.explainVerbosity ?? 'executionStats' } : {})
    });
  }

  /** A write the app generated: a document action or an inline edit (`mongodb.generated`). */
  generated(
    connection: ConnectionData,
    request: GeneratedRequest,
    context: FeatureContext
  ): Promise<AdhocRun> {
    return this.run(connection, context, {
      database: request.database,
      code: request.code,
      bypassWriteProtection: request.bypassWriteProtection,
      resultLimit: PREVIEW_RESULT_CAP
    });
  }

  private async run(
    connection: ConnectionData,
    context: FeatureContext,
    input: {
      database: string;
      code: string;
      bypassWriteProtection: boolean;
      resultLimit: number;
      explainVerbosity?: 'queryPlanner' | 'executionStats' | 'allPlansExecution';
    }
  ): Promise<AdhocRun> {
    // The run's own signal: the borrowed one (a Cancel, a disconnect, a delete, an edit, a tab
    // close) or the connection's timeout, whichever comes first.
    const timeout = connection.timeout ?? DEFAULT_TIMEOUT_MS;
    const controller = new AbortController();
    const onStop = () => controller.abort(context.signal.reason);
    if (context.signal.aborted) controller.abort(context.signal.reason);
    else context.signal.addEventListener('abort', onStop, { once: true });
    const timer = setTimeout(() => controller.abort(new QueryTimeoutError(timeout)), timeout);
    const deadlineAt = Date.now() + timeout;
    try {
      const connectStart = Date.now();
      let client: Awaited<ReturnType<ConnectionPool['getOrCreate']>>;
      const notRun = (message: string) =>
        new AdhocRunFailed({
          answer: { success: false, error: message },
          operations: [],
          written: []
        });
      // The connect ends on its own server selection timeout, which names a refused or an
      // unreachable server; the timer would end it first and call it a slow query.
      try {
        client = await this.pool.getOrCreate(connection, context.signal);
      } catch (error) {
        throw notRun(abortOutcome(context.signal, error).message);
      }
      // Connected after the time limit: the code has no time left, so it does not start.
      if (controller.signal.aborted)
        throw notRun(abortOutcome(controller.signal, undefined).message);
      const connectionTimeMs = Date.now() - connectStart;

      const outcome = await runMongoKernel({
        client,
        database: input.database,
        text: input.code,
        signal: controller.signal,
        timeoutMs: timeout,
        deadlineAt,
        policy: {
          sandboxOrigin: 'user',
          connectionName: connection.name,
          writeProtection: connection.writeProtection,
          bypassWriteProtection: input.bypassWriteProtection
        },
        resultLimit: input.resultLimit,
        autoExplain: false,
        capUserLimited: true,
        ...(input.explainVerbosity ? { explainVerbosity: input.explainVerbosity } : {})
      });
      const { operations, written } = outcome.observations;
      // A run that wrote and then failed still wrote: its listings turn stale either way.
      await this.markWritten(connection, written);
      const logs = outcome.logs.length > 0 ? outcome.logs : undefined;
      if (outcome.status === 'success') {
        return {
          answer: {
            success: true,
            result: outcome.value,
            collectionName: outcome.collectionName,
            connectionTimeMs,
            hasMore: outcome.hasMore,
            ...(logs ? { logs } : {})
          },
          operations,
          written
        };
      }
      throw new AdhocRunFailed({
        answer: { success: false, error: outcome.message, ...(logs ? { logs } : {}) },
        operations,
        written,
        ...(outcome.status === 'unknown' ? { unknown: true as const } : {})
      });
    } finally {
      clearTimeout(timer);
      context.signal.removeEventListener('abort', onStop);
    }
  }

  private async markWritten(
    connection: ConnectionData,
    written: readonly { dbName: string; collectionName: string }[]
  ): Promise<void> {
    for (const { dbName, collectionName } of written) {
      try {
        await this.catalog.collectionWritten({
          connectionId: connection.id,
          dbName,
          collectionName
        });
      } catch (error) {
        logger.warn(
          { connectionId: connection.id, error: serializeError(error) },
          'A written collection could not be marked'
        );
      }
    }
  }
}
