import { ErrorBoundary } from '@renderer/components/errorBoundary';
import { UpdateBanner } from '@renderer/components/updateBanner';
import { McpActivityDrawer } from '@renderer/features/aiActivity';
import { McpApprovalPresence } from '@renderer/features/aiActivity/approvalPresence';
import { AppMenuDrawer } from '@renderer/features/appMenuDrawer';
import { Footer } from '@renderer/features/footer';
import { Sidebar } from '@renderer/features/sidebar';
import { ThemeEditorPanel } from '@renderer/features/themeEditor';
import { Loader } from '@renderer/primitives/feedback/loader';
import { ResizablePanelHandle } from '@renderer/primitives/layout/resizablePanel';
import { WorkspaceLayout } from '@renderer/workspace/layout';
import { lazy, memo, Suspense } from 'react';
import { Group, Panel } from 'react-resizable-panels';
import type { AppController } from './app.view.types';

const CommandPalette = lazy(() =>
  import('@renderer/features/commandPalette').then((m) => ({ default: m.CommandPalette }))
);

export const AppView = memo(function AppView({ controller }: { controller: AppController }) {
  const {
    isLoading,
    uiStateLoaded,
    isSidebarVisible,
    sidebarWidth,
    hasConnections,
    onSidebarLayoutChange,
    sidebarPanelRef,
    layout,
    panels,
    tabMeta,
    activePanelId,
    onLayoutSizesChange,
    commandPaletteOpen,
    onCommandPaletteClose,
    updateInfo,
    onInstallUpdate,
    needsTrafficLightInset
  } = controller;

  return (
    <ErrorBoundary>
      {isLoading && <Loader fullScreen size="medium" />}
      {commandPaletteOpen && (
        <Suspense fallback={null}>
          <CommandPalette open={commandPaletteOpen} onClose={onCommandPaletteClose} />
        </Suspense>
      )}
      <div
        className="bp6-dark"
        style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}
      >
        {updateInfo && (
          <UpdateBanner
            version={updateInfo.version}
            manual={updateInfo.manual}
            installing={updateInfo.installing}
            error={updateInfo.error}
            onInstall={onInstallUpdate}
          />
        )}
        <div style={{ flex: 1, overflow: 'hidden', display: 'flex' }}>
          {/* The app COLUMN. A drawer pushes this narrower rather than covering it, so the
              workspace stays fully visible while one is open, which is the whole point when
              the drawer is the theme editor. */}
          <div style={{ flex: 1, overflow: 'hidden' }}>
            {hasConnections ? (
              <div className="flex flex-col h-full">
                <div className="flex-1 overflow-hidden">
                  <Group
                    key={uiStateLoaded ? 'loaded' : 'loading'}
                    orientation="horizontal"
                    style={{ height: '100%' }}
                    onLayoutChange={onSidebarLayoutChange}
                  >
                    {isSidebarVisible && (
                      <>
                        <Panel
                          id="sidebar"
                          panelRef={sidebarPanelRef}
                          defaultSize={`${sidebarWidth}%`}
                          minSize="0%"
                          maxSize="70%"
                        >
                          <div style={{ height: '100%', overflow: 'hidden' }}>
                            <ErrorBoundary>
                              <Sidebar />
                            </ErrorBoundary>
                          </div>
                        </Panel>
                        <ResizablePanelHandle direction="horizontal" />
                      </>
                    )}
                    {/* `role="main"` rather than a `<main>` element, and the reason is
                        structural: `react-resizable-panels@4`'s `Panel` renders a plain
                        div (no `tagName`/`as` prop) and documents that panels must be
                        DIRECT DOM children of their Group, so a real `<main>` can only go
                        INSIDE it — a new node between the Panel's own scroll wrapper and
                        `WorkspaceLayout`, which has no root element of its own. The
                        accessibility tree cannot tell the two apart; the DOM can. If
                        someone with the app running confirms the extra node is
                        layout-neutral, swap it for `<main>` and drop this comment. */}
                    <Panel id="main" minSize="30%" role="main">
                      <ErrorBoundary>
                        {layout && panels ? (
                          <WorkspaceLayout
                            layout={layout}
                            panels={panels}
                            tabMeta={tabMeta}
                            onLayoutSizesChange={onLayoutSizesChange}
                            activePanelId={activePanelId}
                            showTrafficLightInset={needsTrafficLightInset && !isSidebarVisible}
                          />
                        ) : (
                          <div className="flex items-center justify-center h-full">
                            <Loader size="medium" />
                          </div>
                        )}
                      </ErrorBoundary>
                    </Panel>
                  </Group>
                </div>
              </div>
            ) : (
              <div className="flex flex-col h-full">
                <div className="flex-1 overflow-hidden">
                  <ErrorBoundary>
                    <Sidebar />
                  </ErrorBoundary>
                </div>
              </div>
            )}
          </div>
          {/* At most one of these renders: `drawerContext` closes the open drawer when
              another opens, so the mount order below decides nothing. */}
          <McpActivityDrawer />
          <ThemeEditorPanel />
          <AppMenuDrawer />
        </div>
        {/*
          OUTSIDE the row, so the footer spans the window rather than the app column.

          The drawers are siblings of the column at full height, so a footer inside the column
          would end where the column does, and the strip along the bottom would read as
          disconnected pieces. One status bar for one window; the drawers stop at its top edge
          instead of running beside it.
        */}
        <Footer />
        {/* Portals to `document.body`; mounted here so it lives inside the providers (the olas
            root, the keybinding registry and the drawer context are all above it). This mount
            CONSTRUCTS `mcpActivityController`, which is what arms the listener that opens the AI
            Activity drawer when an approval arrives — see `approvalPresence.tsx`. */}
        <McpApprovalPresence />
      </div>
    </ErrorBoundary>
  );
});
