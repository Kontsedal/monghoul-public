/** The time beside the count, with its breakdown in a popover when there is one. */
import { HoverPopover } from '@renderer/components/hoverPopover';
import type { ExplainStats } from '@shared/types';
import { MdSchedule } from 'react-icons/md';
import { TimingPopover } from './timingPopover';

export function ExecutionTime({
  executionTimeMs,
  connectionTimeMs,
  serverRead,
  explainStats,
  planShown
}: {
  executionTimeMs: number;
  connectionTimeMs?: number;
  /** What the server read for the query. It shows in the popover. */
  serverRead?: string;
  explainStats?: ExplainStats;
  /** The Explain view shows the plan, so a clock mark takes the number's place. */
  planShown: boolean;
}) {
  // Only a time with a meaningful breakdown gets the popover.
  const hasTimingBreakdown = connectionTimeMs !== undefined || serverRead !== undefined;
  // An Explain run's bar time is the round trip, the plan's readout time is the server's: the
  // bar says which it is.
  const roundTrip = explainStats
    ? `Round trip, with the network and the app: ${executionTimeMs - (connectionTimeMs ?? 0)} ms. The plan's Execution is the server's time.`
    : undefined;
  const timeText = planShown ? (
    <MdSchedule size={13} aria-hidden className="block" />
  ) : (
    `${executionTimeMs - (connectionTimeMs ?? 0)}ms`
  );
  // The popover adds no width, so a narrow header keeps it: ClickHouse's server read shows only
  // there.
  return hasTimingBreakdown ? (
    <HoverPopover
      content={
        <TimingPopover
          executionTimeMs={executionTimeMs}
          connectionTimeMs={connectionTimeMs}
          // A plan's estimate has no server time; a plan of EXPLAIN
          // ANALYZE has its execution time.
          serverTimeMs={
            explainStats?.estimate && !explainStats.actual
              ? undefined
              : explainStats?.executionTimeMs
          }
          {...(serverRead === undefined ? {} : { serverRead })}
          // The words the time's label carries, where a pointer sees them.
          {...(explainStats
            ? {
                note: "The query time is the round trip, with the network and the app. The plan's Execution is the server's time."
              }
            : {})}
        />
      }
      minWidth={170}
    >
      <span
        data-testid="query-execution-time"
        className="whitespace-nowrap"
        style={planShown ? undefined : { borderBottom: '1px dotted var(--color-border)' }}
        {...(roundTrip ? { 'aria-label': roundTrip } : {})}
      >
        {timeText}
      </span>
    </HoverPopover>
  ) : (
    <span
      data-testid="query-execution-time"
      className="whitespace-nowrap"
      {...(roundTrip ? { title: roundTrip, 'aria-label': roundTrip } : {})}
    >
      {planShown ? timeText : `${executionTimeMs}ms`}
    </span>
  );
}
