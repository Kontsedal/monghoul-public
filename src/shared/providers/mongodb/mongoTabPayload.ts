/**
 * The stored form of a MongoDB query tab.
 *
 * A query tab's `tabs.data` carries a top-level integer `version`. Absent means the 1.x form,
 * which every release before 2.0 wrote and which decodes as version 1; the next write to the row
 * adds `version: 1`. Another value (`null` and `"1"` included) is a payload from a later version of
 * the app: the tab reads as unavailable, with its stored code when that is a string, and nothing
 * rewrites the row. Unknown fields stay in the row, because every write merges into it.
 *
 * The other tab kinds hold app view state with no provider request and carry no version.
 */

/** The version this build writes into every query tab row. */
export const MONGO_TAB_VERSION = 1;

/** The text a query tab saved by a newer version of the app shows. */
export const UNAVAILABLE_TAB_TEXT =
  'This tab was saved by a newer version of Monghoul and cannot be opened here. Its query is kept.';

/** Whether this build reads a stored query payload: the 1.x form (no version) or version 1. */
export function isKnownTabPayload(raw: unknown): boolean {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return true;
  if (!Object.hasOwn(raw, 'version')) return true;
  return (raw as { version?: unknown }).version === MONGO_TAB_VERSION;
}
