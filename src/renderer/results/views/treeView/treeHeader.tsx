import type React from 'react';
import { MdPushPin, MdSearch, MdUnfoldLess, MdUnfoldMore } from 'react-icons/md';
import { MIN_VALUE_WIDTH, SELECT_COL_WIDTH } from './constants';
import { TypeColumnCell } from './typeColumn';

export interface TreeHeaderProps {
  keyColWidth: number;
  isNarrow: boolean;
  showSearch: boolean;
  stickyHeaders: boolean;
  /** True while documents are selected — reserves the row checkbox gutter. */
  selectionMode?: boolean;
  onExpandAll: () => void;
  onCollapseAll: () => void;
  onToggleSearch: () => void;
  onToggleStickyHeaders: () => void;
  onResizeStart: (e: React.MouseEvent) => void;
  /** Keyboard resize for the key column — the handle is a focus stop, so it must do something. */
  onResizeKey: (e: React.KeyboardEvent) => void;
  keyColMin: number;
  keyColMax: number;
}

// The tree's sticky column-header row: expand/collapse/search/sticky toolbar,
// the Key/Value/Type labels, and the key-column resize handle. Extracted from
// TreeView.view as a presentational sub-view (the resize drag stays in the view
// via onResizeStart).
export const TreeHeader = ({
  keyColWidth,
  isNarrow,
  showSearch,
  stickyHeaders,
  selectionMode = false,
  onExpandAll,
  onCollapseAll,
  onToggleSearch,
  onToggleStickyHeaders,
  onResizeStart,
  onResizeKey,
  keyColMin,
  keyColMax
}: TreeHeaderProps) => {
  return (
    <div
      className="flex items-center sticky top-0 z-10"
      style={{
        borderBottom: '1px solid var(--color-section-resultViewer-tableHeaderBorder)',
        backgroundColor: 'var(--color-section-resultViewer-tableHeaderBackground)',
        height: 27
      }}
    >
      {/* Spacer matching the rows' checkbox gutter, so the columns stay aligned */}
      {selectionMode && (
        <div
          data-testid="tree-header-select-spacer"
          className="shrink-0"
          style={{ width: SELECT_COL_WIDTH }}
        />
      )}

      {/* Key area header — toolbar + label, same width as row key areas */}
      <div
        className="shrink-0 flex items-center relative"
        style={{
          width: keyColWidth,
          borderRight: '1px solid var(--color-border)'
        }}
      >
        {/* Toolbar: Expand/Collapse/Search */}
        <div className="shrink-0 flex items-center gap-0.5 px-1">
          <button
            type="button"
            className="tree-toolbar-btn"
            onClick={onExpandAll}
            title="Expand All"
            style={{ width: 18, height: 18, minHeight: 'auto' }}
          >
            <MdUnfoldMore size={12} />
          </button>
          <button
            type="button"
            className="tree-toolbar-btn"
            onClick={onCollapseAll}
            title="Collapse All"
            style={{ width: 18, height: 18, minHeight: 'auto' }}
          >
            <MdUnfoldLess size={12} />
          </button>
          <button
            type="button"
            data-testid="result-search-btn"
            className="tree-toolbar-btn"
            onClick={onToggleSearch}
            title="Search (Ctrl+F)"
            style={{
              width: 18,
              height: 18,
              minHeight: 'auto',
              ...(showSearch ? { color: 'var(--color-primary)' } : {})
            }}
          >
            <MdSearch size={12} />
          </button>
          <button
            type="button"
            className="tree-toolbar-btn"
            onClick={onToggleStickyHeaders}
            title={stickyHeaders ? 'Disable sticky headers' : 'Enable sticky headers'}
            style={{
              width: 18,
              height: 18,
              minHeight: 'auto',
              ...(stickyHeaders ? { color: 'var(--color-primary)' } : {})
            }}
          >
            <MdPushPin size={12} />
          </button>
        </div>
        <div className="px-2">
          <span
            className="text-10 font-mono uppercase"
            style={{ color: 'var(--color-section-resultViewer-headerText)' }}
          >
            Key
          </span>
        </div>
        {/* biome-ignore lint/a11y/useSemanticElements: a FOCUSABLE separator is an ARIA window-splitter widget -- it reports a value and moves with the arrow keys. The rule suggests an hr element, which is a thematic break: it carries no value semantics and is not a control. */}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize key column"
          aria-valuenow={keyColWidth}
          aria-valuemin={keyColMin}
          aria-valuemax={keyColMax}
          tabIndex={0}
          className="tree-resize-handle"
          onMouseDown={onResizeStart}
          onKeyDown={onResizeKey}
        />
      </div>
      <div className="flex-1 px-2 flex items-center gap-2" style={{ minWidth: MIN_VALUE_WIDTH }}>
        <span
          className="text-10 font-mono uppercase"
          style={{ color: 'var(--color-section-resultViewer-headerText)' }}
        >
          Value
        </span>
      </div>
      {!isNarrow && (
        <TypeColumnCell>
          <span
            className="text-10 font-mono uppercase"
            style={{ color: 'var(--color-section-resultViewer-headerText)' }}
          >
            Type
          </span>
        </TypeColumnCell>
      )}
    </div>
  );
};
