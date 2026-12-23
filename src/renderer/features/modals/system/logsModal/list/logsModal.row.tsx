/**
 * One row of the Operation Logs list: two lines, what ran and where with the state, duration and
 * time on the right, then the error or the start of the request. The first row of a day carries the
 * day's label. There is no connection dot, so red means a failure only.
 *
 * - The status is a glyph (the AI list's shapes), and a failure also prints its word.
 * - The row is as tall as its content.
 * - No delete on the row: the detail pane has it, and it asks first.
 *
 * The row is not focusable; the list is one tab stop with `aria-activedescendant`
 * (`useLogListKeys.ts`). The list is a `tree`: a root with children has a chevron and says "3
 * attempts, 1 failed". A failed connection row prints its stage ("Failed while signing in"), and a
 * row Monghoul started itself says "Automatic".
 */

import { STATUS_ICON } from '@renderer/components/statusIcons';
import {
  activityTarget,
  canCompare,
  displayState,
  hasActiveWork,
  STATE_LABEL
} from '@renderer/features/modals/system/logsModal/logsModal.helpers';
import type {
  ActivityRow,
  ActivityState,
  LogListEntry,
  LogsHelpers
} from '@renderer/features/modals/system/logsModal/logsModal.types';
import {
  childrenWords,
  clockTime,
  failedWhile,
  SYSTEM_ORIGIN_TITLE,
  SYSTEM_ORIGIN_WORD
} from '@renderer/features/modals/system/logsModal/logsModal.words';
import { Button } from '@renderer/primitives/form/button';
import { cn } from '@renderer/utils/cn';
import { formatDateTime, formatDuration } from '@renderer/utils/formatters';
import type { Ref } from 'react';
import { MdCheck, MdChevronRight, MdErrorOutline, MdRefresh, MdSmartToy } from 'react-icons/md';
import { highlightText } from '../logsModalBlocks';

/** The state in words, as the row and the detail print it: `error`, `unknown outcome`. */
export function stateWord(state: ActivityState): string {
  return STATE_LABEL[displayState(state)].toLowerCase();
}

/** A duration, or nothing while the work runs. */
export function durationText(ms: number | null): string {
  return ms === null ? '' : formatDuration(ms);
}

/** The status as a shape first and a colour second. Shared with the detail header. */
export function OperationStatusIcon({
  status,
  helpers,
  labelled = false
}: {
  status: ActivityState;
  helpers: LogsHelpers;
  /** True where the icon is the only carrier of the status, as in the detail header. */
  labelled?: boolean;
}) {
  const shown = displayState(status);
  const Icon = STATUS_ICON[shown] ?? MdErrorOutline;
  return (
    <span
      className="shrink-0 flex items-center"
      style={{ color: helpers.getStatusColor(status) }}
      data-testid={`logs-status-${shown}`}
      {...(labelled ? { role: 'img', 'aria-label': stateWord(status) } : { 'aria-hidden': true })}
    >
      <Icon size={13} />
    </span>
  );
}

/**
 * Where the row points: `db.collection`, or the rename it performed. `·` joins the
 * connection and the namespace, and `→` is kept for a rename, where it means "became".
 */
function logContext(log: Pick<ActivityRow, 'targetSnapshot' | 'renamedTo'>): string {
  const { connectionName, database, collection } = activityTarget(log);
  const parts: string[] = [];
  if (connectionName) parts.push(connectionName);
  const renamed = log.renamedTo;
  if (renamed?.collection && database && collection) {
    parts.push(`${database}.${collection} → ${renamed.collection}`);
  } else if (renamed?.database && database) {
    parts.push(`${database} → ${renamed.database}`);
  } else if (database && collection) {
    parts.push(`${database}.${collection}`);
  } else if (database) {
    parts.push(database);
  }
  return parts.join(' · ');
}

export interface LogRowProps {
  ref?: Ref<HTMLDivElement>;
  log: ActivityRow;
  /** 1 for a root or a row of a flat list, 2 for a child under an open root. */
  level?: 1 | 2;
  /** Whether a root's children show. Undefined for a row with none to show. */
  expanded?: boolean | undefined;
  onToggleExpanded?: (operationId: string) => void;
  /** A flat list: a child is its own row there, so it says what it is part of. */
  flat?: boolean;
  /**
   * The list shows the attempts of one run, and its chip names the run. A row then does not say
   * "Opened for a query" again.
   */
  oneRun?: boolean;
  /** The label over the first row of a day: "Today", "Sun, 30 Aug". */
  dayLabel?: string | undefined;
  index: number;
  start: number;
  domId: string;
  /** The detail pane's row, and the keyboard cursor. */
  isSelected: boolean;
  /** Checked in select mode. */
  isChecked: boolean;
  /** Which side of a comparison this row is, if either. */
  diffSide: 'A' | 'B' | null;
  mode: 'browse' | 'select' | 'compare';
  searchHighlight: string;
  helpers: LogsHelpers;
  onActivate: (logId: string) => void;
}

/** Indent of a child row, past the guide line. */
const CHILD_INDENT_PX = 16;

export function LogRow({
  ref,
  log,
  level = 1,
  expanded,
  onToggleExpanded,
  flat = false,
  oneRun = false,
  dayLabel,
  index,
  start,
  domId,
  isSelected,
  isChecked,
  diffSide,
  mode,
  searchHighlight,
  helpers,
  onActivate
}: LogRowProps) {
  const contextText = logContext(log);
  const typeLabel = helpers.getActivityTypeLabel(log);
  /** Drawn disabled here. `handleDiffSelect` refuses the same log, for the keyboard too. */
  const cannotCompare = mode === 'compare' && !canCompare(log);
  /**
   * An active record has no tick in select mode: its work still runs. A root with a
   * running child is active work too, because the server keeps a group with an active row.
   */
  const cannotSelect = mode === 'select' && hasActiveWork(log);
  const isDiffSelected = diffSide !== null;
  const preview = log.requestPreview ? log.requestPreview.replace(/\s+/g, ' ').slice(0, 120) : '';
  const time = log.startedAt;
  const stage = failedWhile(log.error);
  const errorText = log.error?.message
    ? stage
      ? `${stage}: ${log.error.message}`
      : log.error.message
    : undefined;
  const children = log.children;
  const openedForQuery =
    flat && !oneRun && log.category === 'connection' && log.parentOperationId !== null;
  const highlight = (text: string) =>
    searchHighlight ? highlightText(text, searchHighlight) : text;
  const clock = clockTime(time);

  return (
    // The measured box: the day label, when the row opens a day, and the row. The label is not
    // part of the row, so the selection's ground does not paint it.
    <div
      ref={ref}
      data-index={index}
      className="w-full absolute top-0 left-0"
      style={{ transform: `translateY(${start}px)` }}
    >
      {dayLabel && (
        <div
          aria-hidden="true"
          className="px-3 pt-2.5 pb-1 text-10 font-semibold uppercase border-b"
          style={{
            color: 'var(--color-foreground-secondary)',
            borderBottomColor: 'var(--color-border)'
          }}
          data-testid="logs-day-label"
        >
          {dayLabel}
        </div>
      )}
      {/* biome-ignore lint/a11y/useFocusableInteractive: a row must NOT be focusable here. The list is the one tab stop and points at this row with aria-activedescendant, and a focusable row in a virtualized list loses focus when it scrolls out and unmounts. */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: the keyboard equivalent is on the list (`useLogListKeys.ts`), which is where key events land. A handler on a row that is never focused could not fire. */}
      <div
        id={domId}
        role="treeitem"
        aria-level={level}
        aria-expanded={expanded}
        aria-selected={
          mode === 'select' ? isChecked : mode === 'compare' ? isDiffSelected : isSelected
        }
        aria-disabled={cannotCompare || cannotSelect || undefined}
        // The name replaces the row's content for a screen reader, so it holds what the row says:
        // the attempts, the stage, Automatic, what a flat row is part of, and
        // the date and time, since the day label is hidden from it.
        aria-label={[
          typeLabel,
          stateWord(log.state),
          durationText(log.durationMs),
          log.origin === 'system' ? SYSTEM_ORIGIN_WORD : '',
          childrenWords(children) ?? '',
          stage ?? '',
          openedForQuery ? 'Opened for a query' : '',
          formatDateTime(time)
        ]
          .filter(Boolean)
          .join(' - ')}
        onClick={() => {
          if (!cannotCompare && !cannotSelect) onActivate(log.logId);
        }}
        className={cn(
          '@container relative w-full px-3 py-1.5 text-left transition-colors duration-150 border-b flex flex-col gap-0.5',
          // The cursor, drawn only while the list has keyboard focus. The container's own ring is
          // switched off in `base.css` for a listbox that points at its active row.
          isSelected && 'group-focus-visible/list:shadow-[inset_0_0_0_1px_var(--color-primary)]',
          // A picked row keeps its own tint under the pointer: an inline background beats any
          // `hover:` rule, so the class is only added where the inline one is absent.
          !isSelected && !isDiffSelected && !cannotCompare && !cannotSelect && 'hover:bg-hover',
          cannotCompare || cannotSelect ? 'opacity-45 cursor-not-allowed' : 'cursor-pointer'
        )}
        data-testid="logs-row"
        style={{
          /*
           * Two kinds of pick live on these rows, the selection and a compare side, and they are
           * drawn with the SAME recipe in different hues, so the difference reads as a different
           * meaning rather than a different component. `undefined`, NOT `'transparent'`, for an
           * unpicked row: an inline background beats any `hover:` rule.
           */
          backgroundColor: isSelected
            ? 'color-mix(in srgb, var(--color-primary) 12%, var(--color-background))'
            : isDiffSelected
              ? 'color-mix(in srgb, var(--color-info) 12%, var(--color-background))'
              : undefined,
          color: 'var(--color-foreground)',
          borderBottomColor: 'var(--color-border)',
          borderLeft: isSelected
            ? '2px solid var(--color-primary)'
            : isDiffSelected
              ? '2px solid var(--color-info)'
              : '2px solid transparent',
          // A child sits one level in, past a 1px guide line drawn by the inner box.
          ...(level === 2 ? { paddingLeft: `${12 + CHILD_INDENT_PX}px` } : {})
        }}
      >
        {level === 2 && (
          <span
            aria-hidden="true"
            className="absolute top-0 bottom-0"
            style={{
              left: `${12 + CHILD_INDENT_PX / 2}px`,
              width: '1px',
              backgroundColor: 'var(--color-border)'
            }}
          />
        )}
        {/* Line 1: what ran, where, and on the right its outcome and time. From 420 px the line
            holds and the target gives way first; a narrower row wraps, so nothing runs past its
            edge. */}
        <div className="flex flex-wrap @min-[420px]:flex-nowrap items-center gap-x-2 gap-y-0.5 min-w-0">
          {/* An INDICATOR, not a control. The row is the `treeitem` and its own click toggles
              the pick, so a real <Checkbox> here fired twice for one click and the two toggles
              cancelled. `aria-selected` on the row states the pick, so this is hidden from the
              accessibility tree. Styled to match `Checkbox size="sm"`. */}
          {mode === 'select' && !cannotSelect ? (
            <span
              aria-hidden="true"
              className={cn(
                'shrink-0 w-4 h-4 rounded border flex items-center justify-center transition-colors duration-200',
                isChecked
                  ? 'bg-[color-mix(in_srgb,var(--color-primary)_15%,var(--color-background-secondary))] border-primary'
                  : 'bg-background-secondary border-[var(--color-border-control)]'
              )}
            >
              {isChecked && <MdCheck size={12} className="text-primary" />}
            </span>
          ) : mode === 'compare' ? (
            <span
              aria-hidden="true"
              className="w-4 h-4 rounded-full border flex items-center justify-center text-9 font-bold shrink-0"
              style={{
                borderColor: isDiffSelected ? 'var(--color-info)' : 'var(--color-border-control)',
                backgroundColor: isDiffSelected ? 'var(--color-info)' : 'transparent',
                color: isDiffSelected
                  ? 'var(--color-background)'
                  : 'var(--color-foreground-tertiary)'
              }}
            >
              {diffSide ?? ''}
            </span>
          ) : (
            <OperationStatusIcon status={log.state} helpers={helpers} />
          )}
          {/* The chevron is a pointer target only: the list is the tab stop, and Right and Left
              open and close the selected root (`useLogListKeys.ts`). The row's `aria-expanded`
              states it. */}
          {expanded !== undefined && onToggleExpanded && (
            <button
              type="button"
              tabIndex={-1}
              aria-hidden="true"
              className="shrink-0 -my-0.5 p-0 rounded flex items-center text-foreground-tertiary hover:text-foreground-secondary hover:bg-hover"
              data-testid="logs-row-chevron"
              onClick={(event) => {
                event.stopPropagation();
                onToggleExpanded(log.operationId);
              }}
            >
              <MdChevronRight
                size={14}
                className={cn(
                  'transition-transform duration-150 motion-reduce:transition-none',
                  expanded && 'rotate-90'
                )}
              />
            </button>
          )}
          <span className="text-11 font-semibold shrink-0">{typeLabel}</span>
          {/* Only on a row an AI client actually caused. The robot is the mark the footer's MCP
              pill and the approval announcer use, so the three name one thing. It is the only
              carrier of "an assistant ran this" on the row, so it is labelled. */}
          {log.origin === 'mcp' && (
            <span
              className="shrink-0 flex items-center"
              style={{ color: 'var(--color-info)' }}
              role="img"
              aria-label="Run by an AI client over MCP"
              title="Run by an AI client over MCP"
              data-testid="logs-row-ai-marker"
            >
              <MdSmartToy size={13} />
            </span>
          )}
          {log.origin === 'system' && (
            <span
              className="text-10 shrink-0"
              style={{ color: 'var(--color-foreground-tertiary)' }}
              title={SYSTEM_ORIGIN_TITLE}
              data-testid="logs-row-automatic"
            >
              {SYSTEM_ORIGIN_WORD}
            </span>
          )}
          {/* Where it ran: the connection's name carries the connection. No colour dot here, because
          a connection coloured red read as a failure; the detail header keeps the colour. */}
          {contextText && (
            <span
              className="truncate min-w-0 max-w-full text-11"
              style={{
                color: isSelected ? 'var(--color-foreground)' : 'var(--color-foreground-secondary)'
              }}
              title={contextText}
            >
              {highlight(contextText)}
            </span>
          )}
          {children && children.total > 0 && (
            <span
              className="shrink-0 text-10"
              style={{ color: 'var(--color-foreground-tertiary)' }}
              data-testid="logs-row-children"
            >
              {contextText && <span aria-hidden="true">· </span>}
              {children.total} {children.total === 1 ? 'attempt' : 'attempts'}
              {children.failed > 0 && (
                <span style={{ color: 'var(--color-error)' }}>, {children.failed} failed</span>
              )}
              {children.running > 0 && <span>, {children.running} running</span>}
            </span>
          )}
          {openedForQuery && (
            <span
              className="shrink-0 text-10"
              style={{ color: 'var(--color-foreground-tertiary)' }}
              data-testid="logs-row-opened-for-query"
            >
              {contextText && <span aria-hidden="true">· </span>}
              Opened for a query
            </span>
          )}
          <span className="flex-1" />
          <span
            className="shrink-0 flex items-center gap-1.5 text-10"
            style={{ color: 'var(--color-foreground-secondary)' }}
          >
            {log.state !== 'success' && (
              <span style={{ color: helpers.getStatusColor(log.state) }}>
                {stateWord(log.state)}
              </span>
            )}
            {log.durationMs !== null && (
              <span className="font-mono">{formatDuration(log.durationMs)}</span>
            )}
            {clock && (
              <span className="font-mono tabular-nums" title={formatDateTime(time)}>
                {clock}
              </span>
            )}
          </span>
        </div>

        {/* Line 2: on a failed row the error comes first, because it is why the row is read;
        else the start of the request. */}
        {cannotCompare ? (
          <div className="text-10" style={{ color: 'var(--color-foreground-tertiary)' }}>
            No query to compare
          </div>
        ) : errorText ? (
          <div
            className="text-11 truncate"
            style={{ color: 'var(--color-error)' }}
            title={errorText}
          >
            {highlight(errorText.slice(0, 160))}
          </div>
        ) : preview ? (
          <div
            className="text-10 truncate font-mono"
            style={{
              color: isSelected
                ? 'var(--color-foreground-secondary)'
                : 'var(--color-foreground-tertiary)'
            }}
            title={log.requestPreview}
          >
            {highlight(preview)}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/**
 * The line under an open group that is not a row: "Show all N attempts" when the group is larger
 * than one read, or the read's state. It is part of the tree, one level in, and never selected.
 */
export function LogGroupEntry({
  ref,
  entry,
  index,
  start,
  onShowAll
}: {
  ref?: Ref<HTMLDivElement>;
  entry: Exclude<LogListEntry, { kind: 'row' }>;
  index: number;
  start: number;
  onShowAll: (row: ActivityRow) => void;
}) {
  return (
    // biome-ignore lint/a11y/useFocusableInteractive: the list is the one tab stop (see LogRow). This line holds its own button, which is the control.
    <div
      ref={ref}
      data-index={index}
      role="treeitem"
      aria-level={2}
      aria-selected={false}
      className="w-full absolute top-0 left-0 border-b flex flex-wrap items-center gap-2 text-10 py-1.5 pr-3"
      style={{
        transform: `translateY(${start}px)`,
        paddingLeft: `${12 + CHILD_INDENT_PX + 2}px`,
        borderBottomColor: 'var(--color-border)',
        color: 'var(--color-foreground-tertiary)'
      }}
      data-testid={`logs-group-${entry.kind === 'more' ? 'more' : entry.status}`}
    >
      {entry.kind === 'more' ? (
        <Button variant="ghost" size="xs" onClick={() => onShowAll(entry.parent)}>
          Show all {entry.total.toLocaleString()} attempts
        </Button>
      ) : entry.status === 'loading' ? (
        <span>Loading attempts...</span>
      ) : (
        <>
          <span style={{ color: 'var(--color-error)' }}>Could not read the attempts.</span>
          <Button variant="ghost" size="xs" onClick={entry.retry}>
            <MdRefresh size={12} />
            Try again
          </Button>
        </>
      )}
    </div>
  );
}
