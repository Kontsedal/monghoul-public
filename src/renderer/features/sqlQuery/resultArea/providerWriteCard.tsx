import { useValue } from '@kontsedal/olas-react';
import type { ProviderQueryApi } from '@renderer/features/sqlQuery/providerQuery.controller';
import {
  noticesText,
  WRITE_NOT_SAVED_TEXT
} from '@renderer/features/sqlQuery/resultArea/providerQuery.result';
import { useContainerWidth, useWindowIsSmall } from '@renderer/hooks/useContainerWidth';
import { Button } from '@renderer/primitives/form/button';
import { ResultHeader } from '@renderer/results/components/header/resultHeader';
import { ViewType } from '@renderer/results/values/resultTypes';
import { SqlWriteResultView } from '@renderer/results/views/visualView';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { Badge, StateFrame } from './providerResultFrame';

/** A committed command's count: the rows it changed, or the one statement. */
const AFFECTED_ROWS = { one: 'row affected', many: 'rows affected' } as const;
const STATEMENT_RUN = { one: 'statement run', many: 'statements run' } as const;

/**
 * A committed write with no rows to show: MongoDB's write card with the command and the count,
 * under MongoDB's result header with its badges and fullscreen.
 *
 * `restored` is a write whose returned rows stayed off disk, read after a restart. The card keeps
 * the write's outcome and count, says that the rows are gone, and offers Inspect database and Copy
 * SQL. It
 * offers no run, because a run is another write.
 */
export function WriteCard({
  api,
  result,
  command,
  affected,
  tabFullscreenTarget,
  restored = false
}: {
  api: ProviderQueryApi;
  result: SqlResult;
  command: string;
  /** Decimal text, or null when the server gave no count. */
  affected: string | null;
  tabFullscreenTarget: HTMLElement | null;
  restored?: boolean;
}) {
  const { grid } = api;
  const draft = useValue(api.record);
  const refreshing = useValue(api.refreshing);
  const previous = useValue(api.previous) && !refreshing;
  const fullscreen = useValue(grid.fullscreen);
  const { isSmall, containerRef } = useContainerWidth();
  const windowIsSmall = useWindowIsSmall(fullscreen === 'window');
  const noticesBadge = noticesText(result);
  const header = (
    <ResultHeader
      documentCount={affected === null ? 1 : Number(affected)}
      executionTimeMs={result.executionTimeMs}
      connectionTimeMs={result.connectionTimeMs}
      supportedViews={[]}
      currentView={ViewType.TABLE}
      onViewChange={() => {}}
      isSmall={fullscreen === 'window' ? windowIsSmall : isSmall}
      noun={affected === null ? STATEMENT_RUN : AFFECTED_ROWS}
      badges={
        <>
          {noticesBadge && <Badge data-testid="result-notices">{noticesBadge}</Badge>}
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
            </Badge>
          )}
        </>
      }
      tabId={draft?.id}
      tabTitle={draft?.title}
      resultOperationId={result.operationId}
      resultFullscreen={fullscreen}
      onFullscreenChange={grid.setFullscreen}
    />
  );
  const footer = restored ? (
    <div className="mt-3 flex flex-col gap-2" data-testid="result-not-saved">
      <p className="m-0 text-12 text-foreground-secondary">{WRITE_NOT_SAVED_TEXT}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          size="xs"
          onClick={() => void api.inspectDatabase()}
          data-testid="restored-inspect-database"
        >
          Inspect database
        </Button>
        <Button variant="ghost" size="xs" onClick={api.copySql} data-testid="restored-copy-sql">
          Copy SQL
        </Button>
      </div>
    </div>
  ) : undefined;
  return (
    <StateFrame grid={api.grid} tabFullscreenTarget={tabFullscreenTarget}>
      <div ref={containerRef} className="flex flex-col h-full">
        <div className="shrink-0">{header}</div>
        <div className="flex-1 min-h-0">
          <SqlWriteResultView
            command={command}
            affectedRows={affected}
            executionTimeMs={result.executionTimeMs}
            completed={result.noTransaction === true}
            footer={footer}
          />
        </div>
      </div>
    </StateFrame>
  );
}
