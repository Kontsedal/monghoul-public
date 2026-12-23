/**
 * The view contract for the three faces of `mcpActivityController` — the corner cards, the
 * activity drawer and the review banner on an MCP query tab. They render this and own nothing.
 *
 * Every shape here is DERIVED from `data/queries/mcp.ts`, which derives from the router. A
 * hand-written approval record would be a second source of truth for a payload the sidecar
 * already defines, and the field that drifts is the one nobody notices until a card renders
 * `undefined`.
 */
import type { MCPPendingApproval } from '@renderer/data/queries/mcp';

/**
 * What a human can answer. Narrower than `@shared/mcp/mcpActivity`'s `MCPApprovalDecision`, which
 * also has `expired` — an expiry is the broker's doing, never a click, and this type is what a
 * click produces.
 */
export type ApprovalDecision = 'approved' | 'rejected';

/**
 * The optimistic overlay: approvals whose decision is on the wire, by id. An entry means "a card
 * for this is already gone from the corner"; it clears when the row leaves the pending queue, not
 * when the mutation resolves — see the controller.
 */
export type ResolvingApprovals = Readonly<Record<string, ApprovalDecision>>;

/**
 * How a query review ended with nothing run, as the tab's banner says it: the
 * review timed out, the user declined it, or Monghoul declined it (a narrowed AI Access scope, a
 * deleted connection).
 */
export type ReviewEndNote = 'expired' | 'declined' | 'cancelled';

/**
 * Tabs whose review ended with nothing run while the tab was open, and whose banner note has not
 * been dismissed. A map rather than a `Map` so it is a plain value across the bridge seam.
 */
export type ReviewEndNotes = Readonly<Record<string, ReviewEndNote>>;

/** One corner card, or one row of the drawer's "Waiting for you" queue. */
export interface ApprovalCardData {
  /** The summary itself — tool, risk, sentence, target, args preview, `destructiveHints`. */
  approval: MCPPendingApproval;
  /**
   * Whole seconds until `expiresAt`, floored at 0 — the deadline that auto-declines this.
   *
   * The only clock the card has. The 55-second hold window is transport behaviour and the
   * decision is identical either side of it, so a second-by-second timer for it would only buy
   * urgency about nothing. See `mcpActivity.controller.ts`.
   */
  expirySecondsLeft: number;
  /**
   * Why this window must not approve, or `null`. Only a `query` approval in a tab open in another,
   * detached window: approving runs the code the sidecar stored, and the live buffer is per window,
   * so what ran could differ from what the user sees there. The button goes inert and says where to
   * answer. Rejecting works everywhere.
   */
  approveBlockedReason: string | null;
  /**
   * The `destructiveHints` are names in the code, so each one can jump to itself in the editor.
   * False for a Redis card, whose hints are the review's sentences (`hintsNameCode`).
   */
  hintsInCode: boolean;
}
