import { describe, expect, it } from 'bun:test';
import type { ActivityPhase } from '@sidecar/operations/operationLogsService';
import { RunPhases } from '@sidecar/providers/run/queryRunPhases';

/**
 * The phases of a run's log row: `queued` only after a wait, `cancelling` from the stop request,
 * `committing` from the commit, written once in the order they started, and an `unknown` write
 * keeps `committing` open.
 */

function phasesOf() {
  const written: ActivityPhase[] = [];
  const phase = (_id: string, step: ActivityPhase) => {
    written.push(step);
    return 'recorded' as const;
  };
  const phases = new RunPhases({ phase }, 'op-1');
  return { phases, written };
}

describe('RunPhases', () => {
  it('a run that never waits, stops or commits writes no step', () => {
    const { phases, written } = phasesOf();
    phases.dequeued(false);
    phases.write('success');
    expect(written).toEqual([]);
  });

  it('a wait is one queued step; a stop while it waits ends it cancelled', () => {
    const waited = phasesOf();
    waited.phases.queued();
    waited.phases.dequeued(false);
    waited.phases.write('success');
    expect(waited.written.map((step) => [step.phase, step.outcome])).toEqual([
      ['queued', 'success']
    ]);

    const stopped = phasesOf();
    stopped.phases.queued();
    stopped.phases.cancelling();
    stopped.phases.write('cancelled');
    expect(stopped.written.map((step) => [step.phase, step.outcome])).toEqual([
      ['queued', 'cancelled'],
      ['cancelling', 'success']
    ]);
  });

  it('an unknown write keeps committing open; a committed one ends it', () => {
    const unknown = phasesOf();
    unknown.phases.committing();
    unknown.phases.write('unknown');
    expect(unknown.written).toHaveLength(1);
    expect(unknown.written[0]).toMatchObject({ phase: 'committing' });
    expect(unknown.written[0]?.finishedAt).toBeUndefined();
    expect(unknown.written[0]?.outcome).toBeUndefined();

    const committed = phasesOf();
    committed.phases.committing();
    committed.phases.write('success');
    expect(committed.written[0]).toMatchObject({ phase: 'committing', outcome: 'success' });
    expect(committed.written[0]?.finishedAt).toBeNumber();
  });

  it('a stop that came too late keeps cancelling with no outcome; steps are written once', () => {
    const { phases, written } = phasesOf();
    phases.cancelling();
    phases.write('success');
    phases.write('success');
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({ phase: 'cancelling' });
    expect(written[0]?.outcome).toBeUndefined();
  });

  it('a step store that throws changes nothing for the run', () => {
    const phases = new RunPhases(
      {
        phase: () => {
          throw new Error('disk full');
        }
      },
      'op-2'
    );
    phases.committing();
    expect(() => phases.write('success')).not.toThrow();
  });
});
