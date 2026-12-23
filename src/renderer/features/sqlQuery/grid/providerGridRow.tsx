/**
 * One row of the SQL grid: the engine's cells over every engine's
 * `GridRow`. It is memoized as MongoDB's `VirtualRow` is,
 * because the virtualizer draws the grid again each time the drawn rows change while it scrolls:
 * with 50 columns, 55 drawn rows cost 43 ms of React work a draw, where only the new rows need it.
 *
 * The memo compares every prop by identity, so each input the row draws is a prop. The draft's
 * marks are read through `edit.markOf`, which reads the draft, the facts, the conflict and the
 * held apply untracked: `marks` is the token that changes with any of them
 * (`.wiki/pitfalls/memo-comparator-must-list-invisible-props.md`).
 */

import type { ActiveCell } from '@renderer/features/sqlQuery/edit/providerQuery.edit';
import type { GridEdit } from '@renderer/features/sqlQuery/edit/providerQuery.gridEdit';
import type { ProviderGrid } from '@renderer/features/sqlQuery/grid/providerQuery.grid';
import type { SqlJsonCell } from '@renderer/features/sqlQuery/json/providerJson';
import { cellKey } from '@renderer/features/sqlQuery/json/providerQuery.expansion';
import type {
  GridMenus,
  ResultTarget
} from '@renderer/features/sqlQuery/menus/providerResult.menus';
import { ReferenceCellLink } from '@renderer/results/components/references/referenceLinks';
import { GridRow } from '@renderer/results/grid/gridRow';
import type { FocusedCell } from '@renderer/results/views/tableView/tableView.types';
import type { SqlColumnLook } from '@renderer/workspace/providers/sql/sqlColumnLook';
import type { SqlCell, SqlColumn } from '@shared/providers/sql/sqlResult';
import type React from 'react';
import { memo } from 'react';
import { SqlCellValue, sqlCellTitle } from './providerCell';
import { sqlCellMeta } from './providerResultCells';
import { editOrWarn } from './useProviderGridKeys';

export interface SqlGridRowProps {
  row: readonly SqlCell[];
  rowIndex: number;
  displayIndex: number;
  /** The window's first row, 0-based: the row label counts from it. */
  rowNumberBase?: number;
  columns: string[];
  columnWidths: Map<string, number>;
  numericColumns: ReadonlySet<string>;
  pinnedLeftOffsets: Map<string, number>;
  lastPinnedColumn: string | null;
  isSmall: boolean;
  isSelected: boolean;
  focusedCol: number | null;
  isDimmed: boolean;
  matchingCols: Set<number> | undefined;
  checkboxTabStop: boolean;
  search: string;
  columnById: Map<string, SqlColumn>;
  labelById: Map<string, { name: string; ordinal: number | null }>;
  looks: Map<string, SqlColumnLook>;
  ordinalById: Map<string, number>;
  jsonCells: ReadonlyMap<string, SqlJsonCell>;
  keyValueOf: (columnId: string, cellOf: (id: string) => SqlCell | undefined) => unknown;
  /** Changes with the draft, the facts, the conflict and the held apply: the marks redraw. */
  marks: unknown;
  /** The edit of this row, or null: the layer covers its cell or a node of its open panel. */
  editing: ActiveCell | null;
  grid: ProviderGrid;
  menus: GridMenus;
  edit: GridEdit | undefined;
  operationId: string;
  setFocusedCell: (cell: FocusedCell | null) => void;
  toggleExpansion: (rowIndex: number, columnId: string) => void;
  onHover: (column: string, value: unknown, rect: DOMRect, rowIndex: number) => void;
  dismissHover: () => void;
  openMenu: (target: ResultTarget, e: React.MouseEvent) => void;
  onRowGesture: (e: React.MouseEvent, rowIndex: number, orderIndex: number) => boolean;
  onCheckboxClick: (rowIndex: number) => void;
  onCheckboxFocus: (displayIndex: number) => void;
}

export const SqlGridRow = memo(function SqlGridRow(props: SqlGridRowProps): React.JSX.Element {
  const { row, rowIndex, displayIndex, columnById, labelById, jsonCells, edit, editing } = props;
  const cellOf = (id: string) => row[columnById.get(id)!.ordinal] ?? null;
  // A staged value shows in place of the read's, also on a JSON cell; DEFAULT shows its
  // keyword.
  const markOf = (id: string) => edit?.markOf(rowIndex, id);
  // A staged cell's tree reads its staged text.
  const jsonOf = (id: string) => jsonCells.get(cellKey(rowIndex, id));
  const expandable = (id: string) => jsonOf(id)?.kind === 'expandable';
  const shownOf = (id: string) => {
    const mark = markOf(id);
    const staged = mark?.staged ?? mark?.held;
    if (!staged) return cellOf(id);
    return staged.kind === 'value' ? staged.text : null;
  };
  // The edit of this cell: the layer covers it (`cell`) or a node of its open panel (`node`).
  const editOf = (id: string) => (editing?.columnId === id ? editing.target : null);
  const linkCellOf = (key: string) => {
    const ordinal = props.ordinalById.get(key);
    return ordinal === undefined ? undefined : row[ordinal];
  };
  return (
    <GridRow
      columns={props.columns}
      rowIndex={rowIndex}
      displayIndex={displayIndex}
      rowLabel={(props.rowNumberBase ?? 0) + displayIndex + 1}
      columnWidths={props.columnWidths}
      numericColumns={props.numericColumns}
      pinnedLeftOffsets={props.pinnedLeftOffsets}
      lastPinnedColumn={props.lastPinnedColumn}
      isSmall={props.isSmall}
      isSelected={props.isSelected}
      focusedCol={props.focusedCol}
      isDimmed={props.isDimmed}
      matchingCols={props.matchingCols}
      renderCell={(id) => (
        <>
          <SqlCellValue
            cell={shownOf(id)}
            keyword={
              (markOf(id)?.staged ?? markOf(id)?.held)?.kind === 'default' ? 'DEFAULT' : undefined
            }
            search={props.search}
            category={columnById.get(id)!.category}
            look={props.looks.get(id)}
            json={jsonOf(id)}
            rowIndex={rowIndex}
          />
          <ReferenceCellLink column={id} value={props.keyValueOf(id, linkCellOf)} />
        </>
      )}
      cellMeta={(id) => {
        const header = labelById.get(id)!;
        return sqlCellMeta({
          testId: `cell ${header.name}${header.ordinal !== null ? ` #${header.ordinal}` : ''}, row ${displayIndex + 1}`,
          title: sqlCellTitle(shownOf(id), jsonOf(id), props.looks.get(id), rowIndex),
          mark: markOf(id),
          expandable: expandable(id),
          editing: editOf(id)
        });
      }}
      onCellMouseDown={(display, col) => props.setFocusedCell({ row: display, col })}
      onCellClick={(id) => {
        if (expandable(id)) props.toggleExpansion(rowIndex, id);
      }}
      // A click opens and closes a JSON panel, as on a MongoDB tab. A double-click edits an
      // editable cell and says why any other one cannot be edited. On the
      // cell under edit it does nothing, so the text stays.
      onCellDoubleClick={(id) => {
        if (!expandable(id) && !editOf(id)) editOrWarn(props.grid, edit, rowIndex, id);
      }}
      onCellMouseEnter={(e, id) => {
        const json = jsonOf(id);
        if (json?.kind !== 'expandable') return;
        const name = labelById.get(id)?.name ?? id;
        props.onHover(name, json.value, e.currentTarget.getBoundingClientRect(), rowIndex);
      }}
      onCellMouseLeave={(id) => {
        if (expandable(id)) props.dismissHover();
      }}
      onCellContextMenu={(e, id) =>
        props.openMenu(props.menus.cellTarget(props.operationId, rowIndex, id), e)
      }
      onRowContextMenu={(e) =>
        props.openMenu(props.menus.rowTarget(props.operationId, rowIndex), e)
      }
      onRowMouseDown={(e, index, display) => props.onRowGesture(e, index, display)}
      onCheckboxClick={props.onCheckboxClick}
      checkboxTabStop={props.checkboxTabStop}
      onCheckboxFocus={props.onCheckboxFocus}
    />
  );
});
