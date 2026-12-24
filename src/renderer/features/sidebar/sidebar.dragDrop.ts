/**
 * The Sidebar tree's drag and drop: `overrideDropZone` and `onDragEnd` for the `Tree`'s DnD
 * sensors, sharing the tree-id to node-id resolution. `onDragEnd` covers three gestures: copy a
 * collection or a database across connections, and reorder or reparent a connection or folder (sort
 * by `sortOrder`, remove the dragged row, splice at the drop index). Both decide a copy with one
 * predicate (`resolveDragCopyDestination`), so the row that lights up is the row that accepts the
 * drop.
 */

import type { ReadSignal } from '@kontsedal/olas-core';
import type { SidebarTreeNode } from '@renderer/data/queries/sidebarTree';
import {
  type DropVerdict,
  type DropZone,
  isDescendantOf,
  TREE_ROOT_DROP_ID
} from '@renderer/utils/treeDrop';
import { resolveDragCopyDestination, resolveDragCopySource } from './utils/treeIdHelpers';

export interface SidebarDragDropCollaborators {
  /** The `sidebarTree` `connections` section — the folder/connection rows drag reorders. */
  connectionsTree: ReadSignal<SidebarTreeNode[]>;
  /** `moveNodeWrite` from `sidebar.writes.ts` — fire-and-forget, `invalidateAll` on success. */
  moveNodeWrite: (vars: { id: string; parentId: string | null; siblingIds: string[] }) => void;
  /** The two bridge-pushed commands the two copy gestures reach for. */
  openCollectionCopyCommand: ReadSignal<
    | ((args: {
        connectionId: string;
        dbName: string;
        collectionName: string;
        targetConnectionId: string;
        targetDbName: string;
      }) => void)
    | null
  >;
  openDatabaseCopyCommand: ReadSignal<
    ((args: { connectionId: string; dbName: string; targetConnectionId: string }) => void) | null
  >;
  /** Whether a profile takes a MongoDB copy: a PostgreSQL root does not. */
  isCopyTarget?: (connectionId: string) => boolean;
}

export interface SidebarDragDrop {
  overrideDropZone: (activeId: string, overId: string) => DropVerdict;
  onDragEnd: (activeId: string, overId: string, zone?: DropZone) => void;
}

export function createSidebarDragDrop(
  collaborators: SidebarDragDropCollaborators
): SidebarDragDrop {
  const {
    connectionsTree,
    moveNodeWrite,
    openCollectionCopyCommand,
    openDatabaseCopyCommand,
    isCopyTarget = () => true
  } = collaborators;
  /** The copy's destination, or null; never a profile that takes no MongoDB copy. */
  const copyDestination = (activeId: string, overId: string) => {
    const target = resolveDragCopyDestination(activeId, overId);
    return target && isCopyTarget(target.connectionId) ? target : null;
  };

  /**
   * A collection or a database is dragged for ONE reason, to copy it somewhere else, so every
   * row that is not somewhere else is refused with `'none'`. The tree reads a `null` as "no
   * opinion" and answers with its reorder geometry: an insertion caret between two rows, lit
   * folders and the root band, none of which a copy drop honours. Connections and folders return
   * `null` and keep the reorder.
   */
  function overrideDropZone(activeId: string, overId: string): DropVerdict {
    if (!resolveDragCopySource(activeId)) return null;
    if (overId === TREE_ROOT_DROP_ID) return 'none';
    return copyDestination(activeId, overId) ? 'on' : 'none';
  }

  function resolveTreeNodeId(treeItemId: string): string | null {
    if (treeItemId === TREE_ROOT_DROP_ID) return null;
    if (treeItemId.startsWith('folder:')) return treeItemId.replace('folder:', '');
    if (treeItemId.startsWith('connection:')) {
      const connId = treeItemId.replace('connection:', '');
      const node = connectionsTree.value.find(
        (n) => n.nodeType === 'connection' && n.itemId === connId
      );
      return node?.id ?? null;
    }
    return null;
  }

  function onDragEnd(activeId: string, overId: string, zone?: DropZone): void {
    const rows = connectionsTree.value;

    // Same predicate `overrideDropZone` drew the highlight from, so a row that offered the drop
    // is a row that takes it.
    const copySource = resolveDragCopySource(activeId);
    if (copySource) {
      const target = copyDestination(activeId, overId);
      if (!target) return;
      if (copySource.kind === 'collection') {
        openCollectionCopyCommand.value?.({
          connectionId: copySource.connectionId,
          dbName: copySource.dbName,
          collectionName: copySource.collectionName,
          targetConnectionId: target.connectionId,
          targetDbName: target.dbName || ''
        });
        return;
      }
      openDatabaseCopyCommand.value?.({
        connectionId: copySource.connectionId,
        dbName: copySource.dbName,
        targetConnectionId: target.connectionId
      });
      return;
    }

    const activeNodeId = resolveTreeNodeId(activeId);
    const overNodeId = resolveTreeNodeId(overId);
    const dropZone = zone ?? 'on';
    if (!activeNodeId) return;
    const activeNode = rows.find((n) => n.id === activeNodeId);
    if (!activeNode) return;

    const getChildren = (parentId: string | null) =>
      rows
        .filter((n) => (n.parentId ?? null) === parentId)
        .sort((a, b) => a.sortOrder - b.sortOrder);

    if (overId === TREE_ROOT_DROP_ID) {
      const rootSiblings = getChildren(null).filter((n) => n.id !== activeNodeId);
      rootSiblings.push(activeNode);
      moveNodeWrite({
        id: activeNodeId,
        parentId: null,
        siblingIds: rootSiblings.map((n) => n.id)
      });
      return;
    }
    if (!overNodeId) return;
    const overNode = rows.find((n) => n.id === overNodeId);
    if (!overNode) return;
    if (isDescendantOf(rows, overNodeId, activeNodeId)) return;

    if (dropZone === 'on' && overNode.nodeType === 'folder') {
      const children = getChildren(overNode.id).filter((n) => n.id !== activeNodeId);
      children.push(activeNode);
      moveNodeWrite({
        id: activeNodeId,
        parentId: overNode.id,
        siblingIds: children.map((n) => n.id)
      });
      return;
    }

    const targetParentId = overNode.parentId ?? null;
    const siblings = getChildren(targetParentId).filter((n) => n.id !== activeNodeId);
    const overIndex = siblings.findIndex((n) => n.id === overNodeId);
    const insertIndex = dropZone === 'after' ? overIndex + 1 : Math.max(0, overIndex);
    const newOrder = [...siblings];
    newOrder.splice(insertIndex, 0, activeNode);
    moveNodeWrite({
      id: activeNodeId,
      parentId: targetParentId,
      siblingIds: newOrder.map((n) => n.id)
    });
  }

  return { overrideDropZone, onDragEnd };
}
