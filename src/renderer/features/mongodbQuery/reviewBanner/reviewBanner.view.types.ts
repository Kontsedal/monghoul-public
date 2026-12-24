import type { MCPPendingApproval } from '@renderer/data/queries/mcp';
import type { ReviewEndNote } from '@renderer/features/aiActivity/mcpActivity.types';

/**
 * The review banner's contract. Two mutually exclusive states plus "nothing to show":
 * an approval this tab is waiting on, or the note that the one it was waiting on ended with
 * nothing run (it timed out, or it was declined).
 */
export interface ReviewBannerController {
  /** The pending approval whose `tabId` is this tab's, or `null`. */
  approval: MCPPendingApproval | null;
  /** A decision for this approval is on the wire. */
  resolving: boolean;
  /**
   * How this tab's review ended with nothing run, until the note is dismissed; `null` when it did
   * not.
   */
  ended: ReviewEndNote | null;
  /**
   * The buffer on screen is no longer the query the assistant submitted.
   *
   * A CONFIRMATION, not a warning — the banner already promises that approving runs what is on
   * screen, and this says the promise has something to be about. Only ever `true` on a
   * difference that can be seen: a query past the args cap arrives truncated, and
   * `isEditedFromProposal` answers `false` rather than claiming an edit it cannot verify.
   */
  edited: boolean;
  /**
   * This window has no AI panel to send the user to, so the banner must carry the whole decision.
   * False in the main window, where the panel docks beside the workspace and owns the decision.
   */
  isDetachedWindow: boolean;
  /** Open the AI panel on THIS tab's request. Meaningless — and never rendered — when detached. */
  onReview: () => void;
  /**
   * `overrideWriteProtection` is the user's tick, and the controller REFUSES a protected approval
   * without it — so this is not a display concern the view may skip. See `mcpActivity.approvals.ts`.
   */
  onApprove: (overrideWriteProtection?: boolean) => void;
  onReject: () => void;
  onDismiss: () => void;
  /** `Copy to new query`: the query on screen in a new tab of the user's own. */
  onCopyToNewQuery: () => void;
  /** The tab's kind has `Copy to new query`; a Redis console has none. */
  canCopy: boolean;
  /** What the tab holds, for the banner's words: a query, or a Redis console's command. */
  noun: 'query' | 'command';
  /**
   * Jump the editor below to a destructive method the banner names.
   *
   * A hint is an IDENTIFIER lifted out of the submitted code, not a line number — the scan is
   * server-side and has no positions — so the match is found in the live buffer. A miss (the user
   * deleted it, the tab is in the builder) toasts rather than doing nothing.
   *
   * Absent for a Redis console: its hints are the review's sentences, which are no text in the
   * editor, so the banner shows them as plain badges.
   */
  onRevealHint?: (hint: string) => void;
}
