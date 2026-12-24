import type React from 'react';
import { MdArrowDownward, MdArrowUpward, MdClose, MdSearch } from 'react-icons/md';

export interface TreeSearchBarProps {
  searchInputRef: React.RefObject<HTMLInputElement | null>;
  searchInput: string;
  onSearchInput: (value: string) => void;
  onFlushSearch: () => void;
  onToggleSearch: () => void;
  highlightTerm: string;
  matchCount: number;
  /** The matching documents on the other pages; null while the search index builds. */
  otherPageMatches: number | null;
  currentMatchIndex: number;
  navigateToMatch: (direction: 'prev' | 'next') => void;
}

// The tree's filter bar (input + match counter + prev/next/close). Extracted
// from TreeView.view; the parent still gates it on `showSearch`. Presentational
// — takes controller values + a few view-local bits (ref, navigateToMatch).
export const TreeSearchBar = ({
  searchInputRef,
  searchInput,
  onSearchInput,
  onFlushSearch,
  onToggleSearch,
  highlightTerm,
  matchCount,
  otherPageMatches,
  currentMatchIndex,
  navigateToMatch
}: TreeSearchBarProps) => {
  // The count is the page's fields; other pages' documents are named in short when the page has
  // none, and in full in the title. The short words keep the input usable at 280px.
  const others = (otherPageMatches ?? 0).toLocaleString('en-US');
  const elsewhere =
    otherPageMatches !== null && otherPageMatches > 0
      ? `${others} ${otherPageMatches === 1 ? 'document' : 'documents'} on other pages`
      : null;
  // While the index builds, other pages are not known yet: no red "No matches".
  const searching = matchCount === 0 && otherPageMatches === null;
  const anyMatch = matchCount > 0 || elsewhere !== null || searching;
  return (
    <div
      className="flex items-center shrink-0"
      style={{
        padding: '0 10px',
        height: 32,
        borderBottom: '1px solid var(--color-border)',
        backgroundColor: 'var(--color-background)',
        gap: 8
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 1, minWidth: 0 }}>
        <MdSearch size={14} style={{ color: 'var(--color-foreground-tertiary)', flexShrink: 0 }} />
        <input
          autoComplete="off"
          data-testid="result-search-input"
          ref={searchInputRef}
          value={searchInput}
          onChange={(e) => onSearchInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              onToggleSearch();
            }
            if (e.key === 'Enter') {
              onFlushSearch();
              setTimeout(() => navigateToMatch(e.shiftKey ? 'prev' : 'next'), 0);
            }
            e.stopPropagation();
          }}
          placeholder="Filter rows..."
          /* `text-11`, the same as the table's find bar, so the control keeps its size when you
             switch views, and the size follows the theme. */
          className="text-11"
          style={{
            flex: 1,
            minWidth: 64,
            background: 'transparent',
            border: 'none',
            outline: 'none',
            color: 'var(--color-foreground)',
            padding: '2px 4px'
          }}
        />
        {highlightTerm && (
          <span
            className="truncate"
            style={{
              fontSize: 'var(--text-10px)',
              color: anyMatch ? 'var(--color-foreground-secondary)' : 'var(--color-error)',
              flexShrink: 1,
              minWidth: 0,
              whiteSpace: 'nowrap'
            }}
            title={
              elsewhere
                ? `${matchCount > 0 ? 'This page' : 'None on this page'}. ${elsewhere}.`
                : undefined
            }
            data-testid="tree-search-count"
          >
            {matchCount > 0
              ? `${currentMatchIndex >= 0 ? currentMatchIndex + 1 : 0}/${matchCount}`
              : elsewhere
                ? `${others} elsewhere`
                : searching
                  ? 'Searching…'
                  : 'No matches'}
          </span>
        )}
        {highlightTerm && (matchCount > 0 || elsewhere !== null) && (
          <>
            <button
              type="button"
              className="tree-toolbar-btn"
              style={{ width: 18, height: 18, flexShrink: 0 }}
              onClick={() => navigateToMatch('prev')}
              title="Previous match (Shift+Enter)"
            >
              <MdArrowUpward size={12} />
            </button>
            <button
              type="button"
              className="tree-toolbar-btn"
              style={{ width: 18, height: 18, flexShrink: 0 }}
              onClick={() => navigateToMatch('next')}
              title="Next match (Enter)"
            >
              <MdArrowDownward size={12} />
            </button>
          </>
        )}
      </div>
      <button
        type="button"
        className="tree-toolbar-btn"
        style={{ width: 20, height: 20, flexShrink: 0 }}
        onClick={onToggleSearch}
      >
        <MdClose size={12} />
      </button>
    </div>
  );
};
