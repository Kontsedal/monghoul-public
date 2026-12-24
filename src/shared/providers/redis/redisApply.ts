/**
 * What `redisTabs.apply` answers for an inspector change plan, in words that name no value; the
 * window keeps or drops the draft by `state`:
 * - committed: the block ran; partial: it ran and a command answered an error.
 * - conflict: another client changed a part the plan read, and nothing was written; changed or
 *   gone: the key's type changed or the key is gone.
 * - notSent: nothing went out (Stop, time limit, connection, record); unknown: the block went out
 *   with no reply and may have run.
 * - error: the server refused it; refused: Monghoul refused before running; exists: New key's or a
 *   rename's target exists.
 */
export interface RedisApplyAnswer {
  state:
    | 'committed'
    | 'partial'
    | 'conflict'
    | 'changed'
    | 'gone'
    | 'notSent'
    | 'unknown'
    | 'error'
    | 'refused'
    | 'exists';
  message: string;
  operationId?: string;
}

/**
 * What the inspector's Check them answers: every staged part reads as the inspector showed
 * it, or why not, in words that name no value. `exists`: a part the draft adds is in the key now,
 * which the user edits instead. Nothing is written.
 */
export type RedisPartsCheck =
  { state: 'same' } | { state: 'gone' | 'changed' | 'conflict' | 'exists'; message: string };
