/**
 * A console reply in MongoDB's result frame: the header with the item count, the times, the command
 * and the
 * badges, then the run's notices, the strip of a cut reply, and the Table, Tree or Raw view. The
 * Table view is the result grid over a flat reply, with its pagination bar; its widths, sort and
 * page are this window's. A write's header says it committed, or that a command of its block
 * failed. The Tree view draws `replyDocumentOf`, and the Raw view the typed JSON,
 * which keeps each RESP kind and every digit.
 */
import { useValue } from '@kontsedal/olas-react';
import type { RedisConsoleApi } from '@renderer/features/redis/console/redisConsole.controller';
import { consoleExportSource } from '@renderer/features/redis/console/redisConsole.export';
import {
  cutStripText,
  emptyReplyText,
  itemCount,
  itemNoun,
  scalarLine
} from '@renderer/features/redis/console/redisConsole.reply';
import { redisConsoleColumnLook } from '@renderer/features/redis/redisColumnLook';
import { TabularGrid } from '@renderer/features/sqlQuery/grid/providerResultGrid';
import { ProviderChartView } from '@renderer/features/sqlQuery/resultArea/providerChart';
import { Badge } from '@renderer/features/sqlQuery/resultArea/providerResultFrame';
import { ProviderPagination } from '@renderer/features/sqlQuery/resultArea/providerResultParts';
import { ResultStrip } from '@renderer/features/sqlQuery/resultArea/resultStrip';
import { useContainerWidth, useWindowIsSmall } from '@renderer/hooks/useContainerWidth';
import { usePlatformInsets } from '@renderer/hooks/usePlatformInsets';
import { JSONViewer } from '@renderer/primitives/display/jsonViewer';
import { ResultHeader } from '@renderer/results/components/header/resultHeader';
import { ResultFrame, ResultMessage } from '@renderer/results/components/resultFrame';
import { ViewType } from '@renderer/results/values/resultTypes';
import { NestedDataViewer } from '@renderer/results/views/tableView/nestedDataViewer';
import type { RedisResult } from '@shared/providers/redis/redisResult';
import type { RedisConsoleResultView } from '@shared/providers/redis/redisTab';
import { RedisConsoleNotices } from './redisConsoleNotices';

const VIEW_TYPES: Record<RedisConsoleResultView, ViewType> = {
  table: ViewType.TABLE,
  tree: ViewType.TREE,
  raw: ViewType.RAW,
  chart: ViewType.CHART
};
const consoleViewOf = (view: ViewType): RedisConsoleResultView =>
  view === ViewType.TABLE
    ? 'table'
    : view === ViewType.TREE
      ? 'tree'
      : view === ViewType.CHART
        ? 'chart'
        : 'raw';

/** The header's badge of each cut, with its tooltip. */
const CUT_BADGES: Record<string, { text: string; title: string }> = {
  'item-limit': { text: 'item limit', title: 'A list in the reply is cut at 10,000 items' },
  'byte-limit': { text: 'size limit', title: 'The reply is cut at 8 MiB' },
  'value-limit': { text: 'cut values', title: 'Some values are cut at 1 MiB' },
  'depth-limit': { text: 'depth limit', title: 'The reply nests deeper than 64 levels' }
};

export function RedisConsoleReadResult({
  api,
  result,
  title,
  tabFullscreenTarget
}: {
  api: RedisConsoleApi;
  result: RedisResult;
  /** The tab's title, for the export's file name. */
  title: string;
  tabFullscreenTarget: HTMLElement | null;
}) {
  const { table } = api;
  const view = useValue(api.view);
  const views = useValue(api.views);
  const previous = useValue(api.previous);
  const rawText = useValue(api.rawText);
  const tree = useValue(api.tree);
  const payload = useValue(table.payload);
  const resultKey = useValue(table.resultKey);
  const fullscreen = useValue(table.grid.fullscreen);
  const { isSmall, containerRef } = useContainerWidth();
  const { needsTitleBarTopPadding } = usePlatformInsets();
  const windowIsSmall = useWindowIsSmall(fullscreen === 'window');
  const small = fullscreen === 'window' ? windowIsSmall : isSmall;
  const count = itemCount(result.reply);
  const noun = itemNoun(result.reply);
  const cut = cutStripText(result);
  const empty = emptyReplyText(result);
  // A scalar as redis-cli prints it, above its typed JSON.
  const scalar = scalarLine(result.reply);
  const cutBadge = CUT_BADGES[result.completeness.reason];
  const exportSource = consoleExportSource(result);
  const committed = result.writeOutcome === 'committed';
  // A write answered from its receipt keeps no reply: no "0 values" beside Committed.
  const noReply = result.reply === undefined;
  const partly = committed && result.notices?.some((notice) => notice.code === 'block-failed');

  const badges = (
    <>
      {result.command && (
        <Badge title="The command that ran" data-testid="redis-result-command">
          {result.command}
        </Badge>
      )}
      {committed && (
        <Badge
          warn={partly === true}
          title={
            partly
              ? 'The block ran, and at least one command answered an error'
              : 'The server answered, so the command ran'
          }
          data-testid="redis-result-write"
        >
          {partly ? 'Partly failed' : 'Committed'}
        </Badge>
      )}
      {cutBadge && (
        <Badge warn title={cutBadge.title} data-testid="redis-result-cut">
          {cutBadge.text}
        </Badge>
      )}
      {previous && (
        <Badge
          title="The console changed since this result; run the command again for a current one"
          data-testid="previous-result"
        >
          Previous result
        </Badge>
      )}
    </>
  );
  const header = (
    <ResultHeader
      documentCount={count}
      executionTimeMs={result.executionTimeMs}
      connectionTimeMs={result.connectionTimeMs}
      supportedViews={views.map((each) => VIEW_TYPES[each])}
      currentView={VIEW_TYPES[view]}
      onViewChange={(next) => api.setView(consoleViewOf(next))}
      isSmall={small}
      noun={noun}
      hideCount={noReply}
      badges={badges}
      tabId={api.tabId}
      tabTitle={title}
      resultOperationId={result.operationId}
      // The Export menu: the sidecar writes the stored reply, never a re-run.
      {...(exportSource
        ? {
            exportApi: api.exportDropdown,
            sqlExport: exportSource
          }
        : {})}
      resultFullscreen={fullscreen}
      onFullscreenChange={table.grid.setFullscreen}
    />
  );
  const body =
    empty !== null ? (
      <ResultMessage data-testid="redis-console-empty">{empty}</ResultMessage>
    ) : view === 'table' && payload && resultKey ? (
      <TabularGrid
        grid={table.grid}
        menus={table.menus}
        payload={payload}
        operationId={resultKey}
        look={redisConsoleColumnLook}
        fitColumns="all"
        isSmall={small}
        emptyBlock={
          <div className="p-3 text-xs text-foreground-tertiary">The reply has no items.</div>
        }
      />
    ) : view === 'chart' ? (
      <ProviderChartView chart={api.chart} isSmall={small} />
    ) : view === 'tree' ? (
      <NestedDataViewer
        value={tree}
        field="reply"
        isSmall={small}
        resultGeneration={result.operationId}
      />
    ) : (
      <div className="h-full min-h-0" data-testid="redis-console-raw">
        <JSONViewer value={rawText} height="100%" />
      </div>
    );
  return (
    <div ref={containerRef} className="h-full" data-testid="redis-console-read">
      <ResultFrame
        header={header}
        content={
          <div className="flex flex-col h-full">
            <RedisConsoleNotices notices={result.notices} />
            {cut && (
              <ResultStrip tone="warning" data-testid="redis-console-cut">
                <span>{cut}</span>
              </ResultStrip>
            )}
            {scalar !== null && empty === null && (
              <div
                className="shrink-0 px-3 py-2 border-b font-mono text-13 text-foreground truncate"
                style={{ borderColor: 'var(--color-border)' }}
                title={scalar}
                data-testid="redis-console-scalar"
              >
                {scalar}
              </div>
            )}
            <div className="flex-1 min-h-0">{body}</div>
          </div>
        }
        pagination={
          view === 'table' && payload ? (
            <ProviderPagination grid={table.grid} hasMore={false} isSmall={small} />
          ) : null
        }
        collapsedLabel={
          noReply && committed
            ? 'Committed'
            : `${count.toLocaleString('en-US')} ${count === 1 ? noun.one : noun.many}`
        }
        fullscreen={fullscreen}
        tabFullscreenTarget={tabFullscreenTarget}
        needsTitleBarTopPadding={needsTitleBarTopPadding}
        isSmall={isSmall}
      />
    </div>
  );
}
