/**
 * Whether the buffer on screen is still the query the assistant submitted.
 *
 * It is not `preview.code !== live`: `argsPreview.code` is CAPPED at `ARGS_CODE_MAX_BYTES` by the
 * server's args summariser, so a long query never equals its own buffer. A naive comparison
 * would report an edit nobody made, and a confirmation that fires for nothing gets ignored the
 * one time it means something.
 */
import { isEditedFromProposal, proposedCodeOf } from '@renderer/features/aiActivity/proposedCode';
import { ARGS_CODE_MAX_BYTES, type MCPApprovalSummary } from '@shared/mcp/mcpApprovals';
import { describe, expect, it } from 'vitest';

const approval = (argsPreview: Record<string, unknown>) =>
  ({
    id: 'ap-1',
    kind: 'query',
    toolName: 'query_execute',
    risk: 'destructive',
    sessionId: 's-1',
    summary: 'Run a query',
    argsPreview,
    tabId: 't1',
    requestedAt: 0,
    holdUntil: 0,
    expiresAt: 0,
    status: 'pending'
  }) as MCPApprovalSummary;

/** What `capCode` produces: the first `ARGS_CODE_MAX_BYTES` characters plus a marker. */
const truncated = (code: string) =>
  `${code.slice(0, ARGS_CODE_MAX_BYTES)}\n/* ... truncated, ${code.length} characters total */`;

describe('proposedCodeOf', () => {
  it('reads the submitted query off the preview', () => {
    expect(proposedCodeOf(approval({ code: 'db.users.find()' }))).toBe('db.users.find()');
  });

  it('answers null for an approval that carries no code', () => {
    expect(proposedCodeOf(approval({ connectionId: 'c1' }))).toBeNull();
    expect(proposedCodeOf(null)).toBeNull();
    // `metadata` mode records the query as a size, not a string. Not a code preview.
    expect(proposedCodeOf(approval({ code: { length: 42 } }))).toBeNull();
  });
});

describe('isEditedFromProposal — a query inside the cap', () => {
  it('is not edited when the buffer matches', () => {
    expect(isEditedFromProposal('db.users.find()', 'db.users.find()')).toBe(false);
  });

  it('is edited on any difference', () => {
    expect(isEditedFromProposal('db.users.find()', 'db.users.find({ a: 1 })')).toBe(true);
    // Whitespace counts: it is what will run.
    expect(isEditedFromProposal('db.users.find()', 'db.users.find() ')).toBe(true);
  });

  it('is not edited when this window has no buffer for the tab', () => {
    // The tab was never typed in, or its editor lives in another webview. Either way the code
    // the assistant sent is still what is stored.
    expect(isEditedFromProposal('db.users.find()', undefined)).toBe(false);
  });

  it('is not edited when there is no proposal to compare against', () => {
    expect(isEditedFromProposal(null, 'anything at all')).toBe(false);
  });

  it('handles an empty buffer as an edit, not as an absence', () => {
    expect(isEditedFromProposal('db.users.find()', '')).toBe(true);
  });
});

describe('isEditedFromProposal — a query past the cap', () => {
  const long = `${'a'.repeat(ARGS_CODE_MAX_BYTES)}TAIL`;

  it('does not call an untouched long query edited', () => {
    expect(isEditedFromProposal(truncated(long), long)).toBe(false);
  });

  it('sees an edit inside the visible head', () => {
    const editedHead = `b${'a'.repeat(ARGS_CODE_MAX_BYTES - 1)}TAIL`;

    expect(isEditedFromProposal(truncated(long), editedHead)).toBe(true);
  });

  /**
   * The known blind spot, asserted so it is a decision rather than a surprise: a change PAST the
   * cap cannot be seen from here, so it reads as unedited. Safe in the only direction that
   * matters — the banner's own sentence still promises that approving runs what is on screen.
   */
  it('cannot see an edit past the cap, and says not-edited rather than guessing', () => {
    expect(isEditedFromProposal(truncated(long), `${'a'.repeat(ARGS_CODE_MAX_BYTES)}OTHER`)).toBe(
      false
    );
  });

  it('sees a buffer cut back below the cap', () => {
    // The original was longer than the cap, so anything shorter than it is a deletion.
    expect(isEditedFromProposal(truncated(long), 'a'.repeat(ARGS_CODE_MAX_BYTES - 1))).toBe(true);
  });
});
