/**
 * Every write of `mcpActivityController`, with the optimistic overlay and the countdown clock, on
 * the root's `ctx`. First click wins. `applied: false` means the broker settled a race. Approving a
 * query is one server step that claims and runs the review. The editor buffer is flushed first.
 */

import { type Ctx, computed, createMutation, type ReadSignal, signal } from '@kontsedal/olas-core';
import { errorMessage } from '@renderer/data/mutations';
import { type MCPPendingApproval, mcpPendingApprovalsQuery } from '@renderer/data/queries/mcp';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { tabGetQuery } from '@renderer/data/queries/tab';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import { sqlReviewDigest } from '@shared/providers/sql/sqlReviewDigest';
import { writeConfirmationDigest } from '@shared/writeConfirmation';
import type { ApprovalDecision, ReviewEndNote, ReviewEndNotes } from './mcpActivity.types';

/** The countdown's beat. One second, because the card renders whole seconds. */
const TICK_MS = 1000;

/** Another window changed the draft between what this one showed and the approval. */
export const DRAFT_CHANGED_TEXT =
  'The query or its values changed in another window. Check what the tab shows now and approve it again.';

/** A Redis console's text changed in another window between the flush and the read. */
export const CONSOLE_CHANGED_TEXT =
  'The command changed in another window. Check what the console shows now and approve it again.';

export interface McpApprovalsCollaborators {
  /** The sorted queue: it arms the clock, expires the overlay and finds what `decide` answers. */
  pending: ReadSignal<readonly MCPPendingApproval[]>;
  /**
   * False for a tab detached elsewhere; rechecked here as the invariant behind the disabled button.
   */
  ownsEditorFor: (tabId: string) => boolean;
}

export function createMcpApprovals(ctx: Ctx, collaborators: McpApprovalsCollaborators) {
  const { pending, ownsEditorFor } = collaborators;

  const resolving = signal<Record<string, ApprovalDecision>>({});
  const nowTick = signal(ctx.deps.now());
  const reviewEndNotes = signal<ReviewEndNotes>({});

  /** A boolean, so arrivals do not restart the interval. No timer while nothing waits. */
  const hasPending = computed(() => pending.value.length > 0);

  ctx.effect(() => {
    if (!hasPending.value) return undefined;
    // Re-read on arming: the last tick may be minutes old, and the first card would otherwise
    // render one stale second before the interval corrects it.
    nowTick.set(ctx.deps.now());
    const timer = setInterval(() => nowTick.set(ctx.deps.now()), TICK_MS);
    return () => clearInterval(timer);
  });

  /** Parallel: `latest-wins` would abort earlier decisions. */
  const resolveApprovalMutation = createMutation(ctx, {
    id: 'mcp.resolveApproval',
    mutate: (vars: { approvalId: string; decision: ApprovalDecision }, { signal }) =>
      ctx.deps.trpc.mcp.resolveApproval.mutate(vars, { signal })
  });

  /** The buffer flush — see the header. Raw: `decide`'s own `catch` reports the failure. */
  const approveAndExecuteMutation = createMutation(ctx, {
    id: 'providerApprovals.approveAndExecute',
    mutate: (
      vars: {
        tabId: string;
        approvalId: string;
        operationId: string;
        expectedDigest: string;
        overrideWriteProtection: boolean;
        /** A SQL draft's request revision the user saw. */
        expectedRequestRevision?: number;
      },
      { signal }
    ) => ctx.deps.trpc.providerApprovals.approveAndExecute.mutate(vars, { signal })
  });

  function clearResolving(approvalId: string): void {
    resolving.update((prev) => {
      if (!(approvalId in prev)) return prev;
      const next = { ...prev };
      delete next[approvalId];
      return next;
    });
  }

  /**
   * Wait for the code lane; a failed flush stops the approval, since the sidecar runs the stored
   * code.
   */
  async function flushEditorBuffer(tabId: string): Promise<void> {
    await ctx.deps.commands.saveLanes().flush(tabId);
  }

  const rejectAllMutation = createMutation(ctx, {
    id: 'mcp.rejectAllApprovals',
    mutate: (_vars: undefined, { signal }) =>
      ctx.deps.trpc.mcp.rejectAllApprovals.mutate(undefined, { signal })
  });

  /** Confirmed, and not optimistic: one click answers up to 25 requests. */
  async function rejectAll(): Promise<void> {
    const waiting = pending.peek().length;
    if (waiting === 0) return;

    const confirmed = await ctx.deps.confirm.ask({
      title: 'Decline all AI requests',
      message:
        waiting === 1
          ? 'Decline the request waiting for you? The assistant is told you declined it.'
          : `Decline all ${waiting} requests waiting for you? Each assistant is told you declined.`
    });
    if (!confirmed) return;

    try {
      await rejectAllMutation.run();
    } catch (err) {
      ctx.deps.toast.error('Failed to decline the requests', {
        detail: errorMessage(err, 'Unknown error')
      });
    } finally {
      void bindFor(ctx.deps.trpc, mcpPendingApprovalsQuery).invalidate();
    }
  }

  /**
   * Approve a SQL draft by the digest of what this window showed at the click. A draft another
   * window changed meanwhile is refused, and a later save makes the digest differ.
   */
  async function approveDraft(
    tabId: string,
    approval: MCPPendingApproval,
    approvalId: string,
    shown: { text: string | undefined; parameters: SqlRequest['parameters'] | undefined },
    overrideWriteProtection: boolean
  ): Promise<void> {
    const draft = await ctx.deps.trpc.tab.get.query({ id: tabId });
    if (
      draft?.type !== 'provider-query' ||
      draft.unavailable ||
      approval.operationId === undefined
    ) {
      throw new Error('The query to approve could not be read. Open its tab and try again.');
    }
    const text = shown.text ?? draft.request.text;
    const parameters = shown.parameters ?? draft.request.parameters;
    if (
      text !== draft.request.text ||
      JSON.stringify(parameters) !== JSON.stringify(draft.request.parameters)
    ) {
      throw new Error(DRAFT_CHANGED_TEXT);
    }
    await approveAndExecuteMutation.run({
      tabId,
      approvalId,
      operationId: approval.operationId,
      expectedDigest: await sqlReviewDigest({
        connectionId: draft.connectionId,
        configRevision: approval.configRevision ?? 1,
        database: draft.request.database,
        schema: draft.request.schema,
        text,
        resultLimit: draft.resultLimit,
        // The values the draft's strip showed: the sidecar binds what the user approved.
        parameters
      }),
      // The user's tick on a protected write, as MongoDB's branch sends it: the sidecar bypasses
      // the protection only with it.
      overrideWriteProtection: Boolean(approval.writeProtection && overrideWriteProtection),
      expectedRequestRevision: draft.requestRevision
    });
  }

  /** The Redis console form of `approveDraft`. */
  async function approveConsole(
    tabId: string,
    approval: MCPPendingApproval,
    approvalId: string,
    shown: string | undefined,
    overrideWriteProtection: boolean
  ): Promise<void> {
    const lane = ctx.deps.commands.consoleLane();
    await lane.flush(tabId);
    const tab = await ctx.deps.trpc.tab.get.query({ id: tabId });
    if (
      tab?.type !== 'redis' ||
      tab.unavailable ||
      tab.view !== 'console' ||
      !tab.console ||
      approval.operationId === undefined
    ) {
      throw new Error('The command to approve could not be read. Open its tab and try again.');
    }
    if (shown !== undefined && shown !== tab.console.text) throw new Error(CONSOLE_CHANGED_TEXT);
    await approveAndExecuteMutation.run({
      tabId,
      approvalId,
      operationId: approval.operationId,
      expectedDigest: await writeConfirmationDigest({
        connectionId: tab.connectionId,
        configRevision: approval.configRevision ?? 1,
        database: tab.database,
        code: tab.console.text
      }),
      // The user's tick on a protected write, as the SQL branch sends it: the sidecar claims a
      // write on a protected profile only with it.
      overrideWriteProtection: Boolean(approval.writeProtection && overrideWriteProtection),
      expectedRequestRevision: tab.console.requestRevision
    });
  }

  async function decide(
    approvalId: string,
    decision: ApprovalDecision,
    trustForSession = false,
    overrideWriteProtection = false
  ): Promise<void> {
    if (resolving.peek()[approvalId]) return;

    const approval = pending.peek().find((a) => a.id === approvalId);
    if (!approval) {
      // Clicked from a surface holding a row the queue no longer has. Same shape as
      // `applied: false`: nothing to say, something to reconcile.
      void bindFor(ctx.deps.trpc, mcpPendingApprovalsQuery).invalidate();
      return;
    }
    /** Kind `query` is the only one with a tab, and the only one the renderer then runs. */
    const runTabId =
      decision === 'approved' && approval.kind === 'query' ? approval.tabId : undefined;

    /** Fail closed: the main window cannot flush a detached tab's buffer. */
    if (runTabId && !ownsEditorFor(runTabId)) {
      ctx.deps.toast.error(
        'This request is open in a detached window. Approve it there, so the code you can see is the code that runs.'
      );
      return;
    }

    /** Fail closed: a protected approval needs the ticked override. */
    if (decision === 'approved' && approval.writeProtection && !overrideWriteProtection) {
      ctx.deps.toast.error(
        `${approval.writeProtection.connectionName} is write-protected. Tick the override on the request before approving it.`
      );
      return;
    }

    resolving.update((prev) => ({ ...prev, [approvalId]: decision }));
    try {
      if (runTabId) {
        /*
         * One call claims and runs the review with the digest of the flushed code; the sidecar
         * refuses a mismatch. The override counts only with a protection notice.
         */
        // What this window shows now, before any await: Approve binds it.
        const shown = ctx.deps.commands.saveLanes().shownRequest(runTabId);
        const shownCode = ctx.deps.editorBuffer.getCode(runTabId);
        // A console this window shows no editor for: the text its lane last saved here.
        const shownConsole = shownCode ?? ctx.deps.commands.consoleLane().saved(runTabId)?.text;
        await flushEditorBuffer(runTabId);
        // The tab's kind picks the branch. A window that holds no record of the tab (an approval
        // from the AI panel of a tab never opened here) reads it from the sidecar, or a SQL
        // draft would take MongoDB's branch.
        const record =
          bindFor(ctx.deps.trpc, tabGetQuery).peek(runTabId) ??
          (await ctx.deps.trpc.tab.get.query({ id: runTabId }));
        // A Redis console's review takes its own branch, never MongoDB's.
        if (record?.type === 'redis') {
          await approveConsole(
            runTabId,
            approval,
            approvalId,
            shownConsole,
            overrideWriteProtection
          );
          return;
        }
        if (record?.type === 'provider-query') {
          await approveDraft(
            runTabId,
            approval,
            approvalId,
            { text: shownCode ?? shown?.text, parameters: shown?.parameters },
            overrideWriteProtection
          );
          return;
        }
        const code =
          ctx.deps.editorBuffer.getCode(runTabId) ??
          (record?.type === 'query' ? record.code : undefined);
        const database = record?.type === 'query' ? record.dbName : approval.dbName;
        const connectionId = record?.type === 'query' ? record.connectionId : approval.connectionId;
        if (
          code === undefined ||
          database === undefined ||
          connectionId === undefined ||
          approval.operationId === undefined
        ) {
          throw new Error('The query to approve could not be read. Open its tab and try again.');
        }
        await approveAndExecuteMutation.run({
          tabId: runTabId,
          approvalId,
          operationId: approval.operationId,
          expectedDigest: await writeConfirmationDigest({
            connectionId,
            configRevision: approval.configRevision ?? 1,
            database,
            code
          }),
          overrideWriteProtection: Boolean(approval.writeProtection && overrideWriteProtection)
        });
      } else {
        const result = await resolveApprovalMutation.run({
          approvalId,
          decision,
          ...(trustForSession ? { trustForSession } : {})
        });
        if (!result.applied) {
          clearResolving(approvalId);
          void bindFor(ctx.deps.trpc, mcpPendingApprovalsQuery).invalidate();
          return;
        }
      }
      // The overlay is NOT cleared here. The row is still in the cached queue until the
      // `mcp:approval-resolved` push (or the 15s poll) drops it, and clearing now would flash
      // the card back for those milliseconds. The effect below owns the clear.
    } catch (err) {
      clearResolving(approvalId);
      ctx.deps.toast.error(
        `Failed to ${decision === 'approved' ? 'approve' : 'reject'} the AI request`,
        { detail: errorMessage(err, 'Unknown error') }
      );
      void bindFor(ctx.deps.trpc, mcpPendingApprovalsQuery).invalidate();
    }
  }

  /** Drop overlay entries whose approval left the queue; tracks `pending` only. */
  ctx.effect(() => {
    const live = new Set(pending.value.map((a) => a.id));
    const current = resolving.peek();
    const settled = Object.keys(current).filter((id) => !live.has(id));
    if (settled.length === 0) return;
    const next = { ...current };
    for (const id of settled) delete next[id];
    resolving.set(next);
  });

  /**
   * Tell the review banner the AI stopped waiting; a timeout or decline gets `Copy to new query`.
   */
  ctx.on(ctx.deps.events.mcpApprovalSettled, ({ approvalId, outcome, tabId, decidedBy }) => {
    const note: ReviewEndNote | null =
      outcome === 'expired'
        ? 'expired'
        : outcome === 'rejected'
          ? decidedBy === 'system'
            ? 'cancelled'
            : 'declined'
          : null;
    if (note !== null && tabId) {
      reviewEndNotes.update((prev) => (prev[tabId] === note ? prev : { ...prev, [tabId]: note }));
    }
    clearResolving(approvalId);
  });

  function dismissReviewNote(tabId: string): void {
    reviewEndNotes.update((prev) => {
      if (!(tabId in prev)) return prev;
      const next = { ...prev };
      delete next[tabId];
      return next;
    });
  }

  return {
    resolving,
    nowTick,
    reviewEndNotes,
    /** Without the tick a protected approval is refused above. */
    approve: (approvalId: string, overrideWriteProtection = false) =>
      decide(approvalId, 'approved', false, overrideWriteProtection),
    /** Approve and trust the tool for the session, in sidecar memory only (`sessionTrust.ts`). */
    approveAndTrust: (approvalId: string) => decide(approvalId, 'approved', true),
    reject: (approvalId: string) => decide(approvalId, 'rejected'),
    rejectAll,
    dismissReviewNote
  };
}
