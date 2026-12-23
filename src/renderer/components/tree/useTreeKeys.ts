/** The keys of the tree: the arrows, Home and End move the cursor, and the others act on its row. */
import type React from 'react';
import { useCallback } from 'react';
import type { TreeNode } from './treeItem';
import type { TreeCursor } from './useTreeCursor';

/** What a key does to the row under the cursor. `TreeProps` says when each one runs. */
interface TreeKeyActions {
  onClick: ((event: React.MouseEvent, itemId: string) => void) | undefined;
  onActivate: ((itemId: string) => void) | undefined;
  onDoubleClick: ((event: React.MouseEvent, itemId: string) => void) | undefined;
  onRefresh: ((itemId: string) => void) | undefined;
  onRefreshAll: ((itemId: string) => void) | undefined;
}

export interface TreeKeysOptions {
  nodes: TreeNode[];
  visibleNodeIds: string[];
  expandedSet: Set<string>;
  onToggle: (id: string) => void;
  cursor: Pick<
    TreeCursor,
    'keyboardFocusedId' | 'setKeyboardFocusedId' | 'scrollIntoViewIfNeeded' | 'openMenuFromKey'
  >;
  actions: TreeKeyActions;
}

/** The id of the row that holds `id` as a direct child, or `null` for a root row. */
function findParentId(nodes: TreeNode[], id: string): string | null {
  for (const node of nodes) {
    if (!node.children) continue;
    if (node.children.some((child) => child.id === id)) return node.id;
    const found = findParentId(node.children, id);
    if (found !== null) return found;
  }
  return null;
}

export function useTreeKeys({
  nodes,
  visibleNodeIds,
  expandedSet,
  onToggle,
  cursor,
  actions
}: TreeKeysOptions): (e: React.KeyboardEvent) => void {
  const { keyboardFocusedId, setKeyboardFocusedId, scrollIntoViewIfNeeded, openMenuFromKey } =
    cursor;
  const { onClick, onActivate, onDoubleClick, onRefresh, onRefreshAll } = actions;

  const findNode = useCallback(
    (id: string, nodeList: TreeNode[] = nodes): TreeNode | undefined => {
      for (const node of nodeList) {
        if (node.id === id) return node;
        if (node.children) {
          const found = findNode(id, node.children);
          if (found) return found;
        }
      }
      return undefined;
    },
    [nodes]
  );

  return useCallback(
    (e: React.KeyboardEvent) => {
      if (visibleNodeIds.length === 0) return;

      const currentIndex = keyboardFocusedId ? visibleNodeIds.indexOf(keyboardFocusedId) : -1;

      switch (e.key) {
        case 'ArrowDown': {
          e.preventDefault();
          const nextIndex = currentIndex < visibleNodeIds.length - 1 ? currentIndex + 1 : 0;
          const nextId = visibleNodeIds[nextIndex]!;
          setKeyboardFocusedId(nextId);
          scrollIntoViewIfNeeded(nextId);
          break;
        }
        case 'ArrowUp': {
          e.preventDefault();
          const prevIndex = currentIndex > 0 ? currentIndex - 1 : visibleNodeIds.length - 1;
          const prevId = visibleNodeIds[prevIndex]!;
          setKeyboardFocusedId(prevId);
          scrollIntoViewIfNeeded(prevId);
          break;
        }
        /** The ARIA tree pattern: Right opens or enters, Left closes or goes to the parent. */
        case 'ArrowRight': {
          e.preventDefault();
          if (keyboardFocusedId) {
            const node = findNode(keyboardFocusedId);
            const isExpandable = node?.expandable || (node?.children && node.children.length > 0);
            if (isExpandable && !expandedSet.has(keyboardFocusedId)) {
              onToggle(keyboardFocusedId);
            } else if (expandedSet.has(keyboardFocusedId) && node?.children?.[0]) {
              const childId = node.children[0].id;
              setKeyboardFocusedId(childId);
              scrollIntoViewIfNeeded(childId);
            }
          }
          break;
        }
        case 'ArrowLeft': {
          e.preventDefault();
          if (!keyboardFocusedId) break;
          if (expandedSet.has(keyboardFocusedId)) {
            onToggle(keyboardFocusedId);
            break;
          }
          const parentId = findParentId(nodes, keyboardFocusedId);
          if (parentId) {
            setKeyboardFocusedId(parentId);
            scrollIntoViewIfNeeded(parentId);
          }
          break;
        }
        case 'F5': {
          e.preventDefault();
          if (!keyboardFocusedId) break;
          if (e.shiftKey && onRefreshAll) onRefreshAll(keyboardFocusedId);
          else onRefresh?.(keyboardFocusedId);
          break;
        }
        case 'F10': {
          if (!e.shiftKey) break;
          e.preventDefault();
          openMenuFromKey();
          break;
        }
        case 'ContextMenu': {
          e.preventDefault();
          openMenuFromKey();
          break;
        }
        case 'Enter': {
          e.preventDefault();
          if (!keyboardFocusedId) break;
          if (onActivate) {
            onActivate(keyboardFocusedId);
          } else if (onClick) {
            onClick(e as unknown as React.MouseEvent, keyboardFocusedId);
          }
          break;
        }
        /** Space runs `onDoubleClick`: Enter expands, and `Ctrl/Cmd+Enter` is Execute Query. */
        case ' ': {
          if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) break;
          e.preventDefault();
          if (!keyboardFocusedId) break;
          onDoubleClick?.(e as unknown as React.MouseEvent, keyboardFocusedId);
          break;
        }
        case 'Home': {
          e.preventDefault();
          if (visibleNodeIds.length > 0) {
            setKeyboardFocusedId(visibleNodeIds[0]!);
            scrollIntoViewIfNeeded(visibleNodeIds[0]!);
          }
          break;
        }
        case 'End': {
          e.preventDefault();
          if (visibleNodeIds.length > 0) {
            const lastId = visibleNodeIds[visibleNodeIds.length - 1]!;
            setKeyboardFocusedId(lastId);
            scrollIntoViewIfNeeded(lastId);
          }
          break;
        }
      }
    },
    [
      visibleNodeIds,
      keyboardFocusedId,
      expandedSet,
      onToggle,
      onClick,
      onActivate,
      onDoubleClick,
      onRefresh,
      onRefreshAll,
      openMenuFromKey,
      findNode,
      nodes,
      scrollIntoViewIfNeeded,
      setKeyboardFocusedId
    ]
  );
}
