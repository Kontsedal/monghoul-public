import { useValue } from '@kontsedal/olas-react';
import type { ProviderEdit } from '@renderer/features/sqlQuery/edit/providerQuery.edit';
import {
  heldRowsOf,
  isOversizedWindow,
  oversizedRowText,
  ROWS_PER_FETCH
} from '@renderer/features/sqlQuery/grid/providerGrid';
import type { PlanResultView } from '@renderer/features/sqlQuery/plan/providerQuery.plan';
import type { ProviderQueryApi } from '@renderer/features/sqlQuery/providerQuery.controller';
import {
  affectedText,
  noticesText,
  serverReadText,
  statusParts
} from '@renderer/features/sqlQuery/resultArea/providerQuery.result';
import {
  PROVIDER_VIEW_TYPES,
  providerViewOf,
  shownViewOf
} from '@renderer/features/sqlQuery/resultArea/providerQuery.resultViews';
import { useContainerWidth, useWindowIsSmall } from '@renderer/hooks/useContainerWidth';
import { usePlatformInsets } from '@renderer/hooks/usePlatformInsets';
import { EmptyResult } from '@renderer/results/components/emptyResult';
import { ResultHeader } from '@renderer/results/components/header/resultHeader';
import {
  type ResultWindowPager,
  windowText
} from '@renderer/results/components/header/resultWindowBar';
import { ReferenceLinksProvider } from '@renderer/results/components/references/referencePeek';
import { ResultFrame, ResultMessage } from '@renderer/results/components/resultFrame';
import { ViewType } from '@renderer/results/values/resultTypes';
import { CurrentResultViewer } from '@renderer/results/views/resultCommands';
import type { ProviderResultView } from '@shared/providers/providerTab';
import {
  isWriteResult,
  type SqlResult,
  type TabularPayload,
  tabularOf
} from '@shared/providers/sql/sqlResult';
import { sqlResultBytesCount } from '@shared/providers/sql/sqlResultExport';
import { type ReactNode, type RefObject, useMemo, useRef } from 'react';
import { ProviderResultGrid } from '../grid/providerResultGrid';
import { ProviderPlanView } from '../plan/providerPlan';
import { RunProfileButton, RunProfileFrame } from '../plan/providerRunProfile';
import { ProviderChartView } from './providerChart';
import { DraftStrip, ProviderAddRow } from './providerEditParts';
import { Badge, StateFrame } from './providerResultFrame';
import { ProviderPagination, ProviderRawView } from './providerResultParts';
import { ProviderRowPreview } from './providerRowPreview';
import { WriteCard } from './providerWriteCard';

/*
 * A read of a PostgreSQL or ClickHouse draft in MongoDB's result frame: the header,
 * the grid, the JSON view, the chart or the plan, and the pagination bar.
 */

/** "Rows 2,001 to 3,000" read after "Previous result ·": "rows 2,001 to 3,000". */
const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

/** The count's noun for a SQL read. */
const ROWS = { one: 'row', many: 'rows' } as const;
/** A write's returned rows: the header says how many came back, the badge how many changed. */
const RETURNED_ROWS = { one: 'row returned', many: 'rows returned' } as const;
/** The count's place in a plan result's header: the plan, never its one row. */
const PLAN_COUNT_LABEL = 'Plan';
/** Why a sorted grid of a cut result is not the query's order. */
export const LOADED_SORT_TITLE = 'The grid sorts only the loaded rows.';

/** The same, where Sort Query can run: the result has a place. */
export const LOADED_SORT_QUERY_TITLE = `${LOADED_SORT_TITLE} Sort Query in the column menu sorts every row in the query.`;

const planViewOf = (view: ViewType): PlanResultView =>
  view === ViewType.ADVANCED_EXPLAIN ? 'plan' : view === ViewType.RAW ? 'raw' : 'table';

/**
 * A read in the shared frame: the header, the grid or the JSON view, the pagination bar.
 * `readOnly` is a script's kept grid: no edit, no Export and no Load more, because the
 * tab's own result is the script's summary.
 */
export function ReadResult({
  api,
  result,
  tabFullscreenTarget,
  readOnly = false
}: {
  api: ProviderQueryApi;
  result: SqlResult;
  tabFullscreenTarget: HTMLElement | null;
  readOnly?: boolean;
}) {
  const { grid } = api;
  const draft = useValue(api.record);
  const storedView = useValue(api.view);
  const planView = useValue(api.plan.view);
  const planStats = useValue(api.plan.stats);
  // An older plan of the tab's history shows its own run time.
  const planTimeMs = useValue(api.plan.shownTimeMs);
  const readViews = useValue(api.readViews);
  const planViews = useValue(api.planViews);
  // A plan's view, when the result is a plan; else the tab's stored view. A view the
  // Interface settings hide gives way to the first view they leave on.
  const storedOrPlan: ProviderResultView | 'plan' = planView ?? storedView;
  const views = planView ? planViews : readViews;
  const picked =
    storedOrPlan === 'plan' ? ViewType.ADVANCED_EXPLAIN : PROVIDER_VIEW_TYPES[storedOrPlan];
  // The rule the controller's shown view follows too.
  const currentView = shownViewOf(picked, views);
  const view: ProviderResultView | 'plan' = planView
    ? planViewOf(currentView)
    : providerViewOf(currentView);
  const onViewChange = (next: ViewType) =>
    planView ? api.plan.setView(planViewOf(next)) : grid.setView(providerViewOf(next));
  const refreshing = useValue(api.refreshing);
  const previous = useValue(api.previous) && !refreshing;
  const fullscreen = useValue(grid.fullscreen);
  const pagerNow = useValue(grid.pager);
  const rowsPerFetch = useValue(grid.rowsPerFetch);
  const total = useValue(grid.count);
  const counting = useValue(grid.counting);
  // The read after a commit has no window of its own until it lands: the bar keeps the last one,
  // off, so it does not go and come back.
  const lastPager = useRef(pagerNow);
  if (!refreshing) lastPager.current = pagerNow;
  const window = refreshing ? lastPager.current : pagerNow;
  const gridSort = useValue(grid.sort);
  const rerunAvailable = useValue(grid.rerunAvailable);
  const sessionOpen = useValue(api.session.open);
  const isCurrentTab = useValue(api.isCurrentTab);
  const { isSmall, containerRef } = useContainerWidth();
  // Window fullscreen covers the window, so the parts take the window's width.
  const windowIsSmall = useWindowIsSmall(fullscreen === 'window');
  const { needsTitleBarTopPadding } = usePlatformInsets();
  const payload = tabularOf(result);
  // The bytes values a CSV or Excel export writes as hex, counted once a result.
  const bytesCount = useMemo(() => sqlResultBytesCount(result), [result]);
  // The row that holds the grid and the preview drawer: its width bounds the drawer.
  const drawerRowRef = useRef<HTMLDivElement>(null);

  // A committed write with no rows: MongoDB's write card with the command and the count,
  // under MongoDB's result header with its badges and fullscreen.
  if (!payload && result.payload?.kind === 'command') {
    return (
      <WriteCard
        api={api}
        result={result}
        command={result.payload.command}
        affected={result.countUnavailable ? null : result.payload.affectedRows}
        tabFullscreenTarget={tabFullscreenTarget}
      />
    );
  }
  if (!payload) {
    return (
      <ResultMessage data-testid="result-status">{statusParts(result).join(' · ')}</ResultMessage>
    );
  }
  const write = isWriteResult(result);
  /** The grid edits the result: a read of the tab's own run. */
  const editable = !write && !readOnly;
  const count = payload.rows.length;
  const hasMore = payload.completeness.reason === 'row-limit';
  // What ClickHouse read shows in the time's popover, so both engines' headers match.
  const serverRead = serverReadText(result) ?? undefined;
  const badges = (
    <ReadBadges
      api={api}
      result={result}
      payload={payload}
      readOnly={readOnly}
      state={{ refreshing, previous, sorted: !!gridSort, rerunAvailable }}
    />
  );
  // The window bar: on every window of the tab's own read, an empty one too,
  // so Previous rows and Next rows stay in reach.
  const pager: ResultWindowPager | undefined =
    window && !readOnly
      ? {
          start: window.rowOffset + 1,
          end: window.rowOffset + window.rows,
          hasPrevious: window.hasPrevious,
          hasNext: window.hasNext,
          // The user's choice, not this window's size: Previous rows can read fewer rows.
          rowsPerFetch,
          rowsPerFetchOptions: ROWS_PER_FETCH,
          onPrevious: () => grid.previousRows(),
          onNext: () => grid.nextRows(),
          onRowsPerFetch: (limit: number) => grid.setRowsPerFetch(limit),
          takeFocus: () => grid.windowFocus.take(),
          disabled: refreshing,
          ...(total ? { total: total.count, countedAt: total.countedAt } : {}),
          // A count reads outside the tab's open transaction, so it would miss its rows
          // as the export's All rows does.
          ...(sessionOpen ? {} : { onCount: () => grid.countRows() }),
          counting
        }
      : undefined;
  const header = (
    <ResultHeader
      documentCount={count}
      executionTimeMs={planView ? (planTimeMs ?? result.executionTimeMs) : result.executionTimeMs}
      connectionTimeMs={result.connectionTimeMs}
      {...(serverRead === undefined ? {} : { serverRead })}
      supportedViews={views}
      currentView={currentView}
      onViewChange={onViewChange}
      isSmall={fullscreen === 'window' ? windowIsSmall : isSmall}
      hasMore={hasMore}
      resultLimit={result.resultLimit}
      {...(pager ? { pager } : {})}
      noun={write ? RETURNED_ROWS : ROWS}
      // A plan's one row is the EXPLAIN's answer, not the query's rows.
      {...(planView ? { countLabel: PLAN_COUNT_LABEL } : {})}
      badges={badges}
      // A plan's scan badge.
      {...(planStats ? { explainStats: planStats } : {})}
      // MongoDB's export dropdown; the sidecar writes its own copy of the result.
      {...(readOnly ? {} : { exportApi: api.exportDropdown })}
      tabId={draft?.id}
      tabTitle={draft?.title}
      resultOperationId={result.operationId}
      // The completeness flag says what a scan of every cell would.
      // The header draws Export for any `sqlExport`, so a kept grid has none.
      {...(readOnly
        ? {}
        : {
            sqlExport: {
              hasCut: !payload.completeness.valuesComplete,
              bytes: bytesCount,
              // A result with a window bar says `This window` on every window, the first too: it
              // holds one window of the rows.
              ...(pager && (pager.hasPrevious || pager.hasNext) ? { window: true as const } : {}),
              // All rows runs a current read again; a write never runs again.
              // An open transaction waits: a new snapshot does not see it.
              ...(rerunAvailable && !write && !sessionOpen
                ? { exportAll: { capped: payload.completeness.reason !== 'complete' } }
                : {})
            }
          })}
      resultFullscreen={fullscreen}
      onFullscreenChange={grid.setFullscreen}
    />
  );
  const emptyHeader = (
    <ResultHeader
      documentCount={0}
      executionTimeMs={result.executionTimeMs}
      connectionTimeMs={result.connectionTimeMs}
      {...(serverRead === undefined ? {} : { serverRead })}
      supportedViews={views}
      currentView={currentView}
      onViewChange={onViewChange}
      isSmall={isSmall}
      {...(pager ? { pager } : {})}
      noun={write ? RETURNED_ROWS : ROWS}
      badges={badges}
    />
  );
  if (count === 0) {
    // MongoDB's empty header offers no fullscreen; one already on gets the exit band.
    // A SQL read with no rows still has its columns: the grid's header row shows them above the
    // empty block, and the JSON view is offered.
    return (
      <StateFrame grid={api.grid} tabFullscreenTarget={tabFullscreenTarget}>
        <div ref={containerRef} className="flex flex-col h-full">
          <div className="shrink-0">{emptyHeader}</div>
          <div className="flex-1 min-h-0">
            {view === 'raw' ? (
              <ProviderRawView result={result} />
            ) : view === 'chart' ? (
              <ProviderChartView chart={api.chart} isSmall={isSmall} />
            ) : (
              <EmptyReadGrid
                api={api}
                result={result}
                pager={pager}
                editable={editable}
                isSmall={isSmall}
              />
            )}
          </div>
        </div>
      </StateFrame>
    );
  }
  return (
    <div ref={containerRef} className="h-full">
      <ResultFrame
        header={header}
        // A sliver draws no grid: an open edit stages, with a toast.
        onCollapse={() => api.edit.stageHidden()}
        content={
          <RunProfileFrame profile={api.plan.runProfile}>
            {view === 'raw' ? (
              <ProviderRawView result={result} />
            ) : view === 'plan' ? (
              <ProviderPlanView plan={api.plan} />
            ) : view === 'chart' ? (
              <ProviderChartView
                chart={api.chart}
                isSmall={fullscreen === 'window' ? windowIsSmall : isSmall}
              />
            ) : (
              <CurrentResultViewer.Provider value={isCurrentTab}>
                <ReadGrid
                  api={api}
                  result={result}
                  editable={editable}
                  isSmall={fullscreen === 'window' ? windowIsSmall : isSmall}
                  drawerRowRef={drawerRowRef}
                />
              </CurrentResultViewer.Provider>
            )}
          </RunProfileFrame>
        }
        pagination={
          view !== 'table' ? null : (
            <ProviderPagination
              grid={grid}
              hasMore={hasMore}
              isSmall={fullscreen === 'window' ? windowIsSmall : isSmall}
            />
          )
        }
        // The Add row panel over the table. A cell edits in the anchored editor's
        // layer over the grid, so the header stays live.
        overlay={
          view === 'table' && editable
            ? (small) => <ProviderAddRow edit={api.edit} small={small} />
            : undefined
        }
        collapsedLabel={
          planView ? PLAN_COUNT_LABEL : `${count} ${count === 1 ? ROWS.one : ROWS.many}`
        }
        fullscreen={fullscreen}
        tabFullscreenTarget={tabFullscreenTarget}
        needsTitleBarTopPadding={needsTitleBarTopPadding}
        isSmall={isSmall}
      />
    </div>
  );
}

/** What the header's badges say beside the result itself. */
interface ReadState {
  /** The rows are read again after a commit. */
  refreshing: boolean;
  /** The query changed since the result. */
  previous: boolean;
  /** The grid sorts the loaded rows. */
  sorted: boolean;
  /** The query can run again with a change, such as a sort. */
  rerunAvailable: boolean;
}

/** The badges after the time: what the result lacks, what it changed and how old it is. */
function ReadBadges({
  api,
  result,
  payload,
  readOnly,
  state
}: {
  api: ProviderQueryApi;
  result: SqlResult;
  payload: TabularPayload;
  readOnly: boolean;
  state: ReadState;
}) {
  const { refreshing, previous, sorted, rerunAvailable } = state;
  // A Previous result has no window bar, but its grid still counts rows from the window's first
  // row, so its badge says which rows it holds. It uses the window bar's own text.
  const heldRows = previous ? heldRowsOf(result) : null;
  const hasMore = payload.completeness.reason === 'row-limit';
  const notices = noticesText(result);
  return (
    <>
      {/* The grid's sort of a cut result covers the loaded rows only. */}
      {sorted && (hasMore || payload.completeness.reason === 'byte-limit') && (
        <Badge
          title={!readOnly && rerunAvailable ? LOADED_SORT_QUERY_TITLE : LOADED_SORT_TITLE}
          data-testid="result-loaded-sort"
        >
          loaded rows sorted
        </Badge>
      )}
      {payload.completeness.reason === 'byte-limit' && (
        <Badge warn title="Result size limit reached" data-testid="result-size-limit">
          size limit
        </Badge>
      )}
      {!payload.completeness.valuesComplete && (
        <Badge warn title="Some values are truncated" data-testid="result-cut-values">
          cut values
        </Badge>
      )}
      {isWriteResult(result) && <Badge data-testid="result-affected">{affectedText(result)}</Badge>}
      {/* A ClickHouse read's profile from the server's query log. */}
      {!readOnly && <RunProfileButton profile={api.plan.runProfile} />}
      {notices && <Badge data-testid="result-notices">{notices}</Badge>}
      {refreshing && (
        <Badge
          title="The rows are read again after the commit"
          data-testid="result-refreshing-badge"
        >
          Refreshing
        </Badge>
      )}
      {previous && (
        <Badge
          title="The query changed since this result; run it again for a current one"
          data-testid="previous-result"
        >
          Previous result
          {heldRows ? ` · ${lowerFirst(windowText({ ...heldRows, hasNext: false }))}` : ''}
        </Badge>
      )}
    </>
  );
}

/** The grid of a read with rows, and MongoDB's preview drawer of the focused row. */
function ReadGrid({
  api,
  result,
  editable,
  isSmall,
  drawerRowRef
}: {
  api: ProviderQueryApi;
  result: SqlResult;
  editable: boolean;
  isSmall: boolean;
  /** The row that holds the grid and the drawer: its width bounds the drawer. */
  drawerRowRef: RefObject<HTMLDivElement | null>;
}) {
  const { grid } = api;
  return (
    // MongoDB's links and peeks, by the PostgreSQL map's keys.
    <ReferenceLinksProvider links={api.references}>
      <div className="flex flex-col h-full">
        <DraftStrip
          mutation={api.mutation}
          review={api.review}
          direct={api.direct}
          onReload={() => void api.reloadRows()}
          onRunAgain={() => api.retry()}
        />
        {/* The grid and MongoDB's preview drawer of the focused row. */}
        <div ref={drawerRowRef} className="flex-1 min-h-0 flex flex-row">
          <div className="flex-1 min-w-0 h-full">
            <ProviderResultGrid
              grid={grid}
              menus={api.menus}
              result={result}
              references={api.references}
              isSmall={isSmall}
              {...(editable ? { edit: api.edit } : {})}
            />
          </div>
          <ProviderRowPreview grid={grid} result={result} containerRef={drawerRowRef} />
        </div>
      </div>
    </ReferenceLinksProvider>
  );
}

/**
 * The grid of a read with no rows: its header row, over the block that says so. An editable one
 * offers Add row, and the panel sits over the grid.
 */
function EmptyReadGrid({
  api,
  result,
  pager,
  editable,
  isSmall
}: {
  api: ProviderQueryApi;
  result: SqlResult;
  pager: ResultWindowPager | undefined;
  editable: boolean;
  isSmall: boolean;
}) {
  return (
    <div className="relative flex flex-col h-full">
      <DraftStrip
        mutation={api.mutation}
        review={api.review}
        direct={api.direct}
        onReload={() => void api.reloadRows()}
        onRunAgain={() => api.retry()}
      />
      <ProviderAddRow edit={api.edit} small={isSmall} />
      <ReferenceLinksProvider links={api.references}>
        <ProviderResultGrid
          grid={api.grid}
          menus={api.menus}
          result={result}
          references={api.references}
          isSmall={isSmall}
          emptyBlock={
            <EmptyUnlessAdding edit={api.edit}>
              <EmptyReadMessage result={result} pager={pager} />
            </EmptyUnlessAdding>
          }
          {...(editable ? { edit: api.edit } : {})}
        />
      </ReferenceLinksProvider>
    </div>
  );
}

function EmptyReadMessage({
  result,
  pager
}: {
  result: SqlResult;
  pager: ResultWindowPager | undefined;
}) {
  if (isWriteResult(result)) {
    return (
      <EmptyResult
        planSummary={undefined}
        message="The write returned no rows."
        hint={affectedText(result)}
      />
    );
  }
  if (isOversizedWindow(result)) {
    // The window's first row alone is over the result size limit.
    return (
      <EmptyResult
        planSummary={undefined}
        message={oversizedRowText((result.rowOffset ?? 0) + 1)}
        hint={
          pager?.hasNext
            ? `Next rows goes on from row ${(pager.start + 1).toLocaleString('en-US')}.`
            : 'Select fewer or smaller columns to show it.'
        }
      />
    );
  }
  return (
    <EmptyResult
      planSummary={undefined}
      message="No rows matched this query."
      hint="Edit the query, or use Explain in the toolbar to see the plan."
    />
  );
}

/**
 * The empty block of a read, gone while the Add row form is open: "No rows matched" under the
 * form tells the user nothing.
 */
function EmptyUnlessAdding({ edit, children }: { edit: ProviderEdit; children: ReactNode }) {
  const form = useValue(edit.addRowForm);
  return form ? null : children;
}
