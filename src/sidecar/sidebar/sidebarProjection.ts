/**
 * What a sidebar read returns. A sidebar tree read writes nothing, so two reads cannot race.
 *
 * The read projects. It returns the stored nodes, less a node whose item is gone and less a second node of
 * one item, and adds a placeholder node for each item that has none, at the end of the section's
 * root in the items' order. A placeholder's ID is `item:<section>:<itemId>`; a move or a reorder
 * that names one creates its stored node in the move's transaction
 * (`SidebarTreeRepository.resolvePlaceholdersIn`).
 */
import type { SidebarTreeNode } from '../../shared/tree/sidebarTypes';

type Section = SidebarTreeNode['section'];
type NodeType = SidebarTreeNode['nodeType'];

/** The item node type of each section. */
const NODE_TYPE_OF_SECTION: Record<Section, NodeType> = {
  connections: 'connection',
  favorites: 'favorite_query',
  pinned: 'pinned_collection'
};

/** A PostgreSQL pin's ID starts with this (`providers/postgresql/contract/postgresqlPinsRepository.ts`). */
const POSTGRESQL_PIN = 'pp:';

/**
 * The node type of an item: the section's, but a pin of `provider_pins` is a `pinned_resource`.
 * The ID tells the two pin tables apart.
 */
export function nodeTypeOf(section: Section, itemId: string): NodeType {
  if (section === 'pinned' && itemId.startsWith(POSTGRESQL_PIN)) return 'pinned_resource';
  return NODE_TYPE_OF_SECTION[section];
}

const PLACEHOLDER = /^item:(connections|favorites|pinned):(.+)$/;

/** The placeholder ID of an item that has no stored node. */
export const placeholderId = (section: Section, itemId: string) => `item:${section}:${itemId}`;

/** The section and item of a placeholder ID; undefined for a stored node's ID. */
export function parsePlaceholder(id: string): { section: Section; itemId: string } | undefined {
  const match = PLACEHOLDER.exec(id);
  return match ? { section: match[1] as Section, itemId: match[2] as string } : undefined;
}

/**
 * The section's nodes as a read shows them. `nodes` are the stored nodes in sort order;
 * `itemIds` are the section's items in their own order (the order a node is added in).
 */
export function projectSection(
  section: Section,
  nodes: readonly SidebarTreeNode[],
  itemIds: readonly string[]
): SidebarTreeNode[] {
  const items = new Set(itemIds);
  const seen = new Set<string>();
  const shown: SidebarTreeNode[] = [];
  for (const node of nodes) {
    if (node.itemId !== null) {
      // An item that is gone, or a second node of one item: the read leaves out both.
      if (!items.has(node.itemId) || seen.has(node.itemId)) continue;
      seen.add(node.itemId);
    }
    shown.push(node);
  }
  let nextOrder =
    shown
      .filter((node) => node.parentId === null)
      .reduce((max, n) => Math.max(max, n.sortOrder), -1) + 1;
  for (const itemId of itemIds) {
    if (seen.has(itemId)) continue;
    seen.add(itemId);
    shown.push({
      id: placeholderId(section, itemId),
      section,
      nodeType: nodeTypeOf(section, itemId),
      parentId: null,
      sortOrder: nextOrder++,
      name: null,
      isCollapsed: false,
      itemId,
      createdAt: new Date(0).toISOString()
    });
  }
  return shown;
}
