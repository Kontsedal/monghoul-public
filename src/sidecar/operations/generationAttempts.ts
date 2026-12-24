/**
 * The attempt rows of a profile generation. Its first open is one `connection.open` row; after a
 * lost client the next open is a `connection.reconnect` row. Callers that open meanwhile join the
 * row, which ends `success` if any client opened, else `error`, else `cancelled`.
 */
import { currentAttemptScope } from './attemptScope';
import {
  type AttemptSteps,
  type ConnectionAttempt,
  type ConnectionAttemptLog,
  NO_STEPS,
  openAttemptOf
} from './connectionAttempts';
import { connectionFailureOf } from './connectionFailure';

/** What a generation holds for its rows. */
export interface GenerationAttemptState {
  /** The row of the open in flight, which its first caller owns. */
  row: ConnectionAttempt | null;
  /** A client of the generation lost its connection since the last open that worked. */
  lost: boolean;
  /** When the last loss came, in ms since the epoch. */
  lostAt: number;
  /** The reconnects since that loss. */
  reconnects: number;
}

export function newAttemptState(): GenerationAttemptState {
  return { row: null, lost: false, lostAt: 0, reconnects: 0 };
}

/** How long a loss makes the next open a reconnect, and the clock (a test passes its own). */
export interface GenerationAttemptOptions {
  lossMs?: number;
  now?: () => number;
}

/** The stages of a failure that means the server or the path to it is gone, not a bad request. */
const LOSS_STAGES = new Set(['resolving', 'tcp', 'tls', 'tunnel', 'connect', 'auth']);

/** Whether `error` says the connection is lost: a stage of the engine's failure table above. */
function isConnectionLoss(providerId: string, error: unknown): boolean {
  const failure = connectionFailureOf(providerId, error);
  return failure !== null && LOSS_STAGES.has(failure.stage);
}

/** The profile facts of an open's row. */
export type GenerationAttemptFacts = Omit<Parameters<typeof openAttemptOf>[0], 'reconnect'>;

/** A row in flight and the callers that joined it. */
interface RowRecord {
  connectionId: string;
  /** The owner's parent run. */
  parent: string | null;
  /** The owner's signal: its abort is a cancel, not a failure. */
  signal: AbortSignal | undefined;
  /** The callers that joined and have not ended. */
  joined: number;
  /** The owner's end, kept while a joined caller still opens; null before it. */
  owner: Failure | 'cancelled' | null;
  /** The first failure of a joined caller. */
  failure: Failure | null;
  /** The row ended. */
  settled: boolean;
}

/** A failed open: its error, the signal that tells an abort, and its parent run. */
interface Failure {
  error: unknown;
  signal: AbortSignal | undefined;
  parent: string | null;
}

/** A caller that opens under another caller's row (`join`). */
export interface JoinedAttempt {
  readonly row: ConnectionAttempt;
  readonly parent: string | null;
}

/** How a joined caller's open ended. */
export type JoinedOutcome =
  'opened' | 'cancelled' | { error: unknown; signal: AbortSignal | undefined };

export class GenerationAttempts {
  #log: Pick<ConnectionAttemptLog, 'begin'> | null;
  /** The profile, the owner and the joined callers of each row in flight. */
  #rows = new WeakMap<ConnectionAttempt, RowRecord>();
  /**
   * Per profile, the parent run of the last failed open, since a failed open can close its
   * generation.
   */
  #failed = new Map<string, string>();
  #lossMs: number;
  #now: () => number;

  /** With no `lossMs`, a loss lasts until an open works, as the generation ends at its idle time. */
  constructor(
    log: Pick<ConnectionAttemptLog, 'begin'> | null,
    options: GenerationAttemptOptions = {}
  ) {
    this.#log = log;
    this.#lossMs = options.lossMs ?? Number.POSITIVE_INFINITY;
    this.#now = options.now ?? Date.now;
  }

  /**
   * The row a new client begins, or `null` when one is in flight, nothing was lost, or this run
   * already failed.
   */
  start(
    state: GenerationAttemptState,
    online: boolean,
    facts: () => GenerationAttemptFacts,
    signal: AbortSignal | undefined
  ): ConnectionAttempt | null {
    if (state.lost && this.#now() - state.lostAt > this.#lossMs) {
      state.lost = false;
      state.reconnects = 0;
    }
    if (!this.#log || state.row || (online && !state.lost)) return null;
    const profile = facts();
    const parent = currentAttemptScope().parentOperationId;
    if (parent !== null && this.#failed.get(profile.connectionId) === parent) return null;
    const reconnect = state.lost ? ++state.reconnects : undefined;
    const row = this.#log.begin(openAttemptOf({ ...profile, reconnect }), signal);
    this.#rows.set(row, {
      connectionId: profile.connectionId,
      parent,
      signal,
      joined: 0,
      owner: null,
      failure: null,
      settled: false
    });
    state.row = row;
    return row;
  }

  /** Join the row in flight, if any; end with `leave`. */
  join(state: GenerationAttemptState): JoinedAttempt | null {
    const row = state.row;
    const record = row ? this.#rows.get(row) : undefined;
    if (!row || !record || record.settled) return null;
    record.joined++;
    return { row, parent: currentAttemptScope().parentOperationId };
  }

  /**
   * An opened client ends the row `success` at once. A failure waits for the owner, or ends the
   * row itself when the owner was stopped.
   */
  leave(state: GenerationAttemptState, joined: JoinedAttempt | null, outcome: JoinedOutcome): void {
    const record = joined ? this.#rows.get(joined.row) : undefined;
    if (!joined || !record || record.settled) return;
    record.joined--;
    if (outcome === 'opened') {
      this.#settle(state, joined.row, record, 'success');
      return;
    }
    if (outcome !== 'cancelled' && !joined.row.endsCancelled(outcome.error, outcome)) {
      record.failure ??= { ...outcome, parent: joined.parent };
    }
    this.#settleWhenDone(state, joined.row, record);
  }

  /** The loss is over. The end is not awaited, as in `cancel` and `fail`. */
  succeed(state: GenerationAttemptState, row: ConnectionAttempt | null): void {
    const record = row ? this.#rows.get(row) : undefined;
    if (!row || !record || record.settled) return;
    this.#settle(state, row, record, 'success');
  }

  /** Opened as the generation closed: `cancelled`, unless a joined caller opened or failed. */
  cancel(state: GenerationAttemptState, row: ConnectionAttempt | null): void {
    const record = row ? this.#rows.get(row) : undefined;
    if (!row || !record || record.settled) return;
    record.owner = 'cancelled';
    this.#settleWhenDone(state, row, record);
  }

  /** `error` with its stage, or `cancelled` for an abort; the loss stays. */
  fail(state: GenerationAttemptState, row: ConnectionAttempt | null, error: unknown): void {
    const record = row ? this.#rows.get(row) : undefined;
    if (!row || !record || record.settled) return;
    record.owner = row.endsCancelled(error, record)
      ? 'cancelled'
      : { error, signal: record.signal, parent: record.parent };
    this.#settleWhenDone(state, row, record);
  }

  /** No caller joins after the owner ends; the row ends once the joined callers end. */
  #settleWhenDone(state: GenerationAttemptState, row: ConnectionAttempt, record: RowRecord): void {
    if (record.owner === null) return;
    if (state.row === row) state.row = null;
    if (record.joined > 0) return;
    const failure = record.owner === 'cancelled' ? record.failure : record.owner;
    this.#settle(state, row, record, failure ?? 'cancelled');
  }

  #settle(
    state: GenerationAttemptState,
    row: ConnectionAttempt,
    record: RowRecord,
    end: 'success' | 'cancelled' | Failure
  ): void {
    record.settled = true;
    if (state.row === row) state.row = null;
    if (end === 'success') {
      state.lost = false;
      state.reconnects = 0;
      this.#failed.delete(record.connectionId);
      void row.succeed();
    } else if (end === 'cancelled') {
      void row.cancel();
    } else {
      if (end.parent) this.#failed.set(record.connectionId, end.parent);
      void row.fail(end.error, end);
    }
  }

  /** Run one client's open as the generation's row; `closing` makes it end `cancelled`. */
  async open<T>(
    state: GenerationAttemptState,
    online: boolean,
    facts: () => GenerationAttemptFacts,
    signal: AbortSignal | undefined,
    open: (steps: AttemptSteps) => Promise<T>,
    closing: () => boolean
  ): Promise<T> {
    const row = this.start(state, online, facts, signal);
    const joined = row ? null : this.join(state);
    let value: T;
    try {
      value = await open(row?.step ?? NO_STEPS);
    } catch (error) {
      if (row) this.fail(state, row, error);
      else if (joined) this.leave(state, joined, { error, signal });
      else if (online && !signal?.aborted && isConnectionLoss(facts().providerId, error)) {
        // A server lost under a live generation: this failed open is its reconnect row.
        this.lose(state);
        this.fail(state, this.start(state, online, facts, signal), error);
      }
      throw error;
    }
    if (closing()) {
      this.cancel(state, row);
      this.leave(state, joined, 'cancelled');
    } else {
      this.succeed(state, row);
      this.leave(state, joined, 'opened');
    }
    return value;
  }

  /** A client of the generation lost its connection: the next open is a reconnect. */
  lose(state: GenerationAttemptState): void {
    state.lost = true;
    state.lostAt = this.#now();
  }
}
