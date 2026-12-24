/**
 * The drawer's view contract over `mcpActivityController`. Written out rather than inferred: the
 * api holds signals, and an inferred type would hand the view things it may not read.
 *
 * The other face of an approval, the review banner, is not here: it rides a query tab, so it lives
 * under
 * `features/mongodbQuery/reviewBanner/`.
 */

import type { MCPActivityListRow } from '@renderer/data/queries/mcp';
import type {
  ApprovalCardData,
  ResolvingApprovals
} from '@renderer/features/aiActivity/mcpActivity.types';
import type { MCPClientSession } from '@shared/mcp/mcpSessions';

export interface McpActivityDrawerController {
  /** MCP is enabled — what the whole drawer keys off. */
  serverOn: boolean;
  /** The port the server actually bound to, `null` while it is off or unread. */
  port: number | null;
  /** On, but the server could not start; the settings hold the reason and Retry. */
  serverFailed?: boolean;
  /**
   * Live MCP clients. The header chip renders only when there is one, and names it when there is
   * exactly one — the names are the clients' own claims about themselves.
   */
  sessionClients: readonly MCPClientSession[];

  /**
   * The "Waiting for you" queue — the FULL queue: uncapped, and including a row whose decision
   * is on the wire. Its length IS the heading's number; there is deliberately no second count to
   * disagree with it.
   */
  pending: ApprovalCardData[];
  /** Decisions in flight, by approval id. A row in here renders with its buttons disabled. */
  resolving: ResolvingApprovals;
  /**
   * `overrideWriteProtection` is the user's tick on a write-protected request. The controller
   * refuses one without it, so a surface cannot forget and silently bypass.
   */
  onApprove: (approvalId: string, overrideWriteProtection?: boolean) => void;
  onReject: (approvalId: string) => void;

  /** Newest first, capped at 50 by the query. */
  feed: MCPActivityListRow[];
  isFeedLoading: boolean;
  /**
   * The approval queue has not answered yet, as distinct from having answered "nothing".
   * `mcp.focusApprovals` opens the drawer during this window rather than declining the chord —
   * see `isQueueLoading` in `features/aiActivity/mcpActivity.controller.ts`.
   */
  isQueueLoading: boolean;

  /** The gear, and the off-state's "Open settings" — both open the MCP modal. */
  onOpenSettings: () => void;
  /** The pinned footer: the whole stored trail, in the AI Activity window. */
  onOpenLogs: () => void;
  /**
   * A feed row: the same window, landed ON that row. The feed is a summary — the arguments, the
   * untruncated error and the links out are all in the detail pane — so a row that could not be
   * opened would be a dead end.
   */
  onOpenActivity: (activityId: string) => void;
  /** Approve, and stop asking about that tool for the rest of the client's session. */
  onApproveAndTrust: (approvalId: string) => void;
  /** Decline the whole queue. Confirms first — one click answers up to twenty-five requests. */
  onRejectAll: () => void;
  /**
   * Bring a query approval's tab to the front. Only a `query` approval has one, and it is the
   * whole point of that kind: the decision is about code, and the code is on the tab.
   */
  onOpenTab: (tabId: string) => void;
  /**
   * Bring that tab forward and jump its editor to one of the destructive method names the card
   * lists. The names are identifiers the sidecar scanned out of the submitted code, not positions,
   * so the match is found in the live buffer — which also survives the user editing the query.
   */
  onRevealHint: (tabId: string, hint: string) => void;

  /**
   * The queue row to land on, set when something opens the drawer on one approval. The view scrolls
   * it into
   * view and focuses it, then calls `onFocusHandled` — it is a one-shot instruction, not a
   * selection, so leaving it set would re-steal focus on every later render.
   */
  focusApprovalId: string | null;
  onFocusHandled: () => void;
}
