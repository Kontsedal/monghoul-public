/**
 * Unwraps `sidebarController`'s signals for the view and owns the React side: the DOM refs, the
 * context-menu anchor, the scroll poll and two `useCommand`s. Modal opens are registry opens.
 */
import { useRoot, useValue } from '@kontsedal/olas-react';
import type { AppApi } from '@renderer/app.controller';
import type { FavoriteQueries } from '@renderer/data/queries/favoriteQueries';
import type { SidebarApi } from '@renderer/features/sidebar/sidebar.controller';
import type { CollectionRef } from '@renderer/features/sidebar/sidebar.types';
import { isCollectionLeafId } from '@renderer/features/sidebar/utils/treeIdHelpers';
import { usePlatformInsets } from '@renderer/hooks/usePlatformInsets';
import { useCommand } from '@renderer/keybindings/useKeybindings';
import { toMenuSections } from '@renderer/workspace/menus/actionMenuSections';
import { useModals } from '@renderer/workspace/modals/modalSystem';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useSidebarHover } from './hooks/useSidebarHover';
import { useSidebarModalCommands } from './hooks/useSidebarModalCommands';
import { toTreeNodes } from './rows/sidebarTreeNodes';
import type { SidebarController } from './sidebar.view.types';

/** How many frames the scroll poll waits for a row to appear. */
const SCROLL_MAX_ATTEMPTS = 30;
const FOCUS_CLEAR_MS = 2000;

export function useSidebarBridge(api: SidebarApi): SidebarController {
  const { openModal } = useModals();

  // The controller owns every read; the active-tab highlight reads the shell off the root.
  const shell = useValue(useRoot<AppApi>().shell);

  const { needsTitleBarTopPadding } = usePlatformInsets();

  /**
   * One effect per value, and value pushes are layout effects, so the controller's default never
   * paints for a frame. `sidebar.bridge.client.test.tsx` checks each push's phase.
   */
  useLayoutEffect(() => {
    api.workspaceData.set(shell);
  }, [api, shell]);
  useLayoutEffect(() => {
    api.needsTitleBarTopPadding.set(needsTitleBarTopPadding);
  }, [api, needsTitleBarTopPadding]);

  useSidebarModalCommands(api, openModal);

  const isLoading = useValue(api.isLoading);
  const hasConnections = useValue(api.hasConnections);
  /** The empty-state member; the controller owns its lifetime. */
  const noConnectionsApi = useValue(api.noConnections.items, {
    select: (items) => items[0]?.api ?? null
  });
  const needsPadding = useValue(api.needsTitleBarTopPadding);
  const connections = useValue(api.connections);
  const pinnedCollections = useValue(api.pinnedCollections);
  const resourcePins = useValue(api.resourcePins);
  const sqlProfileCount = useValue(api.sqlProfileCount);
  const favoriteQueries = useValue(api.favoriteQueries);
  const favoriteConnections = useValue(api.favoriteConnections);
  const favoriteTreeNodes = useValue(api.favoritesTree);
  const pinnedTreeNodes = useValue(api.pinnedTree);
  const searchTerm = useValue(api.searchTerm);
  const searchVisible = useValue(api.searchVisible);
  const matchCount = useValue(api.matchCount);
  const collapsedSections = useValue(api.collapsedSections);
  // The controller builds the rows as data; they are drawn here, once per new tree.
  const treeRows = useValue(api.treeNodes);
  const treeNodes = useMemo(() => toTreeNodes(treeRows), [treeRows]);
  const expandedItems = useValue(api.expandedItems);
  const focusedItemId = useValue(api.focusedItemId);
  // A MongoDB tab's collection, else a SQL draft's table.
  const activeCollection = useValue(api.activeCollectionTreeId);
  const activeSql = useValue(api.activeSqlTreeId);
  const activeItemId = activeCollection ?? activeSql;
  const sortableIds = useValue(api.sortableIds);
  /** The menu **model** is a controller `computed`, so the bridge subscribes to it like any
   * other value. */
  const menuModel = useValue(api.menuSections);
  // The rows are data; `Menu` takes them with the icons drawn.
  const menuSections = useMemo(() => toMenuSections(menuModel), [menuModel]);
  const isMenuOpen = useValue(api.isMenuOpen);
  const hoveredNode = useValue(api.hoveredNode);
  const previewData = useValue(api.hoveredPreviewData);
  const scrollRequest = useValue(api.scrollRequest);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const sidebarRef = useRef<HTMLDivElement>(null);

  /**
   * A zero-size anchor at the pointer, set in a layout effect so the menu never paints misplaced.
   */
  const activeMenu = useValue(api.activeMenu);
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!activeMenu) {
      setMenuAnchor(null);
      return undefined;
    }
    const anchor = document.createElement('div');
    anchor.style.position = 'fixed';
    anchor.style.top = `${activeMenu.position.y}px`;
    anchor.style.left = `${activeMenu.position.x}px`;
    anchor.style.width = '0px';
    anchor.style.height = '0px';
    document.body.appendChild(anchor);
    setMenuAnchor(anchor);
    return () => {
      if (document.body.contains(anchor)) document.body.removeChild(anchor);
    };
  }, [activeMenu]);

  /**
   * Poll for a requested row, scroll to it, then ask for the focus clear; cancelled on a new
   * request or unmount.
   */
  const rafRef = useRef(0);
  useEffect(() => () => cancelAnimationFrame(rafRef.current), []);
  useEffect(() => {
    if (!scrollRequest) return;
    cancelAnimationFrame(rafRef.current);
    const { treeId } = scrollRequest;
    let attempts = 0;
    const tryScroll = () => {
      const el = document.querySelector(`[data-tree-id="${CSS.escape(treeId)}"]`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        api.clearFocusAfterDelay(FOCUS_CLEAR_MS);
      } else if (++attempts < SCROLL_MAX_ATTEMPTS) {
        rafRef.current = requestAnimationFrame(tryScroll);
      }
    };
    rafRef.current = requestAnimationFrame(tryScroll);
  }, [api, scrollRequest]);

  // A click away clears the focused row, with two exemptions: clicking the focused row keeps it,
  // and clicking a *different* collection is
  // left to the click handler so it can move focus.
  useEffect(() => {
    if (!focusedItemId) return undefined;
    const handleMouseDown = (event: MouseEvent) => {
      const row = (event.target as HTMLElement | null)?.closest('[data-tree-id]');
      const clickedId = row?.getAttribute('data-tree-id') ?? null;
      if (clickedId === focusedItemId) return;
      if (clickedId && isCollectionLeafId(clickedId)) return;
      api.setFocused(null);
    };
    document.addEventListener('mousedown', handleMouseDown, true);
    return () => document.removeEventListener('mousedown', handleMouseDown, true);
  }, [api, focusedItemId]);

  // Sidebar search focus runs through the central dispatcher. It fires when focus is
  // within the sidebar (data-kb-context="sidebar"), including from the search input
  // itself (allowInInput).
  useCommand('sidebar.refreshAll', () => {
    void api.refreshAll.open();
    return true;
  });
  useCommand('sidebar.focusSearch', () => {
    if (!searchVisible) {
      api.setSearchVisible(true);
      setTimeout(() => searchInputRef.current?.focus(), 50);
    } else {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    }
  });

  // `query.refreshCollection` is registered on the always-mounted App bridge, since this bridge
  // unmounts with the hidden sidebar.

  const { onTreeMouseOver, onTreeKeyboardFocus, onPinnedMouseOver } = useSidebarHover(api);

  const favorites = useMemo(
    () => ({
      favoriteQueries,
      treeNodes: favoriteTreeNodes,
      connections: favoriteConnections,
      isCollapsed: collapsedSections.favorites,
      onToggleCollapse: () => api.toggleSection('favorites'),
      searchTerm,
      onCreateFolder: (parentId?: string | null) => api.createFolder('favorites', parentId),
      onRenameFolder: (id: string, name: string) => api.renameFolder(id, name),
      onRemoveFolder: (id: string) => api.removeFolder(id),
      onToggleFolderCollapsed: (id: string, collapsed: boolean) =>
        api.toggleFolderCollapsed(id, collapsed),
      onMoveNode: (nodeId: string, parentId: string | null, siblingIds: string[]) =>
        api.moveNode(nodeId, parentId, siblingIds),
      onOpenQuery: (favorite: FavoriteQueries[number]) => api.onOpenQuery(favorite),
      onEdit: (favorite: FavoriteQueries[number]) => api.onEditFavorite(favorite),
      onRemove: (id: string) => api.onRemoveFavorite(id),
      onContextMenu: (event: React.MouseEvent, favorite: FavoriteQueries[number]) =>
        api.onFavoriteContextMenu(favorite, { x: event.clientX, y: event.clientY })
    }),
    [
      api,
      favoriteQueries,
      favoriteTreeNodes,
      favoriteConnections,
      collapsedSections.favorites,
      searchTerm
    ]
  );

  const pinned = useMemo(
    () => ({
      pinnedCollections,
      resourcePins,
      onUnpinResource: (pinId: string) => api.unpinResource(pinId),
      onOpenResource: (pinId: string) => api.onOpenPinnedResource(pinId),
      onResourceContextMenu: (event: React.MouseEvent, pinId: string) =>
        api.onPinnedResourceContextMenu(pinId, { x: event.clientX, y: event.clientY }),
      treeNodes: pinnedTreeNodes,
      connections,
      isCollapsed: collapsedSections.pinned,
      onToggleCollapse: () => api.toggleSection('pinned'),
      searchTerm,
      onCreateFolder: (parentId?: string | null) => api.createFolder('pinned', parentId),
      onRenameFolder: (id: string, name: string) => api.renameFolder(id, name),
      onRemoveFolder: (id: string) => api.removeFolder(id),
      onToggleFolderCollapsed: (id: string, collapsed: boolean) =>
        api.toggleFolderCollapsed(id, collapsed),
      onMoveNode: (nodeId: string, parentId: string | null, siblingIds: string[]) =>
        api.moveNode(nodeId, parentId, siblingIds),
      onOpenCollection: (
        connectionId: string,
        dbName: string,
        collectionName: string,
        title: string
      ) => api.onOpenPinnedCollection(connectionId, dbName, collectionName, title),
      onUnpin: (connectionId: string, dbName: string, collectionName: string) =>
        api.onUnpin(connectionId, dbName, collectionName),
      onContextMenu: (event: React.MouseEvent, pinnedRow: CollectionRef) =>
        api.onPinnedContextMenu(pinnedRow, { x: event.clientX, y: event.clientY }),
      onMouseOver: onPinnedMouseOver,
      onMouseLeave: () => api.clearHover()
    }),
    [
      api,
      pinnedCollections,
      resourcePins,
      pinnedTreeNodes,
      connections,
      collapsedSections.pinned,
      searchTerm,
      onPinnedMouseOver
    ]
  );

  const tree = useMemo(
    () => ({
      nodes: treeNodes,
      expandedIds: expandedItems,
      onExpandedChange: (itemIds: string[]) => api.onExpandedItemsChange(itemIds),
      onClick: (_event: React.MouseEvent, itemId: string) => api.onItemClick(itemId),
      onActivate: (itemId: string) => api.onItemActivate(itemId),
      // Returns the promise even though the contract says `void`.
      onDoubleClick: (_event: React.MouseEvent, itemId: string) => api.onItemDoubleClick(itemId),
      onContextMenu: (event: React.MouseEvent, itemId: string) =>
        api.onContextMenu(itemId, { x: event.clientX, y: event.clientY }),
      focusedId: focusedItemId,
      activeItemId,
      sortableIds,
      onDragEnd: api.onDragEnd,
      overrideDropZone: api.overrideDropZone,
      onMouseOver: onTreeMouseOver,
      onMouseLeave: () => api.clearHover(),
      onKeyboardFocusChange: onTreeKeyboardFocus,
      onRefresh: (itemId: string) => api.onRefreshRow(itemId),
      onRefreshAll: (itemId: string) => api.refreshAll.row(itemId),
      onMenuKey: (itemId: string, anchor: { x: number; y: number }) =>
        api.onContextMenu(itemId, { ...anchor, keyboard: true }),
      onCreateFolder: () => api.createFolder('connections', null),
      // The MongoDB records and the PostgreSQL profiles.
      connectionsCount: connections.length + sqlProfileCount
    }),
    [
      api,
      treeNodes,
      expandedItems,
      focusedItemId,
      activeItemId,
      sortableIds,
      connections,
      sqlProfileCount,
      onTreeMouseOver,
      onTreeKeyboardFocus
    ]
  );

  return useMemo(
    () => ({
      isLoading,
      hasConnections,
      noConnectionsApi,
      sidebarRef,
      needsTitleBarTopPadding: needsPadding,

      search: {
        term: searchTerm,
        visible: searchVisible,
        matchCount,
        inputRef: searchInputRef,
        onSetVisible: (visible: boolean) => api.setSearchVisible(visible),
        onChange: (value: string) => api.setSearchTerm(value),
        onToggle: () => {}
      },

      sections: {
        collapsed: collapsedSections,
        onToggle: (section: 'favorites' | 'pinned' | 'connections') => api.toggleSection(section)
      },

      favorites,
      pinned,
      tree,

      contextMenu: {
        sections: menuSections,
        anchor: menuAnchor,
        isOpen: isMenuOpen,
        focusOnOpen: activeMenu?.position.keyboard === true,
        onClose: () => api.closeMenu()
      },

      preview: {
        hoveredNode,
        data: previewData,
        getSidebarRight: () => sidebarRef.current?.getBoundingClientRect().right
      },

      onAddConnection: () => api.onAddConnection()
    }),
    [
      api,
      isLoading,
      hasConnections,
      noConnectionsApi,
      needsPadding,
      searchTerm,
      searchVisible,
      matchCount,
      collapsedSections,
      favorites,
      pinned,
      tree,
      menuSections,
      menuAnchor,
      isMenuOpen,
      activeMenu,
      hoveredNode,
      previewData
    ]
  );
}
