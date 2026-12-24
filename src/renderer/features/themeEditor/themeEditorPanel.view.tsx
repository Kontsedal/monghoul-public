/**
 * Theme Editor Panel view — pure presentational component.
 *
 * Receives all state and handlers from the controller. No business logic here.
 */

import {
  DRAWER_TOO_NARROW_PX,
  DRAWER_WIDTH_PX,
  drawerWidthVar
} from '@renderer/components/drawer/drawer';
import { DRAWER_HEADER_ICON_SIZE, DrawerHeader } from '@renderer/components/drawer/drawerHeader';
import type { ThemeEditorPanelController } from '@renderer/features/themeEditor/themeEditorPanel.types';
import { useContainerWidth } from '@renderer/hooks/useContainerWidth';
import { Button } from '@renderer/primitives/form/button';
import { memo } from 'react';
import { MdArrowBack, MdFileDownload } from 'react-icons/md';
import { ChooseBase } from './components/chooseBase';
import { RefineStep } from './components/refineStep';
import { useUndoKeys } from './hooks/useUndoKeys';

interface ThemeEditorPanelViewProps {
  controller: ThemeEditorPanelController;
}

export const ThemeEditorPanelView = memo(function ThemeEditorPanelView({
  controller
}: ThemeEditorPanelViewProps): React.JSX.Element | null {
  const {
    isOpen,
    step,
    editingTheme,
    generateForm,
    handleGenerateFormChange,
    recentColors,
    handleColorUsed,
    currentThemeId,
    handleClose,
    handleApplyTheme,
    handleCustomizeTheme,
    handleGenerateTheme,
    handlePreviewGenerated,
    handleUndo,
    handleRedo,
    handleBack,
    handleDeleteTheme,
    handleDuplicateTheme,
    handleExportTheme,
    handleImport
  } = controller;

  // The width lives on `Drawer`, because all three panels answer the same question. Its comment
  // there carries the measurement.
  const { width: panelWidth, containerRef: panelRef } = useContainerWidth();
  const handleUndoKeys = useUndoKeys(
    step === 'refine' && editingTheme !== null,
    handleUndo,
    handleRedo
  );
  const tooNarrow = panelWidth > 0 && panelWidth < DRAWER_TOO_NARROW_PX;

  if (!isOpen) return null;

  return (
    // A <section> with an accessible name IS role="region".
    // biome-ignore lint/a11y/noNoninteractiveElementInteractions: a shortcut delegate, not an interaction. The section never takes the focus. The handler reads Ctrl+Z bubbling from the focused control inside it, portals included, and only a React ancestor sees those. See `useUndoKeys`.
    <section
      ref={panelRef}
      onKeyDown={handleUndoKeys}
      aria-label="Theme editor"
      data-testid="theme-editor-panel"
      // Cmd+S is the theme editor's save while the focus is in the panel, or nowhere with the
      // panel open, so the query tab behind it is not formatted instead (`keybindingProvider.tsx`).
      data-kb-context="themeEditor"
      data-kb-idle=""
      className="app-drawer h-full flex flex-col border-l"
      style={{
        // The same width rule `Drawer` uses, and for the same reason: a hard `minWidth: 380` here
        // would fight the drawer's own.
        ...drawerWidthVar(DRAWER_WIDTH_PX),
        backgroundColor: 'var(--color-background)',
        borderColor: 'var(--color-border)'
      }}
    >
      {/* The band is shared with `Drawer`, so one component owns the geometry and this panel
          sits level with the AI Activity drawer and the tab strip. */}
      <DrawerHeader
        title={step === 'choose' ? 'Themes' : 'Customize'}
        onClose={handleClose}
        closeLabel="Close theme editor"
        leading={
          // The 4px corner and 24px box of the band's own close button, which sits beside them.
          step === 'refine' ? (
            <Button
              variant="ghost"
              size="xs"
              className="w-6 px-0 rounded"
              onClick={handleBack}
              title="Back to theme library"
              aria-label="Back to theme library"
            >
              <MdArrowBack size={DRAWER_HEADER_ICON_SIZE} />
            </Button>
          ) : undefined
        }
        actions={
          // Export here exports the LIVE DRAFT, which no card menu can reach. A saved theme
          // exports from its card in the library, where import is too.
          step === 'refine' && editingTheme ? (
            <Button
              variant="ghost"
              size="xs"
              className="w-6 px-0 rounded"
              onClick={() => void handleExportTheme(editingTheme)}
              title="Export this draft as JSON"
              aria-label="Export this draft as JSON"
            >
              <MdFileDownload size={DRAWER_HEADER_ICON_SIZE} />
            </Button>
          ) : undefined
        }
      />

      {/*
        BELOW ITS FLOOR THE PANEL SHOWS WHAT IT IS, rather than a squeezed colour list. The same
        rule the sidebar follows at 120px and the query tab at 260px, from
        `decisions/no-width-may-break-the-content.md`: squeezing does not degrade this content,
        it destroys it.

        The header stays, so the drawer can still be named and closed from here.
      */}
      {tooNarrow ? (
        <div className="flex-1 overflow-hidden px-3 py-3">
          <p className="text-11 leading-snug text-foreground-secondary">
            Widen this panel to edit the theme.
          </p>
          <p className="mt-1 text-10 text-foreground-tertiary truncate" title={currentThemeId}>
            {currentThemeId}
          </p>
        </div>
      ) : (
        <>
          {/* Step content */}
          {step === 'choose' && (
            <ChooseBase
              currentThemeId={currentThemeId}
              generateForm={generateForm}
              onGenerateFormChange={handleGenerateFormChange}
              onApplyTheme={(theme) => void handleApplyTheme(theme)}
              onCustomizeTheme={handleCustomizeTheme}
              onDuplicateTheme={handleDuplicateTheme}
              onExportTheme={handleExportTheme}
              onDeleteTheme={handleDeleteTheme}
              onGenerateTheme={handleGenerateTheme}
              /* Passed unwrapped on purpose: `ChooseBase` runs it from an effect, and an inline
                 arrow would make that effect fire on every render of this panel. */
              onPreviewGenerated={handlePreviewGenerated}
              onImportTheme={() => void handleImport()}
              recentColors={recentColors}
              onColorUsed={handleColorUsed}
            />
          )}

          {step === 'refine' && editingTheme && (
            <RefineStep controller={controller} theme={editingTheme} />
          )}
        </>
      )}
    </section>
  );
});
