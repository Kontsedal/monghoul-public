/**
 * The whole result of a provider tab's last run, held for this session while its profile keeps
 * result data off disk.
 *
 * The disk copy is `rowsWithheld`, or keeps no error detail, hint or constraint
 * (`storedSqlResult`). Every read of a tab goes through `WorkspaceModel.readTab`,
 * which puts this result back over the stored copy of the same operation, so `tab.get` and the
 * two run events show the same result. A run whose copy stores normally, a close and a delete
 * drop the entry. A restart empties the map, and the tab then shows the withheld copy, which the
 * client words as results that were not saved.
 *
 * It is the provider half of `sessionResults.ts`, typed for the SQL and Redis envelopes, so a
 * MongoDB result never meets a provider tab. A Redis console holds its reply here too: without
 * it the reply would read as not saved after the next read of the tab, and Export would offer a
 * file the route refuses.
 */
import type { RedisResult } from '@shared/providers/redis/redisResult';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import type { Tab } from '@shared/types';

const held = new Map<string, SqlResult | RedisResult>();

/** Hold this run's whole result for the session. Replaces what the tab held before. */
export function rememberProviderResult(tabId: string, result: SqlResult | RedisResult): void {
  held.set(tabId, result);
}

/** Drop what the tab held: it closed, or its next result stores normally. */
export function forgetProviderResult(tabId: string): void {
  held.delete(tabId);
}

/** The tab with its whole result when it holds a stored copy of the run this session kept. */
export function withProviderSession(tab: Tab): Tab {
  if (tab.type !== 'provider-query' && tab.type !== 'redis') return tab;
  const stored = tab.result;
  if (!stored || 'unavailable' in stored) return tab;
  const live = held.get(tab.id);
  if (!live || live.operationId !== stored.operationId) return tab;
  // Each tab type takes its own engine's result only.
  if (tab.type === 'redis') return live.providerId === 'redis' ? { ...tab, result: live } : tab;
  return live.providerId !== 'redis' ? { ...tab, result: live } : tab;
}
