import { codeLookOf } from '@renderer/editor/displayFormat';
import {
  activityTarget,
  detailMetadata,
  isCommandProvider,
  isSqlProvider
} from '@renderer/features/modals/system/logsModal/logsModal.helpers';
import type { LogsModalController } from '@renderer/features/modals/system/logsModal/logsModal.types';
import { failedWhile } from '@renderer/features/modals/system/logsModal/logsModal.words';
import { REQUEST_PREVIEW_CHARS } from '@shared/activity';
import { lazy, memo, Suspense } from 'react';
import { CodeBlock } from '../logsModalBlocks';
import { LogSteps } from './logSteps';
import { LogAttempts } from './logsModal.attempts';
import { LogsDetailHeader } from './logsModal.detailHeader';

type Controller = LogsModalController;

const DiffPanel = lazy(() => import('./diffPanel').then((m) => ({ default: m.DiffPanel })));

/**
 * The right-hand pane: the selected log's summary, context, source and action buttons, then its
 * error, request, command, response and metadata. In compare mode it is the lazily loaded diff.
 *
 * The request, the response and a legacy row's metadata come from `getActivity`. The list
 * row carries only the start of a request, so Copy Query and Open as draft wait for the
 * detail. Open as draft is a query's only.
 */
export const LogsDetailPanel = memo(function LogsDetailPanel({ ctrl }: { ctrl: Controller }) {
  const { selectedLog, diff, settings, actions, codeBlocks } = ctrl;

  /**
   * The detail record, but only when it is THIS log's.
   *
   * A keyed query serves the previous key's data for the turn before its own fetch lands, so an
   * unchecked read would draw one log's response under another's code. The ids are compared for
   * the same reason `logsModal.controller.ts` compares them when it resolves `selectedLog`.
   */
  const detail =
    selectedLog.detail && selectedLog.detail.activity.logId === selectedLog.logId
      ? selectedLog.detail
      : null;
  const log = selectedLog.log;
  // A Redis row names its index in its request only: the detail shows it as db<N>. The list row
  // holds no request, so it shows none.
  const redisIndex = detail?.request?.providerId === 'redis' ? detail.request.database : undefined;
  const logTarget = log ? activityTarget(log) : null;
  const target =
    logTarget && redisIndex !== undefined && !logTarget.database
      ? { ...logTarget, database: `db${redisIndex}` }
      : logTarget;
  const requestText = detail?.request?.text;
  /**
   * What the request block (Query Code, or Commands for Redis) shows: the full request, or the row's preview while the detail
   * loads. The block stays mounted from one log to the next, so its Monaco editor takes the new
   * text rather than being built again. Copy Query waits for the full text.
   */
  const shownRequest = requestText ?? log?.requestPreview;
  /**
   * What the block's copy copies: the full request, or, while the detail loads, the preview only
   * when it is the whole request (shorter than the cut).
   */
  const copyableRequest =
    requestText ??
    (shownRequest !== undefined && shownRequest.length < REQUEST_PREVIEW_CHARS
      ? shownRequest
      : undefined);
  // A query's command is its SQL command tag, which Result Metadata shows; the block is
  // for an administration write's description.
  const command =
    (detail?.activity.category ?? log?.category) === 'query'
      ? undefined
      : (detail?.activity.command ?? log?.command);
  // A SQL request reads as SQL, ClickHouse's with the same colors; a Redis command as plain
  // text, so a quoted key is not colored as JavaScript.
  const requestProvider = detail?.request?.providerId ?? log?.providerId;
  const requestLanguage = isSqlProvider(requestProvider)
    ? 'sql'
    : isCommandProvider(requestProvider)
      ? 'plaintext'
      : 'javascript';
  // The request shows laid out as the editor's Format lays it out, in the engine's dialect. A
  // preview that is cut shows as stored: a prefix does not format.
  const requestLook = codeLookOf(requestProvider);
  const requestFormat =
    copyableRequest !== undefined && requestLook.language === requestLanguage
      ? requestLook.format
      : undefined;
  const metadata = detailMetadata(detail);
  /** The stage a connection failed at, above its message. An older row has none. */
  const stage = failedWhile(log?.error);

  return (
    // The pane scrolls when its header alone is taller than the pane (a low window), and the
    // content below the header keeps its own scroll otherwise (layout check, vclip at 380px).
    <div className="flex-1 flex flex-col min-h-0 overflow-y-auto" data-testid="logs-detail">
      {diff.mode ? (
        <Suspense
          fallback={
            <div
              className="flex-1 flex items-center justify-center text-xs animate-pulse"
              style={{ color: 'var(--color-foreground-tertiary)' }}
            >
              Loading comparison...
            </div>
          }
        >
          <DiffPanel
            diffLogA={diff.logA}
            diffLogB={diff.logB}
            diffLogIds={diff.logIds}
            isReady={!!diff.logIds[0] && !!diff.logIds[1]}
          />
        </Suspense>
      ) : log && target ? (
        <>
          <LogsDetailHeader
            ctrl={ctrl}
            log={log}
            target={target}
            detail={detail}
            requestText={requestText}
          />

          {/*
            The list row carries the error and the start of the request, so those blocks draw at
            once. The full request, the response and the metadata come with the detail read.
            Each `CodeBlock` stays mounted from one log to the next, so its Monaco editor takes the
            new text through `MonacoViewer`'s value sync rather than being built again.
          */}
          <div className="flex-1 min-h-0 overflow-y-auto">
            <div className="p-4 space-y-3">
              {/* The error FIRST: on a failed log the reason must not sit below the fold, under a query
              that could be 240px tall. AI Activity's detail pane puts it first too. */}
              {log.error?.message && (
                <div data-testid="logs-detail-error">
                  <h4
                    className="text-10 font-mono uppercase mb-1.5"
                    style={{ color: 'var(--color-error)' }}
                  >
                    Error
                  </h4>
                  <pre
                    className="p-2.5 rounded text-xs overflow-x-auto border whitespace-pre-wrap break-words"
                    style={{
                      backgroundColor:
                        'color-mix(in srgb, var(--color-error) 8%, var(--color-background-secondary))',
                      borderColor:
                        'color-mix(in srgb, var(--color-error) 30%, var(--color-border))',
                      color: 'var(--color-error)'
                    }}
                  >
                    {stage && (
                      <span className="block font-semibold mb-1" data-testid="logs-detail-stage">
                        {stage}
                      </span>
                    )}
                    {log.error.message}
                  </pre>
                </div>
              )}

              {/* A query's connection attempts. A pooled reuse opened nothing. */}
              {log.category !== 'connection' && (
                <LogAttempts
                  attempts={selectedLog.attempts}
                  total={log.children?.total ?? 0}
                  failed={selectedLog.attemptsFailed}
                  helpers={ctrl.helpers}
                  onShow={selectedLog.handleSelectLog}
                  onRetry={selectedLog.retryAttempts}
                  onShowAll={() => ctrl.list.showAttemptsOf(log)}
                />
              )}

              <LogSteps
                timeline={selectedLog.timeline}
                failed={selectedLog.stepsFailed}
                onRetry={selectedLog.retrySteps}
              />

              {/* The stored request: shown as its capture allows. */}
              {shownRequest !== undefined && (
                <CodeBlock
                  title={isCommandProvider(requestProvider) ? 'Commands' : 'Query Code'}
                  code={shownRequest}
                  language={requestLanguage}
                  format={requestFormat}
                  onCopy={(shown) => {
                    if (copyableRequest !== undefined) actions.handleCopyCode(shown);
                  }}
                  collapsed={codeBlocks.collapsedBlocks.has(`${selectedLog.logId}:query`)}
                  onToggleCollapse={() => codeBlocks.toggleCollapsed(`${selectedLog.logId}:query`)}
                />
              )}

              {/* An administration write's command: a description, not a request, so it has no
              Open as draft. */}
              {command && (
                <CodeBlock
                  title="Command"
                  code={command}
                  language="javascript"
                  onCopy={actions.handleCopyCode}
                  collapsed={codeBlocks.collapsedBlocks.has(`${selectedLog.logId}:command`)}
                  onToggleCollapse={() =>
                    codeBlocks.toggleCollapsed(`${selectedLog.logId}:command`)
                  }
                />
              )}

              {/* Query Response (lazy-loaded) */}
              {detail?.response !== undefined && (
                <CodeBlock
                  title="Query Response"
                  code={JSON.stringify(detail.response, null, 2)}
                  language="json"
                  onCopy={actions.handleCopyCode}
                  maxHeightPx={320}
                  truncated={
                    typeof detail.response === 'object' &&
                    detail.response !== null &&
                    '_truncated' in (detail.response as object)
                  }
                  collapsed={codeBlocks.collapsedBlocks.has(`${selectedLog.logId}:response`)}
                  onToggleCollapse={() =>
                    codeBlocks.toggleCollapsed(`${selectedLog.logId}:response`)
                  }
                />
              )}

              {/* Hint when response storage is disabled */}
              {settings.responseConfig?.mode === 'none' &&
                detail !== null &&
                detail.response === undefined &&
                log.category === 'query' && (
                  <div
                    className="text-11 italic py-2"
                    style={{ color: 'var(--color-foreground-tertiary)' }}
                  >
                    Response not stored. Change response storage mode in settings to capture query
                    results.
                  </div>
                )}

              {/* Result Metadata: a legacy row's stored metadata, or a new record's facts. */}
              {metadata !== undefined && (
                <CodeBlock
                  title="Result Metadata"
                  code={JSON.stringify(metadata, null, 2)}
                  language="json"
                  onCopy={actions.handleCopyCode}
                  collapsed={codeBlocks.collapsedBlocks.has(`${selectedLog.logId}:metadata`)}
                  onToggleCollapse={() =>
                    codeBlocks.toggleCollapsed(`${selectedLog.logId}:metadata`)
                  }
                />
              )}
            </div>
          </div>
        </>
      ) : selectedLog.logId && selectedLog.isDetailLoading ? (
        /* Selected, but not on the page in front of us — the AI half's "Open operation
       log" lands here nearly every time, since a linked log is always `origin: 'mcp'`
       and is often pages back. The detail record is on its way; showing the empty state
       until it arrives reads as a link that did nothing. */
        <div
          className="flex-1 flex items-center justify-center py-12 text-xs"
          style={{ color: 'var(--color-foreground-tertiary)' }}
          data-testid="logs-detail-loading"
        >
          <span className="animate-pulse">Loading details...</span>
        </div>
      ) : (
        <div
          className="flex-1 flex flex-col items-center justify-center gap-1 text-xs"
          style={{ color: 'var(--color-foreground-tertiary)' }}
        >
          <span>Select a log to view details</span>
          <span className="text-10">{'↑↓'} to navigate, Esc to deselect</span>
        </div>
      )}
    </div>
  );
});
