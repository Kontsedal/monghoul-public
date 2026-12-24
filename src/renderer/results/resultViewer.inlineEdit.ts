/**
 * The ResultViewer's inline edit machine. The editor keeps the `_id`, generation and target it
 * opened on, and the save checks them again around the protection confirm. A save that matched
 * nothing restores the value. Each cache patch suppresses the view reset.
 */

import { type Ctx, type ReadSignal, type Signal, signal } from '@kontsedal/olas-core';
import { generateFieldUpdateCode } from '@renderer/results/values/documentCodegen';
import {
  convertToType,
  type EditableType,
  type EditInfo,
  type EditingState,
  getEditType,
  isNumericType,
  validateValue
} from '@renderer/results/values/documentEdit';
import {
  exactEditType,
  exactMarkAtPath,
  markStillHolds
} from '@renderer/results/values/exactTypeIndex';
import { extractRawValue, toExtendedJSON } from '@renderer/results/values/extendedJSON';
import { expandPathSegments, extractFieldPath } from '@renderer/results/values/pathUtils';
import { type ResultType, supportsEditing } from '@renderer/results/values/resultTypes';
import { trackEvent } from '@renderer/utils/telemetry';
import { checkWriteProtection } from '@renderer/utils/writeProtection';
import { collectionCall } from '@shared/codeLiterals';
import { editChanged } from './resultViewer.editorKind';
import {
  hasDocumentId,
  idKeyOf,
  NO_DOCUMENT_ID,
  RESULT_CHANGED,
  type WriteAuthority,
  type WriteTarget
} from './resultViewer.source';
import type { ResultViewerStaging } from './resultViewer.staging';
import {
  documentAt,
  type GeneratedWrite,
  patchResultField,
  positionOf,
  type ResultTabCacheUpdater,
  valueAtPath
} from './resultViewer.writes';

/** `refused` keeps the editor open with the error; `giveUp` closes it silently. */
type EditAttempt = { kind: 'send'; info: EditInfo } | { kind: 'refused' } | { kind: 'giveUp' };

/** A result that cannot be edited at all: not a list of documents and not one document. */
export const RESULT_NOT_EDITABLE = 'This result cannot be edited';
/** An edit's reason while another edit saves. */
export const EDIT_SAVING = 'An edit is saving';
/** Text fields alter carriage returns, so an edit would change untouched characters. */
export const CARRIAGE_RETURN_TEXT =
  'The value has carriage returns that an inline edit would change. Use Edit Document.';
/**
 * A sub-document whose one key starts with `$`, such as `{ $oid: '…' }`. Its text reads like the
 * BSON value the key names, and an inline edit would write that value in place of the
 * sub-document.
 */
export const LITERAL_KEY_DOCUMENT =
  'This field is a sub-document whose key starts with $, not a BSON value. Use Edit Document.';
/** A new edit while a changed one is open: the unsaved change must not be lost. */
export const OPEN_EDIT_CHANGED = 'The open edit has a change. Save or cancel it first.';

/** What the editor took when it opened: the document, by its `_id`, in its result. */
interface EditAnchor {
  generation: string;
  /** The `_id` value itself, of any type: the filter is built from it. */
  documentId: unknown;
  idKey: string;
  /** The field's path inside the document (`meta.tier`, `items[0].sku`). */
  fieldPath: string;
}

/** A cell path: `doc[3].meta.tier` (a list's document) or `.meta.tier` (a single document). */
function parseEditPath(path: string): { index: number | undefined; fieldPath: string } {
  const match = path.match(/^doc\[(\d+)\]\.(.+)$/);
  if (match) return { index: Number.parseInt(match[1]!, 10), fieldPath: match[2]! };
  return { index: undefined, fieldPath: path.replace(/^\./, '') };
}

/** The row and top-level column an edit path marks, or null. */
export function editedCell(
  path: string | null
): { index: number | undefined; column: string } | null {
  if (path === null) return null;
  const { index, fieldPath } = parseEditPath(path);
  const column = fieldPath.split(/[.[]/)[0] ?? '';
  return column === '' ? null : { index, column };
}

/** What the machine needs from the hub. */
export interface ResultViewerInlineEditCollaborators {
  resultValue: ReadSignal<unknown>;
  resultType: ReadSignal<ResultType>;
  /** The result's generation (`resultGeneration`). */
  generation: ReadSignal<string>;
  /** Where a write goes now, or why it cannot (`resultViewer.source.ts`). */
  writeAuthority: ReadSignal<WriteAuthority>;
  /** The three result-cache write sites, as the hub's one pushed sink. */
  applyResultPatch: (updater: ResultTabCacheUpdater) => void;
  /** The hub's `suppressViewReset` plain `let` — see (1) in the header. */
  setSuppressViewReset: (next: boolean) => void;
  executeGeneratedMutation: {
    run: (vars: GeneratedWrite) => Promise<{ success: boolean; error?: string; result?: unknown }>;
  };
  /** Staged edits: while staging, a Save writes nothing. */
  staging?: Pick<ResultViewerStaging, 'stages' | 'editRefusal' | 'stagedAt' | 'stageEdit'>;
}

export interface ResultViewerInlineEdit {
  /** The open editor, or `null`. The hub reads it for enum suggestions + the escape guard. */
  editingState: Signal<EditingState | null>;
  isSaving: Signal<boolean>;
  /** Why a cell path cannot be edited now, or `undefined` when it can (the menu's reason). */
  editRefusal: (path: string) => string | undefined;
  handleValueEdit: (path: string, value: unknown) => void;
  updateEditValue: (value: unknown) => void;
  updateEditType: (newType: EditableType) => void;
  cancelEdit: () => void;
  cancelHidden: () => void;
  growEdit: () => void;
  attention: ReadSignal<number>;
  handleSaveAndClose: () => Promise<void>;
}

/** Whether a generated update matched no document: the sidecar answers the driver's result. */
function matchedNothing(result: unknown): boolean {
  return (
    !!result &&
    typeof result === 'object' &&
    (result as { matchedCount?: unknown }).matchedCount === 0
  );
}

/** The box's value read as another type, when the user picks one. */
function valueAs(value: unknown, newType: EditableType): unknown {
  if (newType === 'null') return null;
  if (newType === 'boolean') {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'string') return value.toLowerCase() === 'true';
    return Boolean(value);
  }
  if (newType === 'date') {
    if (!value) return new Date().toISOString();
    const date = new Date(String(value));
    return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
  }
  if (newType === 'objectId') {
    const strValue = String(value || '').trim();
    return strValue && /^[0-9a-fA-F]{24}$/.test(strValue) ? strValue.toLowerCase() : strValue;
  }
  if (isNumericType(newType)) {
    const num = Number.parseFloat(String(value));
    return Number.isNaN(num) ? '' : String(value);
  }
  return value === null ? '' : String(value);
}

/** The open editor's box: its value, its type and its errors. Nothing here writes to a database. */
function createEditBox(editingState: Signal<EditingState | null>, isSaving: ReadSignal<boolean>) {
  /** Value, type and box stay as sent while the write runs. */
  function updateEditValue(value: unknown): void {
    const prev = editingState.peek();
    if (!prev || isSaving.peek()) return;
    const error = validateValue(value, prev.currentType);
    editingState.set({ ...prev, value, error: error || undefined, writeError: undefined });
  }
  /** Alt+Enter or a paste of several lines: the String's field is a text box from now on. */
  function growEdit(): void {
    const prev = editingState.peek();
    if (prev && !isSaving.peek() && !prev.expanded && prev.currentType === 'string') {
      editingState.set({ ...prev, expanded: true });
    }
  }
  function updateEditType(newType: EditableType): void {
    const prev = editingState.peek();
    if (!prev || isSaving.peek()) return;
    const newValue = valueAs(prev.value, newType);
    const error = validateValue(newValue, newType);
    editingState.set({
      ...prev,
      value: newValue,
      currentType: newType,
      error: error || undefined,
      writeError: undefined
    });
  }
  /** What a Save sends for the box: the converted value, or why there is none. */
  function attemptOf(anchor: EditAnchor | null): EditAttempt {
    const state = editingState.peek();
    if (!state || !anchor) return { kind: 'giveUp' };
    // A value refusal stands: the edit stays open with its text.
    if (state.error) return { kind: 'refused' };
    const converted = convertToType(state.value, state.currentType);
    if (converted.error) {
      // The conversion is a second validator (an empty date passes `validateValue`), so its error
      // refuses too, or a null would be saved. Empty numbers convert to 0 with no error.
      editingState.set({ ...state, error: converted.error });
      return { kind: 'refused' };
    }
    return {
      kind: 'send',
      info: {
        documentId: anchor.documentId,
        fieldPath: extractFieldPath(anchor.fieldPath),
        newValue: converted.value,
        valueType: state.currentType
      }
    };
  }

  return { updateEditValue, growEdit, updateEditType, attemptOf };
}

/** Which cells can be edited now, from the result's type, its write target and its stored types. */
function createEditGate(
  {
    resultValue,
    resultType,
    writeAuthority,
    staging
  }: Pick<
    ResultViewerInlineEditCollaborators,
    'resultValue' | 'resultType' | 'writeAuthority' | 'staging'
  >,
  isSaving: ReadSignal<boolean>
) {
  function editRefusal(path: string): string | undefined {
    if (!supportsEditing(resultType.peek())) return RESULT_NOT_EDITABLE;
    const authority = writeAuthority.peek();
    if (!authority.ok) return authority.reason;
    if (isSaving.peek()) return EDIT_SAVING;
    const { index, fieldPath } = parseEditPath(path);
    const document = documentAt(resultValue.peek(), index);
    if (!hasDocumentId(document)) return NO_DOCUMENT_ID;
    const mark = markAt(index, fieldPath);
    if (mark?.type === 'literalKey' && markStillHolds(mark, valueAtPath(document, fieldPath))) {
      return LITERAL_KEY_DOCUMENT;
    }
    return staging?.editRefusal(index);
  }

  /** The stored exact type at a field. A staged path shows its new value, so it has none. */
  function markAt(index: number | undefined, fieldPath: string) {
    if (staging?.stagedAt(index, fieldPath)) return undefined;
    const markPath =
      index === undefined
        ? expandPathSegments(fieldPath)
        : [String(index), ...expandPathSegments(fieldPath)];
    return exactMarkAtPath(resultValue.peek(), markPath);
  }

  return { editRefusal, markAt };
}

export function createResultViewerInlineEdit(
  ctx: Ctx,
  collaborators: ResultViewerInlineEditCollaborators
): ResultViewerInlineEdit {
  const {
    resultValue,
    generation,
    writeAuthority,
    applyResultPatch,
    setSuppressViewReset,
    executeGeneratedMutation,
    staging
  } = collaborators;

  const isSaving = signal(false);
  const editingState = signal<EditingState | null>(null);
  /** Counts the asks for a look at the open edit: its toolbar flashes. */
  const attention = signal(0);
  /** Plain: nothing renders it. Set with the editor, cleared with it. */
  let anchor: EditAnchor | null = null;
  const { updateEditValue, growEdit, updateEditType, attemptOf } = createEditBox(
    editingState,
    isSaving
  );
  const { editRefusal, markAt } = createEditGate(collaborators, isSaving);

  function startEdit(path: string, value: unknown): void {
    const { index, fieldPath } = parseEditPath(path);
    const document = documentAt(resultValue.peek(), index) as Record<string, unknown>;
    anchor = {
      generation: generation.peek(),
      documentId: document['_id'],
      idKey: idKeyOf(document)!,
      fieldPath
    };
    // The stored exact type, so a Double or Long edits as itself.
    const mark = markAt(index, fieldPath);
    const exact = typeof value === 'number' ? exactEditType(mark, value) : undefined;
    const type = exact?.type ?? getEditType(value);
    const opened = exact ? exact.value : extractRawValue(value);
    editingState.set({
      path,
      value: opened,
      originalValue: opened,
      originalType: type,
      currentType: type
    });
  }
  function cancelEdit(): void {
    anchor = null;
    editingState.set(null);
  }

  /**
   * Patch the field in the opened result's document found by `_id`; a newer result is left alone.
   * Answers the post-write key, since an `_id` edit changes it.
   */
  function updateResultValue(
    opened: EditAnchor,
    newValue: unknown,
    valueType?: string,
    idKey: string = opened.idKey
  ): string {
    const { fieldPath } = opened;
    let keyAfter = idKey;
    const displayValue = valueType ? toExtendedJSON(newValue, valueType) : newValue;
    applyResultPatch((oldTab) => {
      const patched = patchResultField(
        oldTab,
        { generation: opened.generation, idKey, fieldPath },
        displayValue
      );
      if (!patched) return oldTab;
      keyAfter = patched.idKey;
      return patched.tab;
    });
    return keyAfter;
  }

  function handleValueEdit(path: string, value: unknown): void {
    const open = editingState.peek();
    // The value already open keeps its text; a changed edit is not replaced.
    if (open?.path === path) return;
    if (open && editChanged(open)) {
      attention.set(attention.peek() + 1);
      ctx.deps.toast.info('Editing unavailable', { detail: OPEN_EDIT_CHANGED });
      return;
    }
    const reason =
      editRefusal(path) ??
      (typeof value === 'string' && /\r/.test(value) ? CARRIAGE_RETURN_TEXT : undefined);
    if (reason) {
      ctx.deps.toast.info('Editing unavailable', { detail: reason });
      return;
    }
    startEdit(path, value);
  }

  /** The write target when the editor's result and target still hold, after a toast if not. */
  function stillValid(opened: EditAnchor): WriteTarget | undefined {
    const authority = writeAuthority.peek();
    if (generation.peek() !== opened.generation) {
      ctx.deps.toast.warning('The edit was not saved', { detail: RESULT_CHANGED });
      return undefined;
    }
    if (!authority.ok) {
      ctx.deps.toast.warning('The edit was not saved', { detail: authority.reason });
      return undefined;
    }
    return authority.target;
  }

  async function handleSaveAndClose(): Promise<void> {
    // One write at a time: Enter while a write runs sends nothing.
    if (isSaving.peek()) return;
    // An unchanged value writes nothing, and asks no confirm on a protected profile.
    const before = editingState.peek();
    if (before && !before.error && !editChanged(before)) {
      cancelEdit();
      return;
    }
    const attempt = attemptOf(anchor);
    const opened = anchor;
    if (attempt.kind !== 'send' || !opened) {
      // A refusal keeps the editor; the dead end closes quietly.
      if (attempt.kind !== 'refused') cancelEdit();
      return;
    }
    // A new try clears the last write's refusal.
    if (before?.writeError) editingState.set({ ...before, writeError: undefined });
    // The value and the type this Save sends (`editInfo` is made from them).
    const asked = editingState.peek();
    const editInfo = attempt.info;
    const target = stillValid(opened);
    if (!target) {
      cancelEdit();
      return;
    }
    // Staged: nothing written, no confirm, no cache patch.
    if (staging?.stages()) {
      const refused = staging.stageEdit({
        documentId: opened.documentId,
        idKey: opened.idKey,
        fieldPath: opened.fieldPath,
        after: { value: editInfo.newValue, type: editInfo.valueType }
      });
      const open = editingState.peek();
      if (refused === null) cancelEdit();
      else if (open) editingState.set({ ...open, writeError: refused });
      return;
    }
    const coll = target.collectionName;
    const syntheticCode = `${collectionCall(coll)}.updateOne()`;

    // On the profile and database the write goes to.
    const destructiveOps = checkWriteProtection(
      target.writeProtection,
      target.dbName,
      syntheticCode
    );
    if (destructiveOps.length > 0) {
      const confirmed = await ctx.deps.confirm.ask({
        title: 'Write-Protected Connection',
        message: 'Saving this edit writes to protected scope. Update it anyway?',
        confirmLabel: 'Update Anyway',
        cancelLabel: 'Cancel',
        variant: 'danger',
        // Drawn by `ConfirmProvider` as a labelled strip, not written into the sentence.
        protection: {
          connectionName: target.connectionName ?? 'this connection',
          dbName: target.dbName,
          collectionName: coll,
          operations: destructiveOps
        }
      });
      if (!confirmed) {
        cancelEdit();
        return;
      }
      // The dialog awaited: a run, or a change of the connection, may have landed.
      if (!stillValid(opened)) {
        cancelEdit();
        return;
      }
    }

    // Where the document is now: a delete patched in meanwhile can have moved it.
    const position = positionOf(resultValue.peek(), opened.idKey);
    if (position === null) {
      ctx.deps.toast.warning('The edit was not saved', {
        detail: 'The document is no longer in the result'
      });
      cancelEdit();
      return;
    }
    const originalValue = valueAtPath(documentAt(resultValue.peek(), position), opened.fieldPath);

    // Optimistic; the editor stays open until the write answers, so a refusal keeps the value.
    setSuppressViewReset(true);
    const keyAfterEdit = updateResultValue(opened, editInfo.newValue, editInfo.valueType);
    const sent = editingState.peek();

    // The edit reached here past its confirm, so a protected target sends the digest.
    const confirmed = destructiveOps.length > 0;

    isSaving.set(true);
    try {
      const code = generateFieldUpdateCode(
        coll,
        editInfo.documentId,
        editInfo.fieldPath,
        editInfo.newValue,
        editInfo.valueType
      );
      const result = await executeGeneratedMutation.run({
        connectionId: target.connectionId,
        dbName: target.dbName,
        configRevision: target.configRevision,
        code,
        confirmed
      });
      if (!result.success) throw new Error(result.error || 'Update failed');
      // Matched nothing: the document is gone or its `_id` changed.
      if (matchedNothing(result.result)) throw new Error('No document matched the _id');
      const open = editingState.peek();
      if (open !== null && open.path === sent?.path && anchor === opened) {
        // A change made during the confirm stays open, from the saved value.
        if (asked && (open.value !== asked.value || open.currentType !== asked.currentType)) {
          editingState.set({
            ...open,
            originalValue: asked.value,
            originalType: asked.currentType
          });
        } else {
          cancelEdit();
        }
      }
      ctx.deps.toast.success('Saved');
      trackEvent('document:edited', { provider: 'mongodb', mode: 'inline_saved' });
    } catch (err) {
      setSuppressViewReset(true);
      updateResultValue(opened, originalValue, undefined, keyAfterEdit);
      const message = (err as Error).message;
      // Under the field if the editor is open, else a toast.
      const open = editingState.peek();
      if (open !== null && open.path === sent?.path && anchor === opened) {
        editingState.set({ ...open, writeError: message });
      } else {
        ctx.deps.toast.error('Failed to save', { detail: message });
      }
    } finally {
      isSaving.set(false);
    }
  }

  /** A sliver panel draws no result, so an open edit cancels with a toast. */
  function cancelHidden(): void {
    if (!editingState.peek() || isSaving.peek()) return;
    cancelEdit();
    ctx.deps.toast.info('The edit was cancelled', {
      detail: 'The result panel is too small to show it. Nothing was saved.'
    });
  }

  // A new result closes an open editor: its cell may now hold another document.
  ctx.effect(() => {
    const current = generation.value;
    if (anchor && anchor.generation !== current) {
      // A write in flight reports its own outcome.
      const writing = isSaving.peek();
      cancelEdit();
      if (!writing) ctx.deps.toast.info('The edit was not saved', { detail: RESULT_CHANGED });
    }
  });

  return {
    editingState,
    isSaving,
    editRefusal,
    handleValueEdit,
    updateEditValue,
    updateEditType,
    cancelEdit,
    cancelHidden,
    growEdit,
    attention,
    handleSaveAndClose
  };
}
