/**
 * The one derivation three surfaces render an audit row by.
 *
 * The thing worth pinning is the SPLIT: `outcome: 'pending'` covers both "it is your turn" and
 * "you answered and it is running", the row tells them apart by the approval decision beside it,
 * and nothing else about a row may change which phase it is in.
 */
import {
  ACTIVITY_PHASE_LABEL,
  activityPhase,
  activityPhaseTone
} from '@renderer/features/aiActivity/activityPhase';
import type { MCPActivityOutcome } from '@shared/mcp/mcpActivity';
import { describe, expect, it } from 'vitest';

describe('activityPhase', () => {
  it('splits a pending row on whether the user has answered it', () => {
    expect(activityPhase({ outcome: 'pending' })).toBe('waiting');
    expect(activityPhase({ outcome: 'pending', approvalDecision: 'approved' })).toBe('running');
  });

  /**
   * A settled outcome is the phase, decision or no decision. This is what stops an approved call
   * that then failed from reading as *running* forever.
   */
  it('passes a settled outcome through untouched', () => {
    const settled: MCPActivityOutcome[] = [
      'success',
      'error',
      'denied_scope',
      'rejected',
      'expired',
      'unknown'
    ];
    for (const outcome of settled) {
      expect(activityPhase({ outcome })).toBe(outcome);
      expect(activityPhase({ outcome, approvalDecision: 'approved' })).toBe(outcome);
    }
  });

  /**
   * A rejected or expired approval carries its decision too, and neither is "running" — the guard
   * is on the decision being `approved`, not on there being one.
   */
  it('does not read a refusal as running', () => {
    expect(activityPhase({ outcome: 'pending', approvalDecision: 'rejected' })).toBe('waiting');
    expect(activityPhase({ outcome: 'pending', approvalDecision: 'expired' })).toBe('waiting');
  });
});

describe('the words and the tone', () => {
  /**
   * These are the words the FILTER's labels are written against (`AI_OUTCOME_OPTIONS`), so a user
   * narrowing by what they just read on a row finds it. Pinned as text because that is the
   * contract: the drawer and the window must say the same word about one call.
   */
  it('says what happened in a person’s words', () => {
    expect(ACTIVITY_PHASE_LABEL.error).toBe('failed');
    expect(ACTIVITY_PHASE_LABEL.rejected).toBe('declined');
    expect(ACTIVITY_PHASE_LABEL.denied_scope).toBe('refused');
    expect(ACTIVITY_PHASE_LABEL.running).toBe('running');
    expect(ACTIVITY_PHASE_LABEL.waiting).toBe('waiting');
    // A lost COMMIT reply: neither failed nor a success.
    expect(ACTIVITY_PHASE_LABEL.unknown).toBe('unknown');
  });

  /** Success is quiet: a mark on every row marks nothing, and most rows succeed. */
  it('keeps success muted and everything else coloured', () => {
    expect(activityPhaseTone('success')).toBe('var(--color-foreground-tertiary)');
    expect(activityPhaseTone('error')).toBe('var(--color-error)');
    expect(activityPhaseTone('denied_scope')).toBe('var(--color-error)');
    expect(activityPhaseTone('rejected')).toBe('var(--color-warning)');
    expect(activityPhaseTone('expired')).toBe('var(--color-warning)');
    expect(activityPhaseTone('unknown')).toBe('var(--color-warning)');
    expect(activityPhaseTone('running')).toBe('var(--color-accent)');
    expect(activityPhaseTone('waiting')).toBe('var(--color-info)');
  });
});
