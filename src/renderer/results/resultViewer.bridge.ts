/**
 * Unwraps `resultViewerController`'s signals into the plain-value `ResultViewerController` and
 * keeps the React-only work here, pushed in as commands:
 *
 * - `confirmDelete` builds JSX details for React's `useConfirm`; `deps.confirm` takes strings only.
 * - The Escape listener reads `document.activeElement`; the controller decides what Escape does.
 * - `needsTitleBarTopPadding` and `tabFullscreenTarget` pass through.
 *
 * `tab` and the fullscreen values are read off the child api, because the controller is a
 * `ctx.child` of the query member.
 *
 * `ResultViewerView` is memoised and gets one controller object, so every value, command and
 * pass-through must be in the `useMemo` array; `resultViewer.bridge.client.test.tsx` fails when one is
 * dropped.
 */

import { useValue } from '@kontsedal/olas-react';
import { useConfirm } from '@renderer/features/modals/prompts/confirmModal';
import { useWindowIsSmall } from '@renderer/hooks/useContainerWidth';
import { usePlatformInsets } from '@renderer/hooks/usePlatformInsets';
import type {
  ConfirmDeleteRequest,
  ResultViewerApi
} from '@renderer/results/resultViewer.controller';
import type { EditableType } from '@renderer/results/values/documentEdit';
import type { ViewType } from '@renderer/results/values/resultTypes';
import type { ChartConfig, TableConfig, TreeConfig } from '@shared/types';
import { createElement, useCallback, useEffect, useLayoutEffect, useMemo } from 'react';
import { DeleteConfirmDetails } from './components/deleteConfirmDetails';
import type { MongoEditApi } from './components/edit/mongoEditLayer';
import type { ResultViewerController, ResultViewerProps } from './resultViewer.view.types';

export function useResultViewerBridge(
  api: ResultViewerApi,
  props: Pick<ResultViewerProps, 'tabFullscreenTarget' | 'isSmall'>
): ResultViewerController {
  const { tabFullscreenTarget = null, isSmall = false } = props;

  // The record and fullscreen come off the child api — handed down from the query member. Read
  // FIRST so the derivations below can key off the live connection target.
  const tab = useValue(api.tab);
  const resultFullscreen = useValue(api.resultFullscreen);
  const onResultFullscreenChange = api.onResultFullscreenChange;

  const confirm = useConfirm();
  const { needsTitleBarTopPadding } = usePlatformInsets();
  const isWindowSmall = useWindowIsSmall(resultFullscreen === 'window');

  // Command: builds the JSX details and calls React `useConfirm` (`deps.confirm` is string-only).
  const confirmDelete = useCallback(
    (req: ConfirmDeleteRequest) =>
      confirm({
        title: req.title,
        message: req.message,
        details: createElement(DeleteConfirmDetails, {
          idPreviews: req.idPreviews,
          remaining: req.remaining,
          isProtected: req.isProtected
        }),
        confirmLabel: req.confirmLabel,
        cancelLabel: req.cancelLabel,
        variant: 'danger',
        tertiaryLabel: req.tertiaryLabel,
        onTertiary: req.onTertiary
      }),
    [confirm]
  );

  /**
   * The responsive gauge, pushed in a layout effect: `TableView`'s member reads `isSmall` as a
   * construction seed, so the value must be on the controller before a view switch builds it.
   * `TableView`'s own bridge pushes the live value after that.
   */
  useLayoutEffect(() => {
    api.setIsSmall(isSmall);
  }, [api, isSmall]);

  useEffect(() => {
    api.setConfirmDelete(confirmDelete);
  }, [api, confirmDelete]);

  // Escape exits window fullscreen: the DOM read is here, the decision is in the controller.
  useEffect(() => {
    if (resultFullscreen !== 'window') return;
    const handler = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const active = document.activeElement;
      const isInputFocused =
        active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement;
      api.handleEscapeExitFullscreen(isInputFocused);
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
    // `onResultFullscreenChange` is not a dependency: the exit goes through
    // `api.handleEscapeExitFullscreen`, so a change of the prop's identity must not re-bind the
    // window listener.
  }, [api, resultFullscreen]);

  const onViewChange = useCallback((view: ViewType) => api.onViewChange(view), [api]);
  const onPageChange = useCallback((page: number) => api.onPageChange(page), [api]);
  const onPageSizeChange = useCallback((size: number) => api.onPageSizeChange(size), [api]);
  const onLoadMore = useCallback((limit: number) => api.onLoadMore(limit), [api]);
  const onRunQuery = useCallback(() => api.onRunQuery(), [api]);
  const onValueEdit = useCallback(
    (path: string, value: unknown) => api.onValueEdit(path, value),
    [api]
  );
  const onEditTypeChange = useCallback((type: EditableType) => api.onEditTypeChange(type), [api]);
  const onEditValueChange = useCallback((val: unknown) => api.onEditValueChange(val), [api]);
  const onSaveAndClose = useCallback(() => {
    void api.onSaveAndClose();
  }, [api]);
  const onCancelEdit = useCallback(() => api.onCancelEdit(), [api]);
  const onEditHidden = useCallback(() => api.onEditHidden(), [api]);
  /**
   * MongoDB's value edit for the anchored editor's layer: the
   * signals themselves, so the layer subscribes to the edit and a keystroke draws only the layer.
   * Stable for the api, so the memoized views below do not draw again either.
   */
  const editLayer = useMemo<MongoEditApi>(
    () => ({
      editingState: api.editingState,
      isSaving: api.isSaving,
      enumValues: api.editingEnumValues,
      setValue: (value) => api.onEditValueChange(value),
      setType: (type) => api.onEditTypeChange(type),
      save: () => void api.onSaveAndClose(),
      cancel: () => api.onCancelEdit(),
      grow: () => api.onEditGrow(),
      attention: api.editAttention,
      commit: api.staging.commit
    }),
    [api]
  );
  const onEditDocument = useCallback(
    (docIndex: number, doc: Record<string, unknown>) => api.onEditDocument(docIndex, doc),
    [api]
  );
  const onChartConfigSave = useCallback(
    (config: ChartConfig) => api.onChartConfigSave(config),
    [api]
  );
  const onPinnedColumnsChange = useCallback(
    (columns: string[]) => api.onPinnedColumnsChange(columns),
    [api]
  );
  const onTableConfigChange = useCallback(
    (config: TableConfig) => api.onTableConfigChange(config),
    [api]
  );
  const onTreeConfigChange = useCallback(
    (config: TreeConfig) => api.onTreeConfigChange(config),
    [api]
  );
  const onTogglePreview = useCallback(() => api.onTogglePreview(), [api]);
  const onPreviewWidthChange = useCallback(
    (width: number) => api.onPreviewWidthChange(width),
    [api]
  );
  const onFocusedDocChange = useCallback(
    (doc: Record<string, unknown> | null, docIndex: number | null) =>
      api.onFocusedDocChange(doc, docIndex),
    [api]
  );
  const onSetDefaultResultView = useCallback(
    (view: string | null) => api.onSetDefaultResultView(view),
    [api]
  );

  const resultType = useValue(api.resultType);
  const supportedViews = useValue(api.supportedViews);
  const showResultHeader = useValue(api.showResultHeader);
  const documentCount = useValue(api.documentCount);
  const totalPages = useValue(api.totalPages);
  const collectionName = useValue(api.collectionName);
  const isEditable = useValue(api.isEditable);
  const currentView = useValue(api.currentView);
  /**
   * The current view's controller, read off the collection by MEMBERSHIP. There is at most one
   * member and its key IS the current view, so the view can hand this straight to whichever child
   * it renders; each child narrows it to its own api, sound because the factory keyed the member
   * on the same discriminant the caller switches on.
   */
  const viewApi = useValue(api.views.items, { select: (items) => items[0]?.api ?? null });
  /**
   * The header's export-dropdown child — `null` whenever the button is not rendered, which is the
   * same condition the header's JSX gate expresses.
   */
  const exportApi = useValue(api.exportDropdown);
  const currentPage = useValue(api.currentPage);
  const pageSize = useValue(api.pageSize);
  const isLoadingMore = useValue(api.isLoadingMore);
  const isFullscreen = useValue(api.isFullscreen);
  const isWindowFullscreen = useValue(api.isWindowFullscreen);
  const editingState = useValue(api.editingState);
  const isSaving = useValue(api.isSaving);
  const editingEnumValues = useValue(api.editingEnumValues);
  const initialTreeConfig = useValue(api.initialTreeConfig);
  const previewOpen = useValue(api.previewOpen);
  const previewWidth = useValue(api.previewWidth);
  const previewDoc = useValue(api.previewDoc);
  const previewDocIndex = useValue(api.previewDocIndex);
  const defaultResultView = useValue(api.defaultResultView);
  const execElapsed = useValue(api.execElapsed);
  const connectionName = useValue(api.connectionName);
  const resultGeneration = useValue(api.resultGeneration);
  const shownValue = useValue(api.shownValue);
  const draftMarks = useValue(api.staging.marks);
  const isCurrentTab = useValue(api.isCurrentTab);
  const planHistory = useValue(api.planHistory);

  return useMemo<ResultViewerController>(
    () => ({
      // Core
      tab,
      resultType,
      supportedViews,
      showResultHeader,
      documentCount,
      totalPages,
      collectionName,
      isEditable,

      // View state
      currentView,
      viewApi,
      exportApi,
      onViewChange,

      // Pagination
      currentPage,
      pageSize,
      onPageChange,
      onPageSizeChange,

      // Load more
      isLoadingMore,
      onLoadMore,
      onRunQuery,

      // Fullscreen
      resultFullscreen,
      onResultFullscreenChange,
      isFullscreen,
      isWindowFullscreen,
      isWindowSmall,
      tabFullscreenTarget,

      // Editing
      editingState,
      isSaving,
      editingEnumValues,
      onValueEdit,
      onEditTypeChange,
      onEditValueChange,
      onSaveAndClose,
      onCancelEdit,
      editLayer,
      onEditHidden,
      shownValue,
      staging: api.staging,
      stagedApply: api.stagedApply,
      draftMarks,

      // Context menu handlers
      onEditDocument,

      // Chart
      onChartConfigSave,

      // Table config
      onPinnedColumnsChange,
      onTableConfigChange,

      // Tree config
      initialTreeConfig,
      onTreeConfigChange,

      // Preview drawer
      previewOpen,
      previewWidth,
      previewDoc,
      previewDocIndex,
      onTogglePreview,
      onPreviewWidthChange,
      onFocusedDocChange,

      // Default view preference
      defaultResultView,
      onSetDefaultResultView,

      // Execution timer
      execElapsed,

      // Connection data for ExplainView
      connectionName,

      // The result menus: a stable object, and the generation they bind to
      resultActions: api.resultActions,
      resultGeneration,
      isCurrentTab,
      planHistory,

      // Platform
      needsTitleBarTopPadding,
      isSmall
    }),
    [
      api,
      tab,
      resultType,
      supportedViews,
      showResultHeader,
      documentCount,
      totalPages,
      collectionName,
      isEditable,
      currentView,
      viewApi,
      exportApi,
      onViewChange,
      currentPage,
      pageSize,
      onPageChange,
      onPageSizeChange,
      isLoadingMore,
      onLoadMore,
      onRunQuery,
      resultFullscreen,
      onResultFullscreenChange,
      isFullscreen,
      isWindowFullscreen,
      isWindowSmall,
      tabFullscreenTarget,
      editingState,
      isSaving,
      editingEnumValues,
      onValueEdit,
      onEditTypeChange,
      onEditValueChange,
      onSaveAndClose,
      onCancelEdit,
      editLayer,
      onEditHidden,
      shownValue,
      draftMarks,
      onEditDocument,
      onChartConfigSave,
      onPinnedColumnsChange,
      onTableConfigChange,
      initialTreeConfig,
      onTreeConfigChange,
      previewOpen,
      previewWidth,
      previewDoc,
      previewDocIndex,
      onTogglePreview,
      onPreviewWidthChange,
      onFocusedDocChange,
      defaultResultView,
      onSetDefaultResultView,
      execElapsed,
      connectionName,
      resultGeneration,
      isCurrentTab,
      planHistory,
      needsTitleBarTopPadding,
      isSmall
    ]
  );
}
