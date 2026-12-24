import { Menu } from '@renderer/components/menu';
import { Tree } from '@renderer/components/tree';
import { FeatureVisible } from '@renderer/featureVisibility/featureVisible';
import { SearchInput } from '@renderer/primitives/form/searchInput';
import { memo } from 'react';
import { MdAdd as AddIcon, MdCreateNewFolder } from 'react-icons/md';
import SimpleBar from 'simplebar-react';
import {
  CollectionPreviewCard,
  ConnectionPreviewCard,
  DatabasePreviewCard,
  IndexesPreviewCard,
  IndexPreviewCard,
  SchemaPreviewCard
} from './components/collectionPreviewCard';
import { FavoriteQueriesSection } from './components/favoriteQueriesSection';
import { NoConnections } from './components/noConnections';
import { PinnedCollectionsSection } from './components/pinnedCollectionsSection';
import { SectionHeader } from './components/sectionHeader';
import type { SidebarController } from './sidebar.view.types';

export const SidebarView = memo(function SidebarView({
  controller
}: {
  controller: SidebarController;
}) {
  const { search, sections, tree, contextMenu, preview } = controller;

  if (controller.isLoading) {
    return (
      <div className="flex items-center justify-center h-full">
        <div
          className="animate-spin rounded-full h-10 w-10 border-b-2"
          style={{ borderBottomColor: 'var(--color-primary)' }}
        />
      </div>
    );
  }

  // A `<nav>` rather than a `div`, with a label: this is the app's navigation region, the
  // connection tree, favourites and pinned collections.
  //
  // **Except before the first connection, when it is `<main>` instead.** With no connections the
  // shell renders this component alone, filling the window (`app.view.tsx`, the `hasConnections`
  // false branch), and what it renders is `<NoConnections />`, a get-started panel. A `nav` there
  // would put *everything a screen reader can reach on a new user's first screen* inside a
  // navigation region, with no main-content target anywhere in the document. In this state there
  // is no tree to navigate, so the region is the content. The `role="main"` Panel that would
  // collide with it lives in the OTHER branch of the same ternary in `app.view.tsx`, so exactly
  // one main landmark exists either way.
  const Landmark = controller.hasConnections ? 'nav' : 'main';
  return (
    <Landmark
      ref={controller.sidebarRef}
      aria-label={controller.hasConnections ? 'Connections and saved queries' : undefined}
      className="h-full flex flex-col"
      style={{ contain: 'strict' }}
      data-testid="sidebar-content"
      data-kb-context="sidebar"
    >
      <div
        className={`${controller.needsTitleBarTopPadding ? 'h-9' : 'h-1'} shrink-0`}
        data-tauri-drag-region
      />

      {/* Global search bar */}
      {controller.hasConnections && (
        <div className="px-1 shrink-0">
          <div className="flex items-center gap-1 pb-1.5 px-1.5">
            <SearchInput
              ref={search.inputRef}
              searchSize="xs"
              // `quiet`, not the default `boxed`: this is the only control in the sidebar, so its
              // border has nothing to line up with and a control-weight stroke just outshouts the
              // tree under it. The magnifier keeps the field identifiable — see the variant's note.
              variant="quiet"
              aria-label="Filter sidebar items"
              placeholder="Filter..."
              value={search.term}
              onChange={(e) => {
                search.onChange(e.target.value);
                if (!search.visible) search.onSetVisible(true);
              }}
              onFocus={() => search.onSetVisible(true)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  search.onChange('');
                  search.onSetVisible(false);
                  search.inputRef.current?.blur();
                }
              }}
              onClear={() => search.onChange('')}
              trailing={
                search.term ? (
                  <span className="text-10 tabular-nums shrink-0 whitespace-nowrap text-foreground-tertiary">
                    {search.matchCount}
                  </span>
                ) : null
              }
              data-testid="sidebar-search-input"
              wrapperClassName="flex-1 min-w-0"
            />
          </div>
        </div>
      )}

      <div className="flex-1 overflow-hidden">
        {!controller.hasConnections ? (
          <NoConnections
            api={controller.noConnectionsApi}
            onAddConnection={controller.onAddConnection}
          />
        ) : (
          <SimpleBar
            style={{ height: '100%', maxHeight: '100%', overflowX: 'hidden' }}
            className="px-1.5"
          >
            <FeatureVisible id="sidebar.favorites">
              <FavoriteQueriesSection {...controller.favorites} />
            </FeatureVisible>
            <FeatureVisible id="sidebar.pinned">
              <PinnedCollectionsSection {...controller.pinned} />
            </FeatureVisible>

            <div className="mb-2 group/section" data-testid="sidebar-section-connections">
              <SectionHeader
                label="Connections"
                isCollapsed={sections.collapsed.connections}
                onToggle={() => sections.onToggle('connections')}
                count={tree.connectionsCount}
                right={
                  <div className="flex items-center gap-0.5">
                    <FeatureVisible id="sidebar.newFolder">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          tree.onCreateFolder();
                        }}
                        className="opacity-0 group-hover/section:opacity-100 focus-within:opacity-100 transition-opacity p-0.5 text-[var(--color-foreground-tertiary)] hover:text-[var(--color-foreground)]"
                        title="New folder"
                        aria-label="Create new folder"
                      >
                        <MdCreateNewFolder size={12} />
                      </button>
                    </FeatureVisible>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        controller.onAddConnection();
                      }}
                      className="opacity-0 group-hover/section:opacity-100 focus-within:opacity-100 transition-opacity p-0.5 text-[var(--color-foreground-tertiary)] hover:text-[var(--color-foreground)]"
                      title="Add Connection"
                      aria-label="Add connection"
                      data-testid="sidebar-add-connection-btn"
                    >
                      <AddIcon size={13} />
                    </button>
                  </div>
                }
              />
              {!sections.collapsed.connections && (
                // `Tree` is ONE `tabIndex={0}` container with a virtual focus (`keyboardFocusedId`):
                // rows are scrolled into view, never `.focus()`ed. So an `onFocus` here would fire
                // once with `event.target` set to the container, match no row, and CLEAR the hover
                // rather than start one. The keyboard path is `Tree.onKeyboardFocusChange` above,
                // which reports the cursor moving — so this pair is genuinely mouse-only and
                // genuinely not the only way to reach the card.
                // biome-ignore lint/a11y/useKeyWithMouseEvents: onFocus cannot reach a row through a virtual focus; onKeyboardFocusChange is the keyboard equivalent
                // biome-ignore lint/a11y/noNoninteractiveElementInteractions: a hover-only wrapper around a Tree that owns its own keyboard interface; it cannot BE the interactive element.
                // biome-ignore lint/a11y/noStaticElementInteractions: as above.
                <div onMouseOver={tree.onMouseOver} onMouseLeave={tree.onMouseLeave}>
                  <Tree
                    nodes={tree.nodes}
                    onKeyboardFocusChange={tree.onKeyboardFocusChange}
                    onRefresh={tree.onRefresh}
                    onRefreshAll={tree.onRefreshAll}
                    onMenuKey={tree.onMenuKey}
                    expandedIds={tree.expandedIds}
                    onExpandedChange={tree.onExpandedChange}
                    onClick={tree.onClick}
                    onActivate={tree.onActivate}
                    onDoubleClick={tree.onDoubleClick}
                    onContextMenu={tree.onContextMenu}
                    focusedId={tree.focusedId}
                    activeItemId={tree.activeItemId}
                    styleOptions={{ showIndentGuides: true, stickyHeaders: true }}
                    sortableIds={tree.sortableIds}
                    onRootDragEnd={tree.onDragEnd}
                    overrideDropZone={tree.overrideDropZone}
                  />
                </div>
              )}
            </div>
          </SimpleBar>
        )}
      </div>

      {/* Context menu */}
      <Menu
        sections={contextMenu.sections}
        anchorEl={contextMenu.anchor}
        open={contextMenu.isOpen}
        onClose={contextMenu.onClose}
        focusOnOpen={contextMenu.focusOnOpen}
        anchorOrigin={{ vertical: 'top', horizontal: 'left' }}
        transformOrigin={{ vertical: 'top', horizontal: 'left' }}
        minWidth={160}
      />

      {/* Preview cards */}
      {preview.hoveredNode && preview.data?.type === 'collection' && (
        <CollectionPreviewCard
          data={preview.data.data}
          anchorRect={preview.hoveredNode.rect}
          sidebarRight={preview.getSidebarRight()}
        />
      )}
      {preview.hoveredNode && preview.data?.type === 'database' && (
        <DatabasePreviewCard
          data={preview.data.data}
          anchorRect={preview.hoveredNode.rect}
          sidebarRight={preview.getSidebarRight()}
        />
      )}
      {preview.hoveredNode && preview.data?.type === 'schema' && (
        <SchemaPreviewCard
          data={preview.data.data}
          anchorRect={preview.hoveredNode.rect}
          sidebarRight={preview.getSidebarRight()}
        />
      )}
      {preview.hoveredNode && preview.data?.type === 'indexes' && (
        <IndexesPreviewCard
          data={preview.data.data}
          anchorRect={preview.hoveredNode.rect}
          sidebarRight={preview.getSidebarRight()}
        />
      )}
      {preview.hoveredNode && preview.data?.type === 'index' && (
        <IndexPreviewCard
          data={preview.data.data}
          anchorRect={preview.hoveredNode.rect}
          sidebarRight={preview.getSidebarRight()}
        />
      )}
      {preview.hoveredNode && preview.data?.type === 'connection' && (
        <ConnectionPreviewCard
          data={preview.data.data}
          anchorRect={preview.hoveredNode.rect}
          sidebarRight={preview.getSidebarRight()}
        />
      )}
    </Landmark>
  );
});
