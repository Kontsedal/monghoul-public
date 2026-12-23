/**
 * The steps of the selected row on its time scale: a line per step with its title, time and a bar
 * between the row's start and end. The bar's colour is the outcome, and a non-success adds a word,
 * so colour is never the only mark. A step with no end on an ended row is a dashed bar to the row's
 * end ("no end recorded"); a running one says "running"; neither shows a time. Nothing pulses
 * (`.wiki/guides/ui-guide.md`). Shown only when steps came back; a failed read is one line with
 * Try again.
 */
import {
  outcomeWord,
  type Timeline
} from '@renderer/features/modals/system/logsModal/detail/logsModal.steps';
import { Button } from '@renderer/primitives/form/button';
import { formatDuration } from '@renderer/utils/formatters';
import { memo } from 'react';
import { MdRefresh } from 'react-icons/md';

const OUTCOME_COLOR: Record<string, string> = {
  success: 'var(--color-success)',
  error: 'var(--color-error)',
  cancelled: 'var(--color-warning)'
};

export const LogSteps = memo(function LogSteps({
  timeline,
  failed,
  onRetry
}: {
  timeline: Timeline | null;
  failed: boolean;
  onRetry: () => void;
}) {
  if (failed) {
    return (
      <div className="flex flex-wrap items-center gap-2 text-11">
        <span style={{ color: 'var(--color-error)' }}>Could not read the steps.</span>
        <Button variant="ghost" size="xs" onClick={onRetry}>
          <MdRefresh size={12} />
          Try again
        </Button>
      </div>
    );
  }
  if (!timeline || timeline.bars.length === 0) return null;
  return (
    <section aria-label="Steps" data-testid="logs-detail-steps">
      <h4
        className="text-10 font-mono uppercase mb-1.5"
        style={{ color: 'var(--color-foreground-secondary)' }}
      >
        Steps
      </h4>
      <ol className="space-y-1.5">
        {timeline.bars.map((bar) => {
          const word = bar.cut
            ? 'no end recorded'
            : bar.running
              ? 'running'
              : outcomeWord(bar.outcome);
          const color = bar.running
            ? 'var(--color-info)'
            : (OUTCOME_COLOR[bar.outcome ?? ''] ?? 'var(--color-foreground-tertiary)');
          return (
            <li key={bar.sequence} className="text-11" data-testid="logs-step">
              <div className="flex flex-wrap items-baseline gap-x-2 min-w-0">
                <span style={{ color: 'var(--color-foreground)' }}>{bar.title}</span>
                {bar.durationMs !== null && (
                  <span
                    className="text-10 font-mono"
                    style={{ color: 'var(--color-foreground-secondary)' }}
                  >
                    {formatDuration(bar.durationMs)}
                  </span>
                )}
                {word && (
                  <span className="text-10" style={{ color }}>
                    {word}
                  </span>
                )}
              </div>
              {bar.offsetPct !== null && bar.widthPct !== null && (
                // The track is the row's whole time scale, drawn so a bar reads at its place on it.
                <div
                  className="relative h-1.5 mt-0.5 rounded-sm"
                  style={{ backgroundColor: 'var(--color-border)' }}
                  aria-hidden="true"
                  data-testid="logs-step-track"
                >
                  <div
                    className="absolute top-0 bottom-0 rounded-sm"
                    data-testid={bar.cut ? 'logs-step-cut' : 'logs-step-bar'}
                    style={{
                      left: `${bar.offsetPct}%`,
                      width: `${bar.widthPct}%`,
                      minWidth: '2px',
                      // No end recorded: an outline from the step's start to the row's end, open
                      // on the right, with no fill, so it does not read as a measured time.
                      ...(bar.cut
                        ? {
                            border: '1px dashed var(--color-foreground-tertiary)',
                            borderRight: 'none',
                            borderTopRightRadius: 0,
                            borderBottomRightRadius: 0
                          }
                        : { backgroundColor: color })
                    }}
                  />
                </div>
              )}
            </li>
          );
        })}
      </ol>
      {/* The axis: the bars sit on the row's own time, from its start to its end. */}
      {timeline.spanMs !== null && (
        <div
          className="flex justify-between mt-1 text-10 font-mono"
          style={{ color: 'var(--color-foreground-tertiary)' }}
          aria-hidden="true"
          data-testid="logs-steps-axis"
        >
          <span>0 ms</span>
          <span>{formatDuration(timeline.spanMs)}</span>
        </div>
      )}
      {timeline.truncated && (
        <div className="text-10 mt-1.5" style={{ color: 'var(--color-foreground-tertiary)' }}>
          The first 64 steps are shown.
        </div>
      )}
    </section>
  );
});
