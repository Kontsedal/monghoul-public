import type { DrizzleTransaction } from '../platform/storage/database';
import { parsePlaceholder, placeholderId, projectSection } from './sidebarProjection';
import type { SidebarTreeNode, SidebarTreeRepository } from './sidebarTreeRepository';
import { assertMoveIsAcyclic } from './treeCycles';

export type { SidebarTreeNode };

type Section = SidebarTreeNode['section'];

export class SidebarTreeModel {
  private repository: SidebarTreeRepository;
  constructor(repository: SidebarTreeRepository) {
    this.repository = repository;
  }

  async getBySection(section: Section): Promise<SidebarTreeNode[]> {
    return this.repository.getBySection(section);
  }

  /**
   * The section as a read shows it: the stored nodes less orphans and duplicates, and a
   * placeholder for each item with no node. It writes nothing.
   * `itemIds` are the section's items in their own order.
   */
  async project(section: Section, itemIds: readonly string[]): Promise<SidebarTreeNode[]> {
    return projectSection(section, await this.repository.getBySection(section), itemIds);
  }

  /**
   * One node by id. The repository has always had this — `removeNode` validates against it — and
   * it is exposed because an approval card needs to name the folder it is asking about rather
   * than saying "an item" over a UUID (`mcp/toolInfo/toolSubjects.ts`).
   */
  async getById(id: string): Promise<SidebarTreeNode | null> {
    return this.repository.getById(id);
  }

  async createFolder(
    section: Section,
    name: string,
    parentId?: string | null
  ): Promise<SidebarTreeNode> {
    await this.assertParentIsFolder(parentId, section);
    return this.repository.addFolder({ section, name, parentId });
  }

  /**
   * The stored node of an item, created when it has none, inside the caller's transaction (a pin
   * and its node commit together). Returns the node's ID.
   */
  addItemNodeIn(tx: DrizzleTransaction, section: Section, itemId: string): string {
    const [id] = this.repository.resolvePlaceholdersIn(tx, [placeholderId(section, itemId)]);
    return id as string;
  }

  /** Every node of the items, removed inside the caller's transaction (unpin, a profile delete). */
  removeItemNodesIn(tx: DrizzleTransaction, section: Section, itemIds: readonly string[]): void {
    this.repository.removeItemNodesIn(tx, section, itemIds);
  }

  /** The profile's node and its pins' nodes, inside the profile delete's transaction. */
  removeProfileNodesIn(tx: DrizzleTransaction, connectionId: string): void {
    this.repository.removeProfileNodesIn(tx, connectionId);
  }

  async removeNode(id: string): Promise<void> {
    // A placeholder has no stored node to remove.
    if (parsePlaceholder(id)) return;
    await this.assertExists(id);
    return this.repository.remove(id);
  }

  async renameFolder(id: string, name: string): Promise<void> {
    await this.assertIsFolder(id);
    return this.repository.rename(id, name);
  }

  async toggleCollapsed(id: string, collapsed: boolean): Promise<void> {
    await this.assertExists(id);
    return this.repository.setCollapsed(id, collapsed);
  }

  /** The move + its sibling order as one atomic write — see the repository's note. */
  async moveAndReorder(id: string, parentId: string | null, siblingIds: string[]): Promise<void> {
    const placeholder = parsePlaceholder(id);
    let section: Section;
    if (placeholder) {
      // A placeholder is an item at the root with no children, so no move of it makes a cycle;
      // the repository creates its node inside the move's transaction. Its item must
      // exist, or the move would store a node of nothing.
      if (!(await this.repository.itemExists(placeholder.section, placeholder.itemId))) {
        throw new Error(`Sidebar node ${id} not found`);
      }
      section = placeholder.section;
    } else {
      await this.assertAcyclic(id, parentId);
      section = (await this.repository.getById(id))?.section as Section;
    }
    await this.assertParentIsFolder(parentId, section);
    return this.repository.moveAndReorder(id, parentId, siblingIds);
  }

  /**
   * Every path that writes a `parentId` goes through here. The renderer checks this too before
   * it offers the drop, but it is the only client that does — see `treeCycles.ts`.
   *
   * It also checks the node is there at all, which the parent links answer for free.
   */
  private async assertAcyclic(id: string, parentId: string | null): Promise<void> {
    const links = await this.repository.getParentLinks();
    if (!links.some((link) => link.id === id)) {
      throw new Error(`Sidebar node ${id} not found`);
    }
    if (parentId === null) return;
    assertMoveIsAcyclic(links, id, parentId);
  }

  /**
   * These writes are all bare UPDATEs whose zero-row result nobody read, so a node id that was
   * never there came back as "Folder renamed" / "Node removed". An assistant driving the tree
   * over MCP had no way to tell a write that landed from one that hit nothing, and would report
   * the change to the user either way.
   */
  private async assertExists(id: string): Promise<void> {
    if (!(await this.repository.getById(id))) {
      throw new Error(`Sidebar node ${id} not found`);
    }
  }

  /**
   * Only a FOLDER carries a name of its own.
   *
   * An item node is a pointer at a connection, a saved query or a pinned collection, and its
   * label is that thing's — which is why `toolSubjects.ts` reads `name` as `null` for one. The
   * rename path checked only that the row existed, so renaming an item wrote a name onto a node
   * whose name is supposed to be null, and there was no way back: the tRPC and MCP inputs both
   * require a non-empty string, so the field could never be cleared again.
   */
  private async assertIsFolder(id: string): Promise<void> {
    const node = await this.repository.getById(id);
    if (!node) throw new Error(`Sidebar node ${id} not found`);
    if (node.nodeType !== 'folder') {
      throw new Error(
        `Sidebar node ${id} is a ${node.nodeType}, not a folder. Only folders can be renamed — an item is labelled by whatever it points at.`
      );
    }
  }

  /**
   * And only a folder can HOLD children. Nesting under an item produced a node the tree could
   * never render — items draw no children — so it was created, counted, and invisible.
   */
  private async assertParentIsFolder(
    parentId: string | null | undefined,
    section?: Section
  ): Promise<void> {
    if (parentId === null || parentId === undefined) return;
    const parent = await this.repository.getById(parentId);
    if (!parent) throw new Error(`Sidebar node ${parentId} not found`);
    if (parent.nodeType !== 'folder') {
      throw new Error(
        `Sidebar node ${parentId} is a ${parent.nodeType}, not a folder, so nothing can be nested inside it.`
      );
    }
    // A node under a folder of another section is in no section's tree.
    if (section !== undefined && parent.section !== section) {
      throw new Error(`Sidebar node ${parentId} is in another section.`);
    }
  }

  async reorderChildren(ids: string[]): Promise<void> {
    return this.repository.reorderChildren(ids);
  }
}
