/**
 * The filter part of the Operation Logs bridge, in two hooks: the filter signals, and the `filters`
 * and `options` groups the view gets from them.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import { useField, useValue } from '@kontsedal/olas-react';
import type { logsModalController } from '@renderer/features/modals/system/logsModal/logsModal.controller';
import {
  parentChipLabel,
  RESPONSE_MAX_SIZE_OPTIONS,
  RESPONSE_MODE_OPTIONS,
  RETENTION_OPTIONS,
  TIME_RANGE_OPTIONS
} from '@renderer/features/modals/system/logsModal/logsModal.helpers';
import type { LogsModalController } from '@renderer/features/modals/system/logsModal/logsModal.types';
import { useMemo } from 'react';

type Api = CtrlApi<typeof logsModalController>;

/** A new object on each render: the memos in `useLogFilterGroups` depend on its values. */
export function useLogFilterValues(api: Api) {
  const viewId = useValue(api.viewId);
  const parentLabel = useValue(api.parentLabel);
  const parentOperationId = useValue(api.parentOperationId);
  const failedCount = useValue(api.failedCount);
  const showMinorWork = useValue(api.showMinorWork);
  const hiddenMinorCount = useValue(api.hiddenMinorCount);
  const showSourceFilter = useValue(api.showSourceFilter);
  const typeOpts = useValue(api.typeFilterOptions);
  const statusOpts = useValue(api.statusFilterOptions);
  const sourceOpts = useValue(api.sourceFilterOptions);

  const searchInput = useField(api.searchInput);
  const operationTypeFilter = useValue(api.operationTypeFilter);
  const statusFilter = useValue(api.statusFilter);
  const connectionFilter = useValue(api.connectionFilter);
  const timeRangeFilter = useValue(api.timeRangeFilter);
  const collectionFilter = useValue(api.collectionFilter);
  const sourceFilter = useValue(api.sourceFilter);
  const providerFilter = useValue(api.providerFilter);
  const showProviderFilter = useValue(api.showProviderFilter);
  const providerOpts = useValue(api.providerOptions);
  const searchHighlight = useValue(api.searchHighlight);
  const hasActiveFilters = useValue(api.hasActiveFilters);
  const activeFilterCount = useValue(api.activeFilterCount);
  const collectionOpts = useValue(api.collectionOptions);

  return {
    viewId,
    parentLabel,
    parentOperationId,
    failedCount,
    showMinorWork,
    hiddenMinorCount,
    showSourceFilter,
    typeOpts,
    statusOpts,
    sourceOpts,
    searchInput,
    operationTypeFilter,
    statusFilter,
    connectionFilter,
    timeRangeFilter,
    collectionFilter,
    sourceFilter,
    providerFilter,
    showProviderFilter,
    providerOpts,
    searchHighlight,
    hasActiveFilters,
    activeFilterCount,
    collectionOpts
  };
}

export function useLogFilterGroups(
  api: Api,
  values: ReturnType<typeof useLogFilterValues>,
  connectionOpts: LogsModalController['options']['connectionOptions']
): Pick<LogsModalController, 'filters' | 'options'> {
  const {
    viewId,
    parentLabel,
    parentOperationId,
    failedCount,
    showMinorWork,
    hiddenMinorCount,
    showSourceFilter,
    typeOpts,
    statusOpts,
    sourceOpts,
    searchInput,
    operationTypeFilter,
    statusFilter,
    connectionFilter,
    timeRangeFilter,
    collectionFilter,
    sourceFilter,
    providerFilter,
    showProviderFilter,
    providerOpts,
    searchHighlight,
    hasActiveFilters,
    activeFilterCount,
    collectionOpts
  } = values;

  const filters = useMemo(
    () => ({
      viewId,
      failed:
        failedCount !== null && statusFilter === 'all'
          ? { count: failedCount, show: () => api.handleStatusChange('error') }
          : null,
      // The switch shows while no Type and no run filter decide the categories.
      minorWork:
        operationTypeFilter === 'all' && parentOperationId === null && sourceFilter !== 'system'
          ? {
              shown: showMinorWork,
              hiddenCount: hiddenMinorCount ?? 0,
              setShown: api.setShowMinorWork
            }
          : null,
      // A connection row names no collection, so Type Connections hides it unless it is set.
      showCollectionFilter: viewId === 'all' || viewId === 'work' || collectionFilter !== 'all',
      showSourceFilter,
      parentFilter:
        parentOperationId === null
          ? null
          : { label: parentLabel === null ? 'one run' : parentChipLabel(parentLabel) },
      clearParentFilter: api.clearParentFilter,
      operationTypeFilter,
      statusFilter,
      connectionFilter,
      timeRangeFilter,
      collectionFilter,
      sourceFilter,
      providerFilter,
      showProviderFilter,
      searchInput: searchInput.value,
      // Wrapped by convention, not necessity: an olas setter is safe to detach, so
      // `api.searchInput.set` would do.
      setSearchInput: (value: string) => api.searchInput.set(value),
      handleOperationTypeChange: api.handleOperationTypeChange,
      handleStatusChange: api.handleStatusChange,
      handleConnectionChange: api.handleConnectionChange,
      handleTimeRangeChange: api.handleTimeRangeChange,
      handleCollectionChange: api.handleCollectionChange,
      handleSourceChange: api.handleSourceChange,
      handleProviderChange: api.handleProviderChange,
      resetFilters: api.resetFilters,
      hasActiveFilters,
      activeFilterCount,
      searchHighlight
    }),
    [
      api,
      viewId,
      failedCount,
      showMinorWork,
      hiddenMinorCount,
      showSourceFilter,
      parentOperationId,
      parentLabel,
      operationTypeFilter,
      statusFilter,
      connectionFilter,
      timeRangeFilter,
      collectionFilter,
      sourceFilter,
      providerFilter,
      showProviderFilter,
      searchInput.value,
      hasActiveFilters,
      activeFilterCount,
      searchHighlight
    ]
  );

  const options = useMemo(
    () => ({
      connectionOptions: connectionOpts,
      collectionOptions: collectionOpts,
      operationTypeOptions: typeOpts,
      statusOptions: statusOpts,
      timeRangeOptions: TIME_RANGE_OPTIONS,
      sourceOptions: sourceOpts,
      providerOptions: providerOpts,
      retentionOptions: RETENTION_OPTIONS,
      responseModeOptions: RESPONSE_MODE_OPTIONS,
      responseMaxSizeOptions: RESPONSE_MAX_SIZE_OPTIONS
    }),
    [connectionOpts, collectionOpts, providerOpts, typeOpts, statusOpts, sourceOpts]
  );

  return { filters, options };
}
