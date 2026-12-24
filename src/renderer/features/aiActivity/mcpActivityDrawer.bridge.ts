/**
 * Unwraps `mcpActivityController` for the docked drawer, and holds the two modal opens.
 *
 * The opens are here for the reason the Footer's four are (`footer.bridge.tsx`): `openModal` is
 * React's, and these are registry opens by id — the gear reaches the MCP settings modal, the
 * pinned footer reaches the Logs modal on its AI view.
 *
 * Nothing else in this file decides anything. The feed's subscription is gated on the drawer
 * being open by the CONTROLLER (`deps.drawer.isOpen`), not by this mount, so closing the drawer
 * stops the 5s poll without unmounting anything.
 */
import { useValue } from '@kontsedal/olas-react';
import type { MCPActivityApi } from '@renderer/features/aiActivity/mcpActivity.controller';
import { useModals } from '@renderer/workspace/modals/modalSystem';
import { useCallback, useMemo } from 'react';
import type { McpActivityDrawerController } from './mcpActivity.view.types';

export function useMcpActivityDrawerBridge(api: MCPActivityApi): McpActivityDrawerController {
  const { openModal } = useModals();

  const serverStatus = useValue(api.serverStatus);
  const sessionClients = useValue(api.sessionClients);
  const queue = useValue(api.queue);
  const resolving = useValue(api.resolving);
  const feed = useValue(api.feed);
  const isFeedLoading = useValue(api.isFeedLoading);
  const isQueueLoading = useValue(api.isQueueLoading);
  const focusApprovalId = useValue(api.focusApprovalId);

  const onApprove = useCallback(
    (approvalId: string, overrideWriteProtection = false) =>
      void api.approve(approvalId, overrideWriteProtection),
    [api]
  );
  const onReject = useCallback((approvalId: string) => void api.reject(approvalId), [api]);
  const onApproveAndTrust = useCallback(
    (approvalId: string) => void api.approveAndTrust(approvalId),
    [api]
  );
  const onRejectAll = useCallback(() => void api.rejectAll(), [api]);
  const onFocusHandled = useCallback(() => api.clearApprovalFocus(), [api]);
  const onOpenTab = useCallback((tabId: string) => api.openTab(tabId), [api]);
  /**
   * Bring the tab forward, THEN jump. In that order and both, because a reveal moves a viewport
   * that may be behind another tab: a panel keeps every open tab mounted and merely hides the
   * inactive ones (`tabPanel.view.tsx` uses `visibility`), so the scroll would land somewhere the
   * user cannot see. The banner's own version of this does not activate — it is already on the tab.
   */
  const onRevealHint = useCallback(
    (tabId: string, hint: string) => {
      api.openTab(tabId);
      api.revealInTab(tabId, hint);
    },
    [api]
  );
  const onOpenSettings = useCallback(() => openModal('mcp', {}), [openModal]);
  /**
   * The whole trail, in its own window.
   */
  const onOpenLogs = useCallback(() => openModal('ai-activity', {}), [openModal]);
  /**
   * The same window, landed on one row. `initialActivityId` is the mirror of the Logs modal's
   * `initialLogId` and exists for the same reason: the feed shows the newest 50 and that window
   * pages 50 at a time under whatever filters were left set, so the row is off-page more often
   * than on — opening the window and leaving the user to find it is a link that technically works.
   */
  const onOpenActivity = useCallback(
    (activityId: string) => openModal('ai-activity', { initialActivityId: activityId }),
    [openModal]
  );

  return useMemo(
    () => ({
      serverOn: serverStatus.on,
      port: serverStatus.port,
      serverFailed: serverStatus.failed,
      sessionClients,
      pending: queue,
      resolving,
      onApprove,
      onReject,
      onApproveAndTrust,
      onRejectAll,
      feed: [...feed],
      isFeedLoading,
      isQueueLoading,
      onOpenSettings,
      onOpenLogs,
      onOpenActivity,
      focusApprovalId,
      onFocusHandled,
      onOpenTab,
      onRevealHint
    }),
    [
      serverStatus,
      sessionClients,
      queue,
      resolving,
      feed,
      isFeedLoading,
      isQueueLoading,
      onApprove,
      onReject,
      onApproveAndTrust,
      onRejectAll,
      onOpenSettings,
      onOpenLogs,
      onOpenActivity,
      focusApprovalId,
      onFocusHandled,
      onOpenTab,
      onRevealHint
    ]
  );
}
