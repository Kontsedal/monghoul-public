/**
 * The ResultViewer hub: reads, pagination, fullscreen and tips. Menu actions, inline edit, writes,
 * the preview drawer and view selection live in the `resultViewer.*.ts` modules beside it.
 */

import {
  type CtrlApi,
  computed,
  defineController,
  type ReadSignal,
  signal
} from '@kontsedal/olas-core';
import { trpcMutation } from '@renderer/data/mutations';
import { addQueryTab as addQueryTabWrite } from '@renderer/data/writes/tabs';
import { supportsEditing } from '@renderer/results/values/resultTypes';
import type { QueryTab, ResultFullscreenMode } from '@shared/types';
import { EXPORT_BUTTON_HIDDEN_TEXT } from './components/exportResultDropdown/exportResultDropdown.controller';
import { createDocumentSelection } from './documentSelection';
import { createResultActions } from './resultViewer.actions';
import { paginationOf } from './resultViewer.count';
import { createResultViewerDocumentActions } from './resultViewer.documentActions';
import {
  type ExportMenuOf,
  NO_RESULT_TO_EXPORT_TEXT,
  openExportFromCommand
} from './resultViewer.exportAction';
import { createResultViewerInlineEdit } from './resultViewer.inlineEdit';
import { createResultViewerPreviewDrawer } from './resultViewer.previewDrawer';
import { createResultViewerStagedApply } from './resultViewer.stagedApply';
import { createResultViewerStaging } from './resultViewer.staging';
import { createResultViewerViewSelection } from './resultViewer.viewSelection';

/** Input shape for the pushed `addQueryTab` command — generated tabs never pass `allowAutorun`. */
export type ResultViewerAddQueryTabInput = {
  connectionId: string;
  dbName: string;
  code: string;
  title: string;
  insertAfterTabId: string;
};

/** Its home is `resultViewer.writes.ts`; the controller's tests import it from here. */
export type { ResultTabCacheUpdater } from './resultViewer.writes';

/** The delete confirm payload — the bridge assembles `DeleteConfirmDetails` JSX from it. */
export type ConfirmDeleteRequest = {
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  tertiaryLabel: string;
  idPreviews: string[];
  remaining: number;
  isProtected: boolean;
  onTertiary: () => void;
};

export interface ResultViewerControllerProps {
  /** Handed down as a signal, so edits and new results propagate. */
  tab: ReadSignal<QueryTab>;
  /**
   * Handed down: this child is built before the body loads, so seeds read the first non-null
   * record.
   */
  record: ReadSignal<QueryTab | null>;
  /** The reactive fullscreen mode — the query member owns it (survives a cross-panel move). */
  resultFullscreen: ReadSignal<ResultFullscreenMode | null>;
  /** The query member's fullscreen setter (stable) — the header button + escape-exit command. */
  onResultFullscreenChange: (mode: ResultFullscreenMode | null) => void;
}

import { profileMissing } from '@renderer/data/queries/connections/providerProfiles';
import { UNAVAILABLE } from '@renderer/workspace/providers/runSubmissions';
import { editingEnumValuesOf } from './display/resultViewer.enumValues';
import { createResultLayout } from './display/resultViewer.layout';
import { createConnectionReads, createResultReads } from './display/resultViewer.reads';
import { createResultRuns, tickExecElapsed } from './display/resultViewer.run';
import { showResultTips } from './display/resultViewer.tips';
import { createReferenceLinks } from './resultViewer.references';
import { offersWrites } from './resultViewer.source';
import { createResultViewerViews } from './resultViewer.views';
import { createResultViewerWrites, documentAsRead } from './resultViewer.writes';

export const resultViewerController = defineController(
  (ctx, props: ResultViewerControllerProps) => {
    /** The full projection the view reads (empty `QueryTab` while null) — a `ReadSignal`. */
    const tab = props.tab;
    /** The nullable record — the lazy-seed source below. */
    const record = props.record;
    /** The fullscreen mode the query member owns. */
    const resultFullscreen = props.resultFullscreen;

    const { profiles, connectionName, dbSchemas } = createConnectionReads(ctx, tab);

    // The one pushed command: the delete confirm needs JSX details, which the bridge assembles.
    const confirmDeleteCmd = signal<((req: ConfirmDeleteRequest) => Promise<boolean>) | null>(null);

    const currentPage = signal(1);
    /** Seeded lazily from the first loaded record (see the seed effect) — NOT construction. */
    const pageSize = signal(50);
    const isLoadingMore = signal(false);
    const execElapsed = signal('');

    // Preview drawer — seeded lazily from the first loaded record (see the seed effect).
    const drawer = createResultViewerPreviewDrawer(ctx, { tabId: () => tab.peek().id });

    /** One-shot latch for the pageSize / preview-drawer seed (fires on first loaded record). */
    let seededFromRecord = false;

    const {
      resultValue,
      resultError,
      resultHasMore,
      resultExecuting,
      resultStartedAt,
      collectionName,
      initialTreeConfig,
      generation,
      writeAuthority,
      readTarget
    } = createResultReads(tab, profiles);
    /** Shared by the table and the tree; a new result clears it. */
    const selection = createDocumentSelection();
    ctx.effect(() => {
      void generation.value;
      selection.clear();
    });

    /**
     * Which view shows (`resultViewer.viewSelection.ts`). `setSuppressViewReset` hides an
     * optimistic patch.
     */
    const {
      currentView,
      resultType,
      supportedViews,
      defaultResultView,
      handleViewChange,
      handleSetDefaultResultView,
      setSuppressViewReset
    } = createResultViewerViewSelection(ctx, { tab, resultValue, resultError, currentPage });

    const showResultHeader = computed(
      () =>
        ctx.deps.features.isVisible('resultHeader') &&
        (ctx.deps.features.isVisible('resultHeader.stats') ||
          ctx.deps.features.isVisible('resultHeader.viewSwitch') ||
          ctx.deps.features.isVisible('resultHeader.export') ||
          ctx.deps.features.isVisible('resultHeader.fullscreen') ||
          ctx.deps.features.isVisible('resultHeader.loadMore'))
    );

    const pagination = computed(() =>
      paginationOf(
        resultValue.value,
        resultType.value,
        tab.value?.result?.explainStats?.nReturned,
        pageSize.value
      )
    );
    const documentCount = computed(() => pagination.value.documentCount);
    const totalPages = computed(() => pagination.value.totalPages);

    const isEditable = computed(() => supportsEditing(resultType.value) && !!collectionName.value);

    const isWindowFullscreen = computed(() => resultFullscreen.value === 'window');
    const isFullscreen = computed(
      () => isWindowFullscreen.value || resultFullscreen.value === 'tab'
    );

    const layout = createResultLayout(ctx, { tabId: () => tab.peek().id, currentPage, pageSize });
    // The generated write and the result-cache sink (`resultViewer.writes.ts`).
    const { executeGeneratedMutation, applyResultPatch } = createResultViewerWrites(ctx, { tab });
    const saveChartConfigMutation = trpcMutation(ctx, ctx.deps.trpc.tab.saveChartConfig, {
      name: 'tab.saveChartConfig',
      errorFallback: 'Unknown error',
      errorPrefix: 'Failed to save chart config'
    });
    /**
     * The generated helper tabs never pass `allowAutorun`, so a generated delete cannot run itself.
     */
    const addQueryTab = (input: ResultViewerAddQueryTabInput): void => {
      void addQueryTabWrite(ctx.deps.trpc, input).catch(() => {});
    };
    /** A gone profile gets no helper tab. */
    const gone = (connectionId: string) => profileMissing(profiles.peek(), connectionId);
    const liveAddQueryTab: typeof addQueryTab = (input) => {
      if (gone(input.connectionId)) {
        ctx.deps.toast.error('The tab was not opened', { detail: UNAVAILABLE });
        return;
      }
      addQueryTab(input);
    };

    // Following a reference out of the result (`resultViewer.references.ts`). A reference is read
    // where the rows came from.
    const referenceLinks = createReferenceLinks(ctx, {
      connectionId: computed(() => {
        const at = readTarget.value.connectionId;
        return profileMissing(profiles.value, at) ? undefined : at;
      }),
      dbName: computed(() => readTarget.value.dbName),
      collectionName,
      tabId: () => tab.peek().id,
      addQueryTab
    });

    /** Staged edits, which both write paths ask first. */
    const staging = createResultViewerStaging(ctx, {
      tabId: () => tab.peek().id,
      resultValue,
      generation,
      writeAuthority
    });

    /** The document edit state, the optimistic patch and the save flow. */
    const inlineEdit = createResultViewerInlineEdit(ctx, {
      resultValue,
      resultType,
      generation,
      writeAuthority,
      applyResultPatch,
      setSuppressViewReset,
      executeGeneratedMutation,
      staging
    });

    const editingEnumValues = editingEnumValuesOf({
      editingState: inlineEdit.editingState,
      collectionName,
      dbSchemas
    });

    const { handleLoadMore, runQuery } = createResultRuns(ctx, {
      tabId: () => tab.peek().id,
      isLoadingMore
    });

    const documentActions = createResultViewerDocumentActions(ctx, {
      tabId: () => tab.peek().id,
      writeAuthority,
      readTarget,
      generation,
      collectionName,
      selection,
      addQueryTab: liveAddQueryTab,
      setSuppressViewReset,
      applyResultPatch,
      confirmDeleteCmd,
      executeGeneratedMutation,
      saveChartConfigMutation,
      staging
    });
    // Review and Apply of the staged edits: one generated script to the draft's source.
    const stagedApply = createResultViewerStagedApply(ctx, {
      tabId: () => tab.peek().id,
      staging,
      generation,
      writeAuthority,
      applyResultPatch,
      setSuppressViewReset,
      executeGeneratedMutation,
      selection
    });

    /** Every result menu's actions through one dispatch that rechecks the target. */
    const resultActions = createResultActions({
      generation,
      resultValue,
      collectionName,
      writeAuthority,
      offersWrites: computed(() => offersWrites(tab.value?.result)),
      selection,
      editRefusal: inlineEdit.editRefusal,
      copyText: documentActions.copyText,
      toast: ctx.deps.toast,
      openDiff: (documents) => ctx.deps.modals.openRegistry('document-diff', { documents }),
      // Built below with the views; read only when a menu draws or runs.
      exportMenu: () => exportMenuOf(),
      documentRefusal: staging.documentRefusal,
      // Revert Field Change, Undo Document Deletion, Review Changes, Copy Draft, Discard Changes.
      staged: { staging, apply: stagedApply },
      handlers: {
        handleValueEdit: inlineEdit.handleValueEdit,
        handleEditField: documentActions.handleEditField,
        handleFilterByValue: documentActions.handleFilterByValue,
        handleUnsetField: documentActions.handleUnsetField,
        handleUnsetFieldAll: documentActions.handleUnsetFieldAll,
        handleCloneDocument: documentActions.handleCloneDocument,
        handleInsertDocument: documentActions.handleInsertDocument,
        handleEditDocument: documentActions.handleEditDocument,
        handleDeleteDocument: documentActions.handleDeleteDocument,
        handleDeleteDocuments: documentActions.handleDeleteDocuments
      }
    });

    // Escape exits window fullscreen. The decision is here; the DOM read is in the bridge.
    function handleEscapeExitFullscreen(isInputFocused: boolean): void {
      if (resultFullscreen.peek() !== 'window') return;
      if (!isInputFocused && inlineEdit.editingState.peek() === null)
        props.onResultFullscreenChange(null);
    }

    // Seed page size and drawer from the first loaded record, not construction: the child is built
    // before the body loads. Both controls render only with a result, so a user change is safe.
    ctx.effect(() => {
      const r = record.value;
      if (!r || seededFromRecord) return;
      seededFromRecord = true;
      pageSize.set(r.pageSize ?? 50);
      drawer.seed(r.previewDrawer);
    });

    showResultTips(ctx, { currentView, resultValue, resultHasMore, isFullscreen });
    tickExecElapsed(ctx, {
      executing: resultExecuting,
      startedAt: resultStartedAt,
      execElapsed
    });

    // The four view children live in `resultViewer.views.ts`.
    const { isSmall, views, exportDropdown, isCurrentTab, planHistory } = createResultViewerViews(
      ctx,
      {
        currentView,
        supportedViews,
        resultValue,
        shownValue: staging.shownValue,
        resultError,
        currentPage,
        pageSize,
        initialTreeConfig,
        tab,
        showResultHeader,
        selection
      }
    );

    /** The header's export menu, or why there is none. */
    const exportMenuOf: ExportMenuOf = () =>
      exportDropdown.peek() ??
      (tab.peek()?.result?.value ? EXPORT_BUTTON_HIDDEN_TEXT : NO_RESULT_TO_EXPORT_TEXT);
    // Ctrl+K's Export results of this tab.
    ctx.on(ctx.deps.events.exportResultHotkey, ({ tabId }) => {
      if (tabId === tab.peek()?.id) openExportFromCommand(exportMenuOf, ctx.deps.toast);
    });

    return {
      // Pushed-input setters (the bridge writes these).
      /** Held only as the table member's construction seed; the bridge pushes the live value. */
      setIsSmall: (value: boolean) => isSmall.set(value),
      views,
      /** `null` whenever the export button is not rendered. */
      exportDropdown,
      /** The window's current tab is this viewer's: it takes the `result.*` commands. */
      isCurrentTab,
      /** The tab's plan history, once an Explain view showed. */
      planHistory,
      /** The reference links and their peek; `ReferenceLinksProvider` reads it directly. */
      referenceLinks,
      setConfirmDelete: (fn: ((req: ConfirmDeleteRequest) => Promise<boolean>) | null) =>
        confirmDeleteCmd.set(fn),

      // Reactive record + fullscreen handed down from the query member (the view reads these).
      resultFullscreen,
      onResultFullscreenChange: props.onResultFullscreenChange,

      // State / computeds the view reads (via the bridge's `use()`).
      tab,
      resultType,
      supportedViews,
      showResultHeader,
      documentCount,
      totalPages,
      collectionName,
      isEditable,
      currentView,
      currentPage,
      pageSize,
      isLoadingMore,
      isFullscreen,
      isWindowFullscreen,
      editingState: inlineEdit.editingState,
      isSaving: inlineEdit.isSaving,
      editingEnumValues,
      initialTreeConfig,
      previewOpen: drawer.previewOpen,
      previewWidth: drawer.previewWidth,
      // The drawer shows the document as read, as Copy does: a staged value is not written.
      previewDoc: computed(() => documentAsRead(resultValue.value, drawer.previewDoc.value)),
      previewDocIndex: drawer.previewDocIndex,
      defaultResultView,
      execElapsed,
      connectionName,
      /** The result's generation: a view closes its open menu when it changes. */
      resultGeneration: generation,
      /** Where a document write goes now, or why it cannot. */
      writeAuthority,
      /** The viewer's one selection, which the table and the tree share. */
      selection,
      /** The result menus and the selection bar's actions (`resultViewer.actions.ts`). */
      resultActions,
      /** The staged edits: the draft, its count, its strip's actions and the editor's word. */
      staging,
      /** The result with the draft over it: the table and the tree read it. */
      shownValue: staging.shownValue,
      /** Review, Apply, Stop and the last apply's outcome line. */
      stagedApply,

      // Handlers / commands.
      onViewChange: handleViewChange,
      onPageChange: layout.handlePageChange,
      onPageSizeChange: layout.handlePageSizeChange,
      onLoadMore: handleLoadMore,
      onRunQuery: runQuery,
      onValueEdit: inlineEdit.handleValueEdit,
      onEditTypeChange: inlineEdit.updateEditType,
      onEditValueChange: inlineEdit.updateEditValue,
      onSaveAndClose: inlineEdit.handleSaveAndClose,
      onCancelEdit: inlineEdit.cancelEdit,
      /** The panel was dragged to a sliver with an edit open: it cancels, with a toast. */
      onEditHidden: inlineEdit.cancelHidden,
      /** Alt+Enter or a paste of several lines grows a String into the text box. */
      onEditGrow: inlineEdit.growEdit,
      /** Counts the asks for a look at the open edit: its toolbar flashes. */
      editAttention: inlineEdit.attention,
      onCopyKey: documentActions.handleCopyKey,
      onCopyValue: documentActions.handleCopyValue,
      /** Every result copy: the clipboard, then a toast for either outcome. */
      copyText: documentActions.copyText,
      /** Why a cell path cannot be edited now, or `undefined` (the menus' reason). */
      editRefusal: inlineEdit.editRefusal,
      onEditDocument: documentActions.handleEditDocument,
      onEditField: documentActions.handleEditField,
      onDeleteDocument: documentActions.handleDeleteDocument,
      onDeleteDocuments: documentActions.handleDeleteDocuments,
      onInsertDocument: documentActions.handleInsertDocument,
      onFilterByValue: documentActions.handleFilterByValue,
      onUnsetField: documentActions.handleUnsetField,
      onUnsetFieldAll: documentActions.handleUnsetFieldAll,
      onCloneDocument: documentActions.handleCloneDocument,
      onChartConfigSave: documentActions.handleChartConfigSave,
      onPinnedColumnsChange: layout.handlePinnedColumnsChange,
      onTableConfigChange: layout.handleTableConfigChange,
      onTreeConfigChange: layout.handleTreeConfigChange,
      onTogglePreview: drawer.handleTogglePreview,
      onPreviewWidthChange: drawer.handlePreviewWidthChange,
      onFocusedDocChange: drawer.handleFocusedDocChange,
      onSetDefaultResultView: handleSetDefaultResultView,
      handleEscapeExitFullscreen
    };
  }
);

export type ResultViewerApi = CtrlApi<typeof resultViewerController>;
