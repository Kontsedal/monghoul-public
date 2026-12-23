/**
 * What each result menu shows: the sections and their rows, by what the menu opened on. The rows'
 * actions and their availability are in `resultViewer.actions.ts`.
 */
import type { ReadSignal } from '@kontsedal/olas-core';
import type {
  ActionMenu,
  ActionMenuRow,
  ActionMenuSection
} from '@renderer/workspace/providers/actionMenu';
import { EXPORT_LOADED_ACTION_ID } from '../resultViewer.exportAction';
import {
  documentIsDeleted,
  fieldIsStaged,
  type StagedMenuDeps,
  stagedSection
} from '../resultViewer.stagedMenu';
import type { ResultMenuTarget, ResultTargetKind } from './resultMenuTarget';

export function createResultMenuSections({
  menu,
  offersWrites,
  collectionName,
  staged
}: {
  menu: ActionMenu<ResultTargetKind, ResultMenuTarget>;
  /** The result offers document writes at all. */
  offersWrites: ReadSignal<boolean>;
  collectionName: ReadSignal<string | undefined>;
  /** The staged edits' rows. Absent: no draft. */
  staged: StagedMenuDeps | undefined;
}): (target: ResultMenuTarget) => ActionMenuSection[] {
  /** A row with its icon, under the given row id. */
  const row = (
    id: string,
    t: ResultMenuTarget,
    rowId: string,
    options: { label?: string } = {}
  ): ActionMenuRow => menu.row(id, t, { rowId, icon: true, ...options });

  /** Edit Value or Edit Field in New Tab, Filter by This Value, Unset Field. */
  function editSection(t: ResultMenuTarget): ActionMenuSection | undefined {
    const field = t.field!;
    const writes = offersWrites.peek();
    const items: ActionMenuRow[] = [];
    if (writes) {
      items.push(
        field.complex
          ? row(
              'mongodb.document.editFieldInTab',
              t,
              t.kind === 'node' ? 'edit-field-tab' : 'edit-field'
            )
          : row('mongodb.document.editValue', t, 'edit-value')
      );
      // A staged field, or a field that holds one, takes its change back (SQL's Revert Cell Change).
      if (staged && fieldIsStaged(staged, t)) items.push(row('grid.revertCell', t, 'revert-field'));
    }
    if (collectionName.peek())
      items.push(row('mongodb.document.filterByValue', t, 'filter-by-value'));
    if (writes) {
      items.push({
        id: 'unset-field',
        label: 'Unset Field',
        icon: 'unset',
        featureId: 'ctx.result.unsetField',
        children: [
          row('mongodb.document.unsetField', t, 'unset-this'),
          row('mongodb.collection.unsetFieldAll', t, 'unset-all')
        ]
      });
    }
    return items.length > 0 ? { id: 'edit', items } : undefined;
  }

  /**
   * Clone, Insert, Edit and Delete Document, for a result that offers writes. A document
   * marked for deletion offers Undo Document Deletion in Delete's place, as a SQL row does.
   */
  function documentWrites(t: ResultMenuTarget, insert: boolean): ActionMenuRow[] {
    if (!offersWrites.peek()) return [];
    return [
      row('mongodb.document.clone', t, 'clone-document'),
      ...(insert ? [row('mongodb.document.insert', t, 'insert-document')] : []),
      row('mongodb.document.edit', t, 'edit-document'),
      staged && documentIsDeleted(staged, t)
        ? row('grid.undoDelete', t, 'undo-delete')
        : row('mongodb.document.delete', t, 'delete-document')
    ];
  }

  /** Review Changes, Copy Draft and Discard Changes while the draft holds changes. */
  const draftSection = (t: ResultMenuTarget): ActionMenuSection | undefined =>
    staged && offersWrites.peek()
      ? stagedSection(staged, (id, rowId) => row(id, t, rowId))
      : undefined;

  const compact = (sections: (ActionMenuSection | undefined)[]): ActionMenuSection[] =>
    sections.filter(
      (section): section is ActionMenuSection => section !== undefined && section.items.length > 0
    );

  function cellMenu(t: ResultMenuTarget): ActionMenuSection[] {
    return compact([
      editSection(t),
      {
        id: 'copy',
        items: [
          row('result.copyValue', t, 'copy-value'),
          row('result.copyFieldName', t, 'copy-key', { label: 'Copy Column Name' }),
          row('mongodb.document.copy', t, 'copy-document')
        ]
      },
      {
        id: 'document-actions',
        items: [row('result.selectRow', t, 'select-row'), ...documentWrites(t, false)]
      },
      draftSection(t)
    ]);
  }

  /** The table row's menu: Insert Document once, in its own section. */
  function rowMenu(t: ResultMenuTarget): ActionMenuSection[] {
    const writes = offersWrites.peek();
    return compact([
      { id: 'select', items: [row('result.selectRow', t, 'select-row')] },
      { id: 'copy', items: [row('mongodb.document.copy', t, 'copy-document')] },
      writes
        ? { id: 'insert', items: [row('mongodb.document.insert', t, 'insert-document')] }
        : undefined,
      { id: 'document-actions', items: documentWrites(t, false) },
      draftSection(t)
    ]);
  }

  function treeDocumentActions(t: ResultMenuTarget): ActionMenuSection {
    return {
      id: 'document-actions',
      items: [
        row('result.selectRow', t, 'select-document', { label: 'Select Document' }),
        ...documentWrites(t, true)
      ]
    };
  }

  function fieldMenu(t: ResultMenuTarget): ActionMenuSection[] {
    return compact([
      editSection(t),
      {
        id: 'copy',
        items: [
          row('result.copyValue', t, 'copy-value'),
          row('result.copyFieldName', t, 'copy-key'),
          row('result.copyFieldPath', t, 'copy-path'),
          row('mongodb.document.copy', t, 'copy-document')
        ]
      },
      treeDocumentActions(t),
      draftSection(t)
    ]);
  }

  function documentMenu(t: ResultMenuTarget): ActionMenuSection[] {
    return compact([
      { id: 'copy', items: [row('mongodb.document.copy', t, 'copy-document')] },
      treeDocumentActions(t),
      draftSection(t)
    ]);
  }

  /** The nested viewer's menu: its document's rows only when it has one. */
  function nodeMenu(t: ResultMenuTarget): ActionMenuSection[] {
    const hasRow = t.row !== undefined;
    return compact([
      hasRow ? editSection(t) : undefined,
      {
        id: 'copy',
        items: [
          row('result.copyValue', t, 'copy-value'),
          row('result.copyFieldName', t, 'copy-key'),
          row('result.copyFieldPath', t, 'copy-path'),
          ...(hasRow ? [row('mongodb.document.copy', t, 'copy-document')] : [])
        ]
      },
      hasRow ? { id: 'document-actions', items: documentWrites(t, true) } : undefined,
      hasRow ? draftSection(t) : undefined
    ]);
  }

  function bulkMenu(t: ResultMenuTarget): ActionMenuSection[] {
    const count = t.documents?.length ?? 0;
    return [
      {
        id: 'bulk',
        items: [
          row('result.copySelection', t, 'copy-documents', { label: `Copy ${count} Documents` }),
          row('mongodb.document.diff', t, 'show-diff'),
          ...(offersWrites.peek()
            ? [
                row('mongodb.document.deleteSelected', t, 'delete-documents', {
                  label: `Delete ${count} Documents`
                })
              ]
            : [])
        ]
      }
    ];
  }

  return function sections(t) {
    switch (t.kind) {
      case 'cell':
        return cellMenu(t);
      case 'row':
        return rowMenu(t);
      case 'field':
        return fieldMenu(t);
      case 'document':
        return documentMenu(t);
      case 'node':
        return nodeMenu(t);
      case 'bulk':
        return bulkMenu(t);
      case 'background':
        // The result's own menu, as a SQL grid's: the export and the draft's rows.
        return compact([
          { id: 'result', items: [row(EXPORT_LOADED_ACTION_ID, t, 'export-loaded')] },
          draftSection(t)
        ]);
    }
  };
}
