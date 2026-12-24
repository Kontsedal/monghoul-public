/** The bars above the MongoDB table: the selection's actions, and the find bar. */
import { SelectionBar } from '@renderer/results/components/selectionBar';
import type { DocumentSelection } from '@renderer/results/hooks/useDocumentSelection';
import type { TableViewController } from '@renderer/results/views/tableView/tableView.types';
import { TableSearchBar } from './tableSearchBar';

export function TableBars({
  controller,
  selection,
  currentSearchMatchIndex,
  navigateSearchMatch
}: {
  controller: TableViewController;
  selection: DocumentSelection;
  currentSearchMatchIndex: number;
  navigateSearchMatch: (direction: 'next' | 'prev') => void;
}): React.JSX.Element {
  const {
    searchInput,
    showSearch,
    handleSearchInput,
    toggleSearch,
    setSearchInput,
    setSearchTerm,
    setShowSearch,
    searchInputRef,
    searchDebounceRef,
    searchMatchCount
  } = controller;
  return (
    <>
      {selection.count > 0 && (
        <SelectionBar
          count={selection.count}
          noun="row"
          allSelected={selection.allOnPageSelected}
          onSelectAll={selection.selectAllOnPage}
          onCopy={selection.copySelected}
          onDiff={selection.showDiff}
          onDelete={selection.canDelete ? selection.deleteSelected : undefined}
          deleteDisabledReason={selection.deleteDisabledReason}
          onCancel={selection.clear}
        />
      )}

      {showSearch && (
        <TableSearchBar
          searchTerm={controller.searchTerm}
          searchInput={searchInput}
          searchInputRef={searchInputRef}
          searchDebounceRef={searchDebounceRef}
          handleSearchInput={handleSearchInput}
          toggleSearch={toggleSearch}
          searchMatchCount={searchMatchCount}
          currentSearchMatchIndex={currentSearchMatchIndex}
          navigateSearchMatch={navigateSearchMatch}
          setSearchInput={setSearchInput}
          setSearchTerm={setSearchTerm}
          setShowSearch={setShowSearch}
        />
      )}
    </>
  );
}
