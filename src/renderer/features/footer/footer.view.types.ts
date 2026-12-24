import type { AppInfoController } from '@renderer/features/footer/components/appInfo/appInfo.types';
import type { CurrentOperationsController } from './components/currentOperations/currentOperations.view.types';

export type FooterController = {
  // Sub-controllers
  currentOperations: CurrentOperationsController;
  appInfo: AppInfoController;

  // Modal openers
  onOpenLogs: () => void;
  onOpenHotkeys: () => void;
  onOpenMCP: () => void;

  // MCP
  mcpEnabled: boolean;
  /** AI access is on, but its server could not start. */
  mcpFailed: boolean;
  /** The blue dot: something happened. Cleared by opening the activity drawer. */
  mcpHasUnread: boolean;
  /**
   * Approvals an AI client is waiting on. Above zero it REPLACES the unread dot with a count —
   * a state that needs an answer outranks one that needs a glance — and it clears when the
   * decisions land, not when the drawer opens.
   */
  mcpPendingCount: number;
  /** Any pending approval is destructive: the count badge turns from warning to error. */
  mcpPendingDestructive: boolean;
  /** Live MCP clients, for the pill's tooltip. */
  mcpSessionCount: number;

  // Debloater visibility
  footerVisible: {
    currentOperations: boolean;
    hotkeys: boolean;
    themeSelector: boolean;
    zoom: boolean;
    logs: boolean;
    mcp: boolean;
  };
  /** Render the progress↔actions divider only when both sides have visible items. */
  showProgressDivider: boolean;
};
