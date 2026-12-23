/** The timeline model of the selected row's steps: it never makes a time up. */

import type { ActivityStep } from '@renderer/data/queries/operationLogs';
import {
  outcomeWord,
  timelineOf
} from '@renderer/features/modals/system/logsModal/detail/logsModal.steps';
import { describe, expect, it } from 'vitest';

const T0 = Date.UTC(2026, 10, 4, 10, 0, 0);
const at = (ms: number) => new Date(T0 + ms).toISOString();

function step(over: Partial<ActivityStep>): ActivityStep {
  return {
    sequence: 1,
    phase: 'connect',
    startedAt: T0,
    finishedAt: T0 + 100,
    outcome: 'success',
    ...over
  };
}

const ended = { startedAt: at(0), finishedAt: at(1000), state: 'error' as const };

describe('logsModal.steps — timelineOf', () => {
  it('places each step on the row`s own scale, with its time and title', () => {
    const { bars, truncated, spanMs } = timelineOf(
      ended,
      [
        step({ sequence: 1, phase: 'tunnel', startedAt: T0, finishedAt: T0 + 250 }),
        step({
          sequence: 2,
          phase: 'auth',
          startedAt: T0 + 250,
          finishedAt: T0 + 1000,
          outcome: 'error'
        })
      ],
      T0 + 5000
    );
    expect(truncated).toBe(false);
    // The axis under the bars reads the scale's length.
    expect(spanMs).toBe(1000);
    expect(bars.map((b) => [b.title, b.offsetPct, b.widthPct, b.durationMs])).toEqual([
      ['Opening the SSH tunnel', 0, 25, 250],
      ['Signing in', 25, 75, 750]
    ]);
    expect(bars[1]!.cut).toBe(false);
  });

  it('cuts a step with no end on an ended row, and gives it no duration', () => {
    const [bar] = timelineOf(
      ended,
      [step({ startedAt: T0 + 500, finishedAt: null, outcome: null })],
      0
    ).bars;
    expect(bar!.cut).toBe(true);
    expect(bar!.running).toBe(false);
    expect(bar!.durationMs).toBe(null);
    // The bar runs to the row's end. The row's start is a whole second, so the scale starts at its
    // first step and the bar fills it.
    expect(bar!.offsetPct).toBe(0);
    expect(bar!.widthPct).toBe(100);
  });

  it('reads a row stored in whole seconds against steps stored in ms (the user`s report)', () => {
    // The real row: started_at 1793962207 (seconds), duration 49 ms; its step 426 ms into that
    // second, 47 ms long. Read naively, it would draw as a sliver at 90%.
    const second = 1_793_962_207_000;
    const [bar] = timelineOf(
      {
        startedAt: new Date(second).toISOString(),
        finishedAt: new Date(second).toISOString(),
        durationMs: 49,
        state: 'success' as const
      },
      [step({ startedAt: second + 426, finishedAt: second + 473 })],
      second + 5_000
    ).bars;
    expect(bar!.offsetPct).toBe(0);
    expect(bar!.widthPct).toBeCloseTo((47 / 49) * 100);
    // A step that ran before the row still starts the scale.
    const [before, after] = timelineOf(
      { startedAt: new Date(second).toISOString(), finishedAt: null, state: 'success' as const },
      [
        step({ sequence: 1, startedAt: second - 200, finishedAt: second - 100 }),
        step({ sequence: 2, startedAt: second + 400, finishedAt: second + 500 })
      ],
      second + 500
    ).bars;
    expect(before!.offsetPct).toBe(0);
    expect(after!.offsetPct).toBeGreaterThan(0);
  });

  it('runs a running row`s open step to now, with no duration', () => {
    const running = { startedAt: at(0), finishedAt: null, state: 'running' as const };
    const [bar] = timelineOf(
      running,
      [step({ startedAt: T0 + 1000, finishedAt: null, outcome: null })],
      T0 + 4000
    ).bars;
    expect(bar!.running).toBe(true);
    expect(bar!.cut).toBe(false);
    expect(bar!.durationMs).toBe(null);
    expect(bar!.offsetPct).toBe(25);
    expect(bar!.widthPct).toBe(75);
  });

  it('draws the bars of a running row that started after the clock`s last tick', () => {
    const running = { startedAt: at(0), finishedAt: null, state: 'running' as const };
    // A hanging connect: one step, and it has no end yet.
    const [bar] = timelineOf(
      running,
      [step({ startedAt: T0, finishedAt: null, outcome: null })],
      // The 30 s clock ticked before the row started.
      T0 - 10_000
    ).bars;
    expect(bar!.running).toBe(true);
    expect(bar!.offsetPct).toBe(0);
    expect(bar!.widthPct).toBe(100);
  });

  it('draws no bar for a step with no usable start, and keeps its title', () => {
    const [bar] = timelineOf(ended, [step({ startedAt: 0, finishedAt: null })], 0).bars;
    expect(bar!.offsetPct).toBe(null);
    expect(bar!.widthPct).toBe(null);
    expect(bar!.durationMs).toBe(null);
    expect(bar!.title).toBe('Connecting');
  });

  it('says when the owner left steps out', () => {
    expect(timelineOf({ ...ended, stepsTruncated: true }, [], 0).truncated).toBe(true);
  });

  it('adds a word only for an outcome that is not a success', () => {
    expect(outcomeWord('success')).toBe(undefined);
    expect(outcomeWord(null)).toBe(undefined);
    expect(outcomeWord('error')).toBe('failed');
    expect(outcomeWord('cancelled')).toBe('cancelled');
  });
});
