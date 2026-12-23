import type { QueryResult, StoredQueryResult } from '../types';

/**
 * Take the documents out of a query result, leaving what the app needs to redraw the tab; this is
 * what a `storeResultDocs: 'off'` connection writes to disk. A keep-list, so a field added to
 * `QueryResult` later is dropped by default.
 *
 * `value` and `logs` go (a printed document lands in `logs`). The timings, collection name, cap
 * flags, explain stats, error and chart config stay. `chartConfig` lives inside
 * `tab_results.result` (`tabSearch.ts` reads it), so dropping the whole result would delete a saved
 * chart. `error` stays on purpose: it may quote a document, but a result with no error reads as a
 * successful empty query.
 */
export function stripResultDocuments(result: QueryResult): StoredQueryResult {
  return {
    // The payload version: without it a stripped result would read as a v1 payload.
    ...(result.version !== undefined && { version: result.version }),
    // A flag, no document: the tab must still say why the auto-run stopped after a restart.
    ...(result.autoRunStopped !== undefined && { autoRunStopped: result.autoRunStopped }),
    ...(result.error !== undefined && { error: result.error }),
    // A word, no document: a restored tab still says that some changes may be saved.
    ...(result.outcome !== undefined && { outcome: result.outcome }),
    ...(result.executedAt !== undefined && { executedAt: result.executedAt }),
    ...(result.executionTimeMs !== undefined && { executionTimeMs: result.executionTimeMs }),
    ...(result.connectionTimeMs !== undefined && { connectionTimeMs: result.connectionTimeMs }),
    ...(result.executing !== undefined && { executing: result.executing }),
    ...(result.startedAt !== undefined && { startedAt: result.startedAt }),
    ...(result.collectionName !== undefined && { collectionName: result.collectionName }),
    // Names, a revision and an operation ID, no document: a restored tab's actions still know
    // where its rows came from.
    ...(result.source !== undefined && { source: result.source }),
    ...(result.chartConfig !== undefined && { chartConfig: result.chartConfig }),
    ...(result.hasMore !== undefined && { hasMore: result.hasMore }),
    ...(result.resultLimit !== undefined && { resultLimit: result.resultLimit }),
    ...(result.explainStats !== undefined && { explainStats: result.explainStats }),
    // The operation names no document; `result_get` reads it to answer `suppressed`.
    ...(result.operationId !== undefined && { operationId: result.operationId }),
    ...(result.executingOperationId !== undefined && {
      executingOperationId: result.executingOperationId
    }),
    // Names and a revision, no document.
    ...(result.runTarget !== undefined && { runTarget: result.runTarget }),
    // A part of the tab's code, which is on disk anyway: without it Load more after a
    // restart would run the whole script in place of the selection.
    ...(result.selection !== undefined && { selection: result.selection }),
    // Only when documents were taken out: an empty result stays empty.
    ...((result.value !== undefined || result.logs !== undefined) && {
      documentsWithheld: true as const
    })
  };
}

/**
 * Put back what {@link stripResultDocuments} took out, for this session. The renderer reads results
 * only from storage, so an `off` connection would show an empty grid; the documents are held in
 * memory (`sidecar/workspace/tabs/sessionResults.ts`). `stored` wins every field it kept (`executing`, a
 * later chart edit); `live` fills only the holes.
 */
export function restoreResultDocuments(stored: StoredQueryResult, live: QueryResult): QueryResult {
  // The documents are back, so the mark that they were withheld goes.
  const { documentsWithheld: _withheld, ...kept } = stored;
  return { ...live, ...kept };
}

/**
 * Whether this connection writes its result documents to disk.
 *
 * Absent means yes, so a connection saved before the setting existed keeps its results.
 */
export function storesResultDocuments(storeResultDocs: 'on' | 'off' | undefined): boolean {
  return storeResultDocs !== 'off';
}
