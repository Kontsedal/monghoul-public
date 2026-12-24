/**
 * ThemeSelector view — pure presentational component.
 *
 * Receives all state and handlers from the controller. No business logic here.
 */

import { memo } from 'react';
import { createPortal } from 'react-dom';
import { MdCheck, MdEdit, MdLock, MdPalette } from 'react-icons/md';
import type { ThemeSelectorController } from './themeSelector.view.types';

function PaletteStrip({ colors }: { colors: string[] }) {
  return (
    <div className="flex gap-[2px] items-center">
      {colors.map((color, i) => (
        <div
          key={i}
          className="w-3 h-3 rounded-full flex-shrink-0"
          style={{
            backgroundColor: color,
            boxShadow: 'inset 0 0 0 1px rgba(128,128,128,0.2)'
          }}
        />
      ))}
    </div>
  );
}

export const ThemeSelectorView = memo(function ThemeSelectorView({
  controller
}: {
  controller: ThemeSelectorController;
}) {
  const {
    isOpen,
    menuPos,
    isLoading,
    currentThemeId,
    currentThemeName,
    builtIn,
    custom,
    buttonRef,
    menuRef,
    toggleMenu,
    handleThemeSelect,
    handleOpenEditor,
    handleItemHoverEnter,
    handleItemHoverLeave,
    handleEditorHoverEnter,
    handleEditorHoverLeave,
    getPreviewColors
  } = controller;

  const renderThemeItem = (theme: { id: string; name: string; isBuiltIn: boolean }) => {
    const isActive = currentThemeId === theme.id;
    const colors = getPreviewColors(theme.id);

    return (
      <button
        type="button"
        key={theme.id}
        role="option"
        aria-selected={isActive}
        data-testid={`theme-option-${theme.id}`}
        onClick={() => handleThemeSelect(theme.id)}
        className="w-full text-left px-2.5 py-2 rounded-md transition-colors flex items-center gap-2.5"
        style={{
          backgroundColor: isActive ? 'var(--color-selection)' : 'transparent',
          color: 'var(--color-foreground)'
        }}
        onMouseEnter={(e) => handleItemHoverEnter(e, isActive)}
        onMouseLeave={(e) => handleItemHoverLeave(e, isActive)}
      >
        <PaletteStrip colors={colors} />
        <span className="flex-1 text-11 truncate">{theme.name}</span>
        {isActive && (
          <MdCheck size={14} className="flex-shrink-0" style={{ color: 'var(--color-primary)' }} />
        )}
      </button>
    );
  };

  return (
    <>
      <button
        type="button"
        ref={buttonRef}
        onClick={toggleMenu}
        className="footer-btn"
        title="Select theme"
        aria-label="Select theme"
        aria-expanded={isOpen}
        disabled={isLoading}
        data-testid="footer-theme-btn"
      >
        <MdPalette size={14} style={{ color: 'inherit' }} />
        <span className="text-11 font-medium truncate max-w-[100px]" style={{ color: 'inherit' }}>
          {currentThemeName || 'Theme'}
        </span>
      </button>

      {isOpen &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            className="animate-popover-in fixed border rounded-lg overflow-hidden z-popover"
            style={{
              bottom: menuPos.bottom,
              right: menuPos.right,
              width: '280px',
              backgroundColor: 'var(--color-background-tertiary)',
              borderColor: 'var(--color-border)'
            }}
          >
            <div className="max-h-[400px] overflow-y-auto" data-testid="theme-menu-list">
              {/* Built-in themes */}
              <div className="p-1.5">
                <div
                  className="text-10 font-mono uppercase flex items-center gap-1.5 px-2.5 py-1.5"
                  style={{ color: 'var(--color-foreground-tertiary)' }}
                >
                  <MdLock size={10} />
                  Built-in
                </div>
                {builtIn.map(renderThemeItem)}
              </div>

              {/* Custom themes */}
              {custom.length > 0 && (
                <div className="p-1.5 pt-0">
                  <div
                    className="mx-2.5 mb-1 border-t"
                    style={{ borderColor: 'var(--color-border)' }}
                  />
                  <div
                    className="text-10 font-mono uppercase px-2.5 py-1.5"
                    style={{ color: 'var(--color-foreground-tertiary)' }}
                  >
                    Custom
                  </div>
                  {custom.map(renderThemeItem)}
                </div>
              )}
            </div>

            {/* Customize button */}
            <div className="border-t p-1.5" style={{ borderColor: 'var(--color-border)' }}>
              <button
                type="button"
                data-testid="theme-customize-btn"
                onClick={handleOpenEditor}
                className="w-full flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-md text-11 font-medium transition-colors"
                style={{
                  backgroundColor: 'var(--color-background-secondary)',
                  color: 'var(--color-foreground-secondary)'
                }}
                onMouseEnter={handleEditorHoverEnter}
                onMouseLeave={handleEditorHoverLeave}
              >
                <MdEdit size={13} />
                Customize Themes...
              </button>
            </div>
          </div>,
          document.body
        )}
    </>
  );
});
