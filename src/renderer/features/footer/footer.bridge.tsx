/**
 * Unwraps `footerController`'s signals into the plain-value `FooterController` the view expects,
 * and holds the two things that cannot live in a controller.
 *
 * **The three modal opens.** They are registry opens (`openModal('logs', {})` and friends) rather
 * than eager JSX, which is what makes their lazy chunks real — but `openModal` is React's, so the
 * calls stay here.
 *
 * **The operations popover's two DOM refs plus its click-outside listener.**
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import { useValue } from '@kontsedal/olas-react';
import type { footerController } from '@renderer/features/footer/footer.controller';
import { useModals } from '@renderer/workspace/modals/modalSystem';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { FooterController } from './footer.view.types';

type Api = CtrlApi<typeof footerController>;

export function useFooterBridge(api: Api): FooterController {
  const { openModal } = useModals();

  const onOpenLogs = useCallback(() => {
    openModal('logs', {});
  }, [openModal]);

  const onOpenHotkeys = useCallback(() => {
    openModal('hotkeys', {});
  }, [openModal]);

  /**
   * Where the pill goes. Server on: the activity drawer, toggled (a docked drawer has no backdrop,
   * so a second click closes it). Server off: the settings modal, because the drawer's off state
   * only points there. The branch lives in the bridge because one half is the controller's
   * `deps.drawer` command and the other a modal open the bridge owns.
   */
  const onOpenMCP = useCallback(() => {
    // Clear the unread marker before opening, not after. The controller also clears it from a
    // drawer-open effect, which covers every OTHER way in (a card's Details, the overflow row).
    // Unconditional across both halves of the toggle: closing cannot leave a dot behind that
    // the open did not already clear.
    api.clearMcpUnread();
    // A server that could not start has nothing in its drawer: the settings hold the reason and
    // the Retry.
    if (api.mcpEnabled.peek() && !api.mcpFailed.peek()) {
      api.toggleActivityDrawer();
      return;
    }
    openModal('mcp', {});
  }, [api, openModal]);

  const mcpEnabled = useValue(api.mcpEnabled);
  const mcpFailed = useValue(api.mcpFailed);
  const mcpHasUnread = useValue(api.mcpHasUnread);
  const mcpPendingCount = useValue(api.mcpPendingCount);
  const mcpPendingDestructive = useValue(api.mcpPendingDestructive);
  const mcpSessionCount = useValue(api.mcpSessionCount);
  const footerVisible = useValue(api.footerVisible);
  const showProgressDivider = useValue(api.showProgressDivider);

  const operations = useValue(api.currentOperations.operations);
  const runningCount = useValue(api.currentOperations.runningCount);
  const overallProgress = useValue(api.currentOperations.overallProgress);
  const isExpanded = useValue(api.currentOperations.isExpanded);

  const popoverRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);

  // The listeners are attached only while the popover is open. Escape joins click-outside because
  // the popover is a `role="dialog"` and the ThemeSelector menu next to it already dismisses that
  // way — focus goes back to the trigger, which is where the user left it.
  useEffect(() => {
    if (!isExpanded) return undefined;

    const handleClickOutside = (event: MouseEvent) => {
      if (
        popoverRef.current &&
        !popoverRef.current.contains(event.target as Node) &&
        !buttonRef.current?.contains(event.target as Node)
      ) {
        api.currentOperations.collapse();
      }
    };

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // Only when the keystroke belongs to this popover: focus inside it, on its trigger, or
      // nowhere at all. A bare `document` listener would make one Escape dismiss both a modal
      // opened over the popover and the popover itself, and then yank focus down to the
      // footer — a modal traps focus, so its Escape never reaches here.
      const target = event.target as Node | null;
      const owned =
        (target !== null &&
          (popoverRef.current?.contains(target) === true ||
            buttonRef.current?.contains(target) === true)) ||
        document.activeElement === null ||
        document.activeElement === document.body;
      if (!owned) return;
      api.currentOperations.collapse();
      buttonRef.current?.focus();
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [api, isExpanded]);

  const currentOperations = useMemo(
    () => ({
      operations,
      runningCount,
      overallProgress,
      isExpanded,
      onToggleExpanded: () => api.currentOperations.onToggleExpanded(),
      onClose: () => api.currentOperations.collapse(),
      // Returns the promise even though the contract says `void`: the view treats it as a void
      // handler, but a test that cannot await a write has to guess how many microtasks it takes.
      onCancel: (operationId: string) => api.currentOperations.onCancel(operationId),
      onOpenTab: (tabId: string) => api.currentOperations.openTab(tabId),
      popoverRef,
      buttonRef
    }),
    [api, operations, runningCount, overallProgress, isExpanded]
  );

  return useMemo(
    () => ({
      currentOperations,
      // Both fields are constants (`__APP_VERSION__` and a `deps.drawer` command), so
      // the api *is* the view contract and passing it through keeps `AppInfoView`'s
      // `memo()` bailing out — there is nothing here that can go stale.
      appInfo: api.appInfo,

      onOpenLogs,
      onOpenHotkeys,
      onOpenMCP,

      mcpEnabled,
      mcpFailed,
      mcpHasUnread,
      mcpPendingCount,
      mcpPendingDestructive,
      mcpSessionCount,

      footerVisible,
      showProgressDivider
    }),
    [
      api,
      currentOperations,
      onOpenLogs,
      onOpenHotkeys,
      onOpenMCP,
      mcpEnabled,
      mcpFailed,
      mcpHasUnread,
      mcpPendingCount,
      mcpPendingDestructive,
      mcpSessionCount,
      footerVisible,
      showProgressDivider
    ]
  );
}
