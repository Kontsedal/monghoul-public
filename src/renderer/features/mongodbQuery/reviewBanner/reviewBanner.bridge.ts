/**
 * Selects this tab's row out of the app-wide approval queue with a `find`: at most one approval is
 * open per tab, so a per-tab index in a controller would be a second copy of the queue. "You edited
 * this" needs the live editor buffer, read through `subscribeEditorCode` as a
 * `useSyncExternalStore` source (`editor/codeStore.ts`); the decision is the pure
 * `isEditedFromProposal`.
 */
import { useValue } from '@kontsedal/olas-react';
import { getEditorCode, subscribeEditorCode } from '@renderer/editor/codeStore';
import type { MCPActivityApi } from '@renderer/features/aiActivity/mcpActivity.controller';
import { isEditedFromProposal, proposedCodeOf } from '@renderer/features/aiActivity/proposedCode';
import { useCallback, useMemo, useSyncExternalStore } from 'react';
import type { ReviewBannerController } from './reviewBanner.view.types';

/**
 * `kind` is the tab's: a Redis console's card preview is the log's redacted line, so it never
 * equals the buffer. The console tells an edit itself, by the digest of its text
 * (`redisConsoleController.editedFromReview`), and passes it as `consoleEdited`.
 * It has no `Copy to new query`.
 */
export function useReviewBannerBridge(
  api: MCPActivityApi,
  tabId: string,
  kind: 'query' | 'redis-console' = 'query',
  consoleEdited = false
): ReviewBannerController {
  const pending = useValue(api.pending);
  const resolvingMap = useValue(api.resolving);
  const endNotes = useValue(api.reviewEndNotes);

  const liveCode = useSyncExternalStore(
    useCallback((onChange: () => void) => subscribeEditorCode(tabId, onChange), [tabId]),
    useCallback(() => getEditorCode(tabId), [tabId])
  );

  const approval = pending.find((row) => row.tabId === tabId) ?? null;
  const resolving = approval !== null && Boolean(resolvingMap[approval.id]);
  const ended = endNotes[tabId] ?? null;
  const edited =
    kind === 'query'
      ? isEditedFromProposal(proposedCodeOf(approval), liveCode)
      : approval !== null && consoleEdited;

  return useMemo(
    () => ({
      approval,
      resolving,
      ended,
      edited,
      isDetachedWindow: api.isDetachedWindow,
      onReview: () => {
        if (approval) api.openDrawer(approval.id);
      },
      onApprove: (overrideWriteProtection = false) => {
        if (approval) void api.approve(approval.id, overrideWriteProtection);
      },
      onReject: () => {
        if (approval) void api.reject(approval.id);
      },
      onDismiss: () => api.dismissReviewNote(tabId),
      onCopyToNewQuery: () => void api.copyToNewQuery(tabId),
      canCopy: kind === 'query',
      noun: kind === 'query' ? 'query' : 'command',
      // A Redis console's hints are sentences, with nothing to jump to.
      ...(kind === 'query' ? { onRevealHint: (hint: string) => api.revealInTab(tabId, hint) } : {})
    }),
    [api, tabId, kind, approval, resolving, ended, edited]
  );
}
