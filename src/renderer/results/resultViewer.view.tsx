import { InlineError } from '@renderer/components/errorBoundary';
import { STATUS_ICON } from '@renderer/components/statusIcons';
import { ResultType, ViewType } from '@renderer/results/values/resultTypes';
import type { ChartViewApi } from '@renderer/results/views/chartView/chartView.controller';
import { lazy, memo, Suspense, useRef } from 'react';
import { AutoRunStoppedPrompt } from './components/autoRunStoppedPrompt';
import { DocumentPreview } from './components/documentPreview';
import { MongoDraftStrip } from './components/edit/mongoDraftStrip';
import { EmptyResult } from './components/emptyResult';
import { ResultHeader } from './components/header/resultHeader';
import { LogsPanel } from './components/logsPanel';
import { Pagination } from './components/pagination';
import {
  NOT_RUN_TEXT,
  ResultFrame,
  ResultMessage,
  ResultRunning,
  ResultStateFrame
} from './components/resultFrame';
import type { ResultViewerController } from './resultViewer.view.types';
import type { ExplainViewApi } from './views/explainView';
import { QueryTabExplain } from './views/explainView/queryTabExplain';
import { RawView } from './views/rawView';
import { CurrentResultViewer } from './views/resultCommands';
import { TableView, type TableViewApi } from './views/tableView';
import { TreeView, type TreeViewApi } from './views/treeView';
import { VisualView } from './views/visualView';

/**
 * The chart view, behind a dynamic import: it is the ONLY reason echarts is in this chunk, and
 * Chart is one of six view types. The JSX renders it solely on `currentView === CHART`, so the
 * module is requested when the user picks Chart, and every other view paints without echarts
 * having been fetched.
 *
 * `ChartViewApi` comes off the CONTROLLER's module above, not off this one: a value import here
 * would restore the static edge that the `lazy()` exists to cut.
 */
const ChartView = lazy(() => import('./views/chartView').then((m) => ({ default: m.ChartView })));

export const ResultViewerView = memo(function ResultViewerView({
  controller
}: {
  controller: ResultViewerController;
}) {
  const {
    tab,
    resultType,
    supportedViews,
    showResultHeader,
    documentCount,
    totalPages,
    collectionName,
    isEditable,
    currentView,
    viewApi,
    exportApi,
    onViewChange,
    currentPage,
    pageSize,
    onPageChange,
    onPageSizeChange,
    isLoadingMore,
    onLoadMore,
    onRunQuery,
    resultFullscreen,
    onResultFullscreenChange,
    isFullscreen,
    isWindowFullscreen,
    isWindowSmall,
    tabFullscreenTarget,
    editingState,
    isSaving,
    onValueEdit,
    editLayer,
    onEditHidden,
    shownValue,
    staging,
    stagedApply,
    draftMarks,
    resultActions,
    resultGeneration,
    isCurrentTab,
    planHistory,
    onEditDocument,
    onChartConfigSave,
    onPinnedColumnsChange,
    onTableConfigChange,
    initialTreeConfig,
    onTreeConfigChange,
    previewOpen,
    onTogglePreview,
    onFocusedDocChange,
    defaultResultView,
    onSetDefaultResultView,
    execElapsed,
    connectionName,
    needsTitleBarTopPadding,
    isSmall
  } = controller;

  // The row that holds the view and the preview drawer: its width bounds a resize.
  const drawerContainerRef = useRef<HTMLDivElement>(null);

  /*
   * A state with no result to frame, in fullscreen: the tab's overlay or the window still shows
   * it, with a band that leaves fullscreen. Rendered in the panel under the overlay, it would
   * leave tab fullscreen blank, with no exit until the run ended.
   */
  const fullscreenMode = isWindowFullscreen ? 'window' : (resultFullscreen ?? null);
  const framed = (state: React.JSX.Element): React.JSX.Element => (
    <ResultStateFrame
      fullscreen={fullscreenMode}
      onExit={() => onResultFullscreenChange?.(null)}
      tabFullscreenTarget={tabFullscreenTarget ?? null}
      needsTitleBarTopPadding={needsTitleBarTopPadding}
    >
      {state}
    </ResultStateFrame>
  );

  // Loading state
  if (tab.result?.executing) return framed(<ResultRunning elapsed={execElapsed || null} />);

  const logs = tab.result?.logs;

  // Error state
  if (tab.result?.error) {
    return framed(
      <div data-testid="result-error" className="flex flex-col h-full">
        {logs && <LogsPanel logs={logs} />}
        {/* `InlineError` is `h-full` over a header + a scrolling body; without a sized parent
            that resolves to `auto`, and a long error grows the panel instead of scrolling
            inside it. */}
        <div className="flex-1 min-h-0">
          {tab.result.autoRunStopped ? (
            <AutoRunStoppedPrompt message={tab.result.error} onRun={onRunQuery} />
          ) : tab.result.outcome === 'unknown' ? (
            // A write that may be saved is no failure: the state, shape and tone the footer and
            // Operation Logs give it, and the app's own advice read as prose.
            <InlineError
              error={tab.result.error}
              title="Unknown outcome"
              icon={STATUS_ICON.unknown}
              tone="warning"
              prose
            />
          ) : (
            <InlineError error={tab.result.error} title="Query Error" />
          )}
        </div>
      </div>
    );
  }

  /*
   * NOT-EXECUTED, and `=== undefined` rather than falsy.
   *
   * A falsy test would swallow every falsy SCALAR a query can legitimately return: a
   * `db.orders.countDocuments({ status: 'nope' })` that answers `0` would show "Run a query to
   * see results", a real answer reported as no answer. The same holds for a `findOne` that
   * resolved `null`, a `$expr` that came back `false`, and a projection down to an empty string.
   *
   * `undefined` is what "nothing ran" looks like: the tab's result object either has no `value`
   * yet or has none at all.
   */
  if (tab.result?.value === undefined) {
    return framed(
      <ResultMessage logs={logs && <LogsPanel logs={logs} />}>{NOT_RUN_TEXT}</ResultMessage>
    );
  }

  // Empty array state. Its header offers no fullscreen; one already on gets the exit band.
  if (Array.isArray(tab.result.value) && tab.result.value.length === 0) {
    return framed(
      <div className="flex flex-col h-full">
        <div className="shrink-0">
          {showResultHeader && (
            <ResultHeader
              documentCount={0}
              executionTimeMs={tab.result.executionTimeMs}
              connectionTimeMs={tab.result.connectionTimeMs}
              supportedViews={[]}
              currentView={supportedViews[0]!}
              onViewChange={() => {}}
              isSmall={isSmall}
              explainStats={tab.result.explainStats}
            />
          )}
        </div>
        {logs && <LogsPanel logs={logs} />}
        <EmptyResult planSummary={tab.result.explainStats?.planSummary} />
      </div>
    );
  }

  // Determine if pagination should be shown
  const showPagination =
    Array.isArray(tab.result.value) &&
    tab.result.value.length > 0 &&
    (currentView === ViewType.TREE ||
      currentView === ViewType.TABLE ||
      currentView === ViewType.RAW);

  // Render current view
  const renderView = (): React.JSX.Element => {
    if (!currentView) return <div />;

    // The menus and the selection bar run the result actions; a row that
    // cannot run says why. Mod+E reaches the edit handler, which checks the same rule.
    const contextMenuProps = { resultActions, resultGeneration, onEditDocument };

    switch (currentView) {
      case ViewType.TREE:
        return (
          <TreeView
            api={viewApi as TreeViewApi | null}
            // The staged edits over the result; the raw view, the chart and export read it as read.
            data={shownValue}
            // The anchored editor's layer over the row's value: no edit bar.
            editLayer={editLayer}
            draftMarks={draftMarks}
            isSmall={isSmall}
            onValueEdit={onValueEdit}
            isEditable={isEditable && !isSaving}
            editingPath={editingState?.path ?? null}
            currentPage={currentPage}
            pageSize={pageSize}
            totalPages={totalPages}
            onPageChange={onPageChange}
            initialTreeConfig={initialTreeConfig}
            onTreeConfigChange={onTreeConfigChange}
            onFocusedDocChange={onFocusedDocChange}
            onTogglePreview={onTogglePreview}
            previewOpen={previewOpen}
            {...contextMenuProps}
          />
        );

      case ViewType.TABLE:
        return (
          <TableView
            api={viewApi as TableViewApi | null}
            data={shownValue}
            // The anchored editor's layer over the cell and the expanded object.
            editLayer={editLayer}
            draftMarks={draftMarks}
            onValueEdit={onValueEdit}
            isEditable={isEditable && !isSaving}
            editingPath={editingState?.path ?? null}
            currentPage={currentPage}
            pageSize={pageSize}
            totalPages={totalPages}
            onPageChange={onPageChange}
            isSmall={isSmall}
            initialPinnedColumns={tab.pinnedColumns}
            onPinnedColumnsChange={onPinnedColumnsChange}
            initialTableConfig={tab.tableConfig}
            onTableConfigChange={onTableConfigChange}
            onFocusedDocChange={onFocusedDocChange}
            onTogglePreview={onTogglePreview}
            previewOpen={previewOpen}
            {...contextMenuProps}
          />
        );

      case ViewType.RAW:
        return <RawView data={tab.result?.value} currentPage={currentPage} pageSize={pageSize} />;

      case ViewType.ADVANCED_EXPLAIN:
        return (
          <QueryTabExplain
            api={viewApi as ExplainViewApi | null}
            history={planHistory}
            data={tab.result?.value as Record<string, unknown>}
            connectionId={tab.connectionId}
            connectionName={connectionName}
            dbName={tab.dbName}
            collectionName={collectionName}
            tabId={tab.id}
            code={tab.code}
          />
        );

      case ViewType.VISUAL:
        return <VisualView data={tab.result?.value} resultType={resultType} />;

      default:
        return <div />;
    }
  };

  const chartSupported = supportedViews.includes(ViewType.CHART);

  const resultHeader = showResultHeader ? (
    <ResultHeader
      documentCount={documentCount}
      executionTimeMs={tab.result.executionTimeMs}
      connectionTimeMs={tab.result.connectionTimeMs}
      supportedViews={supportedViews}
      currentView={currentView || supportedViews[0]!}
      onViewChange={onViewChange}
      resultData={tab.result.value}
      exportApi={exportApi}
      isSmall={isWindowFullscreen ? isWindowSmall : isSmall}
      hasMore={resultType !== ResultType.EXPLAIN_RESULT && tab.result.hasMore}
      resultLimit={tab.result.resultLimit}
      onLoadMore={onLoadMore}
      isLoadingMore={isLoadingMore}
      explainStats={tab.result.explainStats}
      isFullscreen={isFullscreen}
      resultFullscreen={resultFullscreen}
      onFullscreenChange={onResultFullscreenChange}
      defaultResultView={defaultResultView}
      onSetDefaultResultView={onSetDefaultResultView}
      tabTitle={tab.title}
      tabId={tab.id}
      tabCode={tab.code}
      resultOperationId={tab.result.operationId ?? null}
      resultIsIterable={Array.isArray(tab.result.value)}
    />
  ) : null;

  // Preview drawer is supported only on row-based views (Table / Tree)
  const drawerSupported = currentView === ViewType.TABLE || currentView === ViewType.TREE;
  const showDrawer = drawerSupported && previewOpen;

  const viewContent = (
    <div className="flex flex-col h-full w-full">
      {/* The staged edits' band and the last apply's outcome (Stage edits on). */}
      <MongoDraftStrip staging={staging} apply={stagedApply} />
      <div ref={drawerContainerRef} className="flex-1 min-h-0 flex flex-row w-full">
        <div className="flex-1 min-w-0 relative">
          {/* Non-chart views render inline and unmount on switch */}
          {/* The current tab's table or tree takes the palette's `result.*` commands. */}
          <CurrentResultViewer.Provider value={isCurrentTab}>
            {currentView !== ViewType.CHART && renderView()}
          </CurrentResultViewer.Provider>

          {/*
          Chart view: mount only when active to save memory (ECharts + canvas). Chart config is
          persisted to the tab so remounting is seamless. That same condition is what makes the
          `lazy()` above free — echarts is fetched when Chart is picked.
        */}
          {currentView === ViewType.CHART && chartSupported && (
            <Suspense fallback={<div className="h-full w-full" />}>
              <ChartView
                api={viewApi as ChartViewApi | null}
                data={tab.result?.value}
                chartConfig={tab.result?.chartConfig}
                onConfigSave={onChartConfigSave}
                isSmall={isSmall}
              />
            </Suspense>
          )}
        </div>
        {showDrawer && (
          <DocumentPreview controller={controller} containerRef={drawerContainerRef} />
        )}
      </div>
    </div>
  );

  const pagination = showPagination ? (
    <Pagination
      currentPage={currentPage}
      totalPages={totalPages}
      pageSize={pageSize}
      totalItems={documentCount}
      /* The SAME expression the result header takes, so the two cannot disagree: one shows
         `60+`, the other `of 60`, if `hasMore` reaches only one of them. */
      hasMore={resultType !== ResultType.EXPLAIN_RESULT && tab.result.hasMore}
      onPageChange={onPageChange}
      onPageSizeChange={onPageSizeChange}
      isSmall={isWindowFullscreen ? isWindowSmall : isSmall}
    />
  ) : null;

  return (
    <ResultFrame
      header={resultHeader}
      logs={logs && <LogsPanel logs={logs} />}
      // A sliver draws no result: an open edit cancels, with a toast.
      onCollapse={onEditHidden}
      content={viewContent}
      pagination={pagination}
      collapsedLabel={`${documentCount} results`}
      fullscreen={fullscreenMode}
      tabFullscreenTarget={tabFullscreenTarget ?? null}
      needsTitleBarTopPadding={needsTitleBarTopPadding}
      isSmall={isSmall}
    />
  );
});
