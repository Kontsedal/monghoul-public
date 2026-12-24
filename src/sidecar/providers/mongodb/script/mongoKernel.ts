import type { ExactTypeMark, QueryLogEntry, SerializedMongoValue } from '@shared/types';
import type { WriteProtectionInput } from '@shared/writeProtection';
import type { DbOptions, MongoClient } from 'mongodb';
import { readCursorRaw, serializeResultExact } from '../../../platform/exactTypes';
import { endedOutcome, QueryTimeoutError } from '../../run/abortReasons';
import { readCap } from './dbProxy/cursorLimits';
import { createDbProxy } from './dbProxy/dbProxy';
import { readsStoredDocuments } from './dbProxy/sourceDocuments';
import { createWriteGuard } from './dbProxy/writeGuard';
import { type ExplainStatsData, extractExplainStats } from './explainStats';
import { materializeCursor } from './sandbox';
import type { QueryOrigin } from './sandboxGlobals';
import { runScript, type ScriptRun } from './worker/scriptHost';

/**
 * One MongoDB query in the VM sandbox, on the caller's client. The caller registers and records.
 * The sandbox is not an isolation boundary.
 */

/** What the kernel needs to know about who asked and what is protected. Built on the server. */
export interface MongoKernelPolicy {
  /** Which sandbox the code runs in. `'mcp'` withdraws the network globals. */
  sandboxOrigin: QueryOrigin;
  connectionName: string;
  writeProtection: WriteProtectionInput | undefined;
  bypassWriteProtection: boolean;
}

export interface MongoKernelInput {
  client: MongoClient;
  database: string;
  text: string;
  readPreference?: string;
  /** Aborted by Stop, by a newer run on the tab, or by the deadline. */
  signal: AbortSignal;
  /** The run's time budget in ms. It bounds the synchronous VM run. */
  timeoutMs: number;
  /** When the budget ends, as `Date.now()` time. A run that ends after it is a timeout. */
  deadlineAt: number;
  policy: MongoKernelPolicy;
  /** The cap for a cursor the query did not limit itself. */
  resultLimit: number;
  /** The connection's auto-explain setting; `false` turns it off. */
  autoExplain: boolean | undefined;
  /** Answer the plan of the returned cursor at this verbosity instead of its documents. */
  explainVerbosity?: 'queryPlanner' | 'executionStats' | 'allPlansExecution';
  /** Cap even a cursor the code limited, as the stage preview does. */
  capUserLimited?: boolean;
  /** Told before each call that may write is sent. */
  onWrite?: () => void;
}

/** What the run touched, known even when it failed. */
export interface MongoKernelObservations {
  /** The collection methods that ran, for telemetry. */
  operations: string[];
  /** The collections the run wrote to. A run that throws after a write still wrote. */
  written: readonly { dbName: string; collectionName: string }[];
  /** The guard refused a call, even if caught; an auto-run then ends stopped. */
  refusedWrite: boolean;
  /** The run sent a call that is not a known read, so it may have changed data. */
  mayHaveWritten: boolean;
}

export type MongoKernelOutcome =
  | {
      status: 'success';
      /** The serialized value (relaxed Extended JSON with int64 kept). */
      value: SerializedMongoValue;
      /** The exact types the value's text loses. */
      exactTypes?: ExactTypeMark[];
      exactTypesTruncated?: true;
      collectionName: string | undefined;
      /** The one collection read, and whether the rows are its documents. */
      source: { database: string; documents: boolean } | undefined;
      hasMore: boolean;
      explainStats: ExplainStatsData | undefined;
      logs: QueryLogEntry[];
      observations: MongoKernelObservations;
    }
  | {
      /** `unknown`: the run stopped after it sent a write (`stoppedOutcome`). */
      status: 'error' | 'cancelled' | 'unknown';
      /** What the run says: the timeout text, the cancel text or the driver's message. */
      message: string;
      /** The raw error, for the caller's diagnostic log. */
      error: unknown;
      /** Console output captured before the failure. */
      logs: QueryLogEntry[];
      observations: MongoKernelObservations;
    };

export async function runMongoKernel(input: MongoKernelInput): Promise<MongoKernelOutcome> {
  const { client, database, text, signal, policy } = input;
  const logs: QueryLogEntry[] = [];
  /** The script's worker, ended in `finally` whatever happened. */
  let script: ScriptRun | undefined;
  /** The explain clone, declared here so the `finally` below can release it. */
  let cursorForExplain:
    | { explain?: (verbosity: string) => Promise<unknown>; close?: () => Promise<void> }
    | undefined;
  // Read in both branches: a throw after a write still changed documents.
  let refusedWrite = false;
  let observe = (): MongoKernelObservations => ({
    operations: [],
    written: [],
    refusedWrite,
    mayHaveWritten: false
  });
  /** Closes the cursors the code opened; set once the proxy exists. */
  let closeOpened = async (): Promise<void> => {};
  /** Waits for the driver calls in flight; set once the proxy exists. */
  let settleCalls = async (): Promise<void> => {};
  // Armed until the run settles: the worker runs the script's code until then, the `map`
  // functions of a returned cursor included, so Stop and the deadline must end it at any point.
  const stop = () => script?.terminate();
  signal.addEventListener('abort', stop, { once: true });
  try {
    const dbOptions: Record<string, unknown> = {};
    if (input.readPreference) dbOptions['readPreference'] = input.readPreference;
    const db = client.db(database, dbOptions as DbOptions);

    // Each driver call the proxy issues takes the signal (`dbProxyCalls.ts`), so Stop or the
    // deadline ends it. A call with no place for the signal is let go when the signal aborts.
    const {
      proxy: trackedDb,
      getCollectionName,
      getCollectionSource,
      isAnswer,
      isUserLimited,
      getObservations,
      settlePending,
      closeOpened: closeProxyCursors
    } = createDbProxy(db, signal, {
      // The boundary under the text scan: it refuses writes the source never spelled.
      writeGuard: createWriteGuard({
        connectionName: policy.connectionName,
        writeProtection: policy.writeProtection,
        dbName: database,
        bypass: policy.bypassWriteProtection,
        onRefuse: () => {
          refusedWrite = true;
        }
      }),
      openSiblingDb: (name) => client.db(name),
      ...(input.onWrite ? { onWrite: input.onWrite } : {})
    });
    observe = () => {
      const observed = getObservations();
      return {
        operations: observed.operations,
        written: observed.written,
        refusedWrite,
        mayHaveWritten: observed.mayHaveWritten
      };
    };
    closeOpened = closeProxyCursors;
    settleCalls = settlePending;

    // The code runs in its own worker, so Stop and the deadline end it at any point.
    script = runScript({
      db: trackedDb,
      database,
      onLog: (entry) => logs.push(entry),
      data: {
        code: text,
        database,
        // Only an MCP run is code nobody has read, so only it loses network globals.
        origin: policy.sandboxOrigin,
        timeoutMs: input.timeoutMs,
        ...collectionVariableOf(text)
      }
    });
    if (signal.aborted) stop();
    const end = await script.ended;
    // biome-ignore lint/suspicious/noExplicitAny: the value the user's script returned, probed for cursor methods
    let result: any = end.kind === 'cursor' ? end.cursor : end.value;
    /** Whether the script returned what the proxy answered. */
    const returnedAnswer = end.kind === 'cursor' ? isAnswer(result) : end.answer;
    // `vm`'s timeout bounds only the synchronous run; settle what the statement started.
    await settlePending();

    /* After settlement, so no write is left in flight unawaited. */
    if (Date.now() > input.deadlineAt && !signal.aborted) {
      throw new QueryTimeoutError(input.timeoutMs);
    }
    // A stop before this line cut the script or a call. From here every write is known, and a
    // later stop can cut only the reading of the result.
    if (signal.aborted) throw signal.reason ?? new Error('Operation cancelled');

    // Asked of the returned cursor, not the text: a commented `.limit(` must not uncap it.
    const observed = getObservations();
    const userLimited = isUserLimited(result);

    let hasMore = false;
    let wasCursor = false;
    /** The returned cursor was read with promotion off, so `result` holds raw documents. */
    let readRaw = false;
    /* The built cursor's unstarted clone is explained, so nothing the user wrote runs twice. */
    if (
      input.explainVerbosity !== undefined &&
      result?.explain &&
      typeof result.explain === 'function'
    ) {
      // The plan is the answer: nothing is read from the cursor, and no stats are collected.
      result = await result.explain(input.explainVerbosity);
    } else if (result?.next && typeof result.next === 'function') {
      wasCursor = true;
      // Cloned only when explain may need it, and released in `finally`.
      const explainIsPossible =
        input.autoExplain !== false &&
        !/\.explain\s*\(/.test(text) &&
        typeof result.clone === 'function';
      if (explainIsPossible) {
        try {
          cursorForExplain = result.clone();
        } catch {
          // A cursor that cannot be cloned gets no explain. It never gets a replay.
        }
      }
      // Raw reads keep Int32, Double and Long; the script's own reads stay promoted.
      readRaw = readCursorRaw(result);
      const cap = readCap({
        userLimited,
        capUserLimited: input.capUserLimited === true,
        resultLimit: input.resultLimit
      });
      const materialized = await materializeCursor(result, cap, signal);
      // A cut read of a run that wrote keeps its success: its writes finished and are known.
      if (materialized.stopped && !getObservations().mayHaveWritten) {
        throw signal.reason ?? new Error('Operation cancelled');
      }
      // A `map` the code applied runs in its worker, on the documents read here.
      result =
        end.kind === 'cursor' && end.maps > 0 && script
          ? await script.mapDocs(end.id, materialized.docs)
          : materialized.docs;
      hasMore = materialized.hasMore;
    } else if (result?.toArray && typeof result.toArray === 'function') {
      result = await result.toArray();
    }

    /* Explain stats for find and aggregate; a pipeline with a write stage is not explained. */
    const shouldExplain =
      wasCursor &&
      cursorForExplain !== undefined &&
      !observed.explained &&
      !/\.explain\s*\(/.test(text) &&
      !observed.hasWriteStage &&
      input.autoExplain !== false;
    const explainStats = shouldExplain ? await collectExplainStats(cursorForExplain) : undefined;

    const serialized = serializeResultExact(result, readRaw);
    const collectionSource = getCollectionSource();
    const proxyReport = getObservations();
    return {
      status: 'success',
      value: serialized.value as SerializedMongoValue,
      ...(serialized.exactTypes ? { exactTypes: serialized.exactTypes } : {}),
      ...(serialized.exactTypesTruncated ? { exactTypesTruncated: true as const } : {}),
      collectionName: getCollectionName(),
      source: collectionSource && {
        database: collectionSource.database,
        documents:
          returnedAnswer &&
          readsStoredDocuments({
            operations: proxyReport.operations,
            reshaped: proxyReport.reshaped
          })
      },
      hasMore,
      explainStats,
      logs,
      observations: observe()
    };
  } catch (error) {
    // Timeout and Stop abort the same signal; `endedOutcome` reads the reason.
    const observed = observe();
    const { status, message } = endedOutcome(signal, error, {
      mayHaveWritten: observed.mayHaveWritten,
      // A network error after the command went out: the server may have run it.
      replyLost: REPLY_LOST_ERRORS.has((error as Error | undefined)?.name ?? '')
    });
    return {
      status,
      message,
      error,
      logs,
      observations: observed
    };
  } finally {
    signal.removeEventListener('abort', stop);
    // The worker, with any timer the script left pending, ends with the run.
    script?.terminate();
    // Release the explain clone whether or not the explain ran. See where it is taken.
    if (cursorForExplain && typeof cursorForExplain.close === 'function') {
      await cursorForExplain.close().catch(() => {});
    }
    // A stopped worker leaves its calls in flight here: each took the signal or is let go.
    await settleCalls();
    // And every cursor the code opened: the answer is already read out of the returned one.
    await closeOpened();
  }
}

/** Plan and index stats from a cursor clone; best-effort. */
async function collectExplainStats(
  cursor: { explain?: (verbosity: string) => Promise<unknown> } | undefined
): Promise<ExplainStatsData | undefined> {
  if (typeof cursor?.explain !== 'function') return undefined;
  try {
    const explainResult = await cursor.explain('executionStats');
    return explainResult ? extractExplainStats(explainResult) : undefined;
  } catch {
    return undefined;
  }
}

/** The driver's errors of a connection that closed after a command went out, by class name. */
const REPLY_LOST_ERRORS = new Set(['MongoNetworkError', 'MongoNetworkTimeoutError']);

/** The `collection` variable of a query that starts `collection.`, named by `// collection: x`. */
function collectionVariableOf(text: string): { collectionVariable?: string } {
  if (!/^\s*collection\s*\./.test(text)) return {};
  const named = text.match(/\/\/\s*collection:\s*(\w+)/i)?.[1];
  return named === undefined ? {} : { collectionVariable: named };
}
