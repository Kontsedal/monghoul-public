/**
 * The Logs modal's toolbar and the two mode strips under it. The list's actions come first (Select,
 * Compare), then a More menu; Export, the server log and Report Issue sit apart because they are
 * not about this list. "Clear all logs…" is last and the only danger row, and still asks. The
 * strips say their scope ("Select page (50)", "Delete 3 logs", "Done"); in compare mode each side
 * is named by type, duration and time.
 */
import { Menu, type MenuItem } from '@renderer/components/menu';
import { hasActiveWork } from '@renderer/features/modals/system/logsModal/logsModal.helpers';
import type {
  ActivityDetail,
  ActivityRow,
  LogsModalController
} from '@renderer/features/modals/system/logsModal/logsModal.types';
import { Button } from '@renderer/primitives/form/button';
import { formatDateTime } from '@renderer/utils/formatters';
import { memo, useMemo, useState } from 'react';
import {
  MdBugReport,
  MdCompareArrows,
  MdDelete,
  MdDeleteOutline,
  MdFileDownload,
  MdMoreHoriz,
  MdSelectAll,
  MdTerminal,
  MdTune
} from 'react-icons/md';
import { durationText } from '../list/logsModal.row';

type Controller = LogsModalController;

export const LogsToolbarActions = memo(function LogsToolbarActions({ ctrl }: { ctrl: Controller }) {
  const { list, multiSelect, diff, settings, actions } = ctrl;
  const [moreAnchor, setMoreAnchor] = useState<HTMLElement | null>(null);

  /**
   * The exports write the whole filtered result, every row and not only this page, with the
   * steps. The tick takes the captured requests too, and is off at every open.
   */
  const moreItems = useMemo<MenuItem[]>(
    () => [
      {
        id: 'log-settings',
        label: 'Log settings',
        icon: <MdTune size={14} />,
        checkbox: true,
        checked: settings.showSettings,
        // No hint: a hint beside the row ran past a 280 px window (layout:check).
        onClick: settings.handleToggleSettings
      },
      { id: 'settings-separator', label: '', separator: true },
      // The export setting first, so a top-down reader sees it before the exports that read it. It keeps
      // the menu open. The hint is said once, here.
      {
        id: 'export-requests',
        label: 'Include captured requests',
        checkbox: true,
        keepOpen: true,
        checked: actions.exportIncludeRequests,
        hint: 'Exports hold every row of the filter, connections and object loads included',
        hintBelow: true,
        onClick: actions.toggleIncludeRequests
      },
      {
        id: 'export-json',
        label: 'Export as JSON…',
        icon: <MdFileDownload size={14} />,
        disabled: actions.isExporting,
        onClick: () => actions.handleExport('json')
      },
      {
        id: 'export-csv',
        label: 'Export as CSV…',
        icon: <MdFileDownload size={14} />,
        disabled: actions.isExporting,
        onClick: () => actions.handleExport('csv')
      },
      { id: 'export-separator', label: '', separator: true },
      {
        id: 'server-logs',
        label: 'Download server logs',
        icon: <MdTerminal size={14} />,
        onClick: actions.handleExportServerLogs
      },
      {
        id: 'report-issue',
        label: 'Report an issue…',
        icon: <MdBugReport size={14} />,
        onClick: actions.handleOpenReportIssue
      },
      { id: 'clear-separator', label: '', separator: true },
      {
        id: 'clear-logs',
        label: 'Clear all logs…',
        icon: <MdDeleteOutline size={14} />,
        danger: true,
        disabled: actions.isClearPending || !list.totalCount,
        onClick: actions.handleClearLogs
      }
    ],
    [
      settings.showSettings,
      settings.handleToggleSettings,
      actions.isClearPending,
      actions.handleClearLogs,
      list.totalCount,
      actions.handleExport,
      actions.isExporting,
      actions.exportIncludeRequests,
      actions.toggleIncludeRequests,
      actions.handleExportServerLogs,
      actions.handleOpenReportIssue
    ]
  );

  return (
    <div className="flex flex-wrap items-center gap-1">
      <Button
        onClick={multiSelect.handleToggleMultiSelect}
        variant={multiSelect.mode ? 'primary' : 'ghost'}
        size="sm"
        aria-pressed={multiSelect.mode}
        title="Select logs to delete"
      >
        <MdSelectAll size={13} />
        Select
      </Button>
      <Button
        onClick={diff.handleToggleDiffMode}
        variant={diff.mode ? 'primary' : 'ghost'}
        size="sm"
        aria-pressed={diff.mode}
        title="Compare the queries of two logs"
      >
        <MdCompareArrows size={13} />
        Compare
      </Button>
      {/* A menu trigger, not a mode. The brand fill on its neighbours says "this mode is on";
          an open menu takes the hover ground instead, as the `Dropdown` trigger does. */}
      <Button
        onClick={(e) => setMoreAnchor(e.currentTarget)}
        variant="ghost"
        size="sm"
        className={moreAnchor ? 'bg-hover text-foreground' : undefined}
        aria-haspopup="menu"
        aria-expanded={moreAnchor !== null}
        aria-label="More log actions"
        title="Log settings, export, server logs, clear the log"
        data-testid="logs-more-btn"
      >
        <MdMoreHoriz size={14} />
      </Button>
      <Menu
        items={moreItems}
        anchorEl={moreAnchor}
        open={moreAnchor !== null}
        onClose={() => setMoreAnchor(null)}
      />
    </div>
  );
});

/** A compare side, named so two runs of one query can be told apart: type, duration, time. */
function describeSide(
  log: Pick<ActivityRow, 'category' | 'action' | 'durationMs' | 'startedAt'> | undefined,
  typeLabel: (row: Pick<ActivityRow, 'category' | 'action'>) => string
): string {
  if (!log) return 'Loading…';
  return [typeLabel(log), durationText(log.durationMs), formatDateTime(log.startedAt)]
    .filter(Boolean)
    .join(' · ');
}

export const LogsModeStrips = memo(function LogsModeStrips({ ctrl }: { ctrl: Controller }) {
  const { list, multiSelect, diff, helpers } = ctrl;
  /** The rows Select page ticks: the page's rows and the open children, but no active work. */
  const pageCount = list.entries.filter(
    (entry) => entry.kind === 'row' && !hasActiveWork(entry.row)
  ).length;
  const picked = multiSelect.selectedIds.size;

  /** A side from the page when it is there, from its detail record when it is not. */
  const sideLog = (id: string | null, detail: ActivityDetail | undefined) =>
    id === null ? undefined : (list.logs?.find((log) => log.logId === id) ?? detail?.activity);

  return (
    <>
      {multiSelect.mode && (
        <div
          className="flex flex-wrap items-center gap-2 rounded-lg border px-3 py-1.5"
          style={{
            backgroundColor:
              'color-mix(in srgb, var(--color-primary) 5%, var(--color-background-secondary))',
            borderColor: 'var(--color-primary)'
          }}
          data-testid="logs-select-strip"
        >
          <span className="text-11" style={{ color: 'var(--color-foreground-secondary)' }}>
            {picked} selected
          </span>
          <Button
            onClick={multiSelect.selectAll}
            variant="ghost"
            size="xs"
            disabled={pageCount === 0}
          >
            <MdSelectAll size={12} />
            Select page ({pageCount})
          </Button>
          <Button
            onClick={multiSelect.deselectAll}
            variant="ghost"
            size="xs"
            disabled={picked === 0}
          >
            Clear selection
          </Button>
          <span className="flex-1" />
          <Button
            onClick={multiSelect.handleBulkDelete}
            variant="danger"
            size="xs"
            disabled={picked === 0 || multiSelect.isBulkDeleting}
            loading={multiSelect.isBulkDeleting}
          >
            <MdDelete size={12} />
            Delete {picked} {picked === 1 ? 'log' : 'logs'}
          </Button>
          <Button onClick={multiSelect.exitMultiSelect} variant="ghost" size="xs">
            Done
          </Button>
        </div>
      )}

      {diff.mode && (
        <div
          className="flex flex-wrap items-center gap-2 rounded-lg border px-3 py-1.5"
          style={{
            backgroundColor:
              'color-mix(in srgb, var(--color-info) 5%, var(--color-background-secondary))',
            borderColor: 'var(--color-info)'
          }}
          data-testid="logs-compare-strip"
        >
          <MdCompareArrows size={14} style={{ color: 'var(--color-info)' }} aria-hidden="true" />
          {!diff.logIds[0] ? (
            <span className="text-11" style={{ color: 'var(--color-foreground-secondary)' }}>
              Pick the first log to compare. Logs with no query cannot be picked.
            </span>
          ) : (
            <>
              <CompareSide
                letter="A"
                text={describeSide(
                  sideLog(diff.logIds[0], diff.logA),
                  helpers.getActivityTypeLabel
                )}
              />
              {diff.logIds[1] ? (
                <CompareSide
                  letter="B"
                  text={describeSide(
                    sideLog(diff.logIds[1], diff.logB),
                    helpers.getActivityTypeLabel
                  )}
                />
              ) : (
                <span className="text-11" style={{ color: 'var(--color-foreground-secondary)' }}>
                  Pick the second log.
                </span>
              )}
            </>
          )}
          <span className="flex-1" />
          <Button onClick={diff.exitDiffMode} variant="ghost" size="xs">
            Exit comparison
          </Button>
        </div>
      )}
    </>
  );
});

function CompareSide({ letter, text }: { letter: 'A' | 'B'; text: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-11 min-w-0">
      <span
        className="w-4 h-4 rounded-full flex items-center justify-center text-9 font-bold shrink-0"
        style={{ backgroundColor: 'var(--color-info)', color: 'var(--color-background)' }}
        aria-hidden="true"
      >
        {letter}
      </span>
      <span className="truncate" style={{ color: 'var(--color-foreground)' }} title={text}>
        <span className="sr-only">{letter}: </span>
        {text}
      </span>
    </span>
  );
}
