/**
 * The AI half's filter block and its row list.
 *
 * The row grammar is the activity drawer's, deliberately: outcome glyph · what the call did · where
 * · the outcome word when it is not a success · an approval · duration · how long ago. Somebody who
 * has watched the drawer's live feed should recognise a row here without re-learning it. This is
 * the same trail, paged. Risk is not on the row, for the drawer's reason: on a finished call it is
 * history, not a decision. The detail pane says it.
 */

import { InfoTip } from '@renderer/components/infoTip';
import {
  ACTIVITY_PHASE_LABEL,
  type ActivityPhaseFields,
  activityPhase,
  activityPhaseTone,
  type MCPActivityPhase
} from '@renderer/features/aiActivity/activityPhase';
import type { LogsAi } from '@renderer/features/modals/system/aiActivityModal/aiActivityModal.types';
import {
  approvalChipLabel,
  PAGE_SIZE,
  showsApprovalOnRow
} from '@renderer/features/modals/system/logsModal/logsModal.helpers';
import { Button } from '@renderer/primitives/form/button';
import { Input } from '@renderer/primitives/form/input';
import { Select } from '@renderer/primitives/form/select';
import { cn } from '@renderer/utils/cn';
import { formatBytes, formatDateTime, formatDuration, timeAgo } from '@renderer/utils/formatters';
import { useVirtualizer } from '@tanstack/react-virtual';
import { memo, useId } from 'react';
import type { IconType } from 'react-icons';
import {
  MdAutorenew,
  MdBlock,
  MdCheck,
  MdClose,
  MdDeleteOutline,
  MdErrorOutline,
  MdHelpOutline,
  MdHourglassEmpty,
  MdPower,
  MdScheduleSend,
  MdSearch,
  MdStorage
} from 'react-icons/md';
import { LOG_SEARCH_ATTR, useKeepSelectedInView } from '../logsModal/list/useLogListKeys';
import { highlightText, ListLoadError, LogPager } from '../logsModal/logsModalBlocks';

/**
 * The phase as a GLYPH, matching the AI drawer's feed exactly — shape first, colour second.
 * A row here and a row there describe the same trail, so they must not describe it differently.
 *
 * The words and the tone come from one module (`features/aiActivity/activityPhase.ts`), so a row
 * here and the drawer cannot name one outcome two ways. That module is also where `waiting` and
 * `running` come from: one stored `pending` outcome, two states a reader has to tell apart.
 */
const PHASE_ICON: Record<MCPActivityPhase, IconType> = {
  success: MdCheck,
  error: MdErrorOutline,
  denied_scope: MdBlock,
  rejected: MdBlock,
  expired: MdScheduleSend,
  unknown: MdHelpOutline,
  waiting: MdHourglassEmpty,
  running: MdAutorenew
};

/**
 * Its own component so the map lookup is not an IIFE inside JSX — and exported, because the
 * detail pane beside this list describes the same row and must not describe it with a different
 * mark. Takes the ROW, not an outcome: the phase needs the approval decision too.
 *
 * A `session_init` row gets a plug rather than its phase's tick. It is a connection, not a call,
 * and under a tick it read as one more tool call that succeeded.
 */
export function OutcomeIcon({
  entry
}: {
  entry: ActivityPhaseFields & { type?: 'session_init' | 'tool_call' };
}) {
  const phase = activityPhase(entry);
  const isConnection = entry.type === 'session_init';
  const Icon = isConnection ? MdPower : PHASE_ICON[phase];
  return (
    <span
      className="shrink-0"
      style={{ color: activityPhaseTone(phase) }}
      data-testid={isConnection ? 'logs-ai-icon-connected' : `logs-ai-icon-${phase}`}
      aria-hidden="true"
    >
      <Icon size={13} />
    </span>
  );
}

/**
 * The connection and database a row points at, when its title does not already name them.
 *
 * The presenter registry writes most titles with the target in them ("Run a query on
 * Production / analytics"), so the row does not print the same pair again. The title stays as
 * recorded, because it is the approval card's sentence too. The colour dot stays, because it is
 * the one part of the context a title cannot carry.
 *
 * A `session_init` row has no target, so its context is the client that connected.
 */
export function activityRowContext(entry: {
  type?: 'session_init' | 'tool_call';
  connectionName?: string;
  dbName?: string;
  clientName?: string;
  label: string;
}): string {
  if (entry.type === 'session_init') return entry.clientName ?? '';
  if (titleNamesTarget(entry.label, entry.connectionName, entry.dbName)) return '';
  return [entry.connectionName, entry.dbName].filter(Boolean).join(' · ');
}

/**
 * Whether the title names the target in a form `toolPresenters.ts` writes: `on Production /
 * analytics` (`onWhere`), or `connection 'Production'` (`subject`). The sidecar builds the title
 * from the same row's names, so an exact match is safe.
 *
 * A plain `includes` of the connection name would match a connection named "data" inside
 * "databases", and the row would lose its connection and database.
 */
function titleNamesTarget(title: string, connectionName?: string, dbName?: string): boolean {
  const where = [connectionName, dbName].filter(Boolean).join(' / ');
  if (where !== '' && hasPhrase(title, ` on ${where}`)) return true;
  return !!connectionName && title.includes(`connection '${connectionName}'`);
}

/**
 * Whether `phrase` is in `text` and ends at a space or at the end of `text`. So ` on data` does
 * not match inside ` on database`.
 */
function hasPhrase(text: string, phrase: string): boolean {
  for (let at = text.indexOf(phrase); at !== -1; at = text.indexOf(phrase, at + 1)) {
    const next = text[at + phrase.length];
    if (next === undefined || next === ' ') return true;
  }
  return false;
}

/**
 * ONE line per row, so every row is the same height and the list reads as a log.
 *
 * Most rows have no second line, so a fixed two-line estimate would leave a gap under every
 * single-line row. The context is two short words; it sits beside the title, where the approval
 * card puts it.
 */
const ROW_HEIGHT = 30;

export const AiActivityFilters = memo(function AiActivityFilters({ ai }: { ai: LogsAi }) {
  const { filters, options, list, actions } = ai;

  return (
    <>
      <div className="relative">
        <MdSearch
          className="absolute left-2.5 top-1/2 transform -translate-y-1/2 pointer-events-none"
          style={{ color: 'var(--color-foreground-tertiary)' }}
          size={15}
        />
        <Input
          type="text"
          placeholder="Search tools, connections, databases, errors..."
          value={filters.searchInput}
          onChange={(e) => filters.setSearchInput(e.target.value)}
          aria-label="Search AI activity"
          data-testid="logs-ai-search"
          {...{ [LOG_SEARCH_ATTR]: '' }}
          inputSize="sm"
          className="pl-8 pr-8"
        />
        {filters.searchInput && (
          <button
            type="button"
            onClick={() => filters.setSearchInput('')}
            className="absolute right-2 top-1/2 transform -translate-y-1/2 p-0.5 rounded transition-colors text-foreground-tertiary hover:text-foreground-secondary"
            aria-label="Clear the AI activity search"
          >
            <MdClose size={14} />
          </button>
        )}
      </div>

      <div className="flex items-center gap-1.5 flex-wrap">
        <Select
          options={options.toolOptions}
          value={filters.toolFilter}
          onChange={filters.handleToolChange}
          placeholder="All Tools"
          className="min-w-[150px]"
          selectSize="sm"
          searchable
        />
        <Select
          options={options.outcomeOptions}
          value={filters.outcomeFilter}
          onChange={filters.handleOutcomeChange}
          placeholder="All Outcomes"
          className="min-w-[125px]"
          selectSize="sm"
        />
        <Select
          options={options.riskOptions}
          value={filters.riskFilter}
          onChange={filters.handleRiskChange}
          placeholder="All Risk"
          className="min-w-[105px]"
          selectSize="sm"
        />
        <Select
          options={options.connectionOptions}
          value={filters.connectionFilter}
          onChange={filters.handleConnectionChange}
          placeholder="All Connections"
          className="min-w-[130px]"
          selectSize="sm"
        />
        {/* Only once a second assistant has actually appeared in the trail. Below that "who
            asked" has one answer, and offering to narrow to it is a control that does nothing. */}
        {options.clientOptions.length > 0 && (
          <Select
            options={options.clientOptions}
            value={filters.clientFilter}
            onChange={filters.handleClientChange}
            placeholder="All Assistants"
            className="min-w-[130px]"
            selectSize="sm"
            data-testid="logs-ai-client-filter"
          />
        )}
        <Select
          options={options.timeRangeOptions}
          value={filters.timeRangeFilter}
          onChange={filters.handleTimeRangeChange}
          placeholder="All Time"
          className="min-w-[115px]"
          selectSize="sm"
        />
        {filters.hasActiveFilters && (
          <button
            type="button"
            onClick={filters.resetFilters}
            className="h-7 px-2 text-xs rounded transition-colors duration-200 flex items-center gap-1 text-primary hover:bg-hover"
          >
            Reset
            <span
              className="text-10 rounded-full w-4 h-4 flex items-center justify-center"
              style={{
                backgroundColor: 'var(--color-primary)',
                color: 'var(--color-background)'
              }}
            >
              {filters.activeFilterCount}
            </span>
          </button>
        )}
      </div>

      <div className="flex items-center justify-between">
        <div
          className="flex items-center gap-3 text-11"
          style={{ color: 'var(--color-foreground-tertiary)' }}
        >
          {/* No count until the count arrives: a loading or failed count is not "0 entries". */}
          {list.totalCount != null && (
            <span data-testid="ai-activity-count">
              {list.totalCount} {list.totalCount === 1 ? 'entry' : 'entries'}
            </span>
          )}
          {ai.storageSize != null && ai.storageSize > 0 && (
            <span className="flex items-center gap-1">
              <MdStorage size={11} />
              {formatBytes(ai.storageSize)}
            </span>
          )}
          <InfoTip text="Everything an AI client did over MCP, kept on this machine. The newest 1,000 entries are retained; only you can clear them — no MCP tool can." />
        </div>
        {/* No settings button: the trail has no setting of its own to show here. */}
        <div className="flex items-center gap-1">
          <Button
            data-testid="logs-ai-clear"
            onClick={actions.handleClearActivity}
            disabled={actions.isClearActivityPending || !list.totalCount || list.totalCount === 0}
            variant="danger"
            size="xs"
          >
            <MdDeleteOutline size={14} />
            Clear
          </Button>
        </div>
      </div>
    </>
  );
});

export const AiActivityList = memo(function AiActivityList({ ai }: { ai: LogsAi }) {
  const { filters, list, selection } = ai;

  const rowVirtualizer = useVirtualizer({
    count: list.rows?.length ?? 0,
    getScrollElement: () => list.listContainerRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 10
  });

  const rowIdPrefix = useId();
  const selectedIndex = list.rows?.findIndex((entry) => entry.id === selection.rowId) ?? -1;

  useKeepSelectedInView(rowVirtualizer, selectedIndex);

  return (
    <>
      {/* ONE tab stop that owns the keyboard (`useLogListKeys.ts`), pointing at the selected row
          with `aria-activedescendant`. The row draws the focus ring. */}
      <div
        ref={list.listContainerRef}
        className="group/list flex-1 min-h-0 overflow-y-auto"
        role="listbox"
        tabIndex={0}
        aria-label="AI activity"
        aria-activedescendant={selectedIndex >= 0 ? `${rowIdPrefix}-${selection.rowId}` : undefined}
        data-testid="logs-ai-list"
      >
        {list.isLoading ? (
          <div
            className="px-4 py-12 text-center text-xs"
            style={{ color: 'var(--color-foreground-tertiary)' }}
          >
            Loading activity...
          </div>
        ) : list.loadError !== null ? (
          <ListLoadError
            title="Could not load AI activity"
            detail={list.loadError}
            onRetry={list.retry}
          />
        ) : !list.rows || list.rows.length === 0 ? (
          <div
            className="px-4 py-12 text-center text-xs space-y-1"
            style={{ color: 'var(--color-foreground-tertiary)' }}
          >
            <div>
              {filters.hasActiveFilters
                ? 'No activity matches your filters'
                : 'No AI activity yet. Tool calls show up here as they happen.'}
            </div>
            {filters.hasActiveFilters && (
              <button
                type="button"
                onClick={filters.resetFilters}
                className="text-xs transition-colors duration-200"
                style={{ color: 'var(--color-primary)' }}
              >
                Reset filters
              </button>
            )}
          </div>
        ) : (
          <div
            style={{
              height: `${rowVirtualizer.getTotalSize()}px`,
              width: '100%',
              position: 'relative'
            }}
          >
            {rowVirtualizer.getVirtualItems().map((virtualItem) => {
              const entry = list.rows![virtualItem.index];
              if (!entry) return null;
              const isSelected = selection.rowId === entry.id;
              const connColor = entry.connectionId
                ? list.connectionColorMap[entry.connectionId]
                : undefined;
              /*
               * What the call DID, in the sidecar's own words — `title` is built by the same
               * presenter registry that writes the approval card's copy, so a row here, a row in
               * the drawer's feed and the card that gated it cannot describe one call three ways.
               * The raw tool name stays as the element's `title`: it is what a bug report greps.
               */
              const label =
                entry.type === 'session_init'
                  ? 'Assistant connected'
                  : (entry.title ?? entry.toolName ?? 'Unknown tool');
              const contextText = activityRowContext({ ...entry, label });
              const phase = activityPhase(entry);

              return (
                // biome-ignore lint/a11y/useFocusableInteractive: a row must NOT be focusable here. The list is the one tab stop and points at this row with aria-activedescendant, and a focusable row in a virtualized list loses focus when it scrolls out and unmounts.
                // biome-ignore lint/a11y/useKeyWithClickEvents: the keyboard equivalent is on the list (`useLogListKeys.ts`), which is where key events land. A handler on a row that is never focused could not fire.
                <div
                  key={entry.id}
                  id={`${rowIdPrefix}-${entry.id}`}
                  ref={
                    virtualItem.index === 0
                      ? (el) => {
                          if (el) rowVirtualizer.measureElement(el);
                        }
                      : undefined
                  }
                  onClick={() => selection.handleSelectActivity(entry.id)}
                  className={cn(
                    'w-full px-3 py-1 text-left transition-colors duration-150 absolute border-b flex items-center cursor-pointer',
                    isSelected &&
                      'group-focus-visible/list:shadow-[inset_0_0_0_1px_var(--color-primary)]',
                    !isSelected && 'hover:bg-hover'
                  )}
                  role="option"
                  aria-selected={isSelected}
                  aria-label={`${label} - ${ACTIVITY_PHASE_LABEL[phase]}`}
                  data-testid="logs-ai-row"
                  style={{
                    top: 0,
                    transform: `translateY(${virtualItem.start}px)`,
                    height: `${virtualItem.size}px`,
                    // `undefined`, not `'transparent'`, for an unselected row: an inline
                    // background beats the `hover:` rule and would make it dead.
                    backgroundColor: isSelected
                      ? 'color-mix(in srgb, var(--color-primary) 12%, var(--color-background))'
                      : undefined,
                    color: 'var(--color-foreground)',
                    borderBottomColor: 'var(--color-border)',
                    borderLeft: isSelected
                      ? '2px solid var(--color-primary)'
                      : '2px solid transparent'
                  }}
                >
                  <div className="flex items-center gap-2 w-full min-w-0">
                    <OutcomeIcon entry={entry} />
                    {/* The full title as the tooltip, because this is the element that truncates.
                    The tool name is the detail title's tooltip. */}
                    <span
                      className="text-11 truncate shrink-0 max-w-[60%]"
                      style={{ color: 'var(--color-foreground)' }}
                      title={label}
                      data-testid="logs-ai-row-what"
                    >
                      {filters.searchHighlight
                        ? highlightText(label, filters.searchHighlight)
                        : label}
                    </span>
                    {/* The connection and database, inline: its own line would add 20px of blank
                    space to every row, because most rows have none. */}
                    {(contextText || connColor) && (
                      <span
                        className="flex items-center gap-1 text-10 truncate min-w-0"
                        data-testid="logs-ai-row-context"
                      >
                        {connColor && (
                          <span
                            className="connection-dot"
                            style={{ backgroundColor: connColor }}
                            aria-hidden="true"
                          />
                        )}
                        {contextText && (
                          <span
                            className="truncate"
                            style={{ color: 'var(--color-foreground-tertiary)' }}
                            title={contextText}
                          >
                            {filters.searchHighlight
                              ? highlightText(contextText, filters.searchHighlight)
                              : contextText}
                          </span>
                        )}
                      </span>
                    )}
                    {phase !== 'success' && (
                      <span
                        className="text-10 shrink-0"
                        data-testid={`logs-ai-outcome-${phase}`}
                        style={{ color: activityPhaseTone(phase) }}
                      >
                        {ACTIVITY_PHASE_LABEL[phase]}
                      </span>
                    )}
                    {/* Approvals only, and muted. A declined or expired call already says so in its
                    outcome word. It sits with the LEFT group: it varies in width, and a variable
                    column between two fixed ones makes the durations and times look scattered. */}
                    {entry.approvalDecision && showsApprovalOnRow(entry.approvalDecision) && (
                      <span
                        className="text-10 shrink-0"
                        data-testid="logs-ai-approval-chip"
                        style={{ color: 'var(--color-foreground-tertiary)' }}
                      >
                        {approvalChipLabel(entry.approvalDecision, entry.approvalLatencyMs)}
                      </span>
                    )}
                    <span className="flex-1 min-w-0" />
                    {/* Two fixed, right-aligned columns. Both are numbers you compare DOWN the
                        list rather than read across it, so they have to start at the same x —
                        and both are absent on some rows, which is exactly when a shrink-to-fit
                        column wanders. */}
                    <span
                      className="text-10 font-mono tabular-nums shrink-0 w-12 text-right"
                      style={{ color: 'var(--color-foreground-tertiary)' }}
                    >
                      {entry.type !== 'session_init' && entry.durationMs !== undefined
                        ? formatDuration(entry.durationMs)
                        : ''}
                    </span>
                    <span
                      className="text-10 font-mono tabular-nums shrink-0 w-14 text-right"
                      style={{ color: 'var(--color-foreground-tertiary)' }}
                      title={formatDateTime(new Date(entry.createdAt).toISOString())}
                    >
                      {timeAgo(entry.createdAt, 'coarse')}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <LogPager
        page={list.page}
        totalPages={list.totalPages}
        totalCount={list.totalCount}
        pageSize={PAGE_SIZE}
        onPrev={list.handlePrevPage}
        onNext={list.handleNextPage}
      />
    </>
  );
});
