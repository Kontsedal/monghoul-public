import { DndContext, DragOverlay } from '@dnd-kit/core';
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import {
  CompactDragOverlay,
  countDescendantItems,
  DropLine,
  getChildNodes,
  pointerWithinRow,
  RootDropZone,
  type SidebarTreeNode,
  SortableFolderRow,
  snapCenterToCursor
} from '@renderer/components/dndShared';
import type { FavoriteQueries } from '@renderer/data/queries/favoriteQueries';
import { noConnectionLabel } from '@renderer/data/writes/favorites';
import React from 'react';
import {
  MdBookmark,
  MdClose,
  MdCreateNewFolder,
  MdDescription,
  MdDriveFileRenameOutline
} from 'react-icons/md';
import { highlightText } from '../../utils/highlightText';
import { SectionHeader } from '../sectionHeader';
import type { FavoritesSectionControllerProps } from './useFavoritesSectionController';
import { useFavoritesSectionController } from './useFavoritesSectionController';

type FavoriteQuery = FavoriteQueries[number];

interface Connection {
  id: string;
  name: string;
  color?: string;
}

interface FavoriteQueriesSectionProps extends FavoritesSectionControllerProps {
  onOpenQuery: (favoriteQuery: FavoriteQuery) => Promise<void>;
  /** Opens the rename modal for this favourite. */
  onEdit: (favoriteQuery: FavoriteQuery) => void;
  onRemove: (id: string) => Promise<void>;
  /** The row's menu: Open, Assign Connection, Copy Query, Edit and Delete. */
  onContextMenu?: (event: React.MouseEvent, favoriteQuery: FavoriteQuery) => void;
  isCollapsed?: boolean;
  onToggleCollapse?: () => void;
  onCreateFolder?: (parentId?: string) => void;
  onRenameFolder?: (id: string, name: string) => void;
  onRemoveFolder?: (id: string) => void;
  onToggleFolderCollapsed?: (id: string, collapsed: boolean) => void;
}

// A sortable item: `useSortable` must run inside the `SortableContext`.
const SortableFavoriteItem = ({
  nodeId,
  favorite,
  connection,
  normalizedSearch,
  onOpen,
  onEdit,
  onRemove,
  onContextMenu,
  isDragEnabled,
  isDropTarget = false,
  depth = 0
}: {
  nodeId: string;
  favorite: FavoriteQuery;
  connection?: Connection;
  normalizedSearch: string;
  onOpen: () => void;
  onContextMenu?: (event: React.MouseEvent) => void;
  onEdit: (e: React.MouseEvent) => void;
  onRemove: (e: React.MouseEvent) => void;
  isDragEnabled: boolean;
  isDropTarget?: boolean;
  depth?: number;
}) => {
  const { attributes, listeners, setNodeRef, isDragging } = useSortable({
    id: nodeId,
    disabled: !isDragEnabled,
    data: { nodeType: 'item' }
  });

  const isMarkdown = favorite.type === 'markdown';

  return (
    <div
      ref={setNodeRef}
      data-testid={`sidebar-node-${nodeId}`}
      style={{ opacity: isDragging ? 0.3 : 1 }}
      className="group"
      {...attributes}
      {...listeners}
    >
      {/* The row's open affordance is the <button> below, not the row itself, so Enter and Space
          are the platform's. The Remove button is its sibling, not inside it, so removing a
          favourite cannot also open it. */}
      <div
        className="flex items-center pr-2 py-0.5 rounded transition-colors hover:bg-[var(--color-hover)]"
        style={{
          paddingLeft: `${depth * 16}px`,
          backgroundColor: isDropTarget
            ? 'color-mix(in srgb, var(--color-primary) 15%, transparent)'
            : undefined
        }}
      >
        <button
          type="button"
          onClick={onOpen}
          onContextMenu={onContextMenu}
          /* The name truncates, so the tooltip is where the whole one is recoverable. The
             description rides with it on its own line: it is the field that tells two
             similarly-named favourites apart, and the row has no space to draw it. */
          title={[
            favorite.name,
            favorite.description,
            favorite.savedBy === 'assistant' && 'Saved by an assistant. Opens without running.'
          ]
            .filter(Boolean)
            .join('\n')}
          className="flex items-center flex-1 overflow-hidden cursor-pointer text-left"
        >
          <div className="w-4 h-4 mr-1 shrink-0" />
          <div className="flex items-center gap-1.5 flex-1 overflow-hidden">
            {/* The glyph's SHAPE says the kind and its COLOR says the connection, as in the tab
                strip. With no connection colour it is `--color-foreground-tertiary`, never a
                status colour, which a connection could also have picked. */}
            {isMarkdown ? (
              <MdDescription
                size={13}
                style={{ color: 'var(--color-foreground-tertiary)' }}
                className="shrink-0"
              />
            ) : (
              <MdBookmark
                size={13}
                style={{ color: connection?.color || 'var(--color-foreground-tertiary)' }}
                className="shrink-0"
              />
            )}
            <div className="flex-1 min-w-0">
              <div className="flex items-baseline gap-1.5">
                <span
                  className="text-sm truncate font-medium"
                  style={{ color: 'var(--color-foreground)' }}
                >
                  {highlightText(favorite.name, normalizedSearch)}
                </span>
                {connection && (
                  <span
                    className="text-xs truncate"
                    style={{ color: 'var(--color-foreground-secondary)' }}
                  >
                    {highlightText(connection.name, normalizedSearch)}
                  </span>
                )}
                {!isMarkdown && !favorite.connectionId && (
                  <span
                    className="text-xs truncate"
                    style={{ color: 'var(--color-foreground-tertiary)' }}
                    data-testid={`favorite-no-connection-${favorite.id}`}
                  >
                    {highlightText(noConnectionLabel(favorite), normalizedSearch)}
                  </span>
                )}
                {isMarkdown && (
                  <span
                    className="text-xs truncate"
                    style={{ color: 'var(--color-foreground-secondary)' }}
                  >
                    Markdown
                  </span>
                )}
              </div>
            </div>
          </div>
        </button>
        <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity shrink-0">
          <button
            type="button"
            onClick={onEdit}
            className="transition-colors p-0.5 text-[var(--color-foreground-tertiary)] hover:text-[var(--color-foreground)]"
            title="Edit favorite"
            aria-label="Edit favorite"
          >
            <MdDriveFileRenameOutline size={12} />
          </button>
          <button
            type="button"
            onClick={onRemove}
            className="transition-colors p-0.5 text-[var(--color-foreground-tertiary)] hover:text-[var(--color-error)]"
            title="Remove from favorites"
            aria-label="Remove from favorites"
          >
            <MdClose size={12} />
          </button>
        </div>
      </div>
    </div>
  );
};

export const FavoriteQueriesSection = (
  props: FavoriteQueriesSectionProps
): React.JSX.Element | null => {
  const {
    favoriteQueries,
    connections,
    onOpenQuery,
    onEdit,
    onRemove,
    onContextMenu,
    isCollapsed = false,
    onToggleCollapse,
    onCreateFolder,
    onRenameFolder,
    onRemoveFolder,
    onToggleFolderCollapsed
  } = props;

  // A saved query with no connection shows as "No connection (was Prod)" and opens through the
  // connection picker.
  const ctrl = useFavoritesSectionController(props);

  const handleToggle = onToggleCollapse ?? (() => {});

  if (ctrl.isEmpty && ctrl.normalizedSearch) return null;
  if (ctrl.isEmpty) {
    return (
      <div className="mb-2 group/section" data-testid="sidebar-section-favorites">
        <SectionHeader
          label="Favorites"
          isCollapsed={isCollapsed}
          onToggle={handleToggle}
          count={0}
          right={
            onCreateFolder ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onCreateFolder();
                }}
                className="opacity-0 group-hover/section:opacity-100 focus-within:opacity-100 transition-opacity p-0.5 text-[var(--color-foreground-tertiary)] hover:text-[var(--color-foreground)]"
                title="New folder"
              >
                <MdCreateNewFolder size={12} />
              </button>
            ) : undefined
          }
        />
        {!isCollapsed && (
          <div className="px-3 py-2">
            <p
              className="text-11 leading-relaxed"
              style={{ color: 'var(--color-foreground-tertiary)' }}
            >
              Save queries or markdown notes to access them quickly here.
            </p>
          </div>
        )}
        <div className="mt-1.5 mb-1.5 border-b" style={{ borderColor: 'var(--color-border)' }} />
      </div>
    );
  }

  if (ctrl.isSearchEmpty) return null;

  const renderItem = (node: SidebarTreeNode, depth: number) => {
    const favorite = favoriteQueries.find((f) => f.id === node.itemId);
    if (!favorite) return null;

    const connection = favorite.connectionId
      ? connections.find((c) => c.id === favorite.connectionId)
      : undefined;

    const showLineBefore = ctrl.dropLine?.id === node.id && ctrl.dropLine.position === 'before';
    const showLineAfter = ctrl.dropLine?.id === node.id && ctrl.dropLine.position === 'after';

    return (
      <React.Fragment key={node.id}>
        {showLineBefore && <DropLine depth={depth} />}
        <SortableFavoriteItem
          nodeId={node.id}
          favorite={favorite}
          connection={connection}
          normalizedSearch={ctrl.normalizedSearch}
          onOpen={() => onOpenQuery(favorite).catch(() => {})}
          onContextMenu={onContextMenu ? (e) => onContextMenu(e, favorite) : undefined}
          onEdit={(e) => {
            e.stopPropagation();
            onEdit(favorite);
          }}
          onRemove={(e) => {
            e.stopPropagation();
            onRemove(favorite.id).catch(() => {});
          }}
          isDragEnabled={ctrl.isDragEnabled}
          isDropTarget={ctrl.dropTargetItemId === node.id}
          depth={depth}
        />
        {showLineAfter && <DropLine depth={depth} />}
      </React.Fragment>
    );
  };

  const renderTree = (parentId: string | null, depth: number): React.ReactNode => {
    const children = getChildNodes(ctrl.visibleNodes, parentId);
    return children.map((node) => {
      if (node.nodeType === 'folder') {
        const totalCount = countDescendantItems(ctrl.visibleNodes, node.id);
        const showBefore = ctrl.dropLine?.id === node.id && ctrl.dropLine.position === 'before';
        const showAfter = ctrl.dropLine?.id === node.id && ctrl.dropLine.position === 'after';
        return (
          <div key={node.id}>
            {showBefore && <DropLine depth={depth} />}
            <SortableFolderRow
              node={node}
              itemCount={totalCount}
              isDropTarget={ctrl.dropTargetFolderId === node.id}
              isDragEnabled={ctrl.isDragEnabled}
              onToggleCollapse={() => onToggleFolderCollapsed?.(node.id, !node.isCollapsed)}
              onRename={(name) => onRenameFolder?.(node.id, name)}
              onRemove={() => onRemoveFolder?.(node.id)}
              onCreateSubfolder={onCreateFolder ? () => onCreateFolder(node.id) : undefined}
              depth={depth}
            />
            {showAfter && <DropLine depth={depth} />}
            {!node.isCollapsed && renderTree(node.id, depth + 1)}
          </div>
        );
      }
      return renderItem(node, depth);
    });
  };

  const content = ctrl.normalizedSearch ? (
    <div className="space-y-0">
      {ctrl.visibleNodes.map((node) => renderItem(node, ctrl.getDepth(node)))}
    </div>
  ) : (
    <div className="space-y-0">
      {renderTree(null, 0)}
      {ctrl.isDragEnabled && <RootDropZone isDragActive={ctrl.isActiveDragInFolder} />}
    </div>
  );

  return (
    <div className="mb-2 group/section" data-testid="sidebar-section-favorites">
      <SectionHeader
        label="Favorites"
        isCollapsed={isCollapsed}
        onToggle={handleToggle}
        count={ctrl.filteredItems.length}
        right={
          onCreateFolder ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onCreateFolder();
              }}
              className="opacity-0 group-hover/section:opacity-100 focus-within:opacity-100 transition-opacity p-0.5 text-[var(--color-foreground-tertiary)] hover:text-[var(--color-foreground)]"
              title="New folder"
            >
              <MdCreateNewFolder size={12} />
            </button>
          ) : undefined
        }
      />
      {!isCollapsed &&
        (ctrl.isDragEnabled ? (
          <DndContext
            sensors={ctrl.sensors}
            collisionDetection={pointerWithinRow}
            onDragStart={ctrl.handleDragStart}
            onDragOver={ctrl.handleDragOver}
            onDragEnd={ctrl.handleDragEnd}
            onDragCancel={ctrl.handleDragCancel}
          >
            <SortableContext items={ctrl.sortableIds} strategy={verticalListSortingStrategy}>
              {content}
            </SortableContext>
            <DragOverlay dropAnimation={null} modifiers={[snapCenterToCursor]}>
              {ctrl.activeDragId ? <CompactDragOverlay /> : null}
            </DragOverlay>
          </DndContext>
        ) : (
          content
        ))}
      <div className="mt-1.5 mb-1.5 border-b" style={{ borderColor: 'var(--color-border)' }} />
    </div>
  );
};
