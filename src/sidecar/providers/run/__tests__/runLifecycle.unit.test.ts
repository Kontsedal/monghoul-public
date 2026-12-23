import { describe, expect, it } from 'bun:test';
import {
  admitRun,
  advance,
  IllegalRunTransitionError,
  RUN_TRANSITIONS,
  type RunState,
  stoppable
} from '@sidecar/providers/run/runLifecycle';

const STATES = Object.keys(RUN_TRANSITIONS) as RunState[];

/** A run brought to `state` along legal moves. */
function runAt(state: RunState) {
  const paths: Record<RunState, RunState[]> = {
    admitted: [],
    running: ['running'],
    stopping: ['running', 'stopping'],
    ran: ['running', 'ran'],
    publishing: ['running', 'ran', 'publishing'],
    settled: ['running', 'ran', 'publishing', 'settled']
  };
  const run = admitRun('op');
  for (const step of paths[state]) advance(run, step);
  return run;
}

describe('the run lifecycle', () => {
  const legal = STATES.flatMap((from) => RUN_TRANSITIONS[from].map((to) => [from, to] as const));

  it('holds exactly these moves', () => {
    expect(legal).toEqual([
      ['admitted', 'running'],
      ['admitted', 'settled'],
      ['running', 'stopping'],
      ['running', 'ran'],
      ['stopping', 'ran'],
      ['ran', 'publishing'],
      ['publishing', 'settled']
    ]);
  });

  for (const [from, to] of legal) {
    it(`moves from ${from} to ${to}`, () => {
      const run = runAt(from);
      advance(run, to);
      expect(run.state).toBe(to);
    });
  }

  const illegal = STATES.flatMap((from) =>
    STATES.filter((to) => !RUN_TRANSITIONS[from].includes(to)).map((to) => [from, to] as const)
  );
  for (const [from, to] of illegal) {
    it(`refuses ${from} to ${to}`, () => {
      const run = runAt(from);
      expect(() => advance(run, to)).toThrow(IllegalRunTransitionError);
      expect(run.state).toBe(from);
    });
  }

  it('lets a stop reach a run only while it runs', () => {
    expect(STATES.filter((state) => stoppable(runAt(state)))).toEqual(['running']);
  });
});
