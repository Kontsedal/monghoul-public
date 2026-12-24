/**
 * The menus of a PostgreSQL result. One registry for the result's targets: a cell, a column header,
 * a row, the selection and the result background; an error's one action is its card's Copy error. A
 * target names the result's operation, and a target of another operation is gone, so a menu never
 * acts on a newer result. Building a menu reads only the loaded result: no database call.
 */
import type { Ctx } from '@kontsedal/olas-core';
import { EXPORT_BUTTON_HIDDEN_TEXT } from '@renderer/results/components/exportResultDropdown/exportResultDropdown.controller';
import {
  EXPORT_LOADED_ACTION_ID,
  type ExportMenuOf,
  exportLoadedDescriptor,
  NO_RESULT_TO_EXPORT_TEXT,
  openExportFromCommand,
  openLoadedExport
} from '@renderer/results/resultViewer.exportAction';
import { createActionMenu } from '@renderer/workspace/providers/actionMenu';
import {
  type ActionDescriptor,
  createActionRegistry
} from '@renderer/workspace/providers/providerActions';
import { isBytesCell, isCutCell, type SqlResult, tabularOf } from '@shared/providers/sql/sqlResult';
import { BUSY_DRAFT_TEXT } from '../edit/providerQuery.mutation';
import { RESULT_CANNOT_BE_EDITED_TEXT } from '../grid/providerQuery.grid';
import { createJsonNodeMenu } from '../json/providerQuery.nodeMenu';
import { createResultCommands } from './providerResult.commands';
import { cellCopyText } from './providerResult.copy';
import { createResultCopying } from './providerResult.copying';
import { createResultSections } from './providerResult.sections';
import type { ResultMenusInputs, ResultTarget, ResultTargetKind } from './providerResult.target';

export type { ResultMenusInputs, ResultTarget, ResultTargetKind } from './providerResult.target';

const ALL_LOADED_ROWS = (result: SqlResult): number[] =>
  (tabularOf(result)?.rows ?? []).map((_, index) => index);

export function createResultMenus(ctx: Ctx, inputs: ResultMenusInputs) {
  const { grid, edit, mutation, review } = inputs;
  /** A row change's availability: the login's. */
  const rowChange = (allowed: boolean | undefined, otherwise: string) =>
    allowed ? { ok: true as const } : { ok: false as const, reason: otherwise };
  const cellAvailability = (t: ResultTarget) => {
    // `null` is "may edit": only a missing editor is the fallback's refusal.
    const reason = edit ? edit.cellRefusal(t.rowIndex!, t.columnId!) : RESULT_CANNOT_BE_EDITED_TEXT;
    return reason === null ? { ok: true as const } : { ok: false as const, reason };
  };
  /** Delete Row: the engine's and the login's refusal, then the row's own. */
  const deleteRowAvailability = (t: ResultTarget) => {
    const allowed = rowChange(
      edit?.canDelete.peek(),
      'The login may not delete rows of this result.'
    );
    const refusal = allowed.ok && t.rowIndex !== undefined ? edit?.rowRefusal(t.rowIndex) : null;
    return refusal ? { ok: false as const, reason: refusal } : allowed;
  };
  const { filterAvailability, runFilter, openTable, showDiff } = createResultCommands(ctx, inputs);
  const { copy, copyPart, cellOf } = createResultCopying(ctx, inputs);

  /** The result's export menu, or why there is none. */
  const exportMenuOf: ExportMenuOf = () => {
    if (!inputs.result.peek()) return NO_RESULT_TO_EXPORT_TEXT;
    return inputs.exportMenu ?? EXPORT_BUTTON_HIDDEN_TEXT;
  };

  type Descriptor = ActionDescriptor<ResultTargetKind, ResultTarget>;
  /** A review or an apply holds the draft: its changes cannot be undone now. */
  const heldAvailability = () =>
    mutation?.busy.peek() ? { ok: false as const, reason: BUSY_DRAFT_TEXT } : { ok: true as const };

  const ACTIONS: readonly Descriptor[] = [
    { id: 'result.inspectValue', label: 'Inspect Value', icon: 'open', targets: ['cell'] },
    { id: 'result.copyValue', label: 'Copy Value', icon: 'copy', targets: ['cell'] },
    // MongoDB's Copy Column Name: its icon and its feature, so hiding it hides both.
    {
      id: 'result.copyFieldName',
      label: 'Copy Column Name',
      icon: 'key',
      featureId: 'ctx.result.copyExtras',
      targets: ['cell']
    },
    { id: 'result.selectRow', label: 'Select Row', icon: 'select', targets: ['cell', 'row'] },
    { id: 'result.copyRowJson', label: 'Copy Row as JSON', icon: 'copy', targets: ['row'] },
    { id: 'result.copyRowTsv', label: 'Copy Row as TSV', icon: 'copy', targets: ['row'] },
    {
      id: 'result.copySelectionTsv',
      label: 'Copy Selection as TSV',
      icon: 'copy',
      targets: ['selection']
    },
    {
      id: 'result.copySelectionJson',
      label: 'Copy Selection as JSON',
      icon: 'copy',
      targets: ['selection']
    },
    {
      id: 'result.clearSelection',
      label: 'Clear Selection',
      icon: 'clear',
      targets: ['selection']
    },
    // MongoDB's Show Diff of two or more selected documents, for rows: its word and icon.
    {
      id: 'result.diffRows',
      label: 'Show Diff',
      icon: 'diff',
      featureId: 'ctx.result.showDiff',
      targets: ['selection']
    },
    {
      id: 'result.refresh',
      label: 'Refresh Results',
      icon: 'refresh',
      targets: ['background'],
      // The captured read again: only a current read with a place.
      availability: () =>
        grid.rerunAvailable.peek()
          ? { ok: true }
          : {
              ok: false,
              reason: 'Only the current result of a read can be read again. Use Run.'
            }
    },
    { id: 'result.openTable', label: 'Open Table', icon: 'open', targets: ['background', 'cell'] },
    // Click-to-filter: MongoDB's Filter by This Value, its icon and its feature. Here
    // it changes the query's own WHERE and runs it again; MongoDB's opens a new tab.
    {
      id: 'grid.filterByValue',
      label: 'Filter by This Value',
      icon: 'filter',
      featureId: 'ctx.result.filterByValue',
      targets: ['cell'],
      availability: filterAvailability('filter')
    },
    {
      id: 'grid.excludeValue',
      label: 'Exclude This Value',
      icon: 'exclude',
      featureId: 'ctx.result.filterByValue',
      targets: ['cell'],
      availability: filterAvailability('exclude')
    },
    {
      id: 'grid.sortQueryAsc',
      label: 'Sort Query Ascending',
      icon: 'sortAsc',
      featureId: 'ctx.result.filterByValue',
      targets: ['header'],
      availability: filterAvailability('sortAsc')
    },
    {
      id: 'grid.sortQueryDesc',
      label: 'Sort Query Descending',
      icon: 'sortDesc',
      featureId: 'ctx.result.filterByValue',
      targets: ['header'],
      availability: filterAvailability('sortDesc')
    },
    // The grid edits: each stages only.
    {
      id: 'grid.editValue',
      label: 'Edit Value',
      icon: 'edit',
      targets: ['cell'],
      availability: cellAvailability
    },
    {
      id: 'grid.setNull',
      label: 'Set NULL',
      icon: 'edit',
      targets: ['cell'],
      availability: cellAvailability
    },
    {
      id: 'grid.setDefault',
      label: 'Set DEFAULT',
      icon: 'edit',
      targets: ['cell'],
      availability: cellAvailability
    },
    {
      id: 'grid.revertCell',
      label: 'Revert Cell Change',
      icon: 'undo',
      targets: ['cell'],
      availability: heldAvailability
    },
    {
      id: 'grid.deleteRow',
      label: 'Delete Row',
      icon: 'delete',
      targets: ['row'],
      danger: true,
      availability: deleteRowAvailability
    },
    {
      id: 'grid.undoDelete',
      label: 'Undo Row Deletion',
      icon: 'undo',
      targets: ['row'],
      availability: heldAvailability
    },
    {
      id: 'grid.deleteRows',
      label: 'Delete Selected Rows',
      icon: 'delete',
      targets: ['selection'],
      danger: true,
      availability: () =>
        rowChange(edit?.canDelete.peek(), 'The login may not delete rows of this result.')
    },
    {
      // MongoDB's Insert Document: its word and its icon, in its own section.
      id: 'grid.addRow',
      label: 'Insert Row',
      icon: 'insert',
      featureId: 'ctx.result.cloneInsert',
      targets: ['background', 'cell', 'row'],
      availability: () => rowChange(edit?.canAddRow(), 'Rows cannot be added here.')
    },
    {
      id: 'grid.review',
      label: 'Review Changes',
      icon: 'diff',
      targets: ['background'],
      availability: () =>
        mutation?.changes() && review?.flow.peek() === 'idle'
          ? { ok: true }
          : { ok: false, reason: 'No current change to review.' }
    },
    { id: 'grid.copyDraft', label: 'Copy Draft', icon: 'copy', targets: ['background'] },
    {
      id: 'grid.discard',
      label: 'Discard Changes',
      icon: 'clear',
      targets: ['background'],
      danger: true,
      availability: heldAvailability
    },
    {
      id: 'result.copyResultJson',
      label: 'Copy Result as JSON',
      icon: 'copy',
      targets: ['background']
    },
    // MongoDB's export menu, on its Loaded scope.
    exportLoadedDescriptor<ResultTargetKind, ResultTarget>(['background'], exportMenuOf)
  ];
  const registry = createActionRegistry(ACTIONS);

  const menu = createActionMenu<ResultTargetKind, ResultTarget>({
    registry,
    kindOf: (target) => target.kind,
    // A target of another result is gone.
    isLive: (target) => inputs.result.peek()?.operationId === target.operationId,
    toast: ctx.deps.toast,
    handlers: {
      'result.inspectValue': (t) => grid.inspect(t.rowIndex!, t.columnId!),
      'result.copyValue': (t) => {
        const cell = cellOf(t);
        if (cell !== undefined) {
          copy(cellCopyText(cell), isCutCell(cell), false, isBytesCell(cell));
        }
      },
      'result.copyFieldName': (t) => {
        const column = grid.columns.peek().find((c) => c.id === t.columnId);
        if (column) copy(column.name, false);
      },
      'result.selectRow': (t) => grid.selectRow(t.rowIndex!),
      'result.copyRowJson': (t) => copyPart({ rows: [t.rowIndex!] }, 'json'),
      'result.copyRowTsv': (t) => copyPart({ rows: [t.rowIndex!] }, 'tsv'),
      'result.copySelectionTsv': () => {
        const part = grid.selectionPart();
        if (part) copyPart(part, 'tsv');
      },
      'result.copySelectionJson': () => {
        const part = grid.selectionPart();
        if (part) copyPart(part, 'json');
      },
      'result.clearSelection': () => grid.clearSelection(),
      'result.diffRows': () => showDiff(),
      'result.refresh': () => grid.refresh(),
      'result.openTable': (t) => void openTable(t.operationId),
      'grid.filterByValue': (t) => runFilter(t, 'filter'),
      'grid.excludeValue': (t) => runFilter(t, 'exclude'),
      'grid.sortQueryAsc': (t) => runFilter(t, 'sortAsc'),
      'grid.sortQueryDesc': (t) => runFilter(t, 'sortDesc'),
      'grid.editValue': (t) => {
        const reason = edit?.start(t.rowIndex!, t.columnId!);
        if (reason) ctx.deps.toast.info('Editing unavailable', { detail: reason });
      },
      'grid.setNull': (t) => edit?.stageCell(t.rowIndex!, t.columnId!, { kind: 'null' }),
      'grid.setDefault': (t) => edit?.stageCell(t.rowIndex!, t.columnId!, { kind: 'default' }),
      'grid.revertCell': (t) => edit?.revertCell(t.rowIndex!, t.columnId!),
      'grid.deleteRow': (t) => edit?.deleteRows([t.rowIndex!]),
      'grid.undoDelete': (t) => edit?.undoDelete(t.rowIndex!),
      'grid.deleteRows': () => {
        const current = grid.selection.peek();
        if (current) edit?.deleteRows([...current.rows]);
      },
      'grid.addRow': () => {
        const reason = edit?.openAddRow();
        if (reason) ctx.deps.toast.info('Insert Row unavailable', { detail: reason });
      },
      'grid.copyDraft': () => {
        void mutation?.copyDraft().then((copied) => {
          if (copied) ctx.deps.toast.success('The draft was copied, with no row token');
        });
      },
      'grid.discard': () => mutation?.discard(),
      'grid.review': () => void review?.review(),
      'result.copyResultJson': () => {
        const result = inputs.result.peek();
        if (result) copyPart({ rows: ALL_LOADED_ROWS(result) }, 'json');
      },
      [EXPORT_LOADED_ACTION_ID]: () => openLoadedExport(exportMenuOf)
    }
  });

  const sectionsFor = createResultSections(ctx, inputs, { menu, copy, cellOf });

  /**
   * A right-click outside the selection makes the row the selection with no Shift anchor, as
   * MongoDB's `selectForMenu`: the next Shift range starts from a click.
   */
  function selectForMenu(rowIndex: number): void {
    grid.selectRow(rowIndex);
    grid.rowSelection.setAnchor(null);
  }

  return {
    registry,
    sectionsFor,
    /** Ctrl+K's Export results of this draft: open the export menu, or say why not. */
    exportFromCommand: () => openExportFromCommand(exportMenuOf, ctx.deps.toast),
    /** The menu of a node of a JSON cell's tree. */
    node: createJsonNodeMenu(ctx, { result: inputs.result, grid, edit, mutation }),
    /** Run an action on a target; answers whether it ran (a gone target runs nothing). */
    dispatch: menu.dispatch,
    /**
     * The target of a right-click on a cell, MongoDB's rule: inside a selection of more
     * than one row it opens the selection's menu; outside, a selection becomes that row, and the
     * cell's menu opens. With no selection, nothing is selected.
     */
    cellTarget(operationId: string, rowIndex: number, columnId: string): ResultTarget {
      const current = grid.selection.peek();
      if (current && current.rows.size > 1 && current.rows.has(rowIndex)) {
        return { kind: 'selection', operationId };
      }
      if (current && !current.rows.has(rowIndex)) selectForMenu(rowIndex);
      return { kind: 'cell', operationId, rowIndex, columnId };
    },
    /** The target of a right-click on a row number: the same rule, with the row's menu. */
    rowTarget(operationId: string, rowIndex: number): ResultTarget {
      const current = grid.selection.peek();
      if (current && current.rows.size > 1 && current.rows.has(rowIndex)) {
        return { kind: 'selection', operationId };
      }
      if (current && !current.rows.has(rowIndex)) selectForMenu(rowIndex);
      return { kind: 'row', operationId, rowIndex };
    }
  };
}

export type ResultMenus = ReturnType<typeof createResultMenus>;

/**
 * What the result grid calls on its menus: a SQL result's `ResultMenus`
 * holds them, and so do a payload's copy-only menus (`createTabularMenus`).
 */
export type GridMenus = Pick<
  ResultMenus,
  'cellTarget' | 'dispatch' | 'rowTarget' | 'sectionsFor'
> & { node: Pick<ResultMenus['node'], 'sectionsFor'> };
