/**
 * The "Connection attempts" block of a query's detail: the connection attempts the run
 * made, each with its type, state, time and the stage of a failure, and a button that selects it.
 * A pooled reuse opens nothing, so its query has no attempt and no block.
 */
import type {
  ActivityRow,
  LogsHelpers
} from '@renderer/features/modals/system/logsModal/logsModal.types';
import { failedWhile } from '@renderer/features/modals/system/logsModal/logsModal.words';
import { Button } from '@renderer/primitives/form/button';
import { memo } from 'react';
import { MdRefresh } from 'react-icons/md';
import { durationText, OperationStatusIcon, stateWord } from '../list/logsModal.row';

export const LogAttempts = memo(function LogAttempts({
  attempts,
  total,
  failed,
  helpers,
  onShow,
  onRetry,
  onShowAll
}: {
  attempts: ActivityRow[] | undefined;
  /** The row's own count of its children. */
  total: number;
  failed: boolean;
  helpers: LogsHelpers;
  onShow: (logId: string) => void;
  onRetry: () => void;
  onShowAll: () => void;
}) {
  if (total === 0) return null;
  return (
    <section aria-label="Connection attempts" data-testid="logs-detail-attempts">
      <h4
        className="text-10 font-mono uppercase mb-1.5"
        style={{ color: 'var(--color-foreground-secondary)' }}
      >
        Connection attempts
      </h4>
      {failed ? (
        <div className="flex flex-wrap items-center gap-2 text-11">
          <span style={{ color: 'var(--color-error)' }}>Could not read the attempts.</span>
          <Button variant="ghost" size="xs" onClick={onRetry}>
            <MdRefresh size={12} />
            Try again
          </Button>
        </div>
      ) : attempts === undefined ? (
        <div className="text-11" style={{ color: 'var(--color-foreground-tertiary)' }}>
          Loading attempts...
        </div>
      ) : (
        <ul className="space-y-1">
          {attempts.map((attempt) => {
            const stage = failedWhile(attempt.error);
            return (
              <li
                key={attempt.logId}
                className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-11 min-w-0"
                data-testid="logs-attempt"
              >
                <OperationStatusIcon status={attempt.state} helpers={helpers} />
                <span style={{ color: 'var(--color-foreground)' }}>
                  {helpers.getActivityTypeLabel(attempt)}
                </span>
                {attempt.state !== 'success' && (
                  <span
                    className="text-10"
                    style={{ color: helpers.getStatusColor(attempt.state) }}
                  >
                    {stateWord(attempt.state)}
                  </span>
                )}
                <span
                  className="text-10 font-mono"
                  style={{ color: 'var(--color-foreground-secondary)' }}
                >
                  {durationText(attempt.durationMs)}
                </span>
                {stage && (
                  <span className="text-10" style={{ color: 'var(--color-error)' }}>
                    {stage}
                  </span>
                )}
                <span className="flex-1" />
                <Button variant="ghost" size="xs" onClick={() => onShow(attempt.logId)}>
                  View attempt
                </Button>
              </li>
            );
          })}
          {total > attempts.length && (
            <li>
              <Button variant="ghost" size="xs" onClick={onShowAll}>
                Show all {total.toLocaleString()} attempts
              </Button>
            </li>
          )}
        </ul>
      )}
    </section>
  );
});
