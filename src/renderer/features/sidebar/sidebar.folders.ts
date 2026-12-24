/**
 * The folders of the three sections: create, rename, delete, open or close, and the move of a node
 * into or out of one.
 */
import type { Ctx, ReadSignal } from '@kontsedal/olas-core';
import type { SidebarSection, SidebarTreeNode } from '@renderer/data/queries/sidebarTree';
import type { SidebarWrites } from './sidebar.writes';

export interface SidebarFoldersCollaborators {
  favoritesTree: ReadSignal<SidebarTreeNode[]>;
  pinnedTree: ReadSignal<SidebarTreeNode[]>;
  connectionsTree: ReadSignal<SidebarTreeNode[]>;
  writes: Pick<
    SidebarWrites,
    | 'createFolderWrite'
    | 'renameFolderWrite'
    | 'removeNodeWrite'
    | 'toggleCollapsedWrite'
    | 'moveNodeWrite'
  >;
}

export function createSidebarFolders(ctx: Ctx, collaborators: SidebarFoldersCollaborators) {
  const { favoritesTree, pinnedTree, connectionsTree, writes } = collaborators;
  const {
    createFolderWrite,
    renameFolderWrite,
    removeNodeWrite,
    toggleCollapsedWrite,
    moveNodeWrite
  } = writes;

  // The folder helpers, in the shapes of the view contract.
  function createFolder(section: SidebarSection, parentId?: string | null): void {
    createFolderWrite({ name: 'New Folder', section, parentId: parentId ?? null });
  }

  function renameFolder(id: string, name: string): void {
    renameFolderWrite({ id, name });
  }

  /** Asks first: the delete moves only direct children up, flattening a level. */
  async function removeFolder(id: string): Promise<void> {
    const all = [...favoritesTree.peek(), ...pinnedTree.peek(), ...connectionsTree.peek()];
    const folder = all.find((node) => node.id === id);
    const name = folder?.name?.trim() || 'this folder';
    const childCount = all.filter((node) => node.parentId === id).length;
    const contents =
      childCount === 0
        ? ' It is empty.'
        : ` Its ${childCount} item${childCount === 1 ? '' : 's'} move to the top of the section.`;

    const confirmed = await ctx.deps.confirm.ask({
      title: 'Delete Folder',
      message: `Delete the folder "${name}"?${contents} This cannot be undone.`,
      confirmLabel: 'Delete',
      variant: 'danger'
    });
    if (confirmed) removeNodeWrite({ id });
  }

  function toggleFolderCollapsed(id: string, collapsed: boolean): void {
    toggleCollapsedWrite({ id, collapsed });
  }

  function moveNode(nodeId: string, parentId: string | null, siblingIds: string[]): void {
    moveNodeWrite({ id: nodeId, parentId, siblingIds });
  }

  return { createFolder, renameFolder, removeFolder, toggleFolderCollapsed, moveNode };
}
