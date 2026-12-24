import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { SidebarTreeNode } from '../../shared/tree/sidebarTypes';
import type { DrizzleDB, DrizzleTransaction } from '../platform/storage/database';
import * as schema from '../platform/storage/schema';
import { nodeTypeOf, parsePlaceholder } from './sidebarProjection';

// Defined in shared/ (sidebarTypes.ts); re-exported so existing importers keep working.
export type { SidebarTreeNode };

type Section = SidebarTreeNode['section'];
type NodeType = SidebarTreeNode['nodeType'];

/** The table of each section's items. */
const ITEM_TABLE = {
  connections: schema.connections,
  favorites: schema.favoriteQueries,
  pinned: schema.pinnedCollections
} as const;

export class SidebarTreeRepository {
  private db: DrizzleDB;
  constructor(db: DrizzleDB) {
    this.db = db;
  }

  async getBySection(section: Section): Promise<SidebarTreeNode[]> {
    const nodes = await this.db.query.sidebarTreeNodes.findMany({
      where: eq(schema.sidebarTreeNodes.section, section),
      orderBy: [asc(schema.sidebarTreeNodes.sortOrder)]
    });

    return nodes.map((n) => ({
      id: n.id,
      section: n.section as Section,
      nodeType: n.nodeType as NodeType,
      parentId: n.parentId ?? null,
      sortOrder: n.sortOrder,
      name: n.name ?? null,
      isCollapsed: n.isCollapsed ?? false,
      itemId: n.itemId ?? null,
      createdAt: new Date(n.createdAt).toISOString()
    }));
  }

  /** One node by id, or null. The single-node writes below check before they write. */
  async getById(id: string): Promise<SidebarTreeNode | null> {
    const node = await this.db.query.sidebarTreeNodes.findFirst({
      where: eq(schema.sidebarTreeNodes.id, id)
    });
    if (!node) return null;
    return {
      id: node.id,
      section: node.section as Section,
      nodeType: node.nodeType as NodeType,
      parentId: node.parentId ?? null,
      sortOrder: node.sortOrder,
      name: node.name ?? null,
      isCollapsed: node.isCollapsed ?? false,
      itemId: node.itemId ?? null,
      createdAt: new Date(node.createdAt).toISOString()
    };
  }

  /**
   * Every node in every section, id and parent only.
   *
   * The cycle guard needs the parent chain and nothing else, and it cannot ask by section: a
   * move names two ids, not a section.
   */
  async getParentLinks(): Promise<Array<{ id: string; parentId: string | null }>> {
    const nodes = await this.db
      .select({ id: schema.sidebarTreeNodes.id, parentId: schema.sidebarTreeNodes.parentId })
      .from(schema.sidebarTreeNodes)
      .all();
    return nodes.map((n) => ({ id: n.id, parentId: n.parentId ?? null }));
  }

  async addFolder(data: {
    section: Section;
    name: string;
    parentId?: string | null;
  }): Promise<SidebarTreeNode> {
    const parentId = data.parentId ?? null;
    const maxResult = await this.db
      .select({ max: sql<number>`COALESCE(MAX(sort_order), -1)` })
      .from(schema.sidebarTreeNodes)
      .where(
        and(
          eq(schema.sidebarTreeNodes.section, data.section),
          parentId
            ? eq(schema.sidebarTreeNodes.parentId, parentId)
            : isNull(schema.sidebarTreeNodes.parentId)
        )
      )
      .get();
    const nextOrder = (maxResult?.max ?? -1) + 1;

    const id = crypto.randomUUID();
    const now = new Date();

    await this.db
      .insert(schema.sidebarTreeNodes)
      .values({
        id,
        section: data.section,
        nodeType: 'folder',
        parentId,
        sortOrder: nextOrder,
        name: data.name,
        isCollapsed: false,
        itemId: null,
        createdAt: now
      })
      .run();

    return {
      id,
      section: data.section,
      nodeType: 'folder',
      parentId,
      sortOrder: nextOrder,
      name: data.name,
      isCollapsed: false,
      itemId: null,
      createdAt: now.toISOString()
    };
  }

  async remove(id: string): Promise<void> {
    // Re-parent children to root so CASCADE doesn't delete item nodes
    await this.db
      .update(schema.sidebarTreeNodes)
      .set({ parentId: null })
      .where(eq(schema.sidebarTreeNodes.parentId, id))
      .run();

    await this.db.delete(schema.sidebarTreeNodes).where(eq(schema.sidebarTreeNodes.id, id)).run();
  }

  async rename(id: string, name: string): Promise<void> {
    await this.db
      .update(schema.sidebarTreeNodes)
      .set({ name })
      .where(eq(schema.sidebarTreeNodes.id, id))
      .run();
  }

  async setCollapsed(id: string, collapsed: boolean): Promise<void> {
    await this.db
      .update(schema.sidebarTreeNodes)
      .set({ isCollapsed: collapsed })
      .where(eq(schema.sidebarTreeNodes.id, id))
      .run();
  }

  /**
   * One row's new parent and the whole sibling order, as ONE write.
   *
   * The reorder is a statement per sibling, so splitting the two halves into separate awaited
   * calls lets two drops in quick succession interleave — each `await` yields, and both requests
   * run in the same process — and leaves two rows sharing a `sortOrder`, after which the tree's
   * order is whatever SQLite happens to return. The transaction callback is synchronous on
   * purpose: `bun-sqlite` statements are, so nothing inside it can yield.
   */
  async moveAndReorder(id: string, parentId: string | null, siblingIds: string[]): Promise<void> {
    this.db.transaction((tx) => {
      const [movedId, ...siblings] = this.resolvePlaceholdersIn(tx, [id, ...siblingIds]);
      tx.update(schema.sidebarTreeNodes)
        .set({ parentId })
        .where(eq(schema.sidebarTreeNodes.id, movedId as string))
        .run();
      // The moved node keeps its place among the siblings the caller named.
      const resolved = siblingIds.map((siblingId) =>
        siblingId === id ? (movedId as string) : siblings[siblingIds.indexOf(siblingId)]
      );
      resolved.forEach((siblingId, index) => {
        tx.update(schema.sidebarTreeNodes)
          .set({ sortOrder: index })
          .where(eq(schema.sidebarTreeNodes.id, siblingId as string))
          .run();
      });
    });
  }

  /** Same atomicity, for the reorder-only path (MCP `sidebar_node_reorder`). */
  async reorderChildren(ids: string[]): Promise<void> {
    this.db.transaction((tx) => {
      this.resolvePlaceholdersIn(tx, ids).forEach((id, index) => {
        tx.update(schema.sidebarTreeNodes)
          .set({ sortOrder: index })
          .where(eq(schema.sidebarTreeNodes.id, id))
          .run();
      });
    });
  }

  /** Every node of one item, removed inside the caller's transaction (an unpin, a delete). */
  removeItemNodesIn(tx: DrizzleTransaction, section: Section, itemIds: readonly string[]): void {
    if (itemIds.length === 0) return;
    tx.delete(schema.sidebarTreeNodes)
      .where(
        and(
          eq(schema.sidebarTreeNodes.section, section),
          inArray(schema.sidebarTreeNodes.itemId, [...itemIds])
        )
      )
      .run();
  }

  /**
   * The profile's node and the nodes of its pins, removed inside the profile delete's transaction.
   * It runs before the row goes, while the pins are there to name their nodes.
   */
  removeProfileNodesIn(tx: DrizzleTransaction, connectionId: string): void {
    const pins = tx
      .select({ id: schema.pinnedCollections.id })
      .from(schema.pinnedCollections)
      .where(eq(schema.pinnedCollections.connectionId, connectionId));
    // The profile's PostgreSQL pins go with their rows, by the foreign key.
    const resourcePins = tx
      .select({ id: schema.providerPins.id })
      .from(schema.providerPins)
      .where(eq(schema.providerPins.connectionId, connectionId));
    tx.delete(schema.sidebarTreeNodes)
      .where(
        or(
          and(
            eq(schema.sidebarTreeNodes.section, 'connections'),
            eq(schema.sidebarTreeNodes.itemId, connectionId)
          ),
          and(
            eq(schema.sidebarTreeNodes.section, 'pinned'),
            inArray(schema.sidebarTreeNodes.itemId, pins)
          ),
          and(
            eq(schema.sidebarTreeNodes.section, 'pinned'),
            inArray(schema.sidebarTreeNodes.itemId, resourcePins)
          )
        )
      )
      .run();
  }

  /** Whether the item a placeholder names exists. */
  async itemExists(section: Section, itemId: string): Promise<boolean> {
    return this.itemExistsIn(this.db, section, itemId);
  }

  private itemExistsIn(
    db: DrizzleDB | DrizzleTransaction,
    section: Section,
    itemId: string
  ): boolean {
    // A PostgreSQL pin is a `provider_pins` row.
    const table =
      section === 'pinned' && nodeTypeOf(section, itemId) === 'pinned_resource'
        ? schema.providerPins
        : ITEM_TABLE[section];
    return !!db.select({ id: table.id }).from(table).where(eq(table.id, itemId)).get();
  }

  /**
   * The stored node IDs for `ids`, inside the caller's transaction. A
   * placeholder (`item:<section>:<itemId>`, `sidebarProjection.ts`) becomes the item's stored
   * node: the one that exists, or a new one at the end of its section's root. A placeholder of an
   * item that does not exist, and any other ID, is returned as it is, so a write by it changes
   * no row.
   */
  resolvePlaceholdersIn(tx: DrizzleTransaction, ids: readonly string[]): string[] {
    return ids.map((id) => {
      const placeholder = parsePlaceholder(id);
      if (!placeholder) return id;
      if (!this.itemExistsIn(tx, placeholder.section, placeholder.itemId)) return id;
      const existing = tx
        .select({ id: schema.sidebarTreeNodes.id })
        .from(schema.sidebarTreeNodes)
        .where(
          and(
            eq(schema.sidebarTreeNodes.section, placeholder.section),
            eq(schema.sidebarTreeNodes.itemId, placeholder.itemId)
          )
        )
        .get();
      if (existing) return existing.id;
      const max = tx
        .select({ max: sql<number>`COALESCE(MAX(sort_order), -1)` })
        .from(schema.sidebarTreeNodes)
        .where(
          and(
            eq(schema.sidebarTreeNodes.section, placeholder.section),
            isNull(schema.sidebarTreeNodes.parentId)
          )
        )
        .get();
      const created = crypto.randomUUID();
      tx.insert(schema.sidebarTreeNodes)
        .values({
          id: created,
          section: placeholder.section,
          nodeType: nodeTypeOf(placeholder.section, placeholder.itemId),
          parentId: null,
          sortOrder: (max?.max ?? -1) + 1,
          name: null,
          isCollapsed: false,
          itemId: placeholder.itemId,
          createdAt: new Date()
        })
        .run();
      return created;
    });
  }
}
