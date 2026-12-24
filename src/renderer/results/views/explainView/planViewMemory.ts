/**
 * What a tab keeps of its plan view while Explain is not shown: the result's owner disposes the
 * Explain controller on a switch to JSON and holds this memory to pass back. `shape` is the Table
 * or Time drawing for every plan of the tab; `kept` is the last plan state with its result, so the
 * same result returns as it was and a new one starts fresh. Small on purpose: owners load it
 * eagerly while Explain's chunk stays lazy.
 */
import { type Signal, signal } from '@kontsedal/olas-core';

/** The Table or the Time view of a plan. */
type Shape = 'table' | 'time';

export interface PlanViewMemory<State = unknown> {
  shape: Signal<Shape>;
  /** The plan state and the result document it was made for, compared by identity. */
  kept: Signal<{ identity: object; state: State } | null>;
}

export const createPlanViewMemory = <State = unknown>(): PlanViewMemory<State> => ({
  shape: signal<Shape>('table'),
  kept: signal<{ identity: object; state: State } | null>(null)
});
