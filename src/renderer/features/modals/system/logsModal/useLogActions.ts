/**
 * The action part of the Operation Logs bridge, in two hooks: the handlers, and the `actions` group
 * the view gets from them.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import { useValue } from '@kontsedal/olas-react';
import type { logsModalController } from '@renderer/features/modals/system/logsModal/logsModal.controller';
import type { LogsModalController } from '@renderer/features/modals/system/logsModal/logsModal.types';
import { useCallback, useMemo } from 'react';

type Api = CtrlApi<typeof logsModalController>;

/** A new object on each render, with stable handlers in it. */
export function useLogActionHandlers(api: Api) {
  // The view treats every action as a void handler; wrapping keeps a floating promise out of JSX.
  const handleClearLogs = useCallback(() => void api.handleClearLogs(), [api]);
  const handleDeleteLog = useCallback((logId: string) => void api.handleDeleteLog(logId), [api]);
  const retryLogs = useCallback(() => void api.logs.refetch().catch(() => {}), [api]);
  const handleCopyCode = useCallback((code: string) => void api.handleCopyCode(code), [api]);
  const handleOpenInTab = useCallback(
    (log: Parameters<Api['handleOpenInTab']>[0]) => void api.handleOpenInTab(log),
    [api]
  );
  const handleExport = useCallback(
    (format: 'json' | 'csv') => void api.handleExport(format),
    [api]
  );
  const exportIncludeRequests = useValue(api.exportIncludeRequests);
  const isExporting = useValue(api.isExporting);
  const handleExportServerLogs = useCallback(() => void api.handleExportServerLogs(), [api]);
  const handleOpenAiActivity = useCallback(
    (logId: string) => void api.handleOpenAiActivity(logId),
    [api]
  );
  const handleBulkDelete = useCallback(() => void api.handleBulkDelete(), [api]);

  return {
    handleClearLogs,
    handleDeleteLog,
    retryLogs,
    handleCopyCode,
    handleOpenInTab,
    handleExport,
    exportIncludeRequests,
    isExporting,
    handleExportServerLogs,
    handleOpenAiActivity,
    handleBulkDelete
  };
}

export function useLogActionGroup(
  api: Api,
  handlers: ReturnType<typeof useLogActionHandlers>,
  pending: { isClearPending: boolean; isAddTabPending: boolean }
): LogsModalController['actions'] {
  const {
    handleClearLogs,
    handleDeleteLog,
    handleCopyCode,
    handleOpenInTab,
    handleExport,
    exportIncludeRequests,
    isExporting,
    handleExportServerLogs,
    handleOpenAiActivity
  } = handlers;
  const { isClearPending, isAddTabPending } = pending;

  return useMemo(
    () => ({
      handleClearLogs,
      handleDeleteLog,
      handleCopyCode,
      handleOpenInTab,
      handleExport,
      exportIncludeRequests,
      toggleIncludeRequests: api.toggleIncludeRequests,
      isExporting,
      handleExportServerLogs,
      handleOpenReportIssue: api.handleOpenReportIssue,
      handleOpenAiActivity,
      isClearPending,
      isAddTabPending
    }),
    [
      api,
      handleClearLogs,
      handleDeleteLog,
      handleCopyCode,
      handleOpenInTab,
      handleExport,
      exportIncludeRequests,
      isExporting,
      handleExportServerLogs,
      handleOpenAiActivity,
      isClearPending,
      isAddTabPending
    ]
  );
}
