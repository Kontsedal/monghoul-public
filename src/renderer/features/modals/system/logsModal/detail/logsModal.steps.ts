/**
 * The Logs modal's STEPS: the steps read of the selected row, and the pure
 * model of its timeline.
 *
 * The timeline's scale is the row's start to its end, or to now while the row runs. Each step is
 * one bar at its place on that scale. The model never makes a time up:
 *
 * - A step with no end on a row that ended is cut. Its bar runs to the row's end, it has no
 *   duration, and the view says "no end recorded".
 * - A step with no end on a row that runs is running. Its bar runs to now and it has no duration.
 *   A running row's scale never ends before its start or its last step's start.
 * - A step with no usable start shows its title only, with no bar.
 *
 * The read is the selected row's only, and only outside the select and compare modes. A row with
 * no steps shows no timeline, and a query with no wait, stop or commit has none.
 */
import type { Ctx, ReadSignal } from '@kontsedal/olas-core';
import { computed, createQuery } from '@kontsedal/olas-core';
import {
  type ActivityRow,
  type ActivityStep,
  activityStepsQuery
} from '@renderer/data/queries/operationLogs';
import { isActive } from '../logsModal.helpers';
import { phaseTitle } from '../logsModal.words';

export interface TimelineBar {
  sequence: number;
  title: string;
  /** The step's own time, or `null` when it has no end. */
  durationMs: number | null;
  /** Where the bar starts and how wide it is, in percent of the scale; `null` with no start. */
  offsetPct: number | null;
  widthPct: number | null;
  /** The stored outcome. Only a non-success outcome adds a word. */
  outcome: string | null;
  /** A step of an ended row with no end: "no end recorded". */
  cut: boolean;
  /** A step of a running row with no end. */
  running: boolean;
}

export interface Timeline {
  bars: TimelineBar[];
  /** The owner left out the steps past the cap: "The first 64 steps are shown." */
  truncated: boolean;
  /**
   * The length of the scale in ms, for the axis under the bars, or `null` when the row
   * has no scale. Without an axis a bar would read as a progress bar.
   */
  spanMs: number | null;
}

const clampPct = (value: number) => Math.min(100, Math.max(0, value));

/**
 * Where the row's scale starts. The store keeps a row's start in WHOLE SECONDS and its steps in
 * milliseconds, so a 49 ms connect whose step began 426 ms into that second would draw as a sliver
 * at
 * 90% of a 473 ms scale. The row really started somewhere in its
 * stored second: when the first step starts inside that second, the scale starts at the step. A
 * step that ran before the row (`stepBefore`) is earlier still, and the scale starts there.
 */
function scaleStart(rowStart: number, steps: readonly ActivityStep[]): number {
  const first = steps.reduce(
    (min, step) =>
      Number.isFinite(step.startedAt) && step.startedAt > 0 ? Math.min(min, step.startedAt) : min,
    Number.POSITIVE_INFINITY
  );
  if (!Number.isFinite(first) || !Number.isFinite(rowStart)) return rowStart;
  if (first < rowStart) return first;
  return first < rowStart + 1000 && rowStart % 1000 === 0 ? first : rowStart;
}

export function timelineOf(
  row: Pick<ActivityRow, 'startedAt' | 'finishedAt' | 'state' | 'stepsTruncated'> &
    Partial<Pick<ActivityRow, 'durationMs'>>,
  steps: readonly ActivityStep[],
  now: number
): Timeline {
  const running = isActive(row);
  const start = scaleStart(Date.parse(row.startedAt), steps);
  // A step can end a little after the row's own end mark; the scale holds every step.
  const lastStepEnd = steps.reduce((max, step) => Math.max(max, step.finishedAt ?? 0), 0);
  const lastStepStart = steps.reduce(
    (max, step) => (Number.isFinite(step.startedAt) ? Math.max(max, step.startedAt) : max),
    0
  );
  /**
   * The clock can be behind a row that started after its last tick. A running row's scale then
   * ends at its latest known time, so its bars still draw.
   */
  const clock = running ? Math.max(now, start + 1, lastStepStart) : now;
  /* The stored end is whole seconds too: a finished row with a duration ends at its start plus
     that duration, which is exact, when that is later. */
  const storedEnd = row.finishedAt ? Date.parse(row.finishedAt) : clock;
  const rowEnd =
    row.finishedAt && typeof row.durationMs === 'number'
      ? Math.max(storedEnd, start + row.durationMs)
      : storedEnd;
  const end = Math.max(rowEnd, lastStepEnd);
  const span = Number.isFinite(start) && end > start ? end - start : null;

  const bars = steps.map((step): TimelineBar => {
    const hasStart = Number.isFinite(step.startedAt) && step.startedAt > 0;
    const stepEnd = step.finishedAt ?? (running ? clock : rowEnd);
    const durationMs =
      hasStart && step.finishedAt !== null ? Math.max(0, step.finishedAt - step.startedAt) : null;
    let offsetPct: number | null = null;
    let widthPct: number | null = null;
    if (hasStart && span !== null) {
      offsetPct = clampPct(((step.startedAt - start) / span) * 100);
      widthPct = clampPct(((Math.max(stepEnd, step.startedAt) - step.startedAt) / span) * 100);
      widthPct = Math.min(widthPct, 100 - offsetPct);
    }
    return {
      sequence: step.sequence,
      title: phaseTitle(step.phase),
      durationMs,
      offsetPct,
      widthPct,
      outcome: step.outcome,
      cut: step.finishedAt === null && !running,
      running: step.finishedAt === null && running
    };
  });
  return { bars, truncated: row.stepsTruncated === true, spanMs: span };
}

/** The word a step's outcome adds. A success adds none. */
export function outcomeWord(outcome: string | null): string | undefined {
  if (outcome === null || outcome === 'success') return undefined;
  if (outcome === 'error') return 'failed';
  return outcome;
}

export interface LogsStepsCollaborators {
  selectedLog: ReadSignal<ActivityRow | null>;
  /** Off in the select and compare modes. */
  enabled: () => boolean;
  now: ReadSignal<number>;
}

export function createLogsSteps(ctx: Ctx, collaborators: LogsStepsCollaborators) {
  const { selectedLog, enabled, now } = collaborators;
  const steps = createQuery(ctx, activityStepsQuery, {
    key: (): [string] => [selectedLog.value?.operationId ?? ''],
    enabled: () => !!selectedLog.value && enabled()
  });

  /**
   * The selected row's timeline, or `null` before its steps land. The steps read is keyed by the
   * operation ID, and a keyed query serves the previous key's steps for a turn, so the timeline
   * is built only when the read is this row's.
   */
  const timeline = computed<Timeline | null>(() => {
    const row = selectedLog.value;
    const data = steps.data.value;
    if (!row || !data || steps.isLoading.value) return null;
    // The 30 s clock, or the time now when the steps land between two ticks.
    return timelineOf(row, data, Math.max(now.value, ctx.deps.now()));
  });

  /** A failed read says one line, with Try again. */
  const stepsFailed = computed(() => steps.error.value !== undefined && !steps.data.value);

  return {
    steps,
    timeline,
    stepsFailed,
    /** An ended row gets no more change events, so a failed read has its own Try again. */
    retrySteps: (): void => {
      steps.refetch().catch(() => {});
    }
  };
}
