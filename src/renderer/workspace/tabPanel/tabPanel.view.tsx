import { useDroppable } from '@dnd-kit/core';
import { ErrorBoundary } from '@renderer/components/errorBoundary';
import { Menu } from '@renderer/components/menu';
import type { TabItem } from '@renderer/components/tabs';
import { Tabs } from '@renderer/components/tabs';
import { tabDomId, tabPanelDomId } from '@renderer/components/tabs/domIds';
import { panelDropId } from '@renderer/components/tabs/dragContract';
import { SPLIT_EDGE_LABEL, type SplitEdge } from '@renderer/components/tabs/splitZones';
import { tabIconFor } from '@renderer/components/tabs/tabIcons';
import { cn } from '@renderer/utils/cn';
import { surfaceToolbarFor } from '@renderer/workspace/surfaces/surfacePresentation';
import { TabContent } from '@renderer/workspace/tabContent';
import { memo, useMemo } from 'react';
import { MdAdd as AddIcon, MdClose as CloseIcon, MdErrorOutline, MdSmartToy } from 'react-icons/md';
import { EmptyTabState } from './emptyTabState';
import type { useTabPanelController } from './useTabPanelController';

type Controller = ReturnType<typeof useTabPanelController>;

/**
 * What a panel shows while a tab from another panel is held over it: a solid translucent fill (a
 * dashed border means "drop a file"), square and scoped to the content area that receives the tab,
 * with one line saying the tab will be appended here, which matters most on an empty panel.
 */
const EDGE_GEOMETRY: Record<SplitEdge, string> = {
  left: 'absolute inset-y-0 left-0 w-1/2',
  right: 'absolute inset-y-0 right-0 w-1/2',
  top: 'absolute inset-x-0 top-0 h-1/2',
  bottom: 'absolute inset-x-0 bottom-0 h-1/2'
};

const PanelDropTarget = ({ showLabel, edge }: { showLabel: boolean; edge: SplitEdge | null }) => (
  <div
    /* `backdrop-blur-sm` is doing real work here, unlike on the tab bar below:
       this overlay is genuinely translucent, and what sits under it is a results grid — dense
       text at small sizes. Pushing that out of focus is what turns the region into a surface
       instead of a tint laid over unreadable rows.

       With an `edge`, the same surface covers HALF the content area instead of all of it, on the
       side the new panel will take. It is the same language deliberately: a split is still a drop
       target, and inventing a second vocabulary for it would make two related outcomes look
       unrelated. The shape is what says a split — the region stops where the divider will be. */
    className={cn(
      'pointer-events-none z-50 flex items-center justify-center backdrop-blur-sm',
      edge ? EDGE_GEOMETRY[edge] : 'absolute inset-0'
    )}
    style={{
      outline: '1px solid var(--color-primary)',
      outlineOffset: '-1px',
      backgroundColor: 'color-mix(in srgb, var(--color-primary) 8%, transparent)'
    }}
  >
    {/* The label gets its own opaque chip rather than sitting directly on the tint. Bare
        `text-primary` over an 8% wash would compete with whatever the panel happens to be
        showing — legible over an empty panel, invisible over a full results table, which is the
        case where you most need to be told what the drop will do.

        It is withheld while the strip is showing a caret: the sentence describes an append, and a
        caret means the drop is going somewhere more specific than the end. */}
    {(showLabel || edge) && (
      <span
        className="text-xs font-medium px-3 py-1.5 rounded shadow-[0_2px_8px_rgba(0,0,0,0.3)]"
        style={{
          backgroundColor: 'var(--color-background-secondary)',
          color: 'var(--color-foreground)',
          border: '1px solid var(--color-primary)'
        }}
      >
        {edge ? SPLIT_EDGE_LABEL[edge] : 'Move tab here'}
      </span>
    )}
  </div>
);

export const TabPanelView = memo(function TabPanelView({
  controller: ctrl
}: {
  controller: Controller;
}) {
  /**
   * The panel's drop target is its content area, not the whole panel. The target's rect defines the
   * edge bands, and with the tab strip inside it, resting the pointer on an empty part of the strip
   * would arm "split off the top" for a gesture that means "append". The strip's highlight comes
   * from the sortable's `containerId`. `PanelDropTarget` renders inside this element, so it
   * measures the same box.
   */
  const { setNodeRef } = useDroppable({ id: panelDropId(ctrl.panelId) });
  const droppableRef = ctrl.useExternalDnd ? setNodeRef : undefined;
  const ActiveToolbar = ctrl.activeTab ? surfaceToolbarFor(ctrl.activeTab.type) : undefined;

  // Build tab items with JSX labels in the view
  // biome-ignore lint/correctness/useExhaustiveDependencies: the four `ctrl.rename*Ref` reads are inside EVENT HANDLERS this memo builds, not in its body — they run when the user types, blurs or presses Escape, long after the memo settled. React does not track ref mutation, so listing them would rebuild every tab label for a value that cannot change identity.
  const tabItems: TabItem[] = useMemo(() => {
    return ctrl.tabs.map((tab) => {
      const title = tab.title;
      const isRenaming = ctrl.actions.renamingTabId === tab.id;
      /* Every type that HAS a connection, which `TabMeta.connectionId` names: query,
         cluster-monitor and user-management. */
      const connection = tab.connectionId ? ctrl.getConnection(tab.connectionId) : undefined;
      const color = connection?.color;
      const TypeIcon = tabIconFor(tab.type);
      const unsavedReason = ctrl.unsavedTabs.get(tab.id);

      return {
        id: tab.id,
        text: title,
        color,
        tabType: tab.type,
        // The "All tabs" menu's row names the connection the strip shows by colour.
        detail: connection?.name,
        unsavedReason,
        fromAi: tab.origin === 'mcp',
        busy: ctrl.executingTabIds.has(tab.id),
        'data-testid': `tab-${tab.id}`,
        onClose: (tabId: string) => ctrl.actions.closeTab(tabId),
        onContextMenu: (e: React.MouseEvent, tabId: string) => ctrl.handleContextMenu(e, tabId),
        onRename: (tabId: string) => ctrl.actions.handleStartRename(tabId, title),
        label: (
          <div className="flex items-center gap-1.5 max-w-xs">
            {/* One mark carries both facts: its shape is the tab's kind (`tabIconFor`, as the
                palette draws it) and its colour is the connection. No separate connection dot.
                No connection colour takes `--color-foreground-tertiary`, never `--color-primary`.
                12px, matching the MCP marker beside it. */}
            <TypeIcon
              size={12}
              className="shrink-0"
              style={{ color: color ?? 'var(--color-foreground-tertiary)' }}
            />
            {/* Provenance, in the leading icon cluster rather than in the close button's slot.
                An icon, not a text badge, because the title is already truncating; `MdSmartToy`
                is the app's AI-client glyph and the tooltip carries the meaning. Neutral, because
                a colour such as blue is a connection colour preset. `origin` is server-assigned
                and immutable, so this never appears on a tab the user opened. */}
            {tab.origin === 'mcp' && (
              <MdSmartToy
                size={12}
                className="shrink-0"
                style={{ color: 'var(--color-foreground-tertiary)' }}
                role="img"
                aria-label="Opened by an AI client over MCP"
              />
            )}
            {/* The title keeps the row's height and width, and the rename box is drawn over it
                from the strip's `renaming` slot: the input is 6px taller, so swapping would push
                the panel down, and unmounting the title would collapse the tab to its icon.
                `invisible`, not unmounted. No fixed height: the theme sets the font size. */}
            <span className="min-w-0">
              <span
                className={cn('block truncate text-xs', isRenaming && 'invisible')}
                aria-hidden={isRenaming || undefined}
              >
                {title}
              </span>
            </span>
            {/* The tab's save failed. It stays for as long as the lane is failed, and the
                next save that works clears it; the toast says it once. Error, because the text the
                user typed is not on disk. The reason is the title. */}
            {unsavedReason !== undefined && (
              <span
                className="shrink-0 inline-flex items-center gap-0.5 text-10 font-medium"
                style={{ color: 'var(--color-error)' }}
                title={unsavedReason}
                data-testid={`tab-unsaved-${tab.id}`}
              >
                <MdErrorOutline size={12} aria-hidden="true" />
                Not saved
              </span>
            )}
          </div>
        ),
        /* The rename box, in `renaming` rather than in `label`, for the reason the ✕ below is in
           `trailing`: `label` renders inside the tab's own <button>, and a button may not contain
           interactive content. Outside it, the input needs no stop on a click, a mousedown or a
           double click, and no `stopPropagation` on Enter or Escape: the button's own handler
           ignores an event whose target is not itself, and the app's keybinding dispatcher
           listens on the window in the CAPTURE phase and decides from `isInPlainInput(e.target)`,
           which a bubble-phase stop could never reach.

           It spans the row rather than the title alone, so the box never has to be measured back
           onto the title's text with a negative inset, and nothing drifts when the icon beside it
           changes. */
        renaming: isRenaming ? (
          <input
            autoComplete="off"
            ref={(el) => {
              ctrl.renameInputRef.current = el;
            }}
            type="text"
            data-testid="tab-rename-input"
            value={ctrl.actions.renamingValue}
            onChange={(e) => ctrl.actions.setRenamingValue(e.target.value)}
            onBlur={() => {
              if (ctrl.renameCancelledRef.current) {
                ctrl.renameCancelledRef.current = false;
              } else {
                ctrl.actions.handleCommitRename();
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                ctrl.renameInputRef.current?.blur();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                ctrl.renameCancelledRef.current = true;
                ctrl.actions.handleCancelRename();
                ctrl.renameInputRef.current?.blur();
              }
            }}
            className="w-full min-w-0 truncate text-xs border rounded px-1 py-0.5 focus:outline-none bg-background-secondary border-primary text-foreground focus:shadow-[inset_0_0_0_1px_var(--color-primary)]"
            aria-label="Tab name"
          />
        ) : undefined,
        /* A real <button>, in `trailing` rather than in `label`: `label` renders INSIDE the tab's
           own <button>, and a button may not contain another one. `Tabs` has a sibling slot for
           exactly this, so Enter, Space-on-keyup and held-Enter repeat are the platform's. The
           pointer and mouse stops keep a click on the ✕ from also activating the tab. */
        trailing: (
          <button
            type="button"
            data-testid={`tab-close-${tab.id}`}
            onClick={(e) => ctrl.actions.handleCloseTab(e, tab.id)}
            onPointerDown={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            /*
             * Neutral hover, not error red: closing a tab is routine (the buffer is autosaved and
             * the tab can be reopened). Visibility is the strip's call (`components/tabs`). The
             * hover cannot be `bg-hover`, which the tab row already paints, so it mixes
             * `--color-foreground` into the surface, and the resting tone drops to tertiary so the
             * hover is a visible step.
             */
            className="transition-colors shrink-0 cursor-pointer rounded inline-flex p-[2px] text-foreground-tertiary hover:bg-[color-mix(in_srgb,var(--color-foreground)_16%,transparent)] hover:text-foreground"
            aria-label={`Close tab ${title}`}
          >
            <CloseIcon size={14} />
          </button>
        )
      };
    });
  }, [
    ctrl.tabs,
    ctrl.getConnection,
    ctrl.actions,
    ctrl.handleContextMenu,
    ctrl.executingTabIds,
    ctrl.unsavedTabs
  ]);

  if (ctrl.tabs.length === 0) {
    return (
      <div className="flex flex-col h-full relative">
        <div
          className="shrink-0 border-b"
          style={{
            backgroundColor: 'var(--color-background-secondary)',
            borderColor: 'var(--color-border)'
          }}
          data-tauri-drag-region
        />
        <div ref={droppableRef} className="flex-1 overflow-hidden relative">
          <EmptyTabState />
          {(ctrl.isDraggedOver || ctrl.splitEdge) && (
            <PanelDropTarget showLabel={ctrl.showDropLabel} edge={ctrl.splitEdge} />
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full relative">
      {/* No `backdrop-blur-sm`: on a fully opaque `backgroundColor` it would blur nothing and
          cost a compositing layer. */}
      <div
        className="border-b"
        style={{
          backgroundColor:
            ctrl.isActivePanel && ctrl.multiPanel
              ? 'color-mix(in srgb, var(--color-primary) 6%, var(--color-background-secondary))'
              : 'var(--color-background-secondary)',
          borderColor: 'var(--color-border)'
        }}
      >
        {/*
          The tab bar is the window's drag region, and Tauri runs the drag: `deep` makes a press
          anywhere in the bar drag the window, Tauri itself skips buttons, inputs and
          `role="tab"`, and `data-tauri-drag-region="false"` skips a subtree. A double click on
          empty space maximizes, as on a native title bar. Not a React `onMouseDown` calling
          `startDragging`: React passes portal events to React parents, so a click in the All
          tabs menu would drag the window. `tabPanelStrip.client.test.tsx` holds the rules.
        */}
        <div className="flex items-center" data-tauri-drag-region="deep" data-testid="tab-bar">
          <div
            className={`flex-1 min-w-0 overflow-hidden${ctrl.showTrafficLightInset ? ' pl-[70px]' : ''}`}
          >
            <Tabs
              value={ctrl.localActiveTabId || false}
              tabs={tabItems}
              onChange={ctrl.handleTabChange}
              onReorder={ctrl.handleReorder}
              className="flex-1"
              useExternalDnd={ctrl.useExternalDnd}
              panelId={ctrl.panelId}
              insertIndex={ctrl.dropInsertIndex}
            />
          </div>
          {/* 5 px on the right: Add tab's icon centres 20 px from the edge, on one line with the
              toolbar's last button and the editor's Format button. 3 px on the left: the border
              sits on the line of the toolbar's divider before its last button. */}
          <div
            data-tauri-drag-region="false"
            className="flex-shrink-0 border-l pl-[3px] pr-[5px]"
            style={{ borderLeftColor: 'var(--color-border)' }}
          >
            <button
              type="button"
              onClick={ctrl.handleAddMenuClick}
              className="p-1.5 rounded transition-colors bg-transparent text-foreground-secondary hover:bg-hover hover:text-foreground"
              title="Add tab"
              aria-label="Add tab"
              data-testid="tab-add-btn"
            >
              <AddIcon size={18} />
            </button>
          </div>
        </div>
      </div>

      {/* The active tab's toolbar, from the presentation registry. The
          query toolbar ATTACHES by identity to the tab member's `queryToolbar` `ctx.child` (via
          `useTabMember(tabId)`), so only the active tab's toolbar view renders while every query
          tab's toolbar controller persists across a switch or a cross-panel move. */}
      {ActiveToolbar && ctrl.activeTab && (
        <ErrorBoundary
          key={ctrl.activeTab.id}
          fallback={
            <p role="alert" className="shrink-0 px-3 py-1.5 text-12 text-error">
              This toolbar could not be shown. Close the tab and open it again.
            </p>
          }
        >
          <ActiveToolbar tabId={ctrl.activeTab.id} />
        </ErrorBoundary>
      )}

      {/* Tab content — stable ID order prevents Monaco crashes.

          Each wrapper is the `tabpanel` half of the APG pair: it names its tab through
          `aria-labelledby` and is named by that tab's `aria-controls`, both via `domIds.ts` so the
          two sides cannot drift. `inert` is what makes "hidden" mean it: `visibility: hidden`
          already blurs and un-focuses a subtree, but every inactive panel here is a MOUNTED tab —
          a Monaco editor, a results grid — and `inert` is the one attribute that also takes them
          out of the accessibility tree, so a screen reader reading the window does not walk twelve
          invisible query editors before reaching the visible one. */}
      <div ref={droppableRef} className="flex-1 overflow-hidden relative">
        {ctrl.stableContentTabs.map((tab) => {
          const isActive = tab.id === ctrl.activeTab?.id;
          return (
            <div
              key={tab.id}
              id={tabPanelDomId(tab.id)}
              role="tabpanel"
              aria-labelledby={tabDomId(tab.id)}
              inert={!isActive}
              className="absolute inset-0 overflow-hidden"
              style={{
                visibility: isActive ? 'visible' : 'hidden',
                zIndex: isActive ? 1 : 0
              }}
            >
              <TabContent tab={tab} isActive={isActive} />
            </div>
          );
        })}
        {/* A split preview is NOT gated on `isDraggedOver`: that flag is only true for a tab
            arriving from another panel, and splitting your own panel by dragging one of its tabs
            to an edge is the case this feature exists for. */}
        {(ctrl.isDraggedOver || ctrl.splitEdge) && (
          <PanelDropTarget showLabel={ctrl.showDropLabel} edge={ctrl.splitEdge} />
        )}
      </div>

      <Menu
        sections={ctrl.contextMenuSections}
        anchorEl={ctrl.contextMenuAnchor}
        open={Boolean(ctrl.contextMenuAnchor)}
        onClose={ctrl.handleContextMenuClose}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
        transformOrigin={{ vertical: 'top', horizontal: 'left' }}
        portal={true}
        minWidth={180}
      />
      <Menu
        sections={ctrl.addMenuSections}
        anchorEl={ctrl.addMenuAnchor}
        open={Boolean(ctrl.addMenuAnchor)}
        onClose={ctrl.handleAddMenuClose}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
        transformOrigin={{ vertical: 'top', horizontal: 'left' }}
        portal={true}
        minWidth={180}
      />
    </div>
  );
});
