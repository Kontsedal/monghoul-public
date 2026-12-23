import type { QueryResult } from '@shared/types';

/**
 * Result documents this session holds for a tab whose connection keeps them off disk. With
 * `storeResultDocs: 'off'` the documents are stripped from `tab_results.result` before the write,
 * but the renderer reads results only from the `tab:execute-complete` read-back of that row, so the
 * strip alone would hide them from the person who pressed Run. `WorkspaceModel` puts them back on
 * every read of the tab (`restoreResultDocuments`), so every reader sees one answer and disk sees
 * none.
 *
 * One entry per tab, replaced on each run and capped at `resultLimit`; closing a tab drops it. A
 * module-level `Map`: a restart empties it, as the setting promises.
 */
const sessionResults = new Map<string, QueryResult>();

/** Hold this run's documents for the session. Replaces whatever the tab held before. */
export function rememberSessionResult(tabId: string, result: QueryResult): void {
  sessionResults.set(tabId, result);
}

/** What this tab's last run produced, or `undefined` when its documents went to disk as usual. */
export function readSessionResult(tabId: string): QueryResult | undefined {
  return sessionResults.get(tabId);
}

/**
 * Drop what the tab was holding — it closed, or its next result is one that stores normally.
 * Safe to call for a tab that never held anything.
 */
export function forgetSessionResult(tabId: string): void {
  sessionResults.delete(tabId);
}
