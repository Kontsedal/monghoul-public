import { Menu } from '@renderer/components/menu';
import {
  type activityTarget,
  canOpenAsDraft,
  hasActiveWork
} from '@renderer/features/modals/system/logsModal/logsModal.helpers';
import type {
  ActivityDetail,
  ActivityRow,
  LogsModalController
} from '@renderer/features/modals/system/logsModal/logsModal.types';
import {
  attemptWords,
  outcomeSentence,
  reasonWords,
  SYSTEM_ORIGIN_TITLE
} from '@renderer/features/modals/system/logsModal/logsModal.words';
import { Button } from '@renderer/primitives/form/button';
import { formatDateTime } from '@renderer/utils/formatters';
import { memo, useState } from 'react';
import {
  MdChevronRight,
  MdContentCopy,
  MdDeleteOutline,
  MdHistory,
  MdMoreHoriz,
  MdOpenInNew,
  MdSettings,
  MdSmartToy
} from 'react-icons/md';
import { OperationStatusIcon } from '../list/logsModal.row';

/**
 * The top of the detail pane: the outcome as a sentence, the target and the time, who ran it, the
 * parent link and the action buttons. `detail` is the record of THIS log only
 * (`logsModal.detail.tsx` checks the ID).
 *
 * The header leads with a sentence, "Import failed after 8.41 s", not the row's words again.
 * The connection's colour is a small square beside its name here, and only here: in the list a
 * red dot read as a failure. Delete is in the ⋯ menu at the end of the actions, so the red
 * button is not the loudest thing in the pane.
 */
export const LogsDetailHeader = memo(function LogsDetailHeader({
  ctrl,
  log,
  target,
  detail,
  requestText
}: {
  ctrl: LogsModalController;
  log: ActivityRow;
  target: ReturnType<typeof activityTarget>;
  detail: ActivityDetail | null;
  requestText: string | undefined;
}) {
  const { selectedLog, actions, helpers, list } = ctrl;
  const parent = detail?.parent;
  const reason = reasonWords(log);
  const attempt = attemptWords(log);
  const swatch = log.connectionId ? list.connectionColorMap[log.connectionId] : undefined;
  const [moreAnchor, setMoreAnchor] = useState<HTMLElement | null>(null);

  return (
    <div className="px-4 py-3 border-b shrink-0" style={{ borderColor: 'var(--color-border)' }}>
      {/* The outcome, as a sentence. The icon carries the state for a reader who
          does not read the colour. */}
      <div className="flex items-start gap-2 mb-1">
        <span className="mt-0.5">
          <OperationStatusIcon status={log.state} helpers={helpers} labelled />
        </span>
        <h3
          className="text-13 font-semibold min-w-0 break-words"
          style={{ color: 'var(--color-foreground)' }}
          data-testid="logs-detail-outcome"
        >
          {outcomeSentence(log)}
        </h3>
      </div>

      {/* Context. `·` joins the connection and the namespace, as the row does; `→` is kept
        for a rename, where it means "became". The date and time close the line. */}
      <div className="text-11 mb-1" style={{ color: 'var(--color-foreground-tertiary)' }}>
        {swatch && (
          <span
            aria-hidden="true"
            className="inline-block w-2 h-2 rounded-sm mr-1.5 align-[1px]"
            style={{ backgroundColor: swatch }}
            data-testid="logs-detail-swatch"
          />
        )}
        {target.connectionName && (
          <span style={{ color: 'var(--color-foreground-secondary)' }}>
            {target.connectionName}
          </span>
        )}
        {target.connectionName && target.database && ' · '}
        {log.renamedTo?.collection && target.database && target.collection ? (
          <>
            {target.database}.{target.collection}
            {' → '}
            {target.database}.{log.renamedTo.collection}
          </>
        ) : log.renamedTo?.database && target.database ? (
          <>
            {target.database}
            {' → '}
            {log.renamedTo.database}
          </>
        ) : (
          <>
            {target.database}
            {target.collection && `.${target.collection}`}
          </>
        )}
        {(target.connectionName || target.database) && ' · '}
        <span title={log.startedAt}>{formatDateTime(log.startedAt)}</span>
      </div>

      {/* Who ran it, in words: the detail pane is read, not scanned. Shown only for an AI
        row, because every other row is the user's, which is what the absence of a line
        has always meant here. The link goes to the call in AI Activity that caused this
        log, which is the other half of the story: what was asked, and who approved it. */}
      {/* Monghoul's own work: a reconnect after a lost connection, or a background open. */}
      {log.origin === 'system' && (
        <div
          className="text-11 flex flex-wrap items-center gap-x-1.5"
          style={{ color: 'var(--color-foreground-tertiary)' }}
          data-testid="logs-detail-system"
        >
          <span>{SYSTEM_ORIGIN_TITLE}</span>
          {reason && (
            <>
              <span aria-hidden="true">·</span>
              <span>{reason}</span>
            </>
          )}
          {attempt && (
            <>
              <span aria-hidden="true">·</span>
              <span>{attempt}</span>
            </>
          )}
        </div>
      )}
      {log.origin === 'mcp' && (
        <div
          className="text-11 flex flex-wrap items-center gap-x-1.5"
          style={{ color: 'var(--color-foreground-tertiary)' }}
          data-testid="logs-detail-source"
        >
          <MdSmartToy size={12} style={{ color: 'var(--color-info)' }} aria-hidden="true" />
          <span>Run by an AI assistant over MCP</span>
          <span aria-hidden="true">·</span>
          <Button
            variant="link"
            onClick={() => actions.handleOpenAiActivity(log.logId)}
            data-testid="logs-detail-open-ai-activity"
          >
            View in AI Activity
            <MdChevronRight size={13} aria-hidden="true" />
          </Button>
        </div>
      )}

      {/* The operation this one ran under. A parent past the window or deleted
      reads as unavailable, never as a broken link. */}
      {parent !== undefined && (
        <div
          className="text-11 flex flex-wrap items-center gap-x-1.5"
          style={{ color: 'var(--color-foreground-tertiary)' }}
          data-testid="logs-detail-parent"
        >
          <span>
            {log.category === 'connection' ? 'Opened for a query' : 'Part of another operation'}
          </span>
          <span aria-hidden="true">·</span>
          {parent === 'unavailable' ? (
            <span>that entry is not available</span>
          ) : (
            <Button variant="link" onClick={() => selectedLog.handleSelectLog(parent.logId)}>
              Show it
              <MdChevronRight size={13} aria-hidden="true" />
            </Button>
          )}
        </div>
      )}

      {/* Action buttons wrap rather than run off the edge. Delete is last and apart from the
      rest, and it asks first. An active record has no Delete: its work still runs. Nor has a
      root whose child still runs, because the server keeps the group. */}
      <div className="flex flex-wrap items-center gap-1.5 mt-2.5">
        {requestText !== undefined && (
          <Button
            data-testid="logs-copy-query-btn"
            onClick={() => actions.handleCopyCode(requestText)}
            variant="secondary"
            size="sm"
          >
            <MdContentCopy size={13} />
            Copy Query
          </Button>
        )}
        {/* `detail`, not `selectedLog.detail`: an unchecked read offered this button while
          the previous log's record was still the cached one, and it copied that log's
          response under this log's heading. */}
        {detail?.response !== undefined && (
          <Button
            onClick={() => actions.handleCopyCode(JSON.stringify(detail.response, null, 2))}
            variant="secondary"
            size="sm"
          >
            <MdContentCopy size={13} />
            Copy Response
          </Button>
        )}
        {detail && canOpenAsDraft(detail) && (
          <Button
            data-testid="logs-open-in-tab-btn"
            onClick={() => actions.handleOpenInTab(detail)}
            variant="secondary"
            size="sm"
            disabled={actions.isAddTabPending}
            title="Open the query in a new tab. It does not run."
          >
            <MdOpenInNew size={13} />
            Open in Tab
          </Button>
        )}
        {/* A connection or catalog row has no request to open, retry or replay. */}
        {selectedLog.actions.openSettings && (
          <Button
            data-testid="logs-open-settings-btn"
            onClick={selectedLog.handleOpenConnectionSettings}
            variant="secondary"
            size="sm"
          >
            <MdSettings size={13} />
            Open connection settings
          </Button>
        )}
        {selectedLog.actions.copySummary && (
          <Button
            data-testid="logs-copy-summary-btn"
            onClick={selectedLog.handleCopySummary}
            variant="secondary"
            size="sm"
          >
            <MdContentCopy size={13} />
            Copy summary
          </Button>
        )}
        {selectedLog.actions.showAttempts && log.connectionId && (
          <Button
            data-testid="logs-show-connection-attempts-btn"
            onClick={() => selectedLog.showConnectionAttempts(log.connectionId!)}
            variant="secondary"
            size="sm"
            title="List the connection attempts of this connection"
          >
            <MdHistory size={13} />
            Show attempts for this connection
          </Button>
        )}
        <span className="flex-1" />
        {/* Delete lives here, behind ⋯, and asks first. */}
        {!hasActiveWork(log) && (
          <>
            <Button
              onClick={(e) => setMoreAnchor(e.currentTarget)}
              variant="ghost"
              size="sm"
              className={moreAnchor ? 'bg-hover text-foreground' : undefined}
              aria-haspopup="menu"
              aria-expanded={moreAnchor !== null}
              aria-label="More actions for this log"
              title="More actions for this log"
              data-testid="logs-detail-more-btn"
            >
              <MdMoreHoriz size={14} />
            </Button>
            <Menu
              items={[
                {
                  id: 'delete-log',
                  label: 'Delete this log…',
                  icon: <MdDeleteOutline size={14} />,
                  danger: true,
                  onClick: () => actions.handleDeleteLog(log.logId)
                }
              ]}
              anchorEl={moreAnchor}
              open={moreAnchor !== null}
              onClose={() => setMoreAnchor(null)}
            />
          </>
        )}
      </div>
    </div>
  );
});
