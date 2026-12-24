/**
 * The plain values the Sidebar view draws, as `useSidebarBridge` unwraps them from the
 * controller's signals (`sidebar.bridge.tsx`). They hold React and component types, so they are
 * here, and not in `sidebar.types.ts`.
 */

import type { MenuSection } from '@renderer/components/menu';
import type { TreeNode } from '@renderer/components/tree';
import type { PinnedCollections } from '@renderer/data/queries/connections/connectionTree';
import type { FavoriteQueries } from '@renderer/data/queries/favoriteQueries';
import type { SidebarTreeNode } from '@renderer/data/queries/sidebarTree';
import type {
  HoveredNode,
  PreviewData
} from '@renderer/features/sidebar/preview/sidebar.previewData';
import type { PinnedResource } from '@renderer/features/sidebar/sidebar.resourcePins';
import type { CollectionRef, NoConnectionsApi } from '@renderer/features/sidebar/sidebar.types';
import type { DropVerdict, DropZone } from '@renderer/utils/treeDrop';
import type { RefObject } from 'react';

export type SidebarController = {
  isLoading: boolean;
  hasConnections: boolean;
  /**
   * The empty-state panel's controller, owned by the Sidebar's 0-or-1 collection and handed to
   * `NoConnections` to attach to — the shape `QueryTab.view` uses for `ResultViewer`. `null`
   * whenever the panel is not meant to exist, which is exactly when `hasConnections` is true.
   */
  noConnectionsApi: NoConnectionsApi | null;
  sidebarRef: RefObject<HTMLDivElement | null>;
  needsTitleBarTopPadding: boolean;

  search: {
    term: string;
    visible: boolean;
    matchCount: number;
    inputRef: RefObject<HTMLInputElement | null>;
    onSetVisible: (visible: boolean) => void;
    onChange: (value: string) => void;
    onToggle: () => void;
  };

  sections: {
    collapsed: { favorites: boolean; pinned: boolean; connections: boolean };
    onToggle: (section: 'favorites' | 'pinned' | 'connections') => void;
  };

  favorites: FavoritesSectionProps;
  pinned: PinnedSectionProps;

  tree: {
    nodes: TreeNode[];
    expandedIds: string[];
    onExpandedChange: (itemIds: string[]) => void;
    onClick: (event: React.MouseEvent, itemId: string) => void;
    /** Enter on the keyboard cursor. Separate from `onClick` — see `onItemActivate`. */
    onActivate: (itemId: string) => void;
    onDoubleClick: (event: React.MouseEvent, itemId: string) => void;
    onContextMenu: (event: React.MouseEvent, itemId: string) => void;
    focusedId: string | null;
    activeItemId: string | null;
    sortableIds: string[];
    onDragEnd: (activeId: string, overId: string, zone?: DropZone) => void;
    overrideDropZone: (activeId: string, overId: string) => DropVerdict;
    onMouseOver: (e: React.MouseEvent) => void;
    onMouseLeave: () => void;
    /** The tree's keyboard cursor moved. Drives the hover preview card without DOM focus. */
    onKeyboardFocusChange: (itemId: string | null) => void;
    /** F5 on the keyboard cursor. */
    onRefresh: (itemId: string) => void;
    /** Shift+F5: Refresh All of the row's connection. */
    onRefreshAll: (itemId: string) => void;
    /** Shift+F10 or the Menu key on the keyboard cursor, with a point to open the menu at. */
    onMenuKey: (itemId: string, anchor: { x: number; y: number }) => void;
    onCreateFolder: () => void;
    connectionsCount: number;
  };

  contextMenu: {
    sections: MenuSection[];
    anchor: HTMLElement | null;
    isOpen: boolean;
    /** The menu was opened from the keyboard, so it takes focus (`Menu.focusOnOpen`). */
    focusOnOpen: boolean;
    onClose: () => void;
  };

  preview: {
    hoveredNode: HoveredNode;
    data: PreviewData;
    getSidebarRight: () => number | undefined;
  };

  onAddConnection: () => void;
};

interface Connection {
  id: string;
  name: string;
  color?: string;
}

interface FavoritesSectionProps {
  favoriteQueries: FavoriteQueries;
  treeNodes: SidebarTreeNode[];
  connections: Connection[];
  isCollapsed: boolean;
  onToggleCollapse: () => void;
  searchTerm: string;
  onCreateFolder?: (parentId?: string | null) => void;
  onRenameFolder: (id: string, name: string) => void;
  onRemoveFolder: (id: string) => void;
  onToggleFolderCollapsed: (id: string, collapsed: boolean) => void;
  onMoveNode: (nodeId: string, parentId: string | null, siblingIds: string[]) => void;
  onOpenQuery: (favorite: FavoriteQueries[number]) => Promise<void>;
  /** Opens `editFavoriteQueryModal` — the row's name-and-description affordance. */
  onEdit: (favorite: FavoriteQueries[number]) => void;
  onRemove: (id: string) => Promise<void>;
}

interface PinnedSectionProps {
  pinnedCollections: PinnedCollections;
  /** Other engines' pins, such as PostgreSQL's and Redis's. */
  resourcePins: readonly PinnedResource[];
  onUnpinResource: (pinId: string) => Promise<void>;
  onOpenResource: (pinId: string) => void;
  onResourceContextMenu: (event: React.MouseEvent, pinId: string) => void;
  treeNodes: SidebarTreeNode[];
  connections: Connection[];
  isCollapsed: boolean;
  onToggleCollapse: () => void;
  searchTerm: string;
  onCreateFolder?: (parentId?: string | null) => void;
  onRenameFolder: (id: string, name: string) => void;
  onRemoveFolder: (id: string) => void;
  onToggleFolderCollapsed: (id: string, collapsed: boolean) => void;
  onMoveNode: (nodeId: string, parentId: string | null, siblingIds: string[]) => void;
  onOpenCollection: (
    connectionId: string,
    dbName: string,
    code: string,
    title: string
  ) => Promise<void>;
  onUnpin: (connectionId: string, dbName: string, collectionName: string) => Promise<void>;
  /** No `connection` parameter: the controller resolves it from `connections.value`. */
  onContextMenu: (event: React.MouseEvent, pinned: CollectionRef) => void;
  onMouseOver: (event: React.MouseEvent) => void;
  onMouseLeave: () => void;
}
