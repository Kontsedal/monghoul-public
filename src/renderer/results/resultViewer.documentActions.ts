/**
 * The ResultViewer's document actions: everything the row and cell menu invokes, plus the
 * chart-config save. Each turns a menu click into a generated statement, runs it through
 * `tab.executeGenerated` or opens it in a tab, and patches the result cache.
 *
 * A write and a generated tab go to the result's source (`resultViewer.source.ts`): the profile and
 * database the rows came from, at the revision they were read at. A handler that cannot write says
 * why in a toast, because a keyboard path (Mod+E) has no menu. A write that names one document
 * needs its `_id`; a bulk delete needs every one.
 *
 * `runDeleteFlow` serves single and bulk deletes: it confirms (with an id preview capped at
 * `ID_PREVIEW_LIMIT`), checks that the result and its write target did not change during the
 * dialog, snapshots and patches the result optimistically, and restores the snapshot if the server
 * refuses. A write-protected connection gets the extra confirm.
 */

import type { Ctx, ReadSignal } from '@kontsedal/olas-core';
import {
  generateBulkDeleteCode,
  generateCloneDocumentCode,
  generateDeleteCode,
  generateFieldEditCode,
  generateFilterByValueCode,
  generateInsertCode,
  generateUnsetFieldAllCode,
  generateUnsetFieldCode,
  generateUpdateCode
} from '@renderer/results/values/documentCodegen';
import { formatIdForDisplay } from '@renderer/results/values/idDisplay';
import { countBucket, trackEvent } from '@renderer/utils/telemetry';
import { checkWriteProtection } from '@renderer/utils/writeProtection';
import type { ChartConfig, ExactTypeMark } from '@shared/types';
import type { DocumentSelectionState } from './documentSelection';
import type { ConfirmDeleteRequest, ResultViewerAddQueryTabInput } from './resultViewer.controller';
import {
  hasDocumentId,
  NO_COLLECTION,
  NO_DOCUMENT_ID,
  RESULT_CHANGED,
  resultGeneration,
  SELECTION_WITHOUT_ID,
  stableIdKey,
  type WriteAuthority
} from './resultViewer.source';
import type { ResultViewerStaging } from './resultViewer.staging';
import {
  type GeneratedWrite,
  type ResultTabCacheUpdater,
  removeDocuments
} from './resultViewer.writes';

/**
 * How many `_id`s the delete confirmation lists before it summarises the rest.
 *
 * Declared here, not in the controller: a value import back into the controller would close a
 * RUNTIME import cycle between these two modules, and then which of them finished evaluating
 * first would matter for the sake of one number. The only reader is `runDeleteFlow` below.
 */
const ID_PREVIEW_LIMIT = 5;

/**
 * The controller's own state these handlers read. Explicit rather than `ctx`-shaped: the list
 * is the coupling, and it should be visible how narrow (or not) it is.
 */
export interface ResultViewerDocumentActionsCollaborators {
  /** The tab's ID: generated tabs open after it. */
  tabId: () => string;
  /** Where a write goes now, or why it cannot (`resultViewer.source.ts`). */
  writeAuthority: ReadSignal<WriteAuthority>;
  /** Where a read the result offers goes: the source, else the tab's target. */
  readTarget: ReadSignal<{ connectionId: string; dbName: string }>;
  /** The result's generation (`resultGeneration`). */
  generation: ReadSignal<string>;
  collectionName: ReadSignal<string | undefined>;
  /** The viewer's selection: a delete moves it, a rollback clears it. */
  selection: DocumentSelectionState;
  /** The controller's own one-arg wrapper over the shared `addQueryTab` write. */
  addQueryTab: (input: ResultViewerAddQueryTabInput) => void;
  applyResultPatch: (updater: ResultTabCacheUpdater) => void;
  /** A setter, not the value: the controller holds it as a plain `let` and the moved code
   *  writes it (skip the view-reset effect an optimistic patch fires). */
  setSuppressViewReset: (next: boolean) => void;
  confirmDeleteCmd: ReadSignal<((req: ConfirmDeleteRequest) => Promise<boolean>) | null>;
  executeGeneratedMutation: {
    run: (vars: GeneratedWrite) => Promise<{ success: boolean; error?: string }>;
  };
  saveChartConfigMutation: {
    run: (vars: { tabId: string; chartConfig: ChartConfig }) => Promise<unknown>;
  };
  /**
   * The staged edits (`resultViewer.staging.ts`): while they stage, a delete marks the documents
   * in the draft with no confirm and no write, and a document with staged changes opens no
   * generated edit tab. Absent: every delete writes.
   */
  staging?: Pick<ResultViewerStaging, 'stages' | 'stageDeletes' | 'documentRefusal'>;
}

export function createResultViewerDocumentActions(
  ctx: Ctx,
  collaborators: ResultViewerDocumentActionsCollaborators
) {
  const {
    tabId,
    writeAuthority,
    readTarget,
    generation,
    collectionName,
    selection,
    addQueryTab,
    setSuppressViewReset,
    applyResultPatch,
    confirmDeleteCmd,
    executeGeneratedMutation,
    saveChartConfigMutation,
    staging
  } = collaborators;

  /** Every result copy: the clipboard, then a toast for either outcome. */
  async function copyText(text: string, success: string): Promise<void> {
    try {
      await ctx.deps.clipboard.writeText(text);
      ctx.deps.toast.success(success);
    } catch {
      ctx.deps.toast.error('Failed to copy to clipboard');
    }
  }
  const handleCopyKey = (key: string) => copyText(key, 'Key copied to clipboard');
  const handleCopyValue = (value: string) => copyText(value, 'Value copied to clipboard');

  /** The target of a write `verb` names, or `undefined` after a toast that says why not. */
  function writeTargetFor(verb: string, documents?: readonly Record<string, unknown>[]) {
    const authority = writeAuthority.peek();
    if (!authority.ok) {
      ctx.deps.toast.warning(`Cannot ${verb}`, { detail: authority.reason });
      return undefined;
    }
    if (documents && !documents.every(hasDocumentId)) {
      ctx.deps.toast.warning(`Cannot ${verb}`, {
        detail: documents.length > 1 ? SELECTION_WITHOUT_ID : NO_DOCUMENT_ID
      });
      return undefined;
    }
    return authority.target;
  }

  /** Open generated code in a new tab on `target`. */
  function openGenerated(
    target: { connectionId: string; dbName: string },
    code: string,
    title: string
  ) {
    addQueryTab({
      connectionId: target.connectionId,
      dbName: target.dbName,
      code,
      title,
      insertAfterTabId: tabId()
    });
  }

  /**
   * The target of a generated edit tab of `document`, or `undefined` after a toast: a document
   * the draft changes or deletes opens none, because the tab's code would not hold the draft.
   */
  function editTargetFor(verb: string, document: Record<string, unknown>) {
    const staged = staging?.documentRefusal(document);
    if (staged) {
      ctx.deps.toast.warning(`Cannot ${verb}`, { detail: staged });
      return undefined;
    }
    return writeTargetFor(verb, [document]);
  }

  function handleEditDocument(_documentIndex: number, document: Record<string, unknown>): void {
    const target = editTargetFor('edit', document);
    if (!target) return;
    openGenerated(target, generateUpdateCode(target.collectionName, document), 'Edit Document');
    // STARTED, not done: this opens a tab holding generated code the user still has to run.
    trackEvent('document:edited', { provider: 'mongodb', mode: 'tab_started' });
  }
  function handleEditField(
    document: Record<string, unknown>,
    fieldPath: string,
    fieldValue: unknown
  ): void {
    const target = editTargetFor('edit', document);
    if (!target) return;
    openGenerated(
      target,
      generateFieldEditCode(target.collectionName, document, fieldPath, fieldValue),
      `Edit ${fieldPath}`
    );
  }

  /**
   * Why a flow cannot go on after its confirm, or `undefined`: a new result is shown, or the
   * result can no longer be written. The generation names the source, and the source names the
   * target and its revision.
   */
  function staleReason(started: { generation: string }): string | undefined {
    if (generation.peek() !== started.generation) return RESULT_CHANGED;
    const authority = writeAuthority.peek();
    return authority.ok ? undefined : authority.reason;
  }

  async function runDeleteFlow(
    documents: Record<string, unknown>[]
  ): Promise<{ deleted: boolean }> {
    if (documents.length === 0) return { deleted: false };
    const target = writeTargetFor('delete', documents);
    if (!target) return { deleted: false };
    // Stage edits: the documents are marked in the draft, with no confirm (a review replaces it),
    // no write and no cache patch. `deleted` then says the documents left the selection's work.
    if (staging?.stages()) {
      const refused = staging.stageDeletes(documents);
      if (refused === null) return { deleted: true };
      ctx.deps.toast.warning('Cannot delete', { detail: refused });
      return { deleted: false };
    }
    const started = { generation: generation.peek() };
    const coll = target.collectionName;

    const isBulk = documents.length > 1;
    const code = isBulk
      ? generateBulkDeleteCode(coll, documents)
      : generateDeleteCode(coll, documents[0]!);

    const openInTab = () => {
      openGenerated(
        target,
        code,
        isBulk ? `Delete ${documents.length} Documents` : 'Delete Document'
      );
    };

    const idPreviews = documents
      .slice(0, ID_PREVIEW_LIMIT)
      .map((d) => formatIdForDisplay(d['_id']));
    const remaining = documents.length - idPreviews.length;
    const isProtected =
      checkWriteProtection(target.writeProtection, target.dbName, code).length > 0;

    const confirmed =
      (await confirmDeleteCmd.peek()?.({
        title: isBulk ? `Delete ${documents.length} documents?` : 'Delete document?',
        message: isBulk
          ? `This will permanently delete ${documents.length} documents from "${coll}". This cannot be undone.`
          : `This will permanently delete the document from "${coll}". This cannot be undone.`,
        confirmLabel: isBulk ? `Delete ${documents.length}` : 'Delete',
        cancelLabel: 'Cancel',
        tertiaryLabel: 'Edit as query',
        idPreviews,
        remaining,
        isProtected,
        onTertiary: openInTab
      })) ?? false;

    if (!confirmed) return { deleted: false };
    // The dialog awaited: a run, or a change of the connection, may have landed meanwhile.
    const stale = staleReason(started);
    if (stale) {
      ctx.deps.toast.warning('Nothing was deleted', { detail: stale });
      return { deleted: false };
    }

    const deletedKeys = new Set(documents.map((d) => stableIdKey(d['_id'])));
    let restoreSnapshot: unknown[] | null = null;
    let restoreMarks: ExactTypeMark[] | undefined;
    /** The old positions of the documents that stay, when the patch removed any. */
    let kept: number[] | null = null;

    // Match the inline-edit flow: skip the view-reset effect the result.value change fires.
    setSuppressViewReset(true);
    applyResultPatch((oldTab) => {
      // The exact types move with their documents (`removeDocuments`).
      const removed = removeDocuments(oldTab, deletedKeys);
      if (!removed) return oldTab;
      restoreSnapshot = removed.original;
      restoreMarks = removed.marks;
      kept = removed.kept;
      return removed.tab;
    });
    // The selected rows that stay move with their documents.
    if (kept) selection.retain(kept);

    try {
      const result = await executeGeneratedMutation.run({
        connectionId: target.connectionId,
        dbName: target.dbName,
        configRevision: target.configRevision,
        code,
        confirmed: true
      });
      if (!result.success) throw new Error(result.error || 'Delete failed');
      ctx.deps.toast.success(isBulk ? `Deleted ${documents.length} documents` : 'Deleted document');
      // After the server accepted it. A delete the user confirmed and the server refused is not
      // a delete, and the optimistic patch above has already been rolled back by then.
      trackEvent('document:deleted', {
        provider: 'mongodb',
        count_bucket: countBucket(documents.length)
      });
      return { deleted: true };
    } catch (err) {
      if (restoreSnapshot) {
        const snapshot = restoreSnapshot;
        let restored = false;
        setSuppressViewReset(true);
        applyResultPatch((oldTab) => {
          if (oldTab?.type !== 'query') return oldTab;
          // A run that landed meanwhile owns the cache: its rows are not the snapshot's.
          if (resultGeneration(oldTab.result) !== started.generation) return oldTab;
          restored = true;
          return {
            ...oldTab,
            result: {
              ...oldTab.result,
              value: snapshot,
              ...(restoreMarks ? { exactTypes: restoreMarks } : {})
            }
          };
        });
        // The positions changed twice: the selection the patch moved no longer fits.
        if (restored) selection.clear();
      }
      ctx.deps.toast.error('Failed to delete', { detail: (err as Error).message });
      return { deleted: false };
    }
  }

  const handleDeleteDocument = (_documentIndex: number, document: Record<string, unknown>) =>
    runDeleteFlow([document]);
  const handleDeleteDocuments = (documents: Record<string, unknown>[]) => runDeleteFlow(documents);

  function handleInsertDocument(_documentIndex: number, document: Record<string, unknown>): void {
    const target = writeTargetFor('insert');
    if (!target) return;
    openGenerated(target, generateInsertCode(target.collectionName, document), 'Insert Document');
  }
  function handleFilterByValue(fieldPath: string, value: unknown): void {
    const coll = collectionName.peek();
    if (!coll) {
      ctx.deps.toast.warning('Cannot filter', { detail: NO_COLLECTION });
      return;
    }
    openGenerated(
      readTarget.peek(),
      generateFilterByValueCode(coll, fieldPath, value),
      `Filter by ${fieldPath}`
    );
  }
  function handleUnsetField(document: Record<string, unknown>, fieldPath: string): void {
    const target = editTargetFor('unset', document);
    if (!target) return;
    openGenerated(
      target,
      generateUnsetFieldCode(target.collectionName, document, fieldPath),
      `Unset ${fieldPath}`
    );
  }
  function handleUnsetFieldAll(fieldPath: string): void {
    const target = writeTargetFor('unset');
    if (!target) return;
    openGenerated(
      target,
      generateUnsetFieldAllCode(target.collectionName, fieldPath),
      `Unset ${fieldPath} (all docs)`
    );
  }
  function handleCloneDocument(_documentIndex: number, document: Record<string, unknown>): void {
    const target = writeTargetFor('clone');
    if (!target) return;
    openGenerated(
      target,
      generateCloneDocumentCode(target.collectionName, document),
      'Clone Document'
    );
  }

  function handleChartConfigSave(config: ChartConfig): void {
    saveChartConfigMutation.run({ tabId: tabId(), chartConfig: config }).catch(() => {});
    ctx.deps.tips.show('chart-created');
  }
  return {
    copyText,
    handleCopyKey,
    handleCopyValue,
    handleEditDocument,
    handleEditField,
    handleDeleteDocument,
    handleDeleteDocuments,
    handleInsertDocument,
    handleFilterByValue,
    handleUnsetField,
    handleUnsetFieldAll,
    handleCloneDocument,
    handleChartConfigSave
  };
}
