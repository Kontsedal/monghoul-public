import type { LogsModalController } from '@renderer/features/modals/system/logsModal/logsModal.types';
import { Button } from '@renderer/primitives/form/button';
import { Input } from '@renderer/primitives/form/input';
import { Select } from '@renderer/primitives/form/select';
import { memo, useState } from 'react';
import { MdClose, MdSearch } from 'react-icons/md';
import { LOG_SEARCH_ATTR } from '../list/useLogListKeys';
import { LogsSettingsPanel } from '../logsModal.settingsPanel';
import {
  chipFilters,
  LogsAddFilter,
  LogsFilterChip,
  LogsSelectChip
} from './logsModal.filterChips';
import { LogsModeStrips, LogsToolbarActions } from './logsModal.toolbar';

type Controller = LogsModalController;

/**
 * Everything above the list: the search row (Time, "+ Filter", the toolbar from
 * `logsModal.toolbar.tsx`), then the count line with the chips, the select and compare strips, the
 * storage warning and the settings section (`logsModal.settingsPanel.tsx`). The count line has one
 * count in the list's scope, with "N failed" beside it. One component because they share the filter
 * bar's layout and are the only part a filter change re-renders.
 */
export const LogsFilters = memo(function LogsFilters({ ctrl }: { ctrl: Controller }) {
  const { filters, options, list } = ctrl;
  const chips = chipFilters(ctrl);
  /** A searchable filter that "+ Filter" asked for and that holds no value yet. */
  const [picking, setPicking] = useState<string | null>(null);
  const setChips = chips.filter((chip) => chip.value !== 'all' || chip.id === picking);
  const total = list.totalCount ?? 0;
  /** The connection rows read as attempts: "2,000 connection attempts". */
  const attempts = filters.viewId === 'connections' || filters.viewId === 'failed-connections';
  const noun = attempts
    ? total === 1
      ? 'connection attempt'
      : 'connection attempts'
    : total === 1
      ? 'operation'
      : 'operations';

  return (
    <div
      className="px-4 py-2.5 border-b space-y-2 shrink-0"
      style={{ borderColor: 'var(--color-border)' }}
    >
      {/* The search, the time range, "+ Filter" and the toolbar. Wraps: at 320px the toolbar
          goes to a line of its own. */}
      <div className="flex flex-wrap items-center gap-1.5">
        <div className="relative flex-1 min-w-[180px]">
          <MdSearch
            className="absolute left-2.5 top-1/2 transform -translate-y-1/2 pointer-events-none"
            style={{ color: 'var(--color-foreground-tertiary)' }}
            size={15}
          />
          <Input
            type="text"
            placeholder="Search queries, collections, connections, errors..."
            value={filters.searchInput}
            onChange={(e) => filters.setSearchInput(e.target.value)}
            aria-label="Search operation logs"
            // The modal's first focus. The arrow keys go on into the list from it.
            autoFocus
            data-testid="logs-search"
            {...{ [LOG_SEARCH_ATTR]: '' }}
            inputSize="sm"
            className="pl-8 pr-8"
          />
          {filters.searchInput && (
            <button
              type="button"
              onClick={() => filters.setSearchInput('')}
              className="absolute right-2 top-1/2 transform -translate-y-1/2 p-0.5 rounded transition-colors text-foreground-tertiary hover:text-foreground-secondary"
              aria-label="Clear the operation log search"
            >
              <MdClose size={14} />
            </button>
          )}
        </div>
        {/* Every list has a time range, so Time stays in sight rather than in "+ Filter". */}
        <Select
          options={options.timeRangeOptions}
          value={filters.timeRangeFilter}
          onChange={filters.handleTimeRangeChange}
          placeholder="All Time"
          className="min-w-[115px]"
          selectSize="sm"
          aria-label="Time range"
        />
        <LogsAddFilter filters={chips} onPick={setPicking} />
        <span className="flex-1" />
        <LogsToolbarActions ctrl={ctrl} />
      </div>

      {/* The count, then the set filters as chips. */}
      <div
        className="flex flex-wrap items-center gap-x-2 gap-y-1 min-h-6 text-11"
        style={{ color: 'var(--color-foreground-secondary)' }}
      >
        {/* No count until the count arrives: a loading or failed count is not "0 operations". */}
        {list.totalCount != null && (
          <span data-testid="logs-count">
            {total.toLocaleString()} {noun}
          </span>
        )}
        {filters.failed && (
          <button
            type="button"
            onClick={filters.failed.show}
            className="text-error hover:underline underline-offset-2 cursor-pointer"
            title="Show the failed ones: Status Error"
            data-testid="logs-failed"
          >
            {filters.failed.count.toLocaleString()} failed
          </button>
        )}
        {/* The connection and catalog rows, hidden by default: a link adds them. */}
        {filters.minorWork && !filters.minorWork.shown && filters.minorWork.hiddenCount > 0 && (
          <Button
            variant="link"
            onClick={() => filters.minorWork?.setShown(true)}
            className="text-11"
            title="Connection tests, connects, reconnects and object loads are hidden"
            data-testid="logs-show-minor"
          >
            Show connections and object loads ({filters.minorWork.hiddenCount.toLocaleString()})
          </Button>
        )}
        {(setChips.length > 0 || filters.parentFilter || filters.minorWork?.shown) && (
          <span
            aria-hidden="true"
            className="w-px h-4"
            style={{ backgroundColor: 'var(--color-border)' }}
          />
        )}
        {setChips.map((chip) =>
          chip.searchable ? (
            <LogsSelectChip
              key={chip.id}
              filter={chip}
              open={chip.id === picking}
              onDone={() => setPicking(null)}
            />
          ) : (
            <LogsFilterChip key={chip.id} filter={chip} />
          )
        )}
        {/* Shown, the minor rows have a chip, and its ✕ hides them again. */}
        {filters.minorWork?.shown && (
          <span
            className="inline-flex items-center h-6 pl-2.5 pr-0.5 rounded-full border min-w-0 max-w-full"
            style={{ borderColor: 'var(--color-border-control)' }}
            data-testid="logs-chip-minor"
          >
            <span className="truncate" style={{ color: 'var(--color-foreground)' }}>
              With connections and object loads
            </span>
            <Button
              onClick={() => filters.minorWork?.setShown(false)}
              variant="ghost"
              size="2xs"
              className="rounded-full px-1"
              aria-label="Hide connections and object loads"
              title="Hide connections and object loads"
            >
              <MdClose size={12} />
            </Button>
          </span>
        )}
        {/* The attempts of one run: a filter no menu sets, so it has a chip of its own. */}
        {filters.parentFilter && (
          <span
            className="inline-flex items-center h-6 pl-2.5 pr-0.5 rounded-full border min-w-0 max-w-full"
            style={{ borderColor: 'var(--color-border-control)' }}
            data-testid="logs-parent-chip"
          >
            <span
              className="truncate"
              style={{ color: 'var(--color-foreground)' }}
              title={`Attempts of: ${filters.parentFilter.label}`}
            >
              <span style={{ color: 'var(--color-foreground-secondary)' }}>Attempts of:</span>{' '}
              {filters.parentFilter.label}
            </span>
            <Button
              onClick={filters.clearParentFilter}
              variant="ghost"
              size="2xs"
              className="rounded-full px-1"
              aria-label="Show every connection row"
              title="Show every connection row"
            >
              <MdClose size={12} />
            </Button>
          </span>
        )}
        {filters.activeFilterCount >= 2 && (
          <Button variant="link" onClick={filters.resetFilters} className="text-11">
            Reset all
          </Button>
        )}
      </div>

      <LogsModeStrips ctrl={ctrl} />

      <LogsSettingsPanel ctrl={ctrl} />
    </div>
  );
});
