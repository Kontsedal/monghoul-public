/**
 * What an audit row is doing, as opposed to the column it stores, and the words for it.
 *
 * `outcome: 'pending'` lasts from a gated call's arrival until the operation finishes, which covers
 * two opposite states: waiting for the user, and approved and running (a `mongodb_database_copy`
 * can run for a minute). Showing both as waiting would say "nothing happened" right after the user
 * approved. The row already tells them apart: `approvalDecision` is written when execution starts
 * (`approvalExecution.ts`), so `pending` with `approved` means running. An approved
 * query always settles its row.
 *
 * One source for the drawer's feed, the AI Activity list and its detail pane, so they never drift;
 * apart from the views because `logsModal.helpers.ts` builds a filter from it. The glyphs stay in the views.
 */

import type { MCPActivityEntry, MCPActivityOutcome } from '@shared/mcp/mcpActivity';

/** The outcomes, with `pending` resolved into the two states a reader can tell apart. */
export type MCPActivityPhase = Exclude<MCPActivityOutcome, 'pending'> | 'waiting' | 'running';

/**
 * The two fields rather than a whole row, so a feed row, a by-id detail record and a test fixture
 * all satisfy it — `list` selects `approvalDecision`, so every surface has the answer.
 */
export type ActivityPhaseFields = Pick<MCPActivityEntry, 'outcome'> &
  Pick<Partial<MCPActivityEntry>, 'approvalDecision'>;

export function activityPhase(entry: ActivityPhaseFields): MCPActivityPhase {
  if (entry.outcome !== 'pending') return entry.outcome;
  return entry.approvalDecision === 'approved' ? 'running' : 'waiting';
}

/**
 * The word beside the glyph: `failed` and `declined`, not the protocol's `error` and `rejected`,
 * because a row reads as a sentence. `denied_scope` covers a switched-off tool, a blocked category
 * and a write-protected target too, so it reads `refused`; the row's `error` says which. `success`
 * is still a word for the `aria-label` and the detail pane.
 */
export const ACTIVITY_PHASE_LABEL = {
  success: 'success',
  error: 'failed',
  denied_scope: 'refused',
  rejected: 'declined',
  expired: 'expired',
  // A write whose COMMIT went out with no reply: the database may hold it.
  unknown: 'unknown',
  waiting: 'waiting',
  running: 'running'
} as const satisfies Record<MCPActivityPhase, string>;

/**
 * The colour, with success quiet: nearly every row succeeds, and a green mark on each would bury
 * the outcomes that need a look. `running` takes the accent, because it is about to change on its
 * own.
 */
export function activityPhaseTone(phase: MCPActivityPhase): string {
  switch (phase) {
    case 'success':
      return 'var(--color-foreground-tertiary)';
    case 'error':
    case 'denied_scope':
      return 'var(--color-error)';
    case 'rejected':
    case 'expired':
    case 'unknown':
      return 'var(--color-warning)';
    case 'running':
      return 'var(--color-accent)';
    default:
      return 'var(--color-info)';
  }
}
