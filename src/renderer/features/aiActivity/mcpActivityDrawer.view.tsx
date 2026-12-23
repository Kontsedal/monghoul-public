/**
 * The AI Activity drawer — the queue in full, and the trail underneath it.
 *
 * The approval cards with their whole argument list, plus everything that has already happened.
 *
 * The feed is a plain `map`. It is capped at 50 rows by the query, which is under the point where
 * a virtualizer earns its keep — the Logs modal's AI view is the surface that pages through the
 * whole trail.
 */
import { Drawer } from '@renderer/components/drawer';
import type { MCPActivityListRow } from '@renderer/data/queries/mcp';
import {
  ACTIVITY_PHASE_LABEL,
  activityPhase,
  activityPhaseTone,
  type MCPActivityPhase
} from '@renderer/features/aiActivity/activityPhase';
import { Badge } from '@renderer/primitives/display/badge';
import { Button } from '@renderer/primitives/form/button';
import { timeAgo } from '@renderer/utils/formatters';
import { describeClients, describeClientsTitle } from '@shared/mcp/mcpSessions';
import { memo, useEffect, useState } from 'react';
import type { IconType } from 'react-icons';
import {
  MdAutorenew,
  MdBlock,
  MdCheck,
  MdErrorOutline,
  MdHelpOutline,
  MdHourglassEmpty,
  MdScheduleSend,
  MdSettings
} from 'react-icons/md';
import { ApprovalCard } from './components/approvalCard';
import type { McpActivityDrawerController } from './mcpActivity.view.types';

/**
 * The phase as a glyph, shape first and colour second: red for a failure and amber for a human "no"
 * collapse under dichromacy (WCAG 1.4.1), and a shape survives that and a greyscale screenshot.
 * `waiting` and `running` are both `outcome: 'pending'` but get different marks (an hourglass for
 * "your turn", a spinner for "running"); the phase is derived in
 * `features/aiActivity/activityPhase.ts`.
 */
const PHASE_ICON: Record<MCPActivityPhase, IconType> = {
  success: MdCheck,
  error: MdErrorOutline,
  denied_scope: MdBlock,
  rejected: MdBlock,
  expired: MdScheduleSend,
  // A write whose COMMIT had no reply: a question, neither a tick nor a cross.
  unknown: MdHelpOutline,
  waiting: MdHourglassEmpty,
  running: MdAutorenew
};

/**
 * One line of the trail: when, what happened, what it was, how long it took. No protocol words: the
 * sentence comes from the presenter registry that writes the approval card (attached by
 * `MCPActivityModel`), so a row and its card describe a call the same way. No risk badge on a
 * completed call; risk shows where it changes a decision (permissions, filters, the card). A
 * distinct glyph leads, with a word beside anything that is not a plain success.
 */
const FeedRow = memo(function FeedRow({
  entry,
  first,
  onOpen
}: {
  entry: MCPActivityListRow;
  first: boolean;
  onOpen: (activityId: string) => void;
}) {
  const phase = activityPhase(entry);
  const Icon = PHASE_ICON[phase];
  const tone = activityPhaseTone(phase);
  /** `title` is built from the redacted args by the sidecar; the raw name is the last resort. */
  const what =
    entry.type === 'session_init'
      ? 'Assistant connected'
      : (entry.title ?? entry.toolName ?? 'Unknown tool');

  return (
    <li
      data-testid="mcp-drawer-feed-row"
      style={{ borderTop: first ? 'none' : '1px solid var(--color-border)' }}
    >
      {/*
        A BUTTON, because the row goes somewhere: the whole stored record — every argument, the
        untruncated error, the links to the operation log and the tab — is in the AI Activity
        window's detail pane, and a row must reach its own detail.

        The button, not the `li`, carries the accessible name: `aria-label` on a bare list item is
        what `useAriaPropsSupportedByRole` is right about, and a button needs one here anyway —
        the glyph is decorative and the rest is scattered across four elements, so without it a
        screen reader reads a sentence and three loose fragments in visual order.
      */}
      <button
        type="button"
        onClick={() => onOpen(entry.id)}
        data-testid="mcp-drawer-feed-open"
        className="w-full flex items-baseline gap-2 px-3 py-1.5 text-11 text-left transition-colors hover:bg-hover"
        aria-label={`${what}: ${ACTIVITY_PHASE_LABEL[phase]}`}
        title="Show this call in AI Activity"
      >
        {/* Time first: it is what the eye scans a log by, and the one column always present.
          `w-14` and `nowrap` because the label is up to seven characters — "14m ago" wrapped
          inside a 40px column and made every row it touched double height. */}
        <span
          className="shrink-0 w-14 whitespace-nowrap font-mono tabular-nums"
          style={{ color: 'var(--color-foreground-tertiary)' }}
        >
          {timeAgo(entry.createdAt, 'coarse')}
        </span>
        <span
          className="shrink-0 self-center"
          style={{ color: tone }}
          data-testid={`mcp-feed-icon-${phase}`}
          aria-hidden="true"
        >
          <Icon size={12} />
        </span>
        <span
          className="flex-1 truncate"
          style={{ color: 'var(--color-foreground)' }}
          title={entry.toolName ?? undefined}
          data-testid="mcp-feed-what"
        >
          {what}
        </span>
        {/* Anything that is not a plain success says so. The DECISION is not shown separately: a
          `rejected` or `expired` row is that decision, and on an approved-then-failed call the
          word that matters is "failed". */}
        {phase !== 'success' && (
          <span
            className="shrink-0"
            data-testid={`mcp-feed-outcome-${phase}`}
            style={{ color: tone }}
          >
            {ACTIVITY_PHASE_LABEL[phase]}
          </span>
        )}
        {/* Tool calls only. A `session_init` row's duration is the MCP handshake, which is a number
          about the transport rather than about anything the assistant did — and a connection
          reading `18900ms` beside a query reading `12ms` invites a comparison that means
          nothing. */}
        {entry.type !== 'session_init' && entry.durationMs !== undefined && (
          <span
            className="shrink-0 font-mono tabular-nums"
            style={{ color: 'var(--color-foreground-tertiary)' }}
            data-testid="mcp-feed-duration"
          >
            {entry.durationMs}ms
          </span>
        )}
      </button>
    </li>
  );
});

export const McpActivityDrawerView = memo(function McpActivityDrawerView({
  controller
}: {
  controller: McpActivityDrawerController;
}) {
  const {
    serverOn,
    port,
    serverFailed = false,
    sessionClients,
    pending,
    resolving,
    onApprove,
    onReject,
    onApproveAndTrust,
    onRejectAll,
    feed,
    isFeedLoading,
    isQueueLoading,
    onOpenSettings,
    onOpenLogs,
    onOpenActivity,
    onOpenTab,
    onRevealHint,
    focusApprovalId,
    onFocusHandled
  } = controller;

  /**
   * Land on the row `focusApprovalId` names, searching the queue's own scroller only. The scroller
   * is state, not a ref: the cue is set before the drawer opens, so the first render may come while
   * the `Drawer` shell renders nothing, and a ref filling in later re-runs no effect. A state
   * change from `null` to the element does.
   */
  const [queueEl, setQueueEl] = useState<HTMLDivElement | null>(null);

  useEffect(() => {
    if (focusApprovalId === null) return;
    const row = queueEl?.querySelector<HTMLElement>(
      `[data-approval-card="${CSS.escape(focusApprovalId)}"]`
    );
    if (row) {
      row.scrollIntoView({ block: 'nearest' });
      row.focus();
      // One-shot: a cue left set would take focus back on the next poll.
      onFocusHandled();
      return;
    }
    // No row. Either the queue is not on screen yet — try again when it is — or the approval was
    // decided between the click and here, in which case there is nothing to land on ever and the
    // cue has to go, or it would fire at an unrelated row the next time the drawer opens.
    if (!pending.some((card) => card.approval.id === focusApprovalId)) onFocusHandled();
  }, [queueEl, focusApprovalId, onFocusHandled, pending]);

  return (
    <Drawer
      id="mcp-activity"
      title="AI Activity"
      width={380}
      narrowSummary={
        /* The approval queue is the one thing here that needs an answer, so the summary leads
           with it. A reader who sees nothing waiting has no reason to widen the panel.

           The client count follows it because the header's badge is dropped at this width, and
           that badge was the only place the app said an assistant is attached. A summary state
           that loses a fact is a worse summary than one that reports it. */
        <p className="text-11 leading-snug text-foreground-secondary">
          {pending.length > 0
            ? `${pending.length} waiting for you. Widen this panel to answer.`
            : 'Nothing waiting. Widen this panel to see activity.'}
          {sessionClients.length > 0 ? ` ${describeClients(sessionClients)}.` : ''}
        </p>
      }
      headerActions={
        <div className="flex items-center gap-1.5">
          {sessionClients.length > 0 && (
            <Badge variant="neutral" title={describeClientsTitle(sessionClients)}>
              {describeClients(sessionClients)}
            </Badge>
          )}
          <button
            type="button"
            onClick={onOpenSettings}
            className="p-1 rounded transition-colors text-foreground-tertiary hover:bg-hover"
            title="AI Access settings"
            aria-label="AI Access settings"
            data-testid="mcp-drawer-settings"
          >
            <MdSettings size={14} />
          </button>
        </div>
      }
    >
      <div
        className="px-3 py-1.5 text-[11px] border-b shrink-0"
        style={{
          borderColor: 'var(--color-border)',
          color: 'var(--color-foreground-tertiary)'
        }}
        data-testid="mcp-drawer-status"
      >
        {!serverOn ? (
          'Server off'
        ) : serverFailed ? (
          'Server not running'
        ) : (
          <>
            Server on
            {port !== null && <> · port {port}</>}
          </>
        )}
      </div>

      {!serverOn || serverFailed ? (
        <div className="px-3 py-4 flex flex-col items-start gap-2">
          <p className="text-xs" style={{ color: 'var(--color-foreground-secondary)' }}>
            {serverFailed
              ? 'AI access could not start, so no assistant can connect. The settings give the reason and a Retry.'
              : 'AI access is off.'}
          </p>
          <Button variant="secondary" size="sm" onClick={onOpenSettings}>
            Open settings
          </Button>
        </div>
      ) : (
        <>
          {/*
            The queue has not answered yet — distinct from having answered "nothing".
            `mcp.focusApprovals` can open this drawer during that window, so the drawer has to say
            why the queue is blank rather than implying it is empty.
          */}
          {isQueueLoading && pending.length === 0 && (
            <div
              className="px-3 py-2 text-11"
              style={{ color: 'var(--color-foreground-tertiary)' }}
              data-testid="mcp-queue-loading"
            >
              Loading approval queue…
            </div>
          )}
          {pending.length > 0 && (
            /**
             * The queue scrolls inside its own bounded block: `MAX_PENDING` is 25 cards of about
             * 120px, so unbounded it would push the feed and the "View all activity" footer off the
             * drawer. `max-h-[45%]` keeps both in view. The count is `pending.length` and sits
             * outside the scroller, so it always matches the rows a user can see.
             */
            <div
              className="shrink-0 border-b flex flex-col max-h-[45%]"
              style={{ borderColor: 'var(--color-border)' }}
              data-testid="mcp-drawer-queue"
            >
              {/* A heading above a group: uppercase, mono, no tracking — the house rule for
                  chrome you scan down a column rather than read.

                  The safe default lives HERE, once, not on every card. It is a standing property
                  of the queue rather than a fact about any one request, and a reassurance
                  repeated five times down a column stops being read as one. The cards each count
                  their own deadline, which is the part that differs. */}
              <div className="flex items-center gap-2 px-3 pt-2 pb-1 shrink-0">
                <div className="flex flex-col gap-0.5">
                  <span
                    className="text-10 font-mono uppercase"
                    style={{ color: 'var(--color-foreground-tertiary)' }}
                  >
                    Waiting for you ({pending.length})
                  </span>
                  <span
                    className="text-10"
                    style={{ color: 'var(--color-foreground-tertiary)' }}
                    data-testid="mcp-drawer-queue-safe-default"
                  >
                    Nothing runs if you ignore {pending.length === 1 ? 'it' : 'them'}.
                  </span>
                </div>
                <span className="flex-1" />
                {/* The user's side of the broker's 25-request cap. Past it the sidecar starts
                    telling clients the queue is full, and answering every card one at a
                    time is outpaced by a model in a loop. Shown from two, because declining "all" of one is just declining it. */}
                {pending.length > 1 && (
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={onRejectAll}
                    data-testid="mcp-drawer-reject-all"
                  >
                    Decline all
                  </Button>
                )}
              </div>
              <div
                ref={setQueueEl}
                className="px-3 pb-2 flex flex-col gap-1.5 overflow-y-auto"
                data-testid="mcp-drawer-queue-scroll"
              >
                {pending.map((card) => (
                  <ApprovalCard
                    key={card.approval.id}
                    card={card}
                    resolving={Boolean(resolving[card.approval.id])}
                    onApprove={(override) => onApprove(card.approval.id, override)}
                    onApproveAndTrust={() => onApproveAndTrust(card.approval.id)}
                    onReject={() => onReject(card.approval.id)}
                    // Only a `query` approval has a tab, and it is the kind whose decision
                    // cannot be made from the card at all.
                    {...(card.approval.tabId
                      ? {
                          onOpenTab: () => onOpenTab(card.approval.tabId as string),
                          onRevealHint: (hint: string) =>
                            onRevealHint(card.approval.tabId as string, hint)
                        }
                      : {})}
                  />
                ))}
              </div>
            </div>
          )}

          <div className="flex-1 min-h-0 overflow-y-auto" data-testid="mcp-drawer-feed">
            {feed.length === 0 ? (
              <p
                className="px-3 py-4 text-11"
                style={{ color: 'var(--color-foreground-tertiary)' }}
                data-testid="mcp-drawer-feed-empty"
              >
                {isFeedLoading
                  ? 'Loading activity…'
                  : 'No activity yet. Tool calls show up here as they happen.'}
              </p>
            ) : (
              /* A real <ul>. It is a list of events, and the rows need an accessible NAME —
                 `aria-label` on a bare div is unsupported (the element is `generic`), which is
                 what `useAriaPropsSupportedByRole` is right about. `listitem` takes one, and the
                 list also gives a screen-reader user the count and a way to walk it. */
              <ul className="list-none m-0 p-0">
                {feed.map((entry, index) => (
                  <FeedRow
                    key={entry.id}
                    entry={entry}
                    first={index === 0}
                    onOpen={onOpenActivity}
                  />
                ))}
              </ul>
            )}
          </div>

          {/*
            This band sits beside the query result's pagination bar, so it takes that bar's
            height and colours and the two read as one strip. Height: `py-1` around a
            `.footer-btn` (2px padding on a `text-11` line) equals `py-1` around the pagination
            bar's page button (`py-0.5` on the same line). The two stay equal when a theme scales
            `--text-11px`, which a pinned pixel height would not survive. Colours: the pagination
            tokens themselves, so a theme that restyles that bar restyles this band too.
          */}
          <div
            className="shrink-0 border-t px-3 py-1 min-h-6 flex items-center"
            style={{
              borderColor: 'var(--color-section-resultViewer-paginationBorder)',
              backgroundColor: 'var(--color-section-resultViewer-paginationBackground)'
            }}
          >
            <button
              type="button"
              onClick={onOpenLogs}
              data-testid="mcp-drawer-logs"
              className="footer-btn text-11"
            >
              View all activity
            </button>
          </div>
        </>
      )}
    </Drawer>
  );
});
