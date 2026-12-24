/**
 * What each menu of a SQL result shows: the sections and their rows, by what the menu opened on.
 * The rows' actions and their availability are in `providerResult.menus.ts`.
 */
import type { Ctx } from '@kontsedal/olas-core';
import { EXPORT_LOADED_ACTION_ID } from '@renderer/results/resultViewer.exportAction';
import { headerMenu } from '@renderer/results/resultViewer.headerActions';
import type { ActionMenu, ActionMenuSection } from '@renderer/workspace/providers/actionMenu';
import { isCutCell, sourceRelationOid, tabularOf } from '@shared/providers/sql/sqlResult';
import type { ResultCopying } from './providerResult.copying';
import type { ResultMenusInputs, ResultTarget, ResultTargetKind } from './providerResult.target';

export function createResultSections(
  ctx: Ctx,
  inputs: ResultMenusInputs,
  {
    menu,
    copy,
    cellOf
  }: { menu: ActionMenu<ResultTargetKind, ResultTarget> } & Pick<ResultCopying, 'copy' | 'cellOf'>
): (target: ResultTarget) => ActionMenuSection[] {
  const { grid, edit, mutation, review } = inputs;
  /**
   * Whether the menus show the edit items: the result has edit facts (a read of the draft, not a
   * write's RETURNING rows).
   */
  const edits = () => edit !== undefined && mutation?.facts.peek() != null;
  const rowDeleted = (rowIndex: number) => edit?.markOf(rowIndex, '').deleted === true;
  /** Whether the menus show the filter rows: a read with a filter module. */
  const filters = () =>
    inputs.filter !== undefined && inputs.result.peek()?.statementClass === 'read';
  /** Whether every column comes from one relation: else the menu has no Open Table. */
  const hasSourceTable = () =>
    sourceRelationOid(tabularOf(inputs.result.peek())?.columns ?? []) !== undefined;

  /** The selection's label: `3 Rows` (bulk labels name the count). */
  function selectionNoun(): string {
    const count = grid.selectionCount.peek();
    return `${count.toLocaleString('en-US')} Row${count === 1 ? '' : 's'}`;
  }

  /** The sections of the target's menu, in this order: inspect and copy, then the rest. */
  return function sectionsFor(target) {
    // Each row draws its icon, as MongoDB's result menus do.
    const row = (id: string, label?: string) =>
      menu.row(id, target, { rowId: id, icon: true, ...(label ? { label } : {}) });
    switch (target.kind) {
      case 'cell': {
        const cell = cellOf(target);
        const copyLabel = cell === null ? 'Copy NULL' : isCutCell(cell) ? 'Copy Prefix' : undefined;
        // MongoDB's sections and order: the value first (its Edit), then copy, then Select Row.
        const columnId = target.columnId ?? '';
        const mark = edits() ? edit?.markOf(target.rowIndex!, columnId) : undefined;
        return [
          {
            id: 'inspect',
            items: [row('result.inspectValue'), ...(edits() ? [row('grid.editValue')] : [])]
          },
          // Click-to-filter: a NULL cell's rows say NULL.
          ...(filters()
            ? [
                {
                  id: 'filter',
                  items: [
                    row('grid.filterByValue', cell === null ? 'Filter by NULL' : undefined),
                    row('grid.excludeValue', cell === null ? 'Exclude NULL' : undefined)
                  ]
                }
              ]
            : []),
          { id: 'copy', items: [row('result.copyValue', copyLabel), row('result.copyFieldName')] },
          { id: 'document-actions', items: [row('result.selectRow')] },
          // The result's rows that the three-dots menu held: Open Table, and Insert Row
          // in its own section, as MongoDB's Insert Document.
          ...(hasSourceTable() ? [{ id: 'result', items: [row('result.openTable')] }] : []),
          ...(edits() ? [{ id: 'insert', items: [row('grid.addRow')] }] : []),
          ...(edits()
            ? [
                {
                  id: 'staged',
                  items: [
                    row('grid.setNull'),
                    ...(edit?.hasDefault(columnId) ? [row('grid.setDefault')] : []),
                    ...(mark?.staged ? [row('grid.revertCell')] : [])
                  ]
                }
              ]
            : [])
        ];
      }
      case 'header': {
        // MongoDB's header menu itself: Copy Column Name, Pin or Unpin Column, Fit
        // Column Width, and the loaded rows' sort, which a click on the header also changes.
        const columnId = target.columnId ?? '';
        const sort = grid.sort.peek();
        const shared = headerMenu(
          {
            column: columnId,
            pinned: grid.pinned.peek().includes(columnId),
            sort: sort?.columnId === columnId ? sort.direction : null
          },
          {
            copyName: (id) => {
              const column = grid.columns.peek().find((c) => c.id === id);
              if (column) copy(column.name, false);
            },
            togglePin: (id) => grid.togglePin(id),
            fitWidth: (id) => grid.fitColumn(id),
            sort: (id, direction) => grid.setSort(id, direction)
          },
          {
            isLive: () => inputs.result.peek()?.operationId === target.operationId,
            toast: ctx.deps.toast
          }
        );
        // The query sort rows: they write ORDER BY; a header's click sorts the
        // loaded rows only.
        return filters()
          ? [
              ...shared,
              { id: 'sort', items: [row('grid.sortQueryAsc'), row('grid.sortQueryDesc')] }
            ]
          : shared;
      }
      case 'row':
        // MongoDB's order: Select Row, then copy.
        return [
          { id: 'select', items: [row('result.selectRow')] },
          { id: 'copy', items: [row('result.copyRowJson'), row('result.copyRowTsv')] },
          // MongoDB's row menu: Insert Document once, in its own section.
          ...(edits() ? [{ id: 'insert', items: [row('grid.addRow')] }] : []),
          ...(edits()
            ? [
                {
                  id: 'staged',
                  items: [
                    rowDeleted(target.rowIndex!) ? row('grid.undoDelete') : row('grid.deleteRow')
                  ]
                }
              ]
            : [])
        ];
      case 'selection': {
        const noun = selectionNoun();
        return [
          {
            id: 'copy',
            items: [
              row('result.copySelectionTsv', `Copy ${noun} as TSV`),
              row('result.copySelectionJson', `Copy ${noun} as JSON`)
            ]
          },
          // Show Diff beside Copy, as MongoDB's bulk menu.
          ...((grid.selectionPart()?.rows.length ?? 0) >= 2
            ? [
                {
                  id: 'diff',
                  items: [
                    menu.row('result.diffRows', target, { rowId: 'result.diffRows', icon: true })
                  ]
                }
              ]
            : []),
          { id: 'selection', items: [row('result.clearSelection')] },
          ...(edits() ? [{ id: 'staged', items: [row('grid.deleteRows', `Delete ${noun}`)] }] : [])
        ];
      }
      case 'background':
        return [
          {
            id: 'result',
            items: [row('result.refresh'), ...(hasSourceTable() ? [row('result.openTable')] : [])]
          },
          { id: 'copy', items: [row('result.copyResultJson'), row(EXPORT_LOADED_ACTION_ID)] },
          ...(edits() ? [{ id: 'insert', items: [row('grid.addRow')] }] : []),
          ...(edits() && (mutation?.count.peek() ?? 0) > 0
            ? [
                {
                  id: 'staged',
                  items: [
                    row('grid.review'),
                    // Copy Draft is for a draft that cannot be applied: stale or rolled back.
                    ...((review ? review.copyable.peek() : mutation?.stale.peek())
                      ? [row('grid.copyDraft')]
                      : []),
                    row('grid.discard')
                  ]
                }
              ]
            : [])
        ];
    }
  };
}
