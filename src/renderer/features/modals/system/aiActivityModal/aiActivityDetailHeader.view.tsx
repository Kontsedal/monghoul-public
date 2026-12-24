/**
 * The top of the AI Activity detail: what the call did and how it ended, who asked and where it
 * landed, and the links. "Open operation log" and "Go to tab" are soft links (the ids outlive their
 * targets), so the first verifies before navigating and the second shows only while the tab is
 * open. "Reopen" rebuilds a closed tab from the kept query.
 */
import type { MCPActivityListRow } from '@renderer/data/queries/mcp';
import {
  ACTIVITY_PHASE_LABEL,
  activityPhase,
  activityPhaseTone
} from '@renderer/features/aiActivity/activityPhase';
import { riskLabel } from '@renderer/features/aiActivity/mcpRiskLabels';
import type { LogsAiActions } from '@renderer/features/modals/system/aiActivityModal/aiActivityModal.types';
import { Button } from '@renderer/primitives/form/button';
import { formatDateTime, formatDuration } from '@renderer/utils/formatters';
import { MdOpenInNew, MdPostAdd, MdTab } from 'react-icons/md';
import { OutcomeIcon } from './aiActivityList.view';

/**
 * The risk's colour in the detail header. The words are `mcpRiskLabels.ts`'s, the same ones the
 * approval card and the Risk filter use. A read is quiet, as a success is.
 */
const RISK_TONE = {
  read: 'var(--color-foreground-tertiary)',
  write: 'var(--color-warning)',
  destructive: 'var(--color-error)'
} as const;

export function AiActivityDetailHeader({
  entry,
  actions
}: {
  entry: MCPActivityListRow;
  actions: LogsAiActions;
}) {
  /*
   * What the call DID, in the sidecar's own words — the same `title` the list beside this pane
   * and the drawer's feed show, built by the presenter registry that wrote the approval card's
   * copy. The raw tool name stays as the element's `title`: it is what a bug report greps.
   */
  const label =
    entry.type === 'session_init'
      ? 'Assistant connected'
      : (entry.title ?? entry.toolName ?? 'Unknown tool');
  const phase = activityPhase(entry);
  return (
    <div className="px-4 py-3 border-b shrink-0" style={{ borderColor: 'var(--color-border)' }}>
      {/* Wraps, because this row carries five things and the last of them is a full
      date-time: at a 280px dialog it would run past its box. The `flex-1` spacer keeps the
      date right-aligned in a wide window. */}
      <div className="flex flex-wrap items-center gap-2 mb-1 min-w-0">
        <OutcomeIcon entry={entry} />
        <span
          className="text-xs font-semibold"
          style={{ color: 'var(--color-foreground)' }}
          title={entry.toolName ?? undefined}
          data-testid="logs-ai-detail-what"
        >
          {label}
        </span>
        {/* Named in full here — a detail pane is where you read the whole story — but muted
            when it succeeded, so the four outcomes that need a second look keep their colour. */}
        <span
          className="text-11 font-medium"
          style={{ color: activityPhaseTone(phase) }}
          data-testid={`logs-ai-detail-outcome-${phase}`}
        >
          {ACTIVITY_PHASE_LABEL[phase]}
        </span>
        {/* Tool calls only, as the feed and the list are. A `session_init` row's duration is
            the MCP handshake — a number about the transport, not about anything the assistant
            did. */}
        {entry.type !== 'session_init' && entry.durationMs !== undefined && (
          <span
            className="text-11 font-mono tabular-nums"
            style={{ color: 'var(--color-foreground-tertiary)' }}
          >
            {formatDuration(entry.durationMs)}
          </span>
        )}
        {/* The risk, in words. The list can filter by it, and this is the one place it shows:
            the rows leave it out for the drawer's reason, that on a finished call it is history
            rather than a decision. A detail pane is where the whole story is read. */}
        {entry.type !== 'session_init' && entry.riskClass && (
          <span
            className="text-11"
            style={{ color: RISK_TONE[entry.riskClass] }}
            data-testid="logs-ai-detail-risk"
          >
            {riskLabel(entry.riskClass)}
          </span>
        )}
        <span className="flex-1" />
        <span className="text-10" style={{ color: 'var(--color-foreground-tertiary)' }}>
          {formatDateTime(new Date(entry.createdAt).toISOString())}
        </span>
      </div>

      <Attribution entry={entry} />

      <DetailLinks entry={entry} actions={actions} />
    </div>
  );
}

/**
 * Who asked, and where it landed — the two halves of attribution, on one line. `clientName` is what
 * the assistant called ITSELF in its handshake; nothing verifies it, which is why it is titled as
 * reported rather than stated as fact. Absent on a row recorded before the columns existed, and on
 * an auto-recovered session.
 */
function Attribution({ entry }: { entry: MCPActivityListRow }) {
  return (
    <div className="text-11 mb-2.5" style={{ color: 'var(--color-foreground-tertiary)' }}>
      {entry.clientName && (
        <>
          <span
            style={{ color: 'var(--color-foreground-secondary)' }}
            title={`Reported by the client itself${entry.clientVersion ? ` — version ${entry.clientVersion}` : ''}`}
            data-testid="logs-ai-detail-client"
          >
            {entry.clientName}
          </span>
          {(entry.connectionName || entry.dbName) && ' · '}
        </>
      )}
      {entry.connectionName && (
        <span style={{ color: 'var(--color-foreground-secondary)' }}>{entry.connectionName}</span>
      )}
      {/* ` · `, the list's separator. `→` is kept for a rename, where it means "became". */}
      {entry.connectionName && entry.dbName && ' · '}
      {entry.dbName}
    </div>
  );
}

function DetailLinks({ entry, actions }: { entry: MCPActivityListRow; actions: LogsAiActions }) {
  const { operationLogId, tabId } = entry;
  return (
    <div className="flex items-center gap-1.5">
      {operationLogId && (
        <Button
          data-testid="logs-ai-open-operation-log"
          onClick={() => actions.handleOpenOperationLog(operationLogId)}
          variant="secondary"
          size="sm"
        >
          <MdOpenInNew size={13} />
          Open operation log
        </Button>
      )}
      {tabId && actions.canGoToTab && (
        <Button
          data-testid="logs-ai-go-to-tab"
          onClick={() => actions.handleGoToTab(tabId)}
          variant="secondary"
          size="sm"
          title="Show the tab this call opened"
        >
          <MdTab size={13} />
          Go to tab
        </Button>
      )}
      {/* Two labels, one button: "Reopen" is only honest about a tab that existed and was
          closed. Absent entirely when the trail kept no query, or kept only a prefix of one
          — a Run button over 10 KB of a longer query is a Run button over a different one.
          A page-with-a-plus rather than a play arrow, deliberately: nothing here runs. */}
      {actions.canOpenInNewTab && (
        <Button
          data-testid="logs-ai-open-in-new-tab"
          onClick={actions.handleOpenInNewTab}
          variant="secondary"
          size="sm"
          title="Opens the recorded query in a new tab. It is not run."
        >
          <MdPostAdd size={13} />
          {actions.tabWasClosed ? 'Reopen tab' : 'Open in new tab'}
        </Button>
      )}
    </div>
  );
}
