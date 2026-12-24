/**
 * Unwraps `logsModalController`'s signals into the plain-value controller the view expects, and
 * owns the two things that are genuinely React's:
 *
 * 1. **The splitter and the list's scroll element** — a DOM ref cannot live in a controller and a
 *    drag percentage has no business there. Both are created here and passed through under the
 *    keys the view already uses, which is also why `useVirtualizer` in the view needs no change.
 * 2. **The keyboard** — `useLogListKeys.ts`, shared with AI Activity. The DOM guards live there;
 *    the selection arithmetic is the controller's.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import { useQuery, useValue } from '@kontsedal/olas-react';
import type { logsModalController } from '@renderer/features/modals/system/logsModal/logsModal.controller';
import {
  getActivityTypeLabel,
  getStatusColor
} from '@renderer/features/modals/system/logsModal/logsModal.helpers';
import type { LogsModalController } from '@renderer/features/modals/system/logsModal/logsModal.types';
import { useContainerWidth } from '@renderer/hooks/useContainerWidth';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLogFilterGroups, useLogFilterValues } from './filters/useLogFilters';
import { useListScrollMemo } from './list/useListScrollMemo';
import { useLogListKeys } from './list/useLogListKeys';
import { loadErrorMessage } from './logsModalBlocks';
import { useLogActionGroup, useLogActionHandlers } from './useLogActions';

type Api = CtrlApi<typeof logsModalController>;

/** Below this width the list and the detail do not fit side by side. */
const NARROW_PX = 640;

/** Percentage of the modal width given to the log list. */
const DEFAULT_SPLIT_PERCENT = 42;

/** Static, so they are built once rather than per render. */
const HELPERS = { getStatusColor, getActivityTypeLabel };

export function useLogsModalBridge(api: Api): LogsModalController {
  const connectionOpts = useValue(api.connectionSelectOptions);
  const colorMap = useValue(api.connectionColors);

  const splitContainerRef = useRef<HTMLDivElement>(null);
  const listContainerRef = useRef<HTMLDivElement>(null);
  /**
   * The splitter starts where the user left it when this window comes back from under another
   * modal. Every change is written to the controller's `viewMemo`, the object
   * `coveredModalMemory` keeps.
   */
  const [splitPercent, setSplitPercentState] = useState(
    api.viewMemo.splitPercent ?? DEFAULT_SPLIT_PERCENT
  );
  const setSplitPercent = useCallback(
    (value: number) => {
      api.viewMemo.splitPercent = value;
      setSplitPercentState(value);
    },
    [api]
  );
  const split = useMemo(
    () => ({ splitPercent, setSplitPercent, splitContainerRef }),
    [splitPercent, setSplitPercent]
  );

  const hasAiActivity = useValue(api.hasAiActivity);

  /**
   * The narrow layout. 640 px is about 280 for the list and 320 for the detail with the
   * splitter at its bounds. happy-dom measures 0, which reads as wide.
   */
  const { isSmall, containerRef } = useContainerWidth(NARROW_PX);
  useEffect(() => api.setNarrow(isSmall), [api, isSmall]);
  const detailOpen = useValue(api.detailOpen);
  const layout = useMemo(
    () => ({
      narrow: isSmall,
      detailOpen,
      openDetail: api.openDetail,
      handleBack: api.handleBack,
      containerRef
    }),
    [api, isSmall, detailOpen, containerRef]
  );

  const filterValues = useLogFilterValues(api);

  const logsQuery = useQuery(api.logs);
  const rows = logsQuery.data?.rows;
  const entries = useValue(api.visibleRows);
  const newActivity = useValue(api.newActivity);
  const showNewActivity = useCallback(() => {
    api.showNewActivity();
    if (listContainerRef.current) listContainerRef.current.scrollTop = 0;
  }, [api]);
  const nested = useValue(api.nested);
  useListScrollMemo(listContainerRef, api.viewMemo, rows?.length ?? 0, api.setListScrolled);
  const countQuery = useQuery(api.totalCount);
  const totalPages = useValue(api.totalPages);
  const page = useValue(api.page);

  const selectedLog = useValue(api.selectedLog);
  const selectedLogId = useValue(api.selectedLogId);
  const detailQuery = useQuery(api.selectedLogDetail);
  const timeline = useValue(api.timeline);
  const stepsFailed = useValue(api.stepsFailed);
  const attempts = useValue(api.selectedAttempts);
  const attemptsFailed = useValue(api.attemptsFailed);
  const detailActions = useValue(api.detailActions);
  const handleOpenConnectionSettings = useCallback(
    () => void api.handleOpenConnectionSettings(),
    [api]
  );
  const handleCopySummary = useCallback(() => void api.handleCopySummary(), [api]);

  const multiSelectMode = useValue(api.multiSelectMode);
  const selectedIds = useValue(api.selectedIds);
  const isBulkDeleting = useValue(api.isBulkDeleting);

  const diffMode = useValue(api.diffMode);
  const diffLogIds = useValue(api.diffLogIds);
  const diffAQuery = useQuery(api.diffLogA);
  const diffBQuery = useQuery(api.diffLogB);

  const showSettings = useValue(api.showSettings);
  const retentionQuery = useQuery(api.retentionLimit);
  const responseConfigQuery = useQuery(api.responseConfig);
  const storageSizeQuery = useQuery(api.storageSize);

  const collapsedBlocks = useValue(api.collapsedBlocks);
  const isClearPending = useValue(api.isClearPending);
  const isAddTabPending = useValue(api.isAddTabPending);

  /**
   * The keyboard, shared with AI Activity (`useLogListKeys.ts`). Space and Enter check the row in
   * select mode and pick a side in compare mode, which is what a click on the row does there.
   */
  const selectedIndex = entries.findIndex(
    (entry) => entry.kind === 'row' && entry.row.logId === selectedLogId
  );
  useLogListKeys(api, listContainerRef, {
    selectedIndex,
    page,
    totalPages,
    expand: api.expandSelection,
    activate:
      selectedLogId === null
        ? undefined
        : multiSelectMode
          ? () => api.toggleSelect(selectedLogId)
          : diffMode
            ? () => api.handleDiffSelect(selectedLogId)
            : isSmall
              ? () => api.openDetail(selectedLogId)
              : undefined
  });

  const actionHandlers = useLogActionHandlers(api);
  const { retryLogs, handleBulkDelete } = actionHandlers;

  const { filters, options } = useLogFilterGroups(api, filterValues, connectionOpts);

  const list = useMemo(
    () => ({
      logs: rows,
      entries,
      nested,
      newActivity,
      showNewActivity,
      toggleExpanded: api.toggleExpanded,
      showAttemptsOf: api.showAttemptsOf,
      isLoading: logsQuery.isLoading,
      totalCount: countQuery.data,
      totalPages,
      page,
      handlePrevPage: api.handlePrevPage,
      handleNextPage: api.handleNextPage,
      connectionColorMap: colorMap,
      listContainerRef,
      loadError:
        logsQuery.error !== undefined && logsQuery.data === undefined
          ? loadErrorMessage(logsQuery.error)
          : null,
      retry: retryLogs
    }),
    [
      api,
      rows,
      entries,
      nested,
      newActivity,
      showNewActivity,
      logsQuery.data,
      logsQuery.isLoading,
      logsQuery.error,
      countQuery.data,
      totalPages,
      page,
      colorMap,
      retryLogs
    ]
  );

  const selection = useMemo(
    () => ({
      log: selectedLog,
      logId: selectedLogId,
      detail: detailQuery.data,
      isDetailLoading: detailQuery.isLoading,
      handleSelectLog: api.handleSelectLog,
      timeline,
      stepsFailed,
      retrySteps: api.retrySteps,
      attempts,
      attemptsFailed,
      retryAttempts: api.retryAttempts,
      actions: detailActions,
      handleOpenConnectionSettings,
      handleCopySummary,
      showConnectionAttempts: api.showConnectionAttempts
    }),
    [
      api,
      selectedLog,
      selectedLogId,
      detailQuery.data,
      detailQuery.isLoading,
      timeline,
      stepsFailed,
      attempts,
      attemptsFailed,
      detailActions,
      handleOpenConnectionSettings,
      handleCopySummary
    ]
  );

  const multiSelect = useMemo(
    () => ({
      mode: multiSelectMode,
      selectedIds,
      handleToggleMultiSelect: api.handleToggleMultiSelect,
      toggleSelect: api.toggleSelect,
      selectAll: api.selectAll,
      deselectAll: api.deselectAll,
      exitMultiSelect: api.exitMultiSelect,
      handleBulkDelete,
      isBulkDeleting
    }),
    [api, multiSelectMode, selectedIds, handleBulkDelete, isBulkDeleting]
  );

  const diff = useMemo(
    () => ({
      mode: diffMode,
      logIds: diffLogIds,
      logA: diffAQuery.data,
      logB: diffBQuery.data,
      handleToggleDiffMode: api.handleToggleDiffMode,
      handleDiffSelect: api.handleDiffSelect,
      changeSecondSide: api.changeSecondSide,
      exitDiffMode: api.exitDiffMode
    }),
    [api, diffMode, diffLogIds, diffAQuery.data, diffBQuery.data]
  );

  const settings = useMemo(
    () => ({
      showSettings,
      handleToggleSettings: api.handleToggleSettings,
      retentionLimit: retentionQuery.data,
      handleRetentionChange: api.handleRetentionChange,
      responseConfig: responseConfigQuery.data,
      handleResponseModeChange: api.handleResponseModeChange,
      handleResponseMaxSizeChange: api.handleResponseMaxSizeChange,
      storageSize: storageSizeQuery.data
    }),
    [api, showSettings, retentionQuery.data, responseConfigQuery.data, storageSizeQuery.data]
  );

  const actions = useLogActionGroup(api, actionHandlers, { isClearPending, isAddTabPending });

  const codeBlocks = useMemo(
    () => ({ collapsedBlocks, toggleCollapsed: api.toggleCollapsed }),
    [api, collapsedBlocks]
  );

  return useMemo(
    () => ({
      hasAiActivity,
      filters,
      options,
      list,
      selectedLog: selection,
      multiSelect,
      diff,
      settings,
      actions,
      codeBlocks,
      split,
      helpers: HELPERS,
      layout
    }),
    [
      hasAiActivity,
      filters,
      options,
      list,
      selection,
      multiSelect,
      diff,
      settings,
      actions,
      codeBlocks,
      split,
      layout
    ]
  );
}
