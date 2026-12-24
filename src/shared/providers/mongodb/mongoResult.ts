import type { QueryResult } from '../../types';

/**
 * The stored form of a MongoDB query result, with a top-level integer `version`: absent is a v1
 * payload (every release before 2.0), `1` the first v2 payload, and both decode as they are. Any
 * other value (`null` and `"1"` included) is from a later version: the tab shows an unavailable
 * result, never a guess, and the row stays until the tab's next result write. Top-level beside
 * `executing` and `chartConfig`, because two SQL reads look there (`workspaceRepository.ts`'s
 * clearStaleExecutingFlags and `workspace/tabs/tabSearch.ts`).
 */

/** The version this build writes into every stored result. */
export const MONGO_RESULT_VERSION = 1;

/** The text a tab shows for a stored result of a version this build cannot read. */
export const UNAVAILABLE_RESULT_TEXT =
  'This result was saved by a newer version of Monghoul and cannot be shown. Run the query again.';

/** The stored result with this build's version on it. */
export function withResultVersion<T extends QueryResult>(result: T): T {
  return { ...result, version: MONGO_RESULT_VERSION };
}

/**
 * Read a stored result. `undefined` and `null` mean the tab has none. A v1 payload and a
 * version-1 payload come back as they are. Anything else (another version, or a value that is
 * not an object) comes back as an unavailable result: the error text above, with no documents.
 *
 * The read never throws, because one unreadable result must not stop the workspace from loading.
 */
export function decodeStoredResult(raw: unknown): QueryResult | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) return unavailableResult();
  const version = (raw as { version?: unknown }).version;
  if (version === undefined || version === MONGO_RESULT_VERSION) return raw as QueryResult;
  return unavailableResult();
}

/**
 * No `version`, on purpose: the first write after this read (a run's start, a chart save, a
 * clone) stores this form with this build's version, and a made-up `version: 99` would tell the
 * newer build that wrote the original that this text is its payload. That
 * first write replaces the unknown payload.
 */
function unavailableResult(): QueryResult {
  return { error: UNAVAILABLE_RESULT_TEXT, executing: false };
}
