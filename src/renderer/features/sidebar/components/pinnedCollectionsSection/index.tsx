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
import type { PinnedResource } from '@renderer/features/sidebar/sidebar.resourcePins';
import React from 'react';
import { MdCreateNewFolder, MdPushPin, MdTableChart as TableIcon } from 'react-icons/md';
import { renderCatalogIcon } from '../../rows/sidebar.catalogIcons';
import { highlightText } from '../../utils/highlightText';
import { SectionHeader } from '../sectionHeader';
import type { PinnedSectionControllerProps } from './usePinnedSectionController';
import { usePinnedSectionController } from './usePinnedSectionController';

interface PinnedCollection {
  id: string;
  connectionId: string;
  dbName: string;
  collectionName: string;
  folderId?: string;
}

interface Connection {
  id: string;
  name: string;
  color?: string;
}

interface PinnedCollectionsSectionProps extends PinnedSectionControllerProps {
  onOpenCollection: (
    connectionId: string,
    dbName: string,
    collectionName: string,
    title: string
  ) => Promise<void>;
  onUnpin: (connectionId: string, dbName: string, collectionName: string) => Promise<void>;
  /** Unpins a PostgreSQL pin by its ID. */
  onUnpinResource?: (pinId: string) => Promise<void>;
  /** Opens a PostgreSQL pin's details, and its menu. */
  onOpenResource?: (pinId: string) => void;
  onResourceContextMenu?: (event: React.MouseEvent, pinId: string) => void;
  onContextMenu?: (event: React.MouseEvent, pinned: PinnedCollection) => void;
  onMouseOver?: (event: React.MouseEvent) => void;
  onMouseLeave?: () => void;
  isCollapsed?: boolean;
  onToggleCollapse?: () => void;
  onCreateFolder?: (parentId?: string) => void;
  onRenameFolder?: (id: string, name: string) => void;
  onRemoveFolder?: (id: string) => void;
  onToggleFolderCollapsed?: (id: string, collapsed: boolean) => void;
}

// A sortable item: `useSortable` must run inside the `SortableContext`.
const SortablePinnedItem = ({
  nodeId,
  pinned,
  connection,
  normalizedSearch,
  onOpen,
  onUnpin,
  onContextMenu,
  isDragEnabled,
  isDropTarget = false,
  depth = 0
}: {
  nodeId: string;
  pinned: PinnedCollection;
  connection: Connection;
  normalizedSearch: string;
  onOpen: () => void;
  onUnpin: (e: React.MouseEvent) => void;
  onContextMenu?: (event: React.MouseEvent) => void;
  isDragEnabled: boolean;
  isDropTarget?: boolean;
  depth?: number;
}) => {
  const { attributes, listeners, setNodeRef, isDragging } = useSortable({
    id: nodeId,
    disabled: !isDragEnabled,
    data: { nodeType: 'item' }
  });

  return (
    <div
      ref={setNodeRef}
      data-testid={`sidebar-node-${nodeId}`}
      style={{ opacity: isDragging ? 0.3 : 1 }}
      className="group"
      {...attributes}
      {...listeners}
    >
      {/* Same shape as the favourites row: the open affordance is the <button>, the Unpin button
          is its SIBLING, so unpinning cannot also open the collection. `data-pinned-collection`
          stays on the row wrapper: the hover extraction reads it with `closest()`, and the card
          follows the whole row, not only its label. */}
      <div
        className="flex items-center pr-2 py-0.5 rounded transition-colors hover:bg-[var(--color-hover)]"
        style={{
          paddingLeft: `${depth * 16}px`,
          backgroundColor: isDropTarget
            ? 'color-mix(in srgb, var(--color-primary) 15%, transparent)'
            : undefined
        }}
        data-pinned-collection={`${pinned.connectionId}:${pinned.dbName}:${pinned.collectionName}`}
      >
        <button
          type="button"
          onClick={onOpen}
          onContextMenu={onContextMenu}
          className="flex items-center flex-1 overflow-hidden cursor-pointer text-left"
        >
          <div className="w-4 h-4 mr-1 shrink-0" />
          <div className="flex items-center gap-1.5 flex-1 overflow-hidden">
            {/* The connection's colour, or `--color-foreground-tertiary`, as in the tab strip:
                primary marks a state, and a pinned row is not one. */}
            <TableIcon
              size={13}
              style={{ color: connection.color || 'var(--color-foreground-tertiary)' }}
              className="shrink-0"
            />
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-1.5">
                <span
                  className="text-sm truncate font-medium"
                  style={{ color: 'var(--color-foreground)' }}
                >
                  {highlightText(pinned.collectionName, normalizedSearch)}
                </span>
                <span
                  className="text-xs truncate"
                  style={{ color: 'var(--color-foreground-secondary)' }}
                >
                  {highlightText(connection.name, normalizedSearch)}
                </span>
              </div>
            </div>
          </div>
        </button>
        <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity shrink-0">
          <button
            type="button"
            onClick={onUnpin}
            className="transition-colors p-0.5 text-[var(--color-foreground-tertiary)] hover:text-[var(--color-error)]"
            title="Unpin collection"
            aria-label="Unpin collection"
          >
            <MdPushPin size={12} />
          </button>
        </div>
      </div>
    </div>
  );
};

/**
 * A pinned resource of an engine other than MongoDB, such as a PostgreSQL table or a Redis key:
 * its display name, its connection, and `Resource unavailable` (`Key not found` for Redis) when
 * the cache says the object is gone.
 */
const SortablePinnedResource = ({
  nodeId,
  resource,
  normalizedSearch,
  onUnpin,
  onOpen,
  onContextMenu,
  isDragEnabled,
  isDropTarget = false,
  depth = 0
}: {
  nodeId: string;
  resource: PinnedResource;
  normalizedSearch: string;
  onUnpin?: (e: React.MouseEvent) => void;
  onOpen?: () => void;
  onContextMenu?: (event: React.MouseEvent) => void;
  isDragEnabled: boolean;
  isDropTarget?: boolean;
  depth?: number;
}) => {
  const { attributes, listeners, setNodeRef, isDragging } = useSortable({
    id: nodeId,
    disabled: !isDragEnabled,
    data: { nodeType: 'item' }
  });
  // A Redis key that a read found gone is a key, not an object of a catalog.
  const missing = resource.providerId === 'redis' ? 'Key not found' : 'Resource unavailable';
  const missingTitle =
    resource.providerId === 'redis' ? 'It may have expired or been deleted.' : missing;
  const unavailable = resource.unavailable ? ` · ${missing}` : '';
  return (
    <div
      ref={setNodeRef}
      data-testid={`sidebar-node-${nodeId}`}
      style={{ opacity: isDragging ? 0.3 : 1 }}
      className="group"
      {...attributes}
      {...listeners}
    >
      <div
        className="flex items-center pr-2 py-0.5 rounded transition-colors hover:bg-[var(--color-hover)]"
        style={{
          paddingLeft: `${depth * 16}px`,
          backgroundColor: isDropTarget
            ? 'color-mix(in srgb, var(--color-primary) 15%, transparent)'
            : undefined
        }}
        data-pinned-resource={resource.id}
        title={`${resource.displayName} · ${resource.connectionName}${unavailable}`}
      >
        <button
          type="button"
          onClick={onOpen}
          onContextMenu={onContextMenu}
          className="flex items-center flex-1 overflow-hidden cursor-pointer text-left"
        >
          <div className="w-4 h-4 mr-1 shrink-0" />
          <div className="flex items-center gap-1.5 flex-1 overflow-hidden">
            <span className="shrink-0 flex" style={{ opacity: resource.unavailable ? 0.5 : 1 }}>
              {renderCatalogIcon(resource.kind, resource.color)}
            </span>
            <div className="flex-1 min-w-0 flex items-center gap-1.5">
              <span
                className="text-sm truncate font-medium"
                style={{
                  color: resource.unavailable
                    ? 'var(--color-foreground-tertiary)'
                    : 'var(--color-foreground)'
                }}
              >
                {highlightText(resource.displayName, normalizedSearch)}
              </span>
              <span
                className="text-xs truncate"
                style={{ color: 'var(--color-foreground-secondary)' }}
              >
                {highlightText(resource.connectionName, normalizedSearch)}
              </span>
              {resource.unavailable && (
                <span
                  className="text-xs truncate min-w-0"
                  style={{ color: 'var(--color-foreground-tertiary)' }}
                  title={missingTitle}
                >
                  {missing}
                </span>
              )}
            </div>
          </div>
        </button>
        {onUnpin && (
          <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity shrink-0">
            <button
              type="button"
              onClick={onUnpin}
              className="transition-colors p-0.5 text-[var(--color-foreground-tertiary)] hover:text-[var(--color-error)]"
              title="Unpin"
              aria-label={`Unpin ${resource.displayName}`}
            >
              <MdPushPin size={12} />
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

export const PinnedCollectionsSection = (
  props: PinnedCollectionsSectionProps
): React.JSX.Element | null => {
  const {
    pinnedCollections,
    connections,
    onOpenCollection,
    onUnpin,
    onUnpinResource,
    onOpenResource,
    onResourceContextMenu,
    resourcePins = [],
    onContextMenu,
    onMouseOver,
    onMouseLeave,
    isCollapsed = false,
    onToggleCollapse,
    onCreateFolder,
    onRenameFolder,
    onRemoveFolder,
    onToggleFolderCollapsed
  } = props;

  const ctrl = usePinnedSectionController(props);

  const handleToggle = onToggleCollapse ?? (() => {});

  if (ctrl.isEmpty && ctrl.normalizedSearch) return null;
  if (ctrl.isEmpty) {
    return (
      <div className="mb-2 group/section" data-testid="sidebar-section-pinned">
        <SectionHeader
          label="Pinned"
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
              Right-click a collection and select "Pin" for quick access.
            </p>
          </div>
        )}
        <div className="mt-1.5 mb-1.5 border-b" style={{ borderColor: 'var(--color-border)' }} />
      </div>
    );
  }

  if (ctrl.isSearchEmpty) return null;

  const renderItem = (node: SidebarTreeNode, depth: number) => {
    if (node.nodeType === 'pinned_resource') return renderResource(node, depth);
    const pinned = pinnedCollections.find((p) => p.id === node.itemId);
    if (!pinned) return null;

    const connection = connections.find((c) => c.id === pinned.connectionId);
    if (!connection) return null;

    const handleClick = () => {
      // The default query code is derived in the controller (`onOpenPinnedCollection`), from the
      // olas snippets read: this row passes identity, not the computed string.
      onOpenCollection(
        pinned.connectionId,
        pinned.dbName,
        pinned.collectionName,
        `${connection.name}:${pinned.dbName}:${pinned.collectionName}`
      ).catch(() => {});
    };

    const handleUnpin = (e: React.MouseEvent) => {
      e.stopPropagation();
      onUnpin(pinned.connectionId, pinned.dbName, pinned.collectionName).catch(() => {});
    };

    const showLineBefore = ctrl.dropLine?.id === node.id && ctrl.dropLine.position === 'before';
    const showLineAfter = ctrl.dropLine?.id === node.id && ctrl.dropLine.position === 'after';

    return (
      <React.Fragment key={node.id}>
        {showLineBefore && <DropLine depth={depth} />}
        <SortablePinnedItem
          nodeId={node.id}
          pinned={pinned}
          connection={connection}
          normalizedSearch={ctrl.normalizedSearch}
          onOpen={handleClick}
          onUnpin={handleUnpin}
          onContextMenu={
            onContextMenu ? (e: React.MouseEvent) => onContextMenu(e, pinned) : undefined
          }
          isDragEnabled={ctrl.isDragEnabled}
          isDropTarget={ctrl.dropTargetItemId === node.id}
          depth={depth}
        />
        {showLineAfter && <DropLine depth={depth} />}
      </React.Fragment>
    );
  };

  const renderResource = (node: SidebarTreeNode, depth: number) => {
    const resource = resourcePins.find((pin) => pin.id === node.itemId);
    if (!resource) return null;
    const showLineBefore = ctrl.dropLine?.id === node.id && ctrl.dropLine.position === 'before';
    const showLineAfter = ctrl.dropLine?.id === node.id && ctrl.dropLine.position === 'after';
    const unpin = onUnpinResource
      ? (e: React.MouseEvent) => {
          e.stopPropagation();
          onUnpinResource(resource.id).catch(() => {});
        }
      : undefined;
    return (
      <React.Fragment key={node.id}>
        {showLineBefore && <DropLine depth={depth} />}
        <SortablePinnedResource
          nodeId={node.id}
          resource={resource}
          normalizedSearch={ctrl.normalizedSearch}
          onUnpin={unpin}
          {...(onOpenResource ? { onOpen: () => onOpenResource(resource.id) } : {})}
          {...(onResourceContextMenu
            ? { onContextMenu: (e: React.MouseEvent) => onResourceContextMenu(e, resource.id) }
            : {})}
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
    <div className="mb-2 group/section" data-testid="sidebar-section-pinned">
      <SectionHeader
        label="Pinned"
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
      {!isCollapsed && (
        // `Tree` is ONE `tabIndex={0}` container with a virtual focus (`keyboardFocusedId` and
        // `scrollIntoViewIfNeeded` in `components/tree/useTreeCursor.ts`): rows are scrolled into
        // view, never `.focus()`ed. So an `onFocus` here would fire once with `event.target` set to
        // the container, match no row, and CLEAR the hover rather than start one. A keyboard preview
        // would need the tree's focused-id change.
        // biome-ignore lint/a11y/useKeyWithMouseEvents: onFocus cannot reach a row through a virtual focus
        // biome-ignore lint/a11y/noNoninteractiveElementInteractions: a hover-only wrapper around rows that are buttons themselves; it cannot BE the interactive element.
        // biome-ignore lint/a11y/noStaticElementInteractions: as above.
        <div onMouseOver={onMouseOver} onMouseLeave={onMouseLeave}>
          {ctrl.isDragEnabled ? (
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
          )}
        </div>
      )}
      <div className="mt-1.5 mb-1.5 border-b" style={{ borderColor: 'var(--color-border)' }} />
    </div>
  );
};
