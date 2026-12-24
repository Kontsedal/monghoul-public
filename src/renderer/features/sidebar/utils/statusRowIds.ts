/**
 * The ids of the status lines under the tree's lists, in a module that imports nothing.
 *
 * They live apart from `treeIdHelpers.ts`, which imports its types from `sidebar.types.ts`, so
 * the row builders (`sidebar.rows.ts`) and the engine trees can use them without joining a type
 * ring. `bun run cycles` holds the count of such modules at a baseline.
 */

/**
 * The status line under a list (`statusRow` in `sidebar.rows.ts`) takes its parent's id behind
 * `status:`.
 *
 * The prefix is safe against every id test in the sidebar. The connection, database and
 * collection tests are `startsWith` on their own prefix, and the child rows' prefixes
 * (`indexes:`, `schema:`, `validation:`, `index:<n>:`, `@shared/tree/treeChildIds`) are followed by
 * `collection:`. `status:` is none of them.
 */
const STATUS_PREFIX = 'status:';

export function statusRowId(parentId: string): string {
  return `${STATUS_PREFIX}${parentId}`;
}

export function isStatusRowId(id: string): boolean {
  return id.startsWith(STATUS_PREFIX);
}

export function statusRowParentId(id: string): string {
  return id.slice(STATUS_PREFIX.length);
}
