/**
 * The result menus' actions. Every row of the table's cell and row menus, the tree's field and
 * document menus, the nested viewer's menu and the bulk menu is a descriptor with its action id,
 * run through one dispatch (`workspace/providers/actionMenu.ts`) and drawn by
 * `workspace/menus/actionMenuSections.tsx`.
 *
 * A menu captures its target when it opens: the result's generation, the row (position, document,
 * `_id` key) and the field. The dispatch refuses a target whose generation changed or whose
 * position now holds another document, and a handler takes the captured document.
 *
 * A result that is not one collection's stored documents has no write rows. A write that cannot run
 * now is a disabled row with its reason (a result from before 2.0, a changed or deleted connection,
 * no `_id`, an edit saving). One `_id` rule serves single and bulk writes.
 */

import type { ReadSignal } from '@kontsedal/olas-core';
import type { ToastService } from '@renderer/platform/services';
import { valueCopyText } from '@renderer/results/values/copyText';
import { documentCopyText } from '@renderer/results/values/exactTypeIndex';
import {
  type ActionMenu,
  type ActionMenuSection,
  createActionMenu
} from '@renderer/workspace/providers/actionMenu';
import {
  type ActionAvailability,
  type ActionDescriptor,
  createActionRegistry
} from '@renderer/workspace/providers/providerActions';
import type { DocumentSelectionState } from './documentSelection';
import type {
  ResultFieldRef,
  ResultMenuTarget,
  ResultRowRef,
  ResultTargetKind
} from './menus/resultMenuTarget';
import { createResultMenuSections } from './menus/resultViewer.menuSections';
import {
  EXPORT_LOADED_ACTION_ID,
  type ExportMenuOf,
  exportLoadedDescriptor,
  NO_RESULT_TO_EXPORT_TEXT,
  openLoadedExport
} from './resultViewer.exportAction';
import {
  hasDocumentId,
  idKeyOf,
  NO_DOCUMENT_ID,
  SELECTION_WITHOUT_ID,
  type WriteAuthority
} from './resultViewer.source';
import { type StagedMenuDeps, stagedDescriptors, stagedHandlers } from './resultViewer.stagedMenu';
import { documentAsRead, valueAtPath } from './resultViewer.writes';

export type {
  ResultFieldRef,
  ResultMenuTarget,
  ResultRowRef,
  ResultTargetKind
} from './menus/resultMenuTarget';

const OK: ActionAvailability = { ok: true };
const FIELD_TARGETS: readonly ResultTargetKind[] = ['cell', 'field', 'node'];
const ROW_TARGETS: readonly ResultTargetKind[] = ['cell', 'row', 'field', 'document', 'node'];

/** The controller's handlers the actions call: the existing ones, given the captured target. */
export interface ResultActionHandlers {
  handleValueEdit: (path: string, value: unknown) => void;
  handleEditField: (document: Record<string, unknown>, path: string, value: unknown) => void;
  handleFilterByValue: (path: string, value: unknown) => void;
  handleUnsetField: (document: Record<string, unknown>, path: string) => void;
  handleUnsetFieldAll: (path: string) => void;
  handleCloneDocument: (index: number, document: Record<string, unknown>) => void;
  handleInsertDocument: (index: number, document: Record<string, unknown>) => void;
  handleEditDocument: (index: number, document: Record<string, unknown>) => void;
  handleDeleteDocument: (
    index: number,
    document: Record<string, unknown>
  ) => Promise<{ deleted: boolean }>;
  handleDeleteDocuments: (documents: Record<string, unknown>[]) => Promise<{ deleted: boolean }>;
}

export interface ResultActionsDeps {
  generation: ReadSignal<string>;
  resultValue: ReadSignal<unknown>;
  collectionName: ReadSignal<string | undefined>;
  writeAuthority: ReadSignal<WriteAuthority>;
  /** The result offers document writes at all (`offersWrites`). */
  offersWrites: ReadSignal<boolean>;
  selection: DocumentSelectionState;
  /** Why a cell path cannot be edited now (the inline editor's rule). */
  editRefusal: (path: string) => string | undefined;
  /** Every result copy: the clipboard, then a toast for either outcome. */
  copyText: (text: string, success: string) => Promise<void>;
  /** Says why a row's click ran nothing. */
  toast?: Pick<ToastService, 'info'>;
  openDiff: (documents: Record<string, unknown>[]) => void;
  handlers: ResultActionHandlers;
  /** The header's export menu, or why there is none: Export Loaded Results opens it. */
  exportMenu?: ExportMenuOf;
  /**
   * Why a generated edit tab of a document cannot open: the draft changes or deletes it
   * (`resultViewer.staging.ts`). Absent: no draft.
   */
  documentRefusal?: (document: unknown) => string | undefined;
  /**
   * The staged edits' rows (`resultViewer.stagedMenu.ts`): Revert Field Change, Undo Document
   * Deletion, Review Changes, Copy Draft and Discard Changes. Absent: no draft.
   */
  staged?: Omit<StagedMenuDeps, 'toast'>;
}

export interface ResultActions {
  readonly menu: ActionMenu<ResultTargetKind, ResultMenuTarget>;
  /** A target of the result shown now. */
  target(
    kind: ResultTargetKind,
    parts?: {
      row?: { index: number; document: Record<string, unknown> };
      field?: ResultFieldRef;
      documents?: readonly Record<string, unknown>[];
    }
  ): ResultMenuTarget;
  /** The menu a target opens, as data rows. */
  sections(target: ResultMenuTarget): ActionMenuSection[];
  /** Whether a target is still the result's: same generation, and its row holds its document. */
  isLive(target: ResultMenuTarget): boolean;
  /** Whether the result offers document writes at all (the selection bar's Delete). */
  offersWrites(): boolean;
  /** Where a document write stands now. The selection bar reads it to follow a change. */
  readonly writeAuthority: ReadSignal<WriteAuthority>;
  /**
   * Whether the selection bar's Delete can run on these documents, and why not: the bulk menu's
   * Delete row's rule (a write target, every `_id`).
   */
  deleteAvailability(documents: readonly Record<string, unknown>[]): ActionAvailability;
  /** The selection bar's three actions, through the same dispatch as the bulk menu. */
  copySelection(documents: readonly Record<string, unknown>[]): void;
  showDiff(documents: readonly Record<string, unknown>[]): void;
  deleteSelection(documents: readonly Record<string, unknown>[]): Promise<{ deleted: boolean }>;
  /**
   * The right-click rule: on a row outside a non-empty selection, the selection
   * becomes that row; inside it, it stays; with no selection, nothing is selected.
   */
  selectForMenu(index: number): void;
  /** The header menu's Copy Column Name: the column's key, through the result copy. */
  copyColumnName(column: string): void;
}

/** The document at a position of a result value: a list's element, or the one document. */
function documentAt(value: unknown, index: number): unknown {
  if (Array.isArray(value)) return value[index];
  return index === 0 ? value : undefined;
}

export function createResultActions(deps: ResultActionsDeps): ResultActions {
  const { generation, resultValue, writeAuthority, selection, handlers } = deps;
  const staged: StagedMenuDeps | undefined = deps.staged && { ...deps.staged, toast: deps.toast };

  /** A document write can go now. */
  const canWrite = (): ActionAvailability => {
    const authority = writeAuthority.peek();
    return authority.ok ? OK : { ok: false, reason: authority.reason };
  };
  /** A write that names the target's document needs its `_id`. */
  const canWriteDocument = (target: ResultMenuTarget): ActionAvailability => {
    const write = canWrite();
    if (!write.ok) return write;
    return hasDocumentId(target.row?.document) ? OK : { ok: false, reason: NO_DOCUMENT_ID };
  };
  /** Edit Document, Edit Field and Unset Field: no document the draft changes or deletes. */
  const canEditDocument = (target: ResultMenuTarget): ActionAvailability => {
    const write = canWriteDocument(target);
    if (!write.ok) return write;
    const staged = deps.documentRefusal?.(target.row?.document);
    return staged ? { ok: false, reason: staged } : OK;
  };
  /**
   * A document as read: a view shows the draft's values over a document it changes. Every action
   * that leaves the result reads it as read, because a staged value is not in the database: Copy,
   * Clone, Insert, Show Diff and Filter by This Value, as the SQL grid's copy does.
   */
  const asRead = (document: Record<string, unknown>): Record<string, unknown> =>
    documentAsRead(resultValue.peek(), document);
  /** A field's value as read, for Copy Value and Filter by This Value. */
  const fieldAsRead = (t: ResultMenuTarget): { document: unknown; value: unknown } => {
    const shown = t.row?.document;
    const read = shown ? asRead(shown) : undefined;
    const field = t.field!;
    if (read === shown) return { document: shown, value: field.value };
    return { document: read, value: valueAtPath(read, field.path) ?? field.value };
  };
  /** A bulk write needs every `_id`. */
  const canWriteSelection = (target: ResultMenuTarget): ActionAvailability => {
    const write = canWrite();
    if (!write.ok) return write;
    return (target.documents ?? []).every(hasDocumentId)
      ? OK
      : { ok: false, reason: SELECTION_WITHOUT_ID };
  };
  /** Edit Value follows the inline editor's own rule. */
  const canEditValue = (target: ResultMenuTarget): ActionAvailability => {
    const reason = target.field ? deps.editRefusal(target.field.editPath) : NO_DOCUMENT_ID;
    return reason ? { ok: false, reason } : OK;
  };

  const descriptors: readonly ActionDescriptor<ResultTargetKind, ResultMenuTarget>[] = [
    {
      id: 'mongodb.document.editValue',
      label: 'Edit Value',
      icon: 'edit',
      targets: FIELD_TARGETS,
      availability: canEditValue
    },
    {
      id: 'mongodb.document.editFieldInTab',
      label: 'Edit Field in New Tab',
      icon: 'edit',
      featureId: 'ctx.result.editField',
      targets: FIELD_TARGETS,
      availability: canEditDocument
    },
    {
      id: 'mongodb.document.filterByValue',
      label: 'Filter by This Value',
      icon: 'filter',
      featureId: 'ctx.result.filterByValue',
      targets: FIELD_TARGETS
    },
    {
      id: 'mongodb.document.unsetField',
      label: 'This Document',
      icon: 'unset',
      featureId: 'ctx.result.unsetField',
      targets: FIELD_TARGETS,
      availability: canEditDocument
    },
    {
      id: 'mongodb.collection.unsetFieldAll',
      label: 'All Documents',
      icon: 'unset',
      featureId: 'ctx.result.unsetField',
      targets: FIELD_TARGETS,
      danger: true,
      availability: canWrite
    },
    { id: 'result.copyValue', label: 'Copy Value', icon: 'copy', targets: FIELD_TARGETS },
    {
      id: 'result.copyFieldName',
      label: 'Copy Key',
      icon: 'key',
      featureId: 'ctx.result.copyExtras',
      targets: FIELD_TARGETS
    },
    {
      id: 'result.copyFieldPath',
      label: 'Copy Path',
      icon: 'key',
      featureId: 'ctx.result.copyExtras',
      targets: ['field', 'node']
    },
    { id: 'mongodb.document.copy', label: 'Copy Document', icon: 'copy', targets: ROW_TARGETS },
    {
      id: 'result.selectRow',
      label: 'Select Row',
      icon: 'select',
      targets: ['cell', 'row', 'field', 'document']
    },
    {
      id: 'mongodb.document.clone',
      label: 'Clone Document',
      icon: 'clone',
      featureId: 'ctx.result.cloneInsert',
      targets: ROW_TARGETS,
      availability: canWrite
    },
    {
      id: 'mongodb.document.insert',
      label: 'Insert Document',
      icon: 'insert',
      featureId: 'ctx.result.cloneInsert',
      targets: ['row', 'field', 'document', 'node'],
      availability: canWrite
    },
    {
      id: 'mongodb.document.edit',
      label: 'Edit Document',
      icon: 'edit',
      targets: ROW_TARGETS,
      availability: canEditDocument
    },
    {
      id: 'mongodb.document.delete',
      label: 'Delete Document',
      icon: 'delete',
      targets: ROW_TARGETS,
      danger: true,
      availability: canWriteDocument
    },
    { id: 'result.copySelection', label: 'Copy Documents', icon: 'copy', targets: ['bulk'] },
    {
      id: 'mongodb.document.diff',
      label: 'Show Diff',
      icon: 'diff',
      featureId: 'ctx.result.showDiff',
      targets: ['bulk']
    },
    {
      id: 'mongodb.document.deleteSelected',
      label: 'Delete Documents',
      icon: 'delete',
      targets: ['bulk'],
      danger: true,
      availability: canWriteSelection
    },
    // The SQL grid's row, and the same export menu.
    exportLoadedDescriptor<ResultTargetKind, ResultMenuTarget>(['background'], () =>
      exportMenuOf()
    ),
    ...(staged ? stagedDescriptors<ResultTargetKind, ResultMenuTarget>(staged) : [])
  ];
  const registry = createActionRegistry(descriptors);
  const exportMenuOf: ExportMenuOf = deps.exportMenu ?? (() => NO_RESULT_TO_EXPORT_TEXT);

  function isLive(target: ResultMenuTarget): boolean {
    if (target.generation !== generation.peek()) return false;
    const row = target.row;
    if (!row) return true;
    const now = documentAt(resultValue.peek(), row.index);
    // A document with no `_id` is the same object until a patch replaces it.
    return row.idKey === undefined ? now === row.document : idKeyOf(now) === row.idKey;
  }

  const rowOf = (target: ResultMenuTarget): ResultRowRef => target.row!;
  const fieldOf = (target: ResultMenuTarget): ResultFieldRef => target.field!;
  const documentsOf = (target: ResultMenuTarget) => [...(target.documents ?? [])];

  function copyDocuments(documents: Record<string, unknown>[]): Promise<void> {
    const text =
      documents.length === 1 ? documentCopyText(documents[0]) : documentCopyText(documents);
    const noun = documents.length === 1 ? 'document' : 'documents';
    return deps.copyText(text, `Copied ${documents.length} ${noun}`);
  }

  const menu = createActionMenu<ResultTargetKind, ResultMenuTarget>({
    registry,
    kindOf: (target) => target.kind,
    isLive,
    ...(deps.toast ? { toast: deps.toast } : {}),
    handlers: {
      'mongodb.document.editValue': (t) =>
        handlers.handleValueEdit(fieldOf(t).editPath, fieldOf(t).value),
      'mongodb.document.editFieldInTab': (t) =>
        handlers.handleEditField(rowOf(t).document, fieldOf(t).path, fieldOf(t).value),
      'mongodb.document.filterByValue': (t) =>
        handlers.handleFilterByValue(fieldOf(t).path, fieldAsRead(t).value),
      'mongodb.document.unsetField': (t) =>
        handlers.handleUnsetField(rowOf(t).document, fieldOf(t).path),
      'mongodb.collection.unsetFieldAll': (t) => handlers.handleUnsetFieldAll(fieldOf(t).path),
      'result.copyValue': (t) => {
        const { document, value } = fieldAsRead(t);
        return deps.copyText(
          valueCopyText(document, fieldOf(t).path, value),
          'Value copied to clipboard'
        );
      },
      'result.copyFieldName': (t) => deps.copyText(fieldOf(t).key, 'Key copied to clipboard'),
      [EXPORT_LOADED_ACTION_ID]: () => openLoadedExport(exportMenuOf),
      'result.copyFieldPath': (t) => deps.copyText(fieldOf(t).path, 'Path copied to clipboard'),
      'mongodb.document.copy': (t) =>
        deps.copyText(documentCopyText(asRead(rowOf(t).document)), 'Document copied to clipboard'),
      'result.selectRow': (t) => selection.add(rowOf(t).index),
      'mongodb.document.clone': (t) =>
        handlers.handleCloneDocument(rowOf(t).index, asRead(rowOf(t).document)),
      'mongodb.document.insert': (t) =>
        handlers.handleInsertDocument(rowOf(t).index, asRead(rowOf(t).document)),
      'mongodb.document.edit': (t) =>
        handlers.handleEditDocument(rowOf(t).index, rowOf(t).document),
      'mongodb.document.delete': (t) =>
        handlers.handleDeleteDocument(rowOf(t).index, rowOf(t).document),
      'result.copySelection': (t) => copyDocuments(documentsOf(t).map(asRead)),
      'mongodb.document.diff': (t) => deps.openDiff(documentsOf(t).map(asRead)),
      'mongodb.document.deleteSelected': async (t) => {
        const outcome = await handlers.handleDeleteDocuments(documentsOf(t));
        if (outcome.deleted) selection.clear();
        return outcome;
      },
      ...(staged ? stagedHandlers<ResultMenuTarget>(staged) : {})
    }
  });

  function target(
    kind: ResultTargetKind,
    parts: Parameters<ResultActions['target']>[1] = {}
  ): ResultMenuTarget {
    return {
      kind,
      generation: generation.peek(),
      ...(parts.row
        ? {
            row: {
              index: parts.row.index,
              document: parts.row.document,
              idKey: idKeyOf(parts.row.document)
            }
          }
        : {}),
      ...(parts.field ? { field: parts.field } : {}),
      ...(parts.documents ? { documents: parts.documents } : {})
    };
  }

  const sections = createResultMenuSections({
    menu,
    offersWrites: deps.offersWrites,
    collectionName: deps.collectionName,
    staged
  });

  const bulk = (documents: readonly Record<string, unknown>[]) => target('bulk', { documents });

  function selectForMenu(index: number): void {
    const selected = selection.selected.peek();
    if (selected.size === 0 || selected.has(index)) return;
    selection.replace([index]);
    // The anchor is a position in the view's order: the next Shift range starts from a click.
    selection.setAnchor(null);
  }

  return {
    menu,
    target,
    sections,
    isLive,
    offersWrites: () => deps.offersWrites.peek(),
    writeAuthority,
    deleteAvailability: (documents) =>
      menu.availability('mongodb.document.deleteSelected', bulk(documents)),
    copySelection: (documents) => {
      menu.dispatch('result.copySelection', bulk(documents));
    },
    showDiff: (documents) => {
      menu.dispatch('mongodb.document.diff', bulk(documents));
    },
    // The bar's Delete is off with the menu row's reason (`deleteAvailability`). The handler
    // checks the write and the `_id`s again at the click, and says why it refuses.
    deleteSelection: async (documents) => {
      const outcome = await handlers.handleDeleteDocuments([...documents]);
      if (outcome.deleted) selection.clear();
      return outcome;
    },
    selectForMenu,
    copyColumnName: (column) => {
      void deps.copyText(column, 'Column name copied to clipboard');
    }
  };
}
