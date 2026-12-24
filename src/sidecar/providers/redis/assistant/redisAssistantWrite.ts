/**
 * The rules an assistant's Redis write shares between `query_execute` and the review's claim; no
 * tab or broker imports. `assistantWriteReasons` is the console's `reviewOf` without its error:
 * argument reasons, then key reasons from one bounded `TYPE` pipeline, and a failed read never
 * refuses (the keys are `not-checked-existing`, so the user is asked). `redisEditRefusal` is SQL's
 * `editRefusal`: an edited write passes only where the user's own Run would not ask for more than
 * the card showed.
 */
import type { MCPApprovalSummary } from '@shared/mcp/mcpApprovals';
import { REDIS_REVIEW_LABELS } from '@shared/providers/redis/redisWriteReview';
import type { CommandRun, CommandRunPlan, CommandRunProfile } from '../../command/commandProviders';
import { redisReviewStatic } from '../run/redisReview';

/** An edit made the text destructive, and the card the user approved did not say so. */
export const REDIS_EDIT_MADE_DESTRUCTIVE_TEXT =
  'The edited command can delete or replace data, and this review did not say so. Undo the edit, or reject the request and run the command yourself to confirm it.';
/** An edit made the text a write on a write-protected connection, and the card had no notice. */
export const REDIS_EDIT_WRITES_PROTECTED_TEXT =
  'The edited command writes to a write-protected connection, and this review did not say so. Undo the edit, or reject the request and run the command yourself to confirm it.';
/** An edit made the text a write on a read-only connection. */
export const REDIS_EDIT_WRITES_READ_ONLY_TEXT =
  'The edited command changes data, and this connection is read-only. Undo the edit to approve the request.';
/** The text was not edited, and the server's keys now give a reason the card did not show. */
export const REDIS_KEYS_CHANGED_TEXT =
  'The keys changed after the card opened: this write now deletes or replaces data the card did not name. Ask the assistant to send it again.';
/** The text was not edited, and the keys could not be read again before the run. */
export const REDIS_KEYS_NOT_CHECKED_TEXT =
  'The keys could not be read again before the run, so this card may not show all the data the write replaces. Approve again, or ask the assistant to send it again.';
/** The text was not edited, and the profile was made write-protected after the card opened. */
export const REDIS_BECAME_PROTECTED_TEXT =
  'The connection became write-protected after the card opened. Ask the assistant to send it again.';
/** The text was not edited, and the profile was made read-only after the card opened. */
export const REDIS_BECAME_READ_ONLY_TEXT =
  'The connection became read-only after the card opened. Ask the assistant to send it again.';

/** The card's label of keys the review could not check. */
export const REDIS_NOT_CHECKED_HINT = REDIS_REVIEW_LABELS['not-checked-existing'];

/** The bound of the `TYPE` reads, as the console's review has (`REVIEW_READ_MS`). */
const READ_MS = 5000;

/** The labels a card with `not-checked-existing` covers: the reasons the server's keys give. */
const KEY_LABELS = new Set<string>([
  REDIS_REVIEW_LABELS['rename-existing'],
  REDIS_REVIEW_LABELS['mset-existing'],
  REDIS_REVIEW_LABELS['store-existing'],
  REDIS_REVIEW_LABELS['set-other-type']
]);

/**
 * The labels of a planned write's reasons, and whether it is destructive. A read has none. The
 * profile may be a promise: one that fails (`PASSWORD_REQUIRED`) is a read that fails.
 */
export async function assistantWriteReasons(
  run: Pick<CommandRun, 'reasons' | 'dynamicReasons'>,
  plan: CommandRunPlan,
  profile: CommandRunProfile | Promise<CommandRunProfile>,
  database: string,
  signal?: AbortSignal
): Promise<{ labels: string[]; destructive: boolean }> {
  if (plan.facts.commandClass !== 'write') return { labels: [], destructive: false };
  const labels = run.reasons(plan).map((reason) => reason.label);
  let dynamic: string[];
  try {
    const read = await profile;
    if (!run.dynamicReasons) throw new Error('No read of the keys');
    const found = await run.dynamicReasons(
      plan,
      read,
      database,
      signal ?? AbortSignal.timeout(READ_MS)
    );
    dynamic = found.map((reason) => reason.label);
  } catch {
    // The keys were not read, so the user is asked about them.
    dynamic = redisReviewStatic(plan.text).candidates.length > 0 ? [REDIS_NOT_CHECKED_HINT] : [];
  }
  const all = [...new Set([...labels, ...dynamic])];
  return { labels: all, destructive: plan.facts.destructive || all.length > 0 };
}

/**
 * Why the claim refuses the edited text, or undefined. A read passes. A write passes only on a
 * profile that is not read-only, under a destructive card
 * that shows each of its reasons when it is destructive, and under a card with the notice on a
 * protected profile. A card that shows `not-checked-existing` covers the four reasons the server's
 * keys give, because the user already saw that the keys were not checked.
 *
 * `edited` is false when the stored text is the one the assistant sent: then the server or the
 * profile changed after the card opened, and the words say that, not that the user edited it.
 */
export function redisEditRefusal(
  plan: Pick<CommandRunPlan, 'facts'>,
  labels: readonly string[],
  approval: Pick<MCPApprovalSummary, 'risk' | 'writeProtection' | 'destructiveHints'>,
  profile: Pick<CommandRunProfile, 'target' | 'writeProtection'>,
  edited = true
): string | undefined {
  if (plan.facts.commandClass !== 'write') return undefined;
  if (profile.target.config.accessMode === 'read-only') {
    return edited ? REDIS_EDIT_WRITES_READ_ONLY_TEXT : REDIS_BECAME_READ_ONLY_TEXT;
  }
  if (plan.facts.destructive || labels.length > 0) {
    // A DEL card does not cover an edit to an LTRIM: each reason the edit has must be on it.
    const shown = approval.destructiveHints ?? [];
    const notChecked = shown.includes(REDIS_NOT_CHECKED_HINT);
    const covered = (label: string) =>
      shown.includes(label) || (notChecked && KEY_LABELS.has(label));
    const missing = approval.risk === 'destructive' ? labels.filter((l) => !covered(l)) : labels;
    if (approval.risk !== 'destructive' || missing.length > 0) {
      if (edited) return REDIS_EDIT_MADE_DESTRUCTIVE_TEXT;
      // The same text: only a read of the keys can give a reason the card did not show.
      return missing.length === 1 && missing[0] === REDIS_NOT_CHECKED_HINT
        ? REDIS_KEYS_NOT_CHECKED_TEXT
        : REDIS_KEYS_CHANGED_TEXT;
    }
  }
  if (profile.writeProtection && approval.writeProtection === undefined) {
    return edited ? REDIS_EDIT_WRITES_PROTECTED_TEXT : REDIS_BECAME_PROTECTED_TEXT;
  }
  return undefined;
}
