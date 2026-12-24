/**
 * The ids of the tree's hidden rows ("3 hidden"), in a module that imports nothing, as
 * `statusRowIds.ts`: the expansion, the row gestures and the engine members read them.
 *
 * A hidden row takes its container's id behind `hidden:`. The prefix is safe against every id test
 * in the sidebar, for the reason `statusRowIds.ts` gives for `status:`. The hidden children under
 * the row keep their own ids, so their gestures and menus are a normal row's.
 */
const HIDDEN_PREFIX = 'hidden:';

export function hiddenRowId(parentId: string): string {
  return `${HIDDEN_PREFIX}${parentId}`;
}

export function isHiddenRowId(id: string): boolean {
  return id.startsWith(HIDDEN_PREFIX);
}

export function hiddenRowParentId(id: string): string {
  return id.slice(HIDDEN_PREFIX.length);
}
