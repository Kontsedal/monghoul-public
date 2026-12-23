/**
 * The AI Activity window's bridge.
 *
 * ATTACH, not construct: the controller is owned by the root's modal child, keyed by the id this
 * modal was opened with.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import { useField, useQuery, useValue } from '@kontsedal/olas-react';
import type { aiActivityModalController } from '@renderer/features/modals/system/aiActivityModal/aiActivityModal.controller';
import type { LogsAi } from '@renderer/features/modals/system/aiActivityModal/aiActivityModal.types';
import {
  AI_OUTCOME_OPTIONS,
  AI_RISK_OPTIONS,
  TIME_RANGE_OPTIONS
} from '@renderer/features/modals/system/logsModal/logsModal.helpers';
import { useCallback, useMemo, useRef } from 'react';
import { useListScrollMemo } from '../logsModal/list/useListScrollMemo';
import { useLogListKeys } from '../logsModal/list/useLogListKeys';
import { loadErrorMessage } from '../logsModal/logsModalBlocks';

/** Unwraps the AI Activity controller into the shape its two panes read. */
export type AiActivityApi = CtrlApi<typeof aiActivityModalController>;

export function useAiActivityBridge(api: AiActivityApi): LogsAi {
  const ai = api;
  const listContainerRef = useRef<HTMLDivElement>(null);
  const connectionOptions = useValue(api.connectionSelectOptions);
  const connectionColorMap = useValue(api.connectionColors);
  const totalEntries = useValue(api.totalEntries);
  const shared = { connectionOptions, connectionColorMap, listContainerRef, totalEntries };

  const searchInput = useField(ai.searchInput);
  const toolFilter = useValue(ai.toolFilter);
  const outcomeFilter = useValue(ai.outcomeFilter);
  const riskFilter = useValue(ai.riskFilter);
  const connectionFilter = useValue(ai.connectionFilter);
  const clientFilter = useValue(ai.clientFilter);
  const timeRangeFilter = useValue(ai.timeRangeFilter);
  const searchHighlight = useValue(ai.searchHighlight);
  const hasActiveFilters = useValue(ai.hasActiveFilters);
  const activeFilterCount = useValue(ai.activeFilterCount);
  const toolOpts = useValue(ai.toolFilterOptions);
  const clientOpts = useValue(ai.clientFilterOptions);

  const listQuery = useQuery(ai.activity);
  useListScrollMemo(listContainerRef, ai.viewMemo, listQuery.data?.length ?? 0);
  const countQuery = useQuery(ai.activityCount);
  const totalPages = useValue(ai.totalPages);
  const page = useValue(ai.page);

  const selectedRow = useValue(ai.selectedActivity);
  const selectedRowId = useValue(ai.selectedActivityId);
  const detailQuery = useQuery(ai.activityDetail);

  const isClearActivityPending = useValue(ai.isClearActivityPending);
  const canGoToTab = useValue(ai.canGoToTab);
  const canOpenInNewTab = useValue(ai.canOpenInNewTab);
  const tabWasClosed = useValue(ai.tabWasClosed);
  const recordedCode = useValue(ai.recordedCode);
  const codeProviderId = useValue(api.codeProviderId);
  const storageQuery = useQuery(ai.activityStorageSize);

  /**
   * The keyboard, shared with Operation Logs (`useLogListKeys.ts`). A row here has no second
   * action, so there is no `activate`.
   */
  useLogListKeys(api, listContainerRef, {
    selectedIndex: listQuery.data?.findIndex((entry) => entry.id === selectedRowId) ?? -1,
    page,
    totalPages
  });

  // The view treats every action as a void handler; wrapping keeps a floating promise out of JSX.
  const handleClearActivity = useCallback(() => void ai.handleClearActivity(), [ai]);
  const handleOpenOperationLog = useCallback(
    (logId: string) => void ai.handleOpenOperationLog(logId),
    [ai]
  );
  const handleGoToTab = useCallback((tabId: string) => void ai.handleGoToTab(tabId), [ai]);
  const handleOpenInNewTab = useCallback(() => void ai.handleOpenInNewTab(), [ai]);
  const retryActivity = useCallback(() => void ai.activity.refetch().catch(() => {}), [ai]);

  const filters = useMemo(
    () => ({
      toolFilter,
      outcomeFilter,
      riskFilter,
      connectionFilter,
      clientFilter,
      timeRangeFilter,
      searchInput: searchInput.value,
      setSearchInput: (value: string) => ai.searchInput.set(value),
      handleToolChange: ai.handleToolChange,
      handleOutcomeChange: ai.handleOutcomeChange,
      handleRiskChange: ai.handleRiskChange,
      handleConnectionChange: ai.handleConnectionChange,
      handleClientChange: ai.handleClientChange,
      handleTimeRangeChange: ai.handleTimeRangeChange,
      resetFilters: ai.resetFilters,
      hasActiveFilters,
      activeFilterCount,
      searchHighlight
    }),
    [
      ai,
      toolFilter,
      outcomeFilter,
      riskFilter,
      connectionFilter,
      clientFilter,
      timeRangeFilter,
      searchInput.value,
      hasActiveFilters,
      activeFilterCount,
      searchHighlight
    ]
  );

  const options = useMemo(
    () => ({
      toolOptions: toolOpts,
      outcomeOptions: AI_OUTCOME_OPTIONS,
      riskOptions: AI_RISK_OPTIONS,
      connectionOptions: shared.connectionOptions,
      clientOptions: clientOpts,
      timeRangeOptions: TIME_RANGE_OPTIONS
    }),
    [toolOpts, clientOpts, shared.connectionOptions]
  );

  const list = useMemo(
    () => ({
      rows: listQuery.data,
      isLoading: listQuery.isLoading,
      totalCount: countQuery.data,
      totalPages,
      page,
      handlePrevPage: ai.handlePrevPage,
      handleNextPage: ai.handleNextPage,
      connectionColorMap: shared.connectionColorMap,
      listContainerRef: shared.listContainerRef,
      loadError:
        listQuery.error !== undefined && listQuery.data === undefined
          ? loadErrorMessage(listQuery.error)
          : null,
      retry: retryActivity
    }),
    [
      ai,
      listQuery.data,
      listQuery.isLoading,
      listQuery.error,
      countQuery.data,
      totalPages,
      page,
      shared.connectionColorMap,
      shared.listContainerRef,
      retryActivity
    ]
  );

  const selection = useMemo(
    () => ({
      row: selectedRow,
      rowId: selectedRowId,
      detail: detailQuery.data,
      isDetailLoading: detailQuery.isLoading,
      handleSelectActivity: ai.handleSelectActivity,
      code: recordedCode,
      codeProviderId
    }),
    [
      ai,
      selectedRow,
      selectedRowId,
      detailQuery.data,
      detailQuery.isLoading,
      recordedCode,
      codeProviderId
    ]
  );

  const actions = useMemo(
    () => ({
      handleClearActivity,
      isClearActivityPending,
      handleOpenOperationLog,
      handleGoToTab,
      canGoToTab,
      handleOpenInNewTab,
      canOpenInNewTab,
      tabWasClosed
    }),
    [
      handleClearActivity,
      isClearActivityPending,
      handleOpenOperationLog,
      handleGoToTab,
      canGoToTab,
      handleOpenInNewTab,
      canOpenInNewTab,
      tabWasClosed
    ]
  );

  return useMemo(
    () => ({
      filters,
      options,
      list,
      selection,
      actions,
      storageSize: storageQuery.data,
      totalEntries: shared.totalEntries
    }),
    [filters, options, list, selection, actions, storageQuery.data, shared.totalEntries]
  );
}
