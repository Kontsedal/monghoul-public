import type { OperationKind } from '@shared/operations';
import { memo, type ReactNode } from 'react';
import type { IconType } from 'react-icons';
import {
  MdAutoFixHigh,
  MdBarChart,
  MdBuild,
  MdClose,
  MdCode,
  MdContentCopy,
  MdFileDownload,
  MdFileUpload,
  MdKeyboardArrowUp,
  MdLan,
  MdLink,
  MdNetworkCheck,
  MdPlayArrow,
  MdSchema,
  MdSpeed,
  MdSync,
  MdVisibility
} from 'react-icons/md';
import type { CurrentOperationsController } from './currentOperations.view.types';
import { BADGE_TEXT_TOKEN, BADGE_TINT, OPERATION_BADGE } from './operationBadge';

/**
 * Icon + micro-label per kind, covering all fifteen. View-local because it is
 * presentation: the controller passes the kind through untouched, and the label here is
 * a field name in lowercase mono, and not a sentence.
 */
const KIND_META: Record<OperationKind, { icon: IconType; label: string }> = {
  export: { icon: MdFileDownload, label: 'Export' },
  import: { icon: MdFileUpload, label: 'Import' },
  generate: { icon: MdAutoFixHigh, label: 'Generate' },
  copy: { icon: MdContentCopy, label: 'Copy' },
  schemaAnalysis: { icon: MdSchema, label: 'Schema' },
  databaseMap: { icon: MdLan, label: 'Map' },
  query: { icon: MdPlayArrow, label: 'Query' },
  preview: { icon: MdVisibility, label: 'Preview' },
  explain: { icon: MdSpeed, label: 'Explain' },
  generatedWrite: { icon: MdCode, label: 'Generated write' },
  connect: { icon: MdLink, label: 'Connect' },
  testConnection: { icon: MdNetworkCheck, label: 'Test connection' },
  stats: { icon: MdBarChart, label: 'Stats' },
  sync: { icon: MdSync, label: 'Sync' },
  admin: { icon: MdBuild, label: 'Admin' }
};

/** A row's icon and text: a button that opens the row's tab when it has one. */
function RowMain({
  tabId,
  onOpenTab,
  children
}: {
  tabId: string | undefined;
  onOpenTab: (tabId: string) => void;
  children: ReactNode;
}) {
  if (!tabId) return <div className="flex flex-1 min-w-0 items-center gap-2">{children}</div>;
  return (
    <button
      type="button"
      onClick={() => onOpenTab(tabId)}
      title="Open the tab"
      className="group/open flex flex-1 min-w-0 items-center gap-2 text-left rounded cursor-pointer"
      data-testid="operation-open-tab"
    >
      {children}
    </button>
  );
}

const badgeClass =
  'inline-flex items-center gap-0.5 text-9 font-bold uppercase px-1 py-px rounded shrink-0';
const badgeStyle = (token: string) => ({
  color: `var(--color-${BADGE_TEXT_TOKEN})`,
  backgroundColor: `color-mix(in srgb, var(--color-${token}) ${BADGE_TINT * 100}%, transparent)`
});

export const CurrentOperationsView = memo(function CurrentOperationsView({
  controller
}: {
  controller: CurrentOperationsController;
}) {
  const { operations, runningCount, overallProgress, isExpanded, popoverRef, buttonRef } =
    controller;

  const settledCount = operations.length - runningCount;
  // Every row settled: the popover is a receipt for the linger window, not a live view, so
  // the trigger bar stops animating and drops to a neutral colour.
  const idle = runningCount === 0;

  return (
    <>
      {/* Operations popover — 380px wide, but never wider than the window it hangs in: the
          footer survives a very narrow window, and a fixed width would run off its left edge. */}
      {isExpanded && operations.length > 0 && (
        <div
          ref={popoverRef}
          role="dialog"
          aria-label="Current operations"
          className="absolute bottom-full right-2 mb-1.5 w-[min(380px,calc(100vw-16px))] flex flex-col max-h-[min(360px,50vh)] border rounded-lg overflow-hidden animate-popover-up z-50"
          style={{
            backgroundColor: 'var(--color-background-tertiary)',
            borderColor: 'var(--color-border)'
          }}
        >
          {/* Header */}
          <div
            className="flex items-center gap-2 px-3 py-1.5 border-b shrink-0"
            style={{ borderColor: 'var(--color-border)' }}
          >
            {/* Small mono with no transform, because a state is not a group heading. It matches
                the connection names in the rows below. */}
            <span
              className="text-10 font-mono"
              style={{ color: 'var(--color-foreground-tertiary)' }}
            >
              {/* Rows outlive their run by the linger window, so "N running" alone would
                  read as "0 running" over a panel that is plainly showing something. */}
              {idle ? `${settledCount} finished` : `${runningCount} running`}
            </span>
            {/* No `opacity` below: `foreground-tertiary` at 0.7 composites to 2.65-3.05:1 on the
                footer's `background-tertiary`, under AA in all twelve themes. The tier alone is
                4.50-4.62 and is what the contrast test actually gates. Same defect as the version
                string beside it — an alpha multiplier is a spelling that test cannot see. */}
            {!idle && settledCount > 0 && (
              <span
                className="text-10 font-mono"
                style={{ color: 'var(--color-foreground-tertiary)' }}
              >
                +{settledCount} finished
              </span>
            )}
            <button
              type="button"
              onClick={controller.onClose}
              className="operation-icon-btn ml-auto"
              aria-label="Close operations panel"
              title="Close"
            >
              <MdClose size={12} />
            </button>
          </div>

          {/* Operation list */}
          <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain">
            {operations.map((operation, index) => {
              // A settled operation lingers so its verdict is visible, and must not count as
              // active here: a completed export would keep a Cancel button, and clicking it
              // would report the export as cancelled.
              const settled =
                operation.status === 'running' ? null : OPERATION_BADGE[operation.status];
              const isRunning = settled === null;
              // Indeterminate work (a query, a connection attempt) has no percentage to
              // show — its bar sweeps instead of filling.
              const isDeterminate = operation.progress !== null;
              const percent = Math.round(operation.progress ?? 0);
              const meta = KIND_META[operation.kind];
              const Icon = meta.icon;

              return (
                <div
                  key={operation.id}
                  className={`operation-row px-3 py-2 ${index < operations.length - 1 ? 'border-b' : ''}`}
                  style={{ borderColor: 'var(--color-border)' }}
                >
                  <div className="flex items-center gap-2">
                    {/* A row of an open tab is a button that opens it. The Cancel
                        button stays outside it, so a Cancel never opens the tab. */}
                    <RowMain tabId={operation.tabId} onOpenTab={controller.onOpenTab}>
                      {/* Decorative: the micro-label below spells the kind out in words. */}
                      <Icon
                        size={14}
                        className="shrink-0"
                        style={{ color: 'var(--color-foreground-tertiary)' }}
                        aria-hidden="true"
                      />
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <span
                            // A row that opens its tab underlines its title on hover.
                            className={`text-11 truncate font-medium ${operation.tabId ? 'group-hover/open:underline' : ''}`}
                            title={operation.title}
                            style={{
                              color: isRunning
                                ? 'var(--color-foreground)'
                                : 'var(--color-foreground-secondary)'
                            }}
                          >
                            {operation.title}
                          </span>
                          {/* The right rail: one slot, so percentages and verdicts line up
                            down the list instead of trailing each title. */}
                          <span className="ml-auto shrink-0 flex items-center">
                            {settled ? (
                              <span
                                className={badgeClass}
                                style={badgeStyle(settled.token)}
                                data-testid={`operation-verdict-${operation.status}`}
                              >
                                <settled.icon
                                  size={10}
                                  aria-hidden="true"
                                  style={{ color: `var(--color-${settled.token})` }}
                                />
                                {settled.label}
                              </span>
                            ) : (
                              isDeterminate && (
                                <span
                                  className="text-10 font-mono tabular-nums"
                                  style={{ color: 'var(--color-foreground-tertiary)' }}
                                >
                                  {percent}%
                                </span>
                              )
                            )}
                          </span>
                        </div>
                        <div className="flex items-baseline gap-1.5 text-10">
                          <span
                            className="font-mono truncate shrink-0 max-w-[60%]"
                            style={{ color: 'var(--color-foreground-tertiary)' }}
                          >
                            {operation.connectionName
                              ? `${meta.label} · ${operation.connectionName}`
                              : meta.label}
                          </span>
                          {operation.progressDescription && (
                            <>
                              <span
                                aria-hidden="true"
                                className="shrink-0"
                                style={{ color: 'var(--color-foreground-tertiary)', opacity: 0.5 }}
                              >
                                ·
                              </span>
                              <span
                                className="truncate"
                                title={operation.progressDescription}
                                style={{
                                  color:
                                    operation.status === 'failed'
                                      ? 'var(--color-error)'
                                      : 'var(--color-foreground-tertiary)'
                                }}
                              >
                                {operation.progressDescription}
                              </span>
                            </>
                          )}
                        </div>
                      </div>
                    </RowMain>
                    {/* Reserved whether or not the row can be cancelled, so the rail above
                        does not shift between rows. */}
                    <div className="w-4 shrink-0 flex justify-end">
                      {isRunning && operation.cancellable && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            controller.onCancel(operation.id);
                          }}
                          className="operation-cancel-btn operation-icon-btn"
                          aria-label="Cancel operation"
                          title="Cancel"
                        >
                          <MdClose size={12} />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* One 2px rule per row, always — a filling bar while it runs, a sweep for
                      indeterminate work, a frozen verdict line once it settles. Rows keep
                      the same height through the transition instead of collapsing. */}
                  {settled ? (
                    <div className="operation-track" aria-hidden="true">
                      <div
                        className="operation-fill"
                        style={{
                          // Completed means the whole thing; a failure or a cancel stops
                          // where it stopped, which is worth seeing.
                          width:
                            operation.status === 'completed'
                              ? '100%'
                              : `${operation.progress ?? 100}%`,
                          backgroundColor: `color-mix(in srgb, var(--color-${settled.token}) 55%, transparent)`
                        }}
                      />
                    </div>
                  ) : (
                    <div
                      className="operation-track"
                      role="progressbar"
                      aria-label={operation.title}
                      {...(isDeterminate
                        ? { 'aria-valuenow': percent, 'aria-valuemin': 0, 'aria-valuemax': 100 }
                        : {})}
                    >
                      <div
                        className={`operation-fill ${isDeterminate ? '' : 'operation-fill--sweep'}`}
                        style={{
                          backgroundColor: 'var(--color-info)',
                          ...(isDeterminate ? { width: `${percent}%` } : {})
                        }}
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Footer indicator. Gated on the ROW count, not the running count, so a settled
          operation's verdict stays reachable for its linger window. */}
      {operations.length > 0 && (
        <button
          type="button"
          ref={buttonRef}
          onClick={controller.onToggleExpanded}
          className="footer-btn min-w-0"
          aria-expanded={isExpanded}
          aria-haspopup="dialog"
          title={idle ? 'Recent operations' : `${runningCount} running`}
          data-testid="footer-operations-btn"
        >
          {/* Both the track and the label give way in a narrow window: this button is ~180px on
              its own, and with Logs, AI and the app name beside it the footer would push the
              DOCUMENT wider than the viewport, the one failure that moves the whole app
              sideways. The `title` already says how many are running, and `sm` is where the
              footer collapses everything else. Below that the track shrinks too, to 12px at the
              least (`layout:check` holds it). */}
          <div
            className="w-10 sm:w-24 min-w-3 shrink h-[3px] rounded-full overflow-hidden"
            style={{ backgroundColor: 'var(--color-border)' }}
          >
            <div
              className={`h-[3px] transition-[width] motion-reduce:transition-none duration-300 rounded-full ${!idle && overallProgress === null ? 'progress-bar-indeterminate' : ''}`}
              style={{
                width: idle || overallProgress === null ? '100%' : `${overallProgress}%`,
                backgroundColor: idle ? 'var(--color-foreground-tertiary)' : 'var(--color-info)'
              }}
            />
          </div>
          <span
            className="text-11 font-medium whitespace-nowrap hidden sm:inline"
            style={{ color: 'inherit' }}
          >
            {operations.length} {operations.length === 1 ? 'operation' : 'operations'}
          </span>
          <MdKeyboardArrowUp
            size={12}
            className="transition-transform duration-150"
            style={{
              color: 'inherit',
              transform: isExpanded ? 'rotate(0deg)' : 'rotate(180deg)'
            }}
          />
        </button>
      )}
    </>
  );
});
