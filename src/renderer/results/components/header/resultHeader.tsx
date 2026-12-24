import { Menu, type MenuItem, type MenuSection, useContextMenu } from '@renderer/components/menu';
import { ToolbarButton } from '@renderer/components/toolbarButton';
import { FeatureVisible } from '@renderer/featureVisibility/featureVisible';
import type { ExportResultDropdownApi } from '@renderer/results/components/exportResultDropdown/exportResultDropdown.controller';
import type { SqlExportSource } from '@renderer/results/components/exportResultDropdown/exportResultDropdown.types';
import { viewTabMenu } from '@renderer/results/resultViewer.headerActions';
import { VIEW_LABELS, type ViewType, ViewType as VT } from '@renderer/results/values/resultTypes';
import { toMenuSections } from '@renderer/workspace/menus/actionMenuSections';
import type { ExplainStats, ResultFullscreenMode, SerializedMongoValue } from '@shared/types';
import { memo, type ReactNode, useMemo, useRef, useState } from 'react';
import { MdFullscreen, MdFullscreenExit, MdOpenInFull } from 'react-icons/md';
import { RiFullscreenFill } from 'react-icons/ri';
import { ExportResultDropdown } from '../exportResultDropdown/exportResultDropdown';
import { CompactViewSelect } from './compactViewSelect';
import { ExecutionTime } from './executionTime';
import { LoadMoreBar } from './loadMoreBar';
import { ResultWindowBar, type ResultWindowPager } from './resultWindowBar';
import { ScanBadge } from './scanBadge';
import { ViewTabs } from './viewTabs';

interface ResultHeaderProps {
  documentCount: number;
  executionTimeMs?: number;
  connectionTimeMs?: number;
  /**
   * What the server read for the query. It shows in the time's popover, not
   * as a badge, so a ClickHouse header has the same parts as a PostgreSQL one.
   */
  serverRead?: string;
  supportedViews: ViewType[];
  currentView: ViewType;
  onViewChange: (view: ViewType) => void;
  resultData?: SerializedMongoValue;
  /**
   * The export dropdown's controller — owned by `resultViewerController`, handed through here to
   * the button. `null` exactly when the button is not rendered.
   */
  exportApi?: ExportResultDropdownApi | null;
  isSmall?: boolean;
  hasMore?: boolean;
  resultLimit?: number;
  onLoadMore?: (limit: number) => void;
  /**
   * A SQL read's window: its bar of Previous rows, Next rows and Rows per fetch takes the place
   * of the Load more bar. MongoDB passes none and keeps Load more.
   */
  pager?: ResultWindowPager;
  /**
   * The Load more bar stays drawn with its buttons off: the rows are read again under it, and a
   * bar that went and came back moved the grid.
   */
  loadMoreDisabled?: boolean;
  isLoadingMore?: boolean;
  explainStats?: ExplainStats;
  isFullscreen?: boolean;
  resultFullscreen?: ResultFullscreenMode | null;
  onFullscreenChange?: (mode: ResultFullscreenMode | null) => void;
  defaultResultView?: string | null;
  onSetDefaultResultView?: (view: string | null) => void;
  tabTitle?: string;
  /** Tab id — required to enable streaming "all matching" export. */
  tabId?: string;
  /** Tab's saved code — used by the export dropdown to detect mutations. */
  tabCode?: string;
  /** The operation that wrote the result: the export of loaded rows names it. */
  resultOperationId?: string | null;
  /** Whether the result type supports streaming "all matching" export. */
  resultIsIterable?: boolean;
  /** A SQL result's export: the dropdown shows with no MongoDB rows. */
  sqlExport?: SqlExportSource;
  /** What the count counts; `result` and `results` when absent (a SQL read says `rows`). */
  noun?: { one: string; many: string };
  /**
   * No count: a result that kept nothing to count, such as a Redis write answered from its
   * receipt, which keeps no reply. Its badges say what happened.
   */
  hideCount?: boolean;
  /**
   * A word in the count's place: a SQL plan says `Plan`, because its one row is the EXPLAIN's
   * answer and not the query's rows.
   */
  countLabel?: string;
  /** Badges after the time, as a SQL read's `size limit`. */
  badges?: ReactNode;
  /** The `Load more` choices, `0` for all; MongoDB's are 5,000, 10,000 and all. */
  loadMoreOptions?: readonly number[];
}

const RESULTS = { one: 'result', many: 'results' } as const;
const MONGO_LOAD_MORE = [5000, 10000, 0] as const;

/**
 * The result panel's type scale. `text-9` to `text-13` derive from the theme's base size
 * (`round(base × N/14)` in `resolver.ts`), while `text-xs`, `text-sm` and `text-base` are separate
 * theme fields. They match only at the stock 14px base, so this panel uses the numeric family,
 * which moves with the base.
 *
 * | Role                        | Class                          | px at 14px base |
 * |-----------------------------|--------------------------------|-----------------|
 * | Dense metadata, counts      | `text-10`                      | 10 |
 * | Control label               | `text-11 font-medium`          | 11 |
 * | Chip / badge                | `text-9 font-bold`             |  9 |
 * | Body, table + tree cells    | `text-12`                      | 12 |
 * | Panel heading               | `text-13 font-semibold`        | 13 |
 *
 * Display figures in the explain and visual views (`text-lg` and up) are the exception.
 */

/**
 * The header's two icon-only buttons take the view tabs' box rather than `ToolbarButton`'s own
 * `py-1`: a 16px icon at `py-1` is a 24px control beside 20.5px tabs, which would give the
 * three hover rectangles in this row three different heights.
 */
const FULLSCREEN_BUTTON_BOX = 'py-0.5';

export const ResultHeader = memo(
  ({
    documentCount,
    executionTimeMs,
    connectionTimeMs,
    serverRead,
    supportedViews,
    currentView,
    onViewChange,
    resultData,
    exportApi,
    isSmall = false,
    hasMore = false,
    resultLimit,
    onLoadMore,
    loadMoreDisabled = false,
    isLoadingMore = false,
    explainStats,
    isFullscreen: _isFullscreen = false,
    resultFullscreen,
    onFullscreenChange,
    defaultResultView,
    onSetDefaultResultView,
    tabTitle,
    tabId,
    tabCode,
    resultOperationId,
    resultIsIterable = true,
    sqlExport,
    noun = RESULTS,
    hideCount = false,
    countLabel,
    badges,
    loadMoreOptions = MONGO_LOAD_MORE,
    pager
  }: ResultHeaderProps): React.JSX.Element => {
    const showViewSwitcher = supportedViews.length > 1;
    // A plan that ran nothing (an estimate, a SQLite query plan) shows no time, so "0ms" does not
    // read as a run.
    const planNeverRan = explainStats?.estimate !== undefined && explainStats.actual === undefined;
    // While the Explain view shows the plan, its access line says the scan and its readout says
    // the time: the bar draws no scan badge and no number of its own,
    // and the round trip stays in the timing popover, on a clock mark. The Raw view keeps both.
    const planShown = currentView === VT.ADVANCED_EXPLAIN && explainStats !== undefined;

    // Context menu for setting default view (Table/Tree only)
    const viewContextMenu = useContextMenu<ViewType>();
    // The rows come from descriptors (`resultViewer.headerActions.ts`); Reset
    // to auto-detect shows disabled with its reason when no default is set.
    const viewContextSections = useMemo((): MenuSection[] => {
      const view = viewContextMenu.data;
      if (!view || (view !== VT.TABLE && view !== VT.TREE)) return [];
      return toMenuSections(
        viewTabMenu(
          { view, viewLabel: VIEW_LABELS[view], defaultView: defaultResultView ?? null },
          (next) => onSetDefaultResultView?.(next)
        )
      );
    }, [viewContextMenu.data, defaultResultView, onSetDefaultResultView]);

    return (
      <div
        className={`border-b flex flex-col`}
        style={{
          backgroundColor: 'var(--color-section-resultViewer-headerBackground)',
          borderColor: 'var(--color-section-resultViewer-headerBorder)'
        }}
      >
        {/* `flex-wrap`: the views, Export and fullscreen do not shrink, so on a 280px window in
            window fullscreen, which keeps the full density, they would take the stats' room and
            push the count past its box. They go to a second line there instead. */}
        {/* 6 px on the right in both densities: the fullscreen button, last in the row, centres
            20 px from the edge, on the line of Add tab, the toolbar's last button and Format. */}
        <div
          className={`flex flex-wrap items-center justify-between gap-x-1.5 gap-y-0.5 ${
            isSmall ? 'px-1.5 py-0.5' : 'pl-3 pr-1.5 py-1'
          }`}
        >
          {/* Left: Stats */}
          <FeatureVisible id="resultHeader.stats">
            {/* `flex-wrap`: `min-w-0 shrink` cannot help, because every child is
                `whitespace-nowrap` and the row's min-content is their sum. Without the wrap the
                count, the duration and the scan badge run past a split panel's edge at 320px. */}
            <div
              className={`flex flex-wrap items-center min-w-0 shrink text-10 ${isSmall ? 'gap-1' : 'gap-x-2 gap-y-0.5'}`}
              style={{ color: 'var(--color-foreground-tertiary)' }}
            >
              {!hideCount && (
                <span className="whitespace-nowrap" data-testid="result-count">
                  {countLabel ?? (
                    <>
                      {hasMore
                        ? `${documentCount.toLocaleString()}+`
                        : documentCount.toLocaleString()}{' '}
                      {isSmall ? '' : documentCount === 1 ? noun.one : noun.many}
                    </>
                  )}
                </span>
              )}
              {hasMore && !onLoadMore && !pager && (
                <span
                  data-testid="result-cap-badge"
                  className="whitespace-nowrap font-medium px-1.5 py-0.5 rounded-full text-10"
                  style={{
                    backgroundColor: 'color-mix(in srgb, var(--color-warning) 15%, transparent)',
                    color: 'var(--color-warning)'
                  }}
                >
                  capped
                </span>
              )}

              {executionTimeMs !== undefined && !planNeverRan && (
                <>
                  {!isSmall && !hideCount && (
                    <span style={{ color: 'var(--color-border)' }}>•</span>
                  )}
                  <ExecutionTime
                    executionTimeMs={executionTimeMs}
                    connectionTimeMs={connectionTimeMs}
                    serverRead={serverRead}
                    explainStats={explainStats}
                    planShown={planShown}
                  />
                </>
              )}

              {explainStats && !planShown && <ScanBadge stats={explainStats} isSmall={isSmall} />}
              {badges}
            </div>
          </FeatureVisible>

          {/* Right: View switcher + Export */}
          <div className={`flex items-center shrink-0 ml-auto ${isSmall ? 'gap-0.5' : 'gap-2'}`}>
            <FeatureVisible id="resultHeader.viewSwitch">
              {showViewSwitcher &&
                (isSmall ? (
                  <CompactViewSelect
                    views={supportedViews}
                    currentView={currentView}
                    onViewChange={onViewChange}
                  />
                ) : (
                  <ViewTabs
                    views={supportedViews}
                    currentView={currentView}
                    onViewChange={onViewChange}
                    onOpenViewMenu={
                      onSetDefaultResultView === undefined ? undefined : viewContextMenu.open
                    }
                  />
                ))}
            </FeatureVisible>

            <FeatureVisible id="resultHeader.export">
              {(resultData || sqlExport) && (
                <ExportResultDropdown
                  api={exportApi ?? null}
                  compact={isSmall}
                  data={resultData ?? []}
                  documentCount={documentCount}
                  disabled={documentCount === 0}
                  tabTitle={tabTitle}
                  tabId={tabId}
                  tabCode={tabCode}
                  resultOperationId={resultOperationId}
                  hasMore={hasMore}
                  resultIsIterable={resultIsIterable}
                  {...(sqlExport ? { sqlSource: sqlExport } : {})}
                />
              )}
            </FeatureVisible>

            <FeatureVisible id="resultHeader.fullscreen">
              {onFullscreenChange && (
                <FullscreenDropdown
                  mode={resultFullscreen ?? null}
                  onChange={onFullscreenChange}
                  isSmall={isSmall}
                />
              )}
            </FeatureVisible>
          </div>
        </div>

        {/* A SQL read's window bar, or MongoDB's Load more bar */}
        <FeatureVisible id="resultHeader.loadMore">
          {pager && (pager.hasPrevious || pager.hasNext) && (
            <ResultWindowBar pager={pager} isSmall={isSmall} />
          )}
          {!pager && hasMore && onLoadMore && (
            <LoadMoreBar
              isSmall={isSmall}
              isLoadingMore={isLoadingMore}
              disabled={loadMoreDisabled}
              resultLimit={resultLimit}
              options={loadMoreOptions}
              noun={noun.many}
              onLoadMore={onLoadMore}
            />
          )}
        </FeatureVisible>

        <Menu
          sections={viewContextSections}
          position={viewContextMenu.position}
          open={viewContextMenu.isOpen}
          onClose={viewContextMenu.close}
        />
      </div>
    );
  }
);

ResultHeader.displayName = 'ResultHeader';

function FullscreenDropdown({
  mode,
  onChange,
  isSmall: _isSmall
}: {
  mode: ResultFullscreenMode | null;
  onChange: (mode: ResultFullscreenMode | null) => void;
  isSmall?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);

  const items: MenuItem[] = useMemo(
    () => [
      {
        id: 'tab',
        label: 'Tab',
        icon: <RiFullscreenFill size={13} />,
        onClick: () => onChange('tab')
      },
      {
        id: 'window',
        label: 'Window',
        // Not the Tab choice's icon: the window choice covers the whole window.
        icon: <MdOpenInFull size={13} />,
        onClick: () => onChange('window')
      }
    ],
    [onChange]
  );

  // When already fullscreen, single click exits
  if (mode) {
    return (
      <ToolbarButton
        data-testid="result-fullscreen-btn"
        onClick={() => onChange(null)}
        title={mode === 'window' ? 'Exit fullscreen (Esc)' : 'Exit fullscreen'}
        active
        className={FULLSCREEN_BUTTON_BOX}
      >
        <MdFullscreenExit size={16} />
      </ToolbarButton>
    );
  }

  return (
    <>
      <ToolbarButton
        data-testid="result-fullscreen-btn"
        ref={btnRef}
        onClick={() => setOpen((v) => !v)}
        title="Fullscreen"
        aria-haspopup="menu"
        aria-expanded={open}
        className={FULLSCREEN_BUTTON_BOX}
      >
        <MdFullscreen size={16} />
      </ToolbarButton>
      <Menu
        items={items}
        anchorEl={btnRef.current}
        open={open}
        onClose={() => setOpen(false)}
        anchorOrigin={{ vertical: 'top', horizontal: 'right' }}
        transformOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        minWidth={120}
      />
    </>
  );
}
