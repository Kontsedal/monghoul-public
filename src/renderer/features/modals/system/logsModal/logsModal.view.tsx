import { PAGE_SIZE } from '@renderer/features/modals/system/logsModal/logsModal.helpers';
import type { LogsModalController } from '@renderer/features/modals/system/logsModal/logsModal.types';
import { dayKey, dayWords } from '@renderer/features/modals/system/logsModal/logsModal.words';
import { Button } from '@renderer/primitives/form/button';
import { cn } from '@renderer/utils/cn';
import { Modal } from '@renderer/workspace/modals/modalSystem';
import { useVirtualizer } from '@tanstack/react-virtual';
import { memo, useCallback, useEffect, useId, useMemo, useRef } from 'react';
import { MdArrowUpward } from 'react-icons/md';
import { LogsDetailPanel } from './detail/logsModal.detail';
import { NarrowLogDetail } from './detail/logsModal.narrowDetail';
import { LogsFilters } from './filters/logsFilters';
import { EmptyLogList } from './list/logsModal.emptyList';
import { LogGroupEntry, LogRow } from './list/logsModal.row';
import { useKeepSelectedInView } from './list/useLogListKeys';
import { LogsSplitHandle } from './logsModal.splitHandle';
import { ListLoadError, LogPager } from './logsModalBlocks';

type Controller = LogsModalController;

/**
 * A row's height before it is measured: two lines and padding. Every row is measured once it
 * renders, so this only decides the first frame's scroll height.
 */
const ROW_ESTIMATE_PX = 46;

export const LogsModalView = memo(function LogsModalView({
  controller: ctrl
}: {
  controller: Controller;
}) {
  const { filters, list, selectedLog, multiSelect, diff, split, helpers, layout } = ctrl;
  /**
   * The narrow layout: the list, or in its place the detail of the row the user opened.
   * Compare mode shows its comparison there once both sides are picked.
   */
  const bothSides = diff.mode && !!diff.logIds[0] && !!diff.logIds[1];
  const narrowDetail = layout.narrow && (layout.detailOpen || bothSides);

  /**
   * The keyboard follows the narrow switch. The list that held focus is
   * hidden when the detail opens, and focus fell to the page. So the detail's Back takes focus,
   * and Back gives it to the list again, whose selected row draws the ring. Only a switch moves
   * focus: the first render moves none.
   */
  const narrowDetailRef = useRef<HTMLDivElement>(null);
  const wasNarrowDetail = useRef(narrowDetail);
  useEffect(() => {
    if (narrowDetail === wasNarrowDetail.current) return;
    wasNarrowDetail.current = narrowDetail;
    if (narrowDetail) {
      narrowDetailRef.current
        ?.querySelector<HTMLElement>('[data-testid="logs-narrow-back"]')
        ?.focus({ preventScroll: true });
    } else {
      list.listContainerRef.current?.focus({ preventScroll: true });
    }
  }, [narrowDetail, list.listContainerRef]);

  const logs = list.logs ?? [];
  /** The rows, and under an open root its children. */
  const entries = list.entries;
  const rowVirtualizer = useVirtualizer({
    count: entries.length,
    getScrollElement: () => list.listContainerRef.current,
    estimateSize: () => ROW_ESTIMATE_PX,
    /**
     * The measured heights are kept by the entry's key, not by its index. An open root inserts its
     * children, so every row below it moves to a new index. Keyed by index, a row would take the
     * height its new index had held, and its element would not measure again because its own size
     * did not change: a three-line row would sit on the next one, and short rows would leave gaps.
     */
    getItemKey: (index) => entries[index]?.key ?? index,
    overscan: 10
  });

  /**
   * The label over the first row of each day: "Today", "Yesterday", "Sun, 30 Aug". Only
   * a root or a flat row opens a day; a child stays under its root.
   */
  const dayLabels = useMemo(() => {
    const labels: (string | undefined)[] = [];
    const now = Date.now();
    let previous = '';
    entries.forEach((entry, i) => {
      if (entry.kind !== 'row' || entry.level !== 1) return;
      const key = dayKey(entry.row.startedAt);
      if (key !== previous) labels[i] = dayWords(entry.row.startedAt, now);
      previous = key;
    });
    return labels;
  }, [entries]);

  const rowIdPrefix = useId();
  const selectedIndex = entries.findIndex(
    (entry) => entry.kind === 'row' && entry.row.logId === selectedLog.logId
  );

  useKeepSelectedInView(rowVirtualizer, selectedIndex);

  const mode = multiSelect.mode ? 'select' : diff.mode ? 'compare' : 'browse';
  const handleActivate = useCallback(
    (logId: string) => {
      if (multiSelect.mode) multiSelect.toggleSelect(logId);
      else if (diff.mode) diff.handleDiffSelect(logId);
      else if (layout.narrow) layout.openDetail(logId);
      else selectedLog.handleSelectLog(logId);
    },
    [multiSelect, diff, selectedLog, layout]
  );

  return (
    <Modal title="Operation Logs" size="xl" fullHeight data-testid="logs-modal">
      {/* The measuring ref stays on this box in both layouts, or the pane could never widen
          its way back out of the narrow one. */}
      <div ref={layout.containerRef} className="flex flex-col h-full min-h-0 overflow-hidden">
        {!narrowDetail && <LogsFilters ctrl={ctrl} />}

        <div ref={split.splitContainerRef} className="flex flex-1 min-h-0 overflow-hidden">
          {/* Hidden, not unmounted, behind the narrow detail: the list keeps its scroll. */}
          <div
            className={cn(
              'flex flex-col min-h-0 overflow-hidden shrink-0',
              !layout.narrow && 'border-r',
              narrowDetail && 'hidden'
            )}
            style={{
              width: layout.narrow ? '100%' : `${split.splitPercent}%`,
              borderRightColor: 'var(--color-border)'
            }}
          >
            {/* A change came while the user reads down the list. The list holds, so
                rows do not move under the reader; this one button goes back to the live top. */}
            {list.newActivity && (
              <div
                className="shrink-0 px-2 py-1 border-b flex items-center"
                style={{ borderBottomColor: 'var(--color-border)' }}
                data-testid="logs-new-activity"
              >
                <Button variant="ghost" size="xs" onClick={list.showNewActivity}>
                  <MdArrowUpward size={12} />
                  New activity
                </Button>
              </div>
            )}
            {/* ONE tab stop that owns the keyboard (`useLogListKeys.ts`). It points at the
                selected row with `aria-activedescendant`, and that row draws the focus ring. In
                select and compare modes more than one row is picked, which is what
                `aria-multiselectable` tells a screen reader. A `tree`: a root row
                opens to show its children, and an `option` cannot say that it is open. */}
            <div
              ref={list.listContainerRef}
              className="group/list flex-1 min-h-0 overflow-y-auto"
              role="tree"
              tabIndex={0}
              aria-label="Operation logs"
              aria-multiselectable={mode === 'browse' ? undefined : true}
              aria-activedescendant={
                selectedIndex >= 0 ? `${rowIdPrefix}-${selectedLog.logId}` : undefined
              }
              data-testid="logs-list"
            >
              {list.isLoading ? (
                <div
                  className="px-4 py-12 text-center text-xs"
                  style={{ color: 'var(--color-foreground-tertiary)' }}
                >
                  Loading logs...
                </div>
              ) : list.loadError !== null ? (
                <ListLoadError
                  title="Could not load operation logs"
                  detail={list.loadError}
                  onRetry={list.retry}
                />
              ) : logs.length === 0 ? (
                <EmptyLogList filters={filters} />
              ) : (
                <div
                  style={{
                    height: `${rowVirtualizer.getTotalSize()}px`,
                    width: '100%',
                    position: 'relative'
                  }}
                >
                  {rowVirtualizer.getVirtualItems().map((virtualItem) => {
                    const entry = entries[virtualItem.index];
                    if (!entry) return null;
                    if (entry.kind !== 'row') {
                      return (
                        <LogGroupEntry
                          key={entry.key}
                          ref={rowVirtualizer.measureElement}
                          entry={entry}
                          index={virtualItem.index}
                          start={virtualItem.start}
                          onShowAll={list.showAttemptsOf}
                        />
                      );
                    }
                    const log = entry.row;
                    return (
                      <LogRow
                        key={log.logId}
                        ref={rowVirtualizer.measureElement}
                        log={log}
                        level={entry.level}
                        expanded={entry.expandable ? entry.expanded : undefined}
                        onToggleExpanded={list.toggleExpanded}
                        flat={!list.nested}
                        oneRun={filters.parentFilter !== null}
                        dayLabel={dayLabels[virtualItem.index]}
                        index={virtualItem.index}
                        start={virtualItem.start}
                        domId={`${rowIdPrefix}-${log.logId}`}
                        isSelected={selectedLog.logId === log.logId}
                        isChecked={multiSelect.selectedIds.has(log.logId)}
                        diffSide={
                          !diff.mode
                            ? null
                            : diff.logIds[0] === log.logId
                              ? 'A'
                              : diff.logIds[1] === log.logId
                                ? 'B'
                                : null
                        }
                        mode={mode}
                        searchHighlight={filters.searchHighlight}
                        helpers={helpers}
                        onActivate={handleActivate}
                      />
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
          </div>

          {!layout.narrow && <LogsSplitHandle split={split} />}

          {!layout.narrow ? (
            <LogsDetailPanel ctrl={ctrl} />
          ) : (
            narrowDetail && <NarrowLogDetail ctrl={ctrl} detailRef={narrowDetailRef} />
          )}
        </div>
      </div>
    </Modal>
  );
});
