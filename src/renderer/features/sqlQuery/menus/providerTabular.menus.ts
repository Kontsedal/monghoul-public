/**
 * The menus of a table that no SQL result holds: a Redis
 * value's hash, list, set, sorted set or stream table. The grid's own rows only, with no run behind
 * them: Inspect Value and Copy Value of a cell, Select Row, a row and a selection copied as TSV or
 * JSON, Show Diff of the selected rows, and the whole table as JSON. No filter, no
 * Refresh, no Open Table and no export. A caller may add sections to the cell and row menus
 * (`extras`): the Redis inspector adds its row edits there.
 *
 * A cell of bytes that are not UTF-8 copies as the base64 of its exact bytes, and the toast says
 * so with the byte count; its TSV and JSON keep the typed cell, as a SQL result's do.
 */
import type { Ctx, ReadSignal } from '@kontsedal/olas-core';
import { headerMenu } from '@renderer/results/resultViewer.headerActions';
import { type ActionMenuSection, createActionMenu } from '@renderer/workspace/providers/actionMenu';
import {
  type ActionDescriptor,
  createActionRegistry
} from '@renderer/workspace/providers/providerActions';
import {
  isBytesCell,
  isCutCell,
  type SqlCell,
  type TabularPayload
} from '@shared/providers/tabular';
import type { ProviderGrid } from '../grid/providerQuery.grid';
import {
  type CopyPart,
  cellCopyText,
  partHasBytes,
  partHasCut,
  partHasNull,
  partJson,
  partTsv
} from './providerResult.copy';
import type { GridMenus, ResultTarget, ResultTargetKind } from './providerResult.menus';
import { sqlRowDiffEntries } from './providerRowDiff';

/** More sections for a cell and a row menu, such as the Redis inspector's row edits. */
export interface TabularMenuExtras {
  sectionsFor(target: ResultTarget): ActionMenuSection[];
}

export interface TabularMenusInputs {
  payload: ReadSignal<TabularPayload | null>;
  /** The table's key: a target of another key is gone. */
  resultKey: ReadSignal<string | null>;
  grid: ProviderGrid;
  /** Sections after a cell's and a row's own rows; the other targets get none. */
  extras?: TabularMenuExtras;
}

/** The base64 of a bytes cell's hex. */
function base64OfHex(hex: string): string {
  let text = '';
  for (let at = 0; at < hex.length; at += 2) {
    text += String.fromCharCode(Number.parseInt(hex.slice(at, at + 2), 16));
  }
  return btoa(text);
}

export function createTabularMenus(ctx: Ctx, inputs: TabularMenusInputs): GridMenus {
  const { grid } = inputs;

  function copy(text: string, notes: readonly string[]): void {
    void ctx.deps.clipboard
      .writeText(text)
      .then(() =>
        ctx.deps.toast.success(
          notes.length > 0 ? `Copied. ${notes.join(' ')}` : 'Copied to clipboard'
        )
      )
      .catch(() => ctx.deps.toast.error('Failed to copy to clipboard'));
  }
  function copyPart(part: CopyPart, format: 'tsv' | 'json'): void {
    const payload = inputs.payload.peek();
    if (!payload) return;
    copy(format === 'tsv' ? partTsv(payload, part) : partJson(payload, part), [
      ...(partHasCut(payload, part) ? ['Some values are cut: the copy holds their start.'] : []),
      ...(format === 'tsv' && partHasBytes(payload, part)
        ? [
            'Some values are bytes that are not UTF-8 text: the copy writes them as \\x and their hex.'
          ]
        : []),
      ...(format === 'tsv' && partHasNull(payload, part) ? ['Empty cells are empty fields.'] : [])
    ]);
  }
  const cellOf = (target: ResultTarget): SqlCell | undefined => {
    const ordinal = grid.columns.peek().findIndex((column) => column.id === target.columnId);
    return target.rowIndex === undefined || ordinal < 0
      ? undefined
      : grid.rows.peek()[target.rowIndex]?.[ordinal];
  };
  function copyCell(cell: SqlCell): void {
    if (isBytesCell(cell)) {
      const count = cell.originalBytes.toLocaleString('en-US');
      copy(base64OfHex(cell.hex), [
        `The value is not UTF-8 text: the copy is the base64 of its ${count} bytes.`,
        ...(isCutCell(cell) ? ['It is cut: the copy holds its start.'] : [])
      ]);
      return;
    }
    // An empty cell copies empty text.
    if (cell === null) {
      copy('', []);
      return;
    }
    copy(
      cellCopyText(cell),
      isCutCell(cell) ? ['The value is cut: the copy holds its start.'] : []
    );
  }

  /** MongoDB's Document Diff window on the selected rows, labelled by their row numbers. */
  function showDiff(): void {
    const part = grid.selectionPart();
    const payload = inputs.payload.peek();
    if (!part || part.rows.length < 2 || !payload) return;
    const { entries, labelFields } = sqlRowDiffEntries(payload.columns, payload.rows, part.rows);
    ctx.deps.modals.openRegistry('document-diff', {
      rows: entries,
      labelFields,
      defaultLabel: '__row__'
    });
  }

  type Descriptor = ActionDescriptor<ResultTargetKind, ResultTarget>;
  const ACTIONS: readonly Descriptor[] = [
    { id: 'result.inspectValue', label: 'Inspect Value', icon: 'open', targets: ['cell'] },
    { id: 'result.copyValue', label: 'Copy Value', icon: 'copy', targets: ['cell'] },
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
    {
      id: 'result.diffRows',
      label: 'Show Diff',
      icon: 'diff',
      featureId: 'ctx.result.showDiff',
      targets: ['selection']
    },
    {
      id: 'result.copyResultJson',
      label: 'Copy Table as JSON',
      icon: 'copy',
      targets: ['background']
    }
  ];
  const registry = createActionRegistry(ACTIONS);
  const menu = createActionMenu<ResultTargetKind, ResultTarget>({
    registry,
    kindOf: (target) => target.kind,
    // A target of another table is gone.
    isLive: (target) => inputs.resultKey.peek() === target.operationId,
    toast: ctx.deps.toast,
    handlers: {
      'result.inspectValue': (t) => grid.inspect(t.rowIndex!, t.columnId!),
      'result.copyValue': (t) => {
        const cell = cellOf(t);
        if (cell !== undefined) copyCell(cell);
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
      'result.copyResultJson': () => {
        const rows = (inputs.payload.peek()?.rows ?? []).map((_, index) => index);
        copyPart({ rows }, 'json');
      }
    }
  });

  /** A right-click outside the selection makes the row the selection, as MongoDB's does. */
  function selectForMenu(rowIndex: number): void {
    grid.selectRow(rowIndex);
    grid.rowSelection.setAnchor(null);
  }
  const noun = () => {
    const count = grid.selectionCount.peek();
    return `${count.toLocaleString('en-US')} Row${count === 1 ? '' : 's'}`;
  };

  function sectionsFor(target: ResultTarget): ActionMenuSection[] {
    const row = (id: string, label?: string) =>
      menu.row(id, target, { rowId: id, icon: true, ...(label ? { label } : {}) });
    switch (target.kind) {
      case 'cell': {
        const cell = cellOf(target);
        // An empty cell is a field with no TTL or an entry with no such field, not SQL NULL.
        const copyLabel = cell !== null && isCutCell(cell) ? 'Copy Prefix' : undefined;
        return [
          { id: 'inspect', items: [row('result.inspectValue')] },
          // A Redis table's columns have fixed names (field, value, member, score), so a cell has
          // no Copy Column Name; the header menu keeps it.
          { id: 'copy', items: [row('result.copyValue', copyLabel)] },
          { id: 'document-actions', items: [row('result.selectRow')] },
          ...(inputs.extras?.sectionsFor(target) ?? [])
        ];
      }
      case 'header': {
        const columnId = target.columnId ?? '';
        const sort = grid.sort.peek();
        return headerMenu(
          {
            column: columnId,
            pinned: grid.pinned.peek().includes(columnId),
            sort: sort?.columnId === columnId ? sort.direction : null
          },
          {
            copyName: (id) => {
              const column = grid.columns.peek().find((c) => c.id === id);
              if (column) copy(column.name, []);
            },
            togglePin: (id) => grid.togglePin(id),
            fitWidth: (id) => grid.fitColumn(id),
            sort: (id, direction) => grid.setSort(id, direction)
          },
          {
            isLive: () => inputs.resultKey.peek() === target.operationId,
            toast: ctx.deps.toast
          }
        );
      }
      case 'row':
        return [
          { id: 'select', items: [row('result.selectRow')] },
          { id: 'copy', items: [row('result.copyRowJson'), row('result.copyRowTsv')] },
          ...(inputs.extras?.sectionsFor(target) ?? [])
        ];
      case 'selection':
        return [
          {
            id: 'copy',
            items: [
              row('result.copySelectionTsv', `Copy ${noun()} as TSV`),
              row('result.copySelectionJson', `Copy ${noun()} as JSON`)
            ]
          },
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
          { id: 'selection', items: [row('result.clearSelection')] }
        ];
      case 'background':
        return [{ id: 'copy', items: [row('result.copyResultJson')] }];
    }
  }

  return {
    sectionsFor,
    // A Redis table has no JSON column, so a node menu has no rows.
    node: { sectionsFor: () => [] },
    dispatch: menu.dispatch,
    cellTarget(operationId: string, rowIndex: number, columnId: string): ResultTarget {
      const current = grid.selection.peek();
      if (current && current.rows.size > 1 && current.rows.has(rowIndex)) {
        return { kind: 'selection', operationId };
      }
      if (current && !current.rows.has(rowIndex)) selectForMenu(rowIndex);
      return { kind: 'cell', operationId, rowIndex, columnId };
    },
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
