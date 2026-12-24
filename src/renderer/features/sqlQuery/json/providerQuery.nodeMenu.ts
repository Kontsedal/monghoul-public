/**
 * The menu of a node of a SQL JSON cell's tree: MongoDB's node menu
 * (`resultViewer.actions.ts` `nodeMenu`) with its words, icons and feature IDs, over the SQL
 * result. Its sections are MongoDB's: `edit` (Edit Value, Unset Field), `copy` (Copy Value, Copy
 * Key, Copy Path) and `document-actions` (Select Row, Insert Row).
 *
 * - Edit Value opens the edit bar on the node (`edit.node.start`); Unset Field removes an object
 *   member and stages the cell. Each row is off with the reason a node edit would give. MongoDB's
 *   Unset Field has two rows (this document, all documents); a SQL grid stages loaded rows only,
 *   so it has the one.
 * - Copy Value copies the node's exact text (a number with its digits), also on a read-only result.
 * - MongoDB's Edit Field in New Tab, Filter by This Value, Copy Document, Clone, Edit and Delete
 *   Document have no SQL row here: a SQL result has no document tab, and the cell and row menus
 *   hold the row's own actions.
 * A target names the result's operation: a menu opened before a new result acts on nothing.
 */
import type { Ctx, ReadSignal } from '@kontsedal/olas-core';
import { type ActionMenuSection, createActionMenu } from '@renderer/workspace/providers/actionMenu';
import {
  type ActionDescriptor,
  createActionRegistry
} from '@renderer/workspace/providers/providerActions';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import type { ProviderEdit } from '../edit/providerQuery.edit';
import type { ProviderMutation } from '../edit/providerQuery.mutation';
import { type ProviderGrid, RESULT_CANNOT_BE_EDITED_TEXT } from '../grid/providerQuery.grid';
import { ARRAY_ITEM_UNSET_TEXT, type JsonSegment, ROOT_UNSET_TEXT } from './providerJsonEdit';

/** A node of the tree, as the menu opened on it. */
export interface JsonNodeTarget {
  kind: 'node';
  /** The result's operation: a target of another is gone. */
  operationId: string;
  rowIndex: number;
  columnId: string;
  segments: readonly JsonSegment[];
  /** The tree's dotted path: Copy Path's text, as MongoDB's. */
  path: string;
  /** The node's name: Copy Key's text. */
  key: string;
}

export interface JsonNodeMenuInputs {
  result: ReadSignal<SqlResult | null>;
  grid: ProviderGrid;
  edit?: ProviderEdit;
  mutation?: ProviderMutation;
}

export function createJsonNodeMenu(ctx: Ctx, inputs: JsonNodeMenuInputs) {
  const { grid, edit, mutation } = inputs;
  /** Whether the menu shows the edit rows: the result has edit facts. */
  const edits = () => edit !== undefined && mutation?.facts.peek() != null;
  const editAvailability = (t: JsonNodeTarget) => {
    const reason = edit
      ? edit.node.refusal(t.rowIndex, t.columnId, t.segments)
      : RESULT_CANNOT_BE_EDITED_TEXT;
    return reason === null ? { ok: true as const } : { ok: false as const, reason };
  };
  const unsetAvailability = (t: JsonNodeTarget) => {
    if (t.segments.length === 0) return { ok: false as const, reason: ROOT_UNSET_TEXT };
    if (typeof t.segments[t.segments.length - 1] === 'number') {
      return { ok: false as const, reason: ARRAY_ITEM_UNSET_TEXT };
    }
    return editAvailability(t);
  };

  function copy(text: string, message: string): void {
    void ctx.deps.clipboard
      .writeText(text)
      .then(() => ctx.deps.toast.success(message))
      .catch(() => ctx.deps.toast.error('Failed to copy to clipboard'));
  }

  type Descriptor = ActionDescriptor<'node', JsonNodeTarget>;
  const ACTIONS: readonly Descriptor[] = [
    {
      id: 'mongodb.document.editValue',
      label: 'Edit Value',
      icon: 'edit',
      targets: ['node'],
      availability: editAvailability
    },
    {
      id: 'mongodb.document.unsetField',
      label: 'Unset Field',
      icon: 'unset',
      featureId: 'ctx.result.unsetField',
      targets: ['node'],
      availability: unsetAvailability
    },
    { id: 'result.copyValue', label: 'Copy Value', icon: 'copy', targets: ['node'] },
    {
      id: 'result.copyFieldName',
      label: 'Copy Key',
      icon: 'key',
      featureId: 'ctx.result.copyExtras',
      targets: ['node']
    },
    {
      id: 'result.copyFieldPath',
      label: 'Copy Path',
      icon: 'key',
      featureId: 'ctx.result.copyExtras',
      targets: ['node']
    },
    { id: 'result.selectRow', label: 'Select Row', icon: 'select', targets: ['node'] },
    {
      // The cell menu's Insert Row: MongoDB's Insert Document, its icon and its feature.
      id: 'grid.addRow',
      label: 'Insert Row',
      icon: 'insert',
      featureId: 'ctx.result.cloneInsert',
      targets: ['node'],
      availability: () =>
        edit?.canAddRow() ? { ok: true } : { ok: false, reason: 'Rows cannot be added here.' }
    }
  ];
  const registry = createActionRegistry(ACTIONS);

  const menu = createActionMenu<'node', JsonNodeTarget>({
    registry,
    kindOf: (target) => target.kind,
    // A target of another result is gone.
    isLive: (target) => inputs.result.peek()?.operationId === target.operationId,
    toast: ctx.deps.toast,
    handlers: {
      'mongodb.document.editValue': (t) => {
        const reason = edit?.node.start(t.rowIndex, t.columnId, t.segments, t.path);
        if (reason) ctx.deps.toast.info('Editing unavailable', { detail: reason });
      },
      'mongodb.document.unsetField': (t) => edit?.node.unset(t.rowIndex, t.columnId, t.segments),
      'result.copyValue': (t) => {
        const text = edit?.node.textOf(t.rowIndex, t.columnId, t.segments);
        if (text != null) copy(text, 'Value copied to clipboard');
      },
      'result.copyFieldName': (t) => copy(t.key, 'Key copied to clipboard'),
      'result.copyFieldPath': (t) => copy(t.path, 'Path copied to clipboard'),
      'result.selectRow': (t) => grid.selectRow(t.rowIndex),
      'grid.addRow': () => {
        const reason = edit?.openAddRow();
        if (reason) ctx.deps.toast.info('Insert Row unavailable', { detail: reason });
      }
    }
  });

  return {
    registry,
    dispatch: menu.dispatch,
    /** The node menu's sections, in MongoDB's order; the edit rows only on an editable result. */
    sectionsFor(target: JsonNodeTarget): ActionMenuSection[] {
      const row = (id: string) => menu.row(id, target, { rowId: id, icon: true });
      const withEdits = edits();
      return [
        ...(withEdits
          ? [
              {
                id: 'edit',
                items: [row('mongodb.document.editValue'), row('mongodb.document.unsetField')]
              }
            ]
          : []),
        {
          id: 'copy',
          items: [row('result.copyValue'), row('result.copyFieldName'), row('result.copyFieldPath')]
        },
        {
          id: 'document-actions',
          items: [row('result.selectRow'), ...(withEdits ? [row('grid.addRow')] : [])]
        }
      ];
    }
  };
}

export type JsonNodeMenu = ReturnType<typeof createJsonNodeMenu>;
