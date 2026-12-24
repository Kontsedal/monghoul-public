/**
 * Read an assistant's submitted query back off an approval, and decide whether the buffer on screen
 * still matches it. Not `preview.code !== live`: `argsPreview.code` is capped at
 * `ARGS_CODE_MAX_BYTES` with a marker (`sidecar/mcp/activity/mcpArgsSummary.ts`), so a long query would always
 * read as edited. So `false` means no visible difference, which includes a difference past the cap;
 * that error is harmless, because the banner already says approving runs what is on screen.
 */
import { ARGS_CODE_MAX_BYTES, type MCPApprovalSummary } from '@shared/mcp/mcpApprovals';
import { isCommandProviderId } from '@shared/providers/command/commandRequest';

/**
 * Whether an approval's `destructiveHints` are names in its code, which the editor can find and
 * jump to. MongoDB's and SQL's are method and statement names. A command engine's (Redis) are the
 * review's sentences, such as `DEL or UNLINK of more than one key`, so they are no text in the
 * editor and show as plain labels. The card's args name the engine.
 */
export function hintsNameCode(approval: MCPApprovalSummary): boolean {
  const providerId = approval.argsPreview['providerId'];
  return !(typeof providerId === 'string' && isCommandProviderId(providerId));
}

/**
 * The query an assistant asked to run, as recorded. `null` for an approval that carries no code —
 * every tool outside `CODE_TOOLS`, and any request whose args mode dropped it.
 */
export function proposedCodeOf(approval: MCPApprovalSummary | null): string | null {
  const code = approval?.argsPreview['code'];
  return typeof code === 'string' ? code : null;
}

/**
 * Has the user changed the proposal, in a way that can be SEEN from here?
 *
 * `live` is the editor buffer for this tab in THIS window, or `undefined` when there is none —
 * the tab was never typed in, or its editor lives in another webview. Absent is not "edited": an
 * untouched tab still holds the code the assistant sent.
 */
export function isEditedFromProposal(proposed: string | null, live: string | undefined): boolean {
  if (proposed === null || live === undefined) return false;

  // Untruncated: everything the assistant sent is here, so the comparison is exact.
  if (proposed.length <= ARGS_CODE_MAX_BYTES) return live !== proposed;

  // Truncated. All that is known is the first `ARGS_CODE_MAX_BYTES` characters, so a difference
  // is only VISIBLE inside them — or in the buffer having shrunk below the cap, which the
  // original could not have done and still been truncated.
  if (live.length < ARGS_CODE_MAX_BYTES) return true;
  return !live.startsWith(proposed.slice(0, ARGS_CODE_MAX_BYTES));
}
