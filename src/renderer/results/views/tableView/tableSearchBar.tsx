import { cn } from '@renderer/utils/cn';
import type React from 'react';
import { memo, useRef } from 'react';
import { MdArrowDownward, MdArrowUpward, MdClose, MdSearch } from 'react-icons/md';

/** What the find bar reads and calls; every engine's grid gives it. */
export interface TableSearchBarProps {
  searchTerm: string;
  searchInput: string;
  searchInputRef: React.Ref<HTMLInputElement>;
  searchDebounceRef: React.RefObject<ReturnType<typeof setTimeout> | undefined>;
  handleSearchInput: (value: string) => void;
  toggleSearch: () => void;
  searchMatchCount: number;
  currentSearchMatchIndex: number;
  navigateSearchMatch: (direction: 'next' | 'prev') => void;
  setSearchInput: (value: string) => void;
  setSearchTerm: (value: string) => void;
  setShowSearch: (show: boolean) => void;
  /** `Filter rows...` when absent. */
  placeholder?: string;
}

/**
 * The find bar above the grid: the query input, the match counter, and the previous/next
 * navigation that can cross pages.
 */
export const TableSearchBar = memo(function TableSearchBar({
  searchTerm,
  searchInput,
  searchInputRef,
  searchDebounceRef,
  handleSearchInput,
  toggleSearch,
  searchMatchCount,
  currentSearchMatchIndex,
  navigateSearchMatch,
  setSearchInput,
  setSearchTerm,
  setShowSearch,
  placeholder = 'Filter rows...'
}: TableSearchBarProps) {
  // Enter moves a tick after it commits the search. The move reads the newest props through this
  // ref: the handler of this render holds a `navigateSearchMatch` that sees no search yet, so
  // Enter less than 250 ms after a key went to no match (both engines).
  const navigateNow = useRef(navigateSearchMatch);
  navigateNow.current = navigateSearchMatch;
  return (
    <div className="tv-selection-bar bg-background">
      <div className="flex items-center gap-1.5 flex-1 min-w-0">
        <MdSearch size={14} className="text-foreground-tertiary shrink-0" />
        <input
          autoComplete="off"
          data-testid="result-search-input"
          ref={searchInputRef}
          value={searchInput}
          onChange={(e) => handleSearchInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setSearchInput('');
              setSearchTerm('');
              setShowSearch(false);
              if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
            }
            if (e.key === 'Enter') {
              if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
              setSearchTerm(searchInput);
              const direction = e.shiftKey ? 'prev' : 'next';
              setTimeout(() => navigateNow.current(direction), 0);
            }
            e.stopPropagation();
          }}
          placeholder={placeholder}
          className="flex-1 min-w-0 bg-transparent border-none outline-none text-11 text-foreground px-1 py-0.5"
        />
        {searchTerm && (
          <span
            className={cn(
              'text-10 shrink-0 whitespace-nowrap',
              searchMatchCount > 0 ? 'text-foreground-secondary' : 'text-error'
            )}
          >
            {searchMatchCount > 0
              ? `${currentSearchMatchIndex >= 0 ? currentSearchMatchIndex + 1 : 0}/${searchMatchCount}`
              : 'No matches'}
          </span>
        )}
        {searchTerm && searchMatchCount > 0 && (
          <>
            <button
              type="button"
              className="tree-toolbar-btn w-[18px] h-[18px]"
              onClick={() => navigateSearchMatch('prev')}
              title="Previous match (Shift+Enter)"
            >
              <MdArrowUpward size={12} />
            </button>
            <button
              type="button"
              className="tree-toolbar-btn w-[18px] h-[18px]"
              onClick={() => navigateSearchMatch('next')}
              title="Next match (Enter)"
            >
              <MdArrowDownward size={12} />
            </button>
          </>
        )}
      </div>
      <button type="button" className="tree-toolbar-btn w-5 h-5 shrink-0" onClick={toggleSearch}>
        <MdClose size={12} />
      </button>
    </div>
  );
});
