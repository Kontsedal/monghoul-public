import { resultMenuSections } from '@renderer/results/components/resultMenuSections';
import { SelectionBar } from '@renderer/results/components/selectionBar';
import { useComplexCellHover } from '@renderer/results/grid/complexCellHover';
import { GridRowFrame, ResultGridShell } from '@renderer/results/grid/resultGridShell';
import { useGridScrollShadow } from '@renderer/results/grid/useGridScrollShadow';
import { TableHeaderRow } from '@renderer/results/views/tableView/tableHeaderRow';
import { TableSearchBar } from '@renderer/results/views/tableView/tableSearchBar';
import '@renderer/results/views/tableView/tableView.css';
import { Menu } from '@renderer/components/menu';
import type { GridEdit } from '@renderer/features/sqlQuery/edit/providerQuery.gridEdit';
import { SORT_ORDER_LABEL, sortOrderOf } from '@renderer/features/sqlQuery/grid/providerGrid';
import type { ProviderGrid } from '@renderer/features/sqlQuery/grid/providerQuery.grid';
import type { GridMenus } from '@renderer/features/sqlQuery/menus/providerResult.menus';
import type { ReferenceLinksApi } from '@renderer/results/resultViewer.references';
import { computePopoverPosition } from '@renderer/results/views/tableView/tableView.helpers';
import type { FocusedCell } from '@renderer/results/views/tableView/tableView.types';
import { columnLookOf } from '@renderer/workspace/providers/sql/sqlClientAdapters';
import type { ColumnLookOf } from '@renderer/workspace/providers/sql/sqlColumnLook';
import { type SqlResult, type TabularPayload, tabularOf } from '@shared/providers/sql/sqlResult';
import type { VirtualItem } from '@tanstack/react-virtual';
import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useGridEditLayer } from '../edit/useGridEditLayer';
import { ProviderJsonPanel } from '../json/providerJsonPanel';
import { SqlGridRow } from './providerGridRow';
import { useGridColumnSizing } from './useGridColumnSizing';
import { useGridColumns } from './useGridColumns';
import { useGridMenu } from './useGridMenu';
import { useGridRowSelection } from './useGridRowSelection';
import { useGridSearch } from './useGridSearch';
import { useGridSignals } from './useGridSignals';
import { useGridVirtualRows } from './useGridVirtualRows';
import { useProviderGridKeys } from './useProviderGridKeys';

/**
 * The SQL result grid and raw view, on the MongoDB table's parts (`results/grid/`: shell, rows,
 * header, keyboard, find bar, selection, drag and Fit Column Width). The SQL parts are the cell
 * (NULL, empty text and cut values look different), the header's `#n` and type suffix, and the
 * menus (`providerResult.menus.ts`). Editable cells open `SqlEditLayer` by double-click, F2, Enter
 * or typing. A `json`/`jsonb` object or array expands like a MongoDB nested value
 * (`NestedDataViewer` under the row, preview on hover, F2 edits). Raw shows the lossless `{columns,
 * rows, completeness}`. Only `Rerun with N rows` and Refresh run SQL.
 */

interface TabularGridProps {
  grid: ProviderGrid;
  menus: GridMenus;
  /**
   * The cell editor and the draft's marks: the SQL draft's, or an engine's adapter such
   * as a Redis value's. Without it, every cell is read only.
   */
  edit?: GridEdit;
  /** The table: a SQL result's rows, or a payload that no SQL result holds. */
  payload: TabularPayload | undefined;
  /**
   * The table's key: a new key moves the focus, closes the menu and fits the columns again, and
   * it tokens the menu targets. A producer changes it for each new table.
   */
  operationId: string;
  /** Each column's look: an engine's type colours and instants, or the neutral look. */
  look: ColumnLookOf;
  /**
   * The links of the PostgreSQL map's keys; `ReferenceLinksProvider` is above.
   * Without it, no cell links.
   */
  references?: ReferenceLinksApi;
  isSmall?: boolean;
  /** Drawn under the header row when the result has no rows: an empty result keeps its headers. */
  emptyBlock?: React.ReactNode;
  /**
   * Which columns fit their drawn text once a table: the number and instant columns (a SQL
   * result), or every column (a Redis value in a narrow panel).
   */
  fitColumns?: 'numbers' | 'all';
}

/**
 * A SQL result's grid: the table, its key and its engine's look from the
 * result. Every SQL caller draws it; a table with no SQL result draws `TabularGrid`.
 */
export function ProviderResultGrid({
  result,
  ...rest
}: Omit<TabularGridProps, 'payload' | 'operationId' | 'look'> & { result: SqlResult }) {
  return (
    <TabularGrid
      {...rest}
      payload={tabularOf(result)}
      operationId={result.operationId}
      look={columnLookOf(result.providerId)}
    />
  );
}

/** The grid of a table: no SQL result, so no engine but the look it is given. */
export function TabularGrid({
  grid,
  menus,
  payload,
  operationId,
  look,
  references,
  isSmall = false,
  emptyBlock,
  edit,
  fitColumns = 'numbers'
}: TabularGridProps) {
  const signals = useGridSignals(grid, edit, references);
  const { marks, editing, canDelete, rows, rowOffset, startIndex, page, sort } = signals;
  const { search, searchInput, showSearch, matchCount, dimmed, pageMatches } = signals;
  const { selectedRows, expansion, entries, jsonCells, expanded, keyValueOf } = signals;
  const layout = useGridColumns(signals, { payload, look, isSmall });
  const { ordinalById, idxWidth, columns, labelById, columnById, looks, columnWidths } = layout;
  const { pinnedColumns, pinnedLeftOffsets, lastPinnedColumn, totalRowWidth } = layout;
  const { numericColumns, displayToOriginalIndex, displayToVirtualIndex, maxDisplayIndex } = layout;

  const [focusedCell, setFocusedCell] = useState<FocusedCell | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const scrollShadowRef = useRef<HTMLDivElement>(null);
  const scrollShadowRafRef = useRef(0);
  const headerRef = useRef<HTMLDivElement>(null);
  // MongoDB's hover preview of an object or array cell (`complexCellHover.tsx`).
  const {
    onHover,
    dismiss: dismissHover,
    popover
  } = useComplexCellHover({
    scrollContainerRef,
    isExpanded: (rowIndex) => expanded.has(rowIndex),
    computePosition: computePopoverPosition
  });
  const toggleExpansion = useCallback(
    (rowIndex: number, columnId: string) => {
      expansion.toggle(rowIndex, columnId);
      dismissHover();
    },
    [expansion, dismissHover]
  );
  const selection = useGridRowSelection({ grid, signals, displayToOriginalIndex });

  // A new page, a sort or a new result moves the focus off the old rows.
  // biome-ignore lint/correctness/useExhaustiveDependencies: all three are TRIGGERS the body does not name. Each puts other rows at the focused place, so the focus there would name a row the user did not pick.
  useEffect(() => {
    setFocusedCell(null);
  }, [page, sort, operationId]);
  const { menu, setMenu, referenceSections, openMenu, headerMenu } = useGridMenu({
    operationId,
    signals,
    ordinalById
  });

  const { virtualizer, rowHeaders } = useGridVirtualRows({
    signals,
    scrollContainerRef,
    rowHeight: layout.rowHeight,
    isSmall
  });
  const { searchInputRef, searchDebounceRef, navigateSearchMatch, currentSearchMatchIndex } =
    useGridSearch({
      grid,
      signals,
      layout,
      focusedCell,
      setFocusedCell,
      virtualizer,
      scrollContainerRef
    });
  useGridScrollShadow({
    scrollContainerRef,
    scrollShadowRef,
    scrollShadowRafRef,
    headerRef,
    columns,
    pinnedCount: pinnedColumns.size
  });
  const sizing = useGridColumnSizing({
    grid,
    signals,
    layout,
    scrollContainerRef,
    operationId,
    isSmall,
    fitColumns
  });

  // The scroll to the cell under edit, the focus back to the grid, and the layer.
  const editLayer = useGridEditLayer({
    edit,
    editing,
    entries,
    virtualizer,
    scrollContainerRef,
    displayToOriginalIndex,
    columns,
    setFocusedCell,
    columnById,
    numericColumns,
    isSmall
  });

  // The keys and the result commands (`useProviderGridKeys`, split for the grid edits).
  const { handleKeyDown, copySelection } = useProviderGridKeys({
    grid,
    menus,
    edit,
    operationId,
    columns,
    selection,
    focusedCell,
    setFocusedCell,
    startIndex,
    maxDisplayIndex,
    displayToOriginalIndex,
    displayToVirtualIndex,
    virtualizer,
    searchInputRef,
    toggleExpansion
  });

  const renderItem = (item: VirtualItem): React.ReactNode => {
    const entry = entries[item.index];
    if (!entry) return null;
    if (entry.type === 'expanded') {
      // MongoDB's panel; a leaf's double-click edits its node in the anchored editor's layer.
      return (
        <ProviderJsonPanel
          key={`expanded-${entry.rowIndex}`}
          item={item}
          rowIndex={entry.rowIndex}
          columnId={entry.columnId}
          value={entry.value}
          field={labelById.get(entry.columnId)?.name ?? entry.columnId}
          grid={grid}
          menus={menus}
          {...(edit ? { edit } : {})}
          isSmall={isSmall}
          search={search}
          operationId={operationId}
          viewportWidth={scrollContainerRef.current?.clientWidth ?? 400}
          onResizeStart={sizing.handleExpandResizeStart}
          onClose={() => toggleExpansion(entry.rowIndex, entry.columnId)}
        />
      );
    }
    const { rowIndex, offset } = entry;
    const displayIndex = startIndex + offset;
    // The row is memoized: each input it draws is a prop (`SqlGridRow`).
    return (
      <GridRowFrame key={`row-${rowIndex}`} item={item}>
        <SqlGridRow
          row={rows[rowIndex]!}
          rowIndex={rowIndex}
          displayIndex={displayIndex}
          rowNumberBase={rowOffset}
          columns={columns}
          columnWidths={columnWidths}
          numericColumns={numericColumns}
          pinnedLeftOffsets={pinnedLeftOffsets}
          lastPinnedColumn={lastPinnedColumn}
          isSmall={isSmall}
          isSelected={selectedRows.has(rowIndex)}
          focusedCol={focusedCell?.row === displayIndex ? focusedCell.col : null}
          isDimmed={dimmed?.has(rowIndex) ?? false}
          matchingCols={pageMatches.get(offset)}
          checkboxTabStop={rowHeaders.stop === displayIndex}
          search={search}
          columnById={columnById}
          labelById={labelById}
          looks={looks}
          ordinalById={ordinalById}
          jsonCells={jsonCells}
          keyValueOf={keyValueOf}
          marks={marks}
          editing={editing?.rowIndex === rowIndex ? editing : null}
          grid={grid}
          menus={menus}
          edit={edit}
          operationId={operationId}
          setFocusedCell={setFocusedCell}
          toggleExpansion={toggleExpansion}
          onHover={onHover}
          dismissHover={dismissHover}
          openMenu={openMenu}
          onRowGesture={selection.onRowGesture}
          onCheckboxClick={selection.toggle}
          onCheckboxFocus={rowHeaders.onFocus}
        />
      </GridRowFrame>
    );
  };

  const empty = rows.length === 0 && emptyBlock !== undefined;
  return (
    <div
      className={empty ? 'flex flex-col h-full min-h-0' : 'h-full min-h-0'}
      data-testid="provider-result-grid"
    >
      <div className={empty ? 'shrink-0' : 'h-full min-h-0'}>
        <ResultGridShell
          onKeyDown={handleKeyDown}
          // The result's own menu: Refresh, Open Table, Copy, Insert Row and the draft's.
          onBackgroundContextMenu={(e) => openMenu({ kind: 'background', operationId }, e)}
          selectionMode={selection.count > 0}
          bars={
            <>
              {selection.count > 0 && (
                <SelectionBar
                  count={selection.count}
                  noun="row"
                  allSelected={selection.allOnPageSelected}
                  onSelectAll={selection.selectAllOnPage}
                  onCopy={copySelection}
                  // MongoDB's Diff of two or more rows.
                  onDiff={() =>
                    menus.dispatch('result.diffRows', { kind: 'selection', operationId })
                  }
                  // Delete selected stages the deletion of every selected row, or of none.
                  onDelete={
                    edit && canDelete ? () => edit.deleteRows([...selectedRows]) : undefined
                  }
                  onCancel={selection.clear}
                />
              )}
              {showSearch && (
                <TableSearchBar
                  searchTerm={search}
                  searchInput={searchInput}
                  searchInputRef={searchInputRef}
                  searchDebounceRef={searchDebounceRef}
                  handleSearchInput={grid.setSearchInput}
                  toggleSearch={grid.toggleSearch}
                  searchMatchCount={search.trim() === '' ? 0 : matchCount}
                  currentSearchMatchIndex={currentSearchMatchIndex}
                  navigateSearchMatch={navigateSearchMatch}
                  setSearchInput={grid.setSearchInput}
                  setSearchTerm={grid.commitSearch}
                  setShowSearch={grid.setShowSearch}
                  placeholder="Search loaded rows..."
                />
              )}
            </>
          }
          scrollShadowRef={scrollShadowRef}
          scrollContainerRef={scrollContainerRef}
          colCount={columns.length + 1}
          // Every loaded row and the header: a row's `aria-rowindex` is its place in all of them.
          rowCount={rows.length + 1}
          totalRowWidth={totalRowWidth}
          header={
            <TableHeaderRow
              columns={columns}
              columnWidths={columnWidths}
              numericColumns={numericColumns}
              pinnedColumns={pinnedColumns}
              pinnedLeftOffsets={pinnedLeftOffsets}
              lastPinnedColumn={lastPinnedColumn}
              sortState={sort ? { column: sort.columnId, direction: sort.direction } : null}
              handleSort={sizing.handleSort}
              idxWidth={idxWidth}
              isSmall={isSmall}
              totalRowWidth={totalRowWidth}
              headerRef={headerRef}
              headerCellRefs={sizing.headerCellRefs}
              dragColumn={sizing.dragColumn}
              dropTarget={sizing.dropTarget}
              handleColDragStart={sizing.handleColDragStart}
              handleResizeStart={sizing.handleResizeStart}
              handleResizeDoubleClick={sizing.handleResizeDoubleClick}
              headerMenu={headerMenu}
              toggleSearch={grid.toggleSearch}
              showSearch={showSearch}
              labelOf={(id) => {
                const header = labelById.get(id)!;
                const order = SORT_ORDER_LABEL[sortOrderOf(columnById.get(id)!.category)];
                return {
                  label: `${header.name}${header.ordinal !== null ? ` #${header.ordinal}` : ''}`,
                  suffix: header.type,
                  title: `${header.name} (${header.type}). Sort the loaded rows: ${order}.`
                };
              }}
            />
          }
          totalSize={virtualizer.getTotalSize()}
          items={virtualizer.getVirtualItems()}
          renderItem={renderItem}
          {...editLayer}
          overlays={
            <>
              <Menu
                sections={
                  menu
                    ? [...resultMenuSections(menus.sectionsFor(menu.target)), ...referenceSections]
                    : []
                }
                position={menu?.position ?? null}
                open={menu !== null}
                onClose={() => setMenu(null)}
                portal={true}
                minWidth={200}
              />
              {popover}
            </>
          }
        />
      </div>
      {empty && (
        // biome-ignore lint/a11y/noStaticElementInteractions: a mouse way to the result's menu on an empty result; the menu key on the grid above opens the same menu
        // biome-ignore lint/a11y/noNoninteractiveElementInteractions: the same mouse way to the result's menu; the grid's menu key opens it from the keyboard
        <div onContextMenu={(e) => openMenu({ kind: 'background', operationId }, e)}>
          {emptyBlock}
        </div>
      )}
    </div>
  );
}
