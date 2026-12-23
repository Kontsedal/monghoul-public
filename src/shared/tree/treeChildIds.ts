/**
 * The IDs of the sidebar rows under a collection.
 *
 * A child row's ID is a prefix before its collection's ID: `indexes:`, `schema:`, `validation:`,
 * or `index:<name>:` for an index, its name URI-encoded so it holds no colon. An index row is named
 * by the index, not its position, so a refresh that reorders the list keeps the right row. Index
 * rows are leaves, so a saved expansion holds one only by mistake.
 *
 * A collection's ID starts with `collection:` and a child row's ID never does, so no collection
 * name can read as a child row. A suffix form (`<collection ID>:schema`) would let a collection
 * named `x:schema` read as the schema row of `x`. Stage `m04-tree-child-ids` maps the saved
 * expansion IDs from that older shape.
 *
 * The sidebar (`src/renderer/features/sidebar/`) and the server's expansion rules
 * (`src/sidecar/workspace/uiState/expandedTreeItems.ts`) both read the IDs here.
 */

/** The kinds of child row that stand for a whole collection. */
export type CollectionChildKind = 'indexes' | 'schema' | 'validation';

/** A child row's ID, read: its kind, its collection's ID, and the name of an index row. */
export type CollectionChildRow =
  | { kind: CollectionChildKind; collectionId: string }
  | { kind: 'index'; collectionId: string; indexName: string };

const COLLECTION_PREFIX = 'collection:';

/** A child prefix, then a collection's ID (which can hold any character, a newline too). */
const CHILD_ID = /^(?:(indexes|schema|validation)|index:([^:]*)):(collection:[\s\S]*)$/;

/** The ID of the `indexes`, `schema` or `validation` row under the collection `collectionId`. */
export function collectionChildId(kind: CollectionChildKind, collectionId: string): string {
  return `${kind}:${collectionId}`;
}

/** The ID of the row of the index named `indexName` under the collection `collectionId`. */
export function indexRowId(collectionId: string, indexName: string): string {
  return `index:${encodeURIComponent(indexName)}:${collectionId}`;
}

/** The child row the ID `id` names, or undefined for every other ID. */
export function parseCollectionChildId(id: string): CollectionChildRow | undefined {
  const match = CHILD_ID.exec(id);
  if (!match) return undefined;
  const collectionId = match[3]!;
  if (match[1]) return { kind: match[1] as CollectionChildKind, collectionId };
  try {
    return { kind: 'index', collectionId, indexName: decodeURIComponent(match[2]!) };
  } catch {
    // A `%` that starts no escape: no index row writes one.
    return undefined;
  }
}

/** Whether `id` is a collection's own row (not a row under it, not a database). */
export function isCollectionId(id: string): boolean {
  return id.startsWith(COLLECTION_PREFIX);
}
