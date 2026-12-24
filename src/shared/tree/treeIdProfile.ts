/**
 * The profile an expansion ID belongs to, one rule for the sidecar (which removes a deleted
 * profile's saved IDs) and the sidebar (which drops them in memory, so a save cannot write them
 * back). The IDs (`src/renderer/utils/treeIds.ts`) are `connection:<id>`, then `db:` and
 * `collection:` joined by `TREE_ID_SEPARATOR`, connection ID first; a collection's child row
 * prefixes the collection's ID (`indexes:`, `schema:`, `validation:`, `index:<n>:`, see
 * `@shared/tree/treeChildIds`). The older suffix shape, mapped by stage `m04-tree-child-ids`, starts
 * with `collection:` and matches too.
 */
import { parseCollectionChildId } from './treeChildIds';
import { TREE_ID_SEPARATOR } from './treeIdSeparator';

/** The profile whose row the expansion ID `treeId` is; undefined for a folder or another ID. */
export function profileOfTreeId(treeId: unknown): string | undefined {
  if (typeof treeId !== 'string') return undefined;
  if (treeId.startsWith('connection:')) return treeId.slice('connection:'.length);
  const id = parseCollectionChildId(treeId)?.collectionId ?? treeId;
  for (const prefix of ['db:', 'collection:']) {
    if (!id.startsWith(prefix)) continue;
    const end = id.indexOf(TREE_ID_SEPARATOR, prefix.length);
    return end > prefix.length ? id.slice(prefix.length, end) : undefined;
  }
  return undefined;
}
