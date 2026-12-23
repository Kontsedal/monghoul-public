/**
 * The Redis console's save lane, owned by the window's command
 * owner beside the save lanes (`saveLanes.ts`), so a save outlives a suspended tab and the
 * window's close path drains it. It keeps the request lane's rules for the console's text and
 * database:
 *
 * - A text change waits 250 ms after the last change; a database change and `flush` send at once.
 * - One save at a time; a change made while one is in flight waits for it, and only the latest
 *   goes. A sent snapshot never changes.
 * - Each save names the revision it was based on (`redisTabs.saveConsole`). A conflict stops the
 *   lane and keeps the local text until the user picks the stored one or saves over it. A failure
 *   keeps it too, and the next change or flush sends it again.
 * - A record from elsewhere moves the base only while the lane holds nothing unsaved, so a save
 *   never silently replaces another window's text.
 *
 * Pure: no controller and no module state. The owner builds one a window; tests build one over a
 * fake writer.
 */
import { type ReadSignal, signal } from '@kontsedal/olas-core';
import { type LaneStatus, REQUEST_SAVE_DEBOUNCE_MS } from '../saveLanes';

/** What the console saves: its text, and its database index as text. */
export interface ConsoleSnapshot {
  text: string;
  database: string;
}

/** The stored console a save met, and its revision. */
export interface ConsoleConflict extends ConsoleSnapshot {
  requestRevision: number;
}

/** The answer of `redisTabs.saveConsole`. */
export type ConsoleSaveAnswer =
  | { status: 'saved'; requestRevision: number }
  | {
      status: 'conflict';
      code: 'REQUEST_CONFLICT';
      requestRevision: number;
      text: string;
      database: string;
    };

export interface ConsoleWriter {
  saveConsole(vars: {
    tabId: string;
    expectedRequestRevision: number;
    text: string;
    database: string;
  }): Promise<ConsoleSaveAnswer>;
}

export interface RedisConsoleLane {
  /** Queue the latest text and database; a database change goes at once. */
  submit(tabId: string, snapshot: ConsoleSnapshot): void;
  /** Resolves once the latest snapshot is saved; rejects on a failure or a conflict. */
  flush(tabId: string): Promise<void>;
  /** Flush every console; never rejects. The window's close path drains it. */
  flushAll(): Promise<void>;
  /** The lane holds nothing waiting, in flight or kept back. */
  settled(tabId: string): boolean;
  /** The revision of the last save this window knows, or `undefined` before any record. */
  base(tabId: string): number | undefined;
  /** The snapshot the base revision holds, as this window last saved or observed it. */
  saved(tabId: string): ConsoleSnapshot | undefined;
  /** The stored record holds `snapshot` at `revision`: the base moves while the lane is empty. */
  observe(tabId: string, revision: number, snapshot: ConsoleSnapshot): void;
  /** Whether a record at `revision` may replace the editor's text. */
  accepts(tabId: string, revision: number): boolean;
  status(tabId: string): ReadSignal<LaneStatus>;
  conflict(tabId: string): ReadSignal<ConsoleConflict | null>;
  /** Why the last save failed; `null` once a later save succeeds. */
  failure(tabId: string): ReadSignal<string | null>;
  /**
   * End a conflict. `theirs` takes the stored console and answers it, for the editor to load;
   * `mine` saves the local snapshot over the stored revision and answers `null`.
   */
  resolveConflict(tabId: string, choice: 'mine' | 'theirs'): ConsoleSnapshot | null;
  /** Forget a tab that left this window. */
  release(tabId: string): void;
}

interface Lane {
  base: number | undefined;
  saved: ConsoleSnapshot | undefined;
  /** The latest snapshot not yet handed over: it waits for the debounce. */
  waiting: ConsoleSnapshot | undefined;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** The snapshot handed over and not sent yet. */
  pending: ConsoleSnapshot | undefined;
  /** The snapshot that failed or met a conflict, kept so it is not lost. */
  unsaved: ConsoleSnapshot | undefined;
  running: Promise<void> | null;
  status: ReturnType<typeof signal<LaneStatus>>;
  conflict: ReturnType<typeof signal<ConsoleConflict | null>>;
  failure: ReturnType<typeof signal<string | null>>;
}

const same = (a: ConsoleSnapshot | undefined, b: ConsoleSnapshot | undefined) =>
  a !== undefined && b !== undefined && a.text === b.text && a.database === b.database;

export function createRedisConsoleLane(
  writer: ConsoleWriter,
  debounceMs = REQUEST_SAVE_DEBOUNCE_MS
): RedisConsoleLane {
  const lanes = new Map<string, Lane>();
  const laneOf = (tabId: string): Lane => {
    let lane = lanes.get(tabId);
    if (!lane) {
      lane = {
        base: undefined,
        saved: undefined,
        waiting: undefined,
        timer: undefined,
        pending: undefined,
        unsaved: undefined,
        running: null,
        status: signal<LaneStatus>('idle'),
        conflict: signal<ConsoleConflict | null>(null),
        failure: signal<string | null>(null)
      };
      lanes.set(tabId, lane);
    }
    return lane;
  };
  const holdsNothing = (lane: Lane) =>
    lane.waiting === undefined &&
    lane.running === null &&
    lane.pending === undefined &&
    lane.unsaved === undefined &&
    lane.status.peek() === 'idle';

  /** Send the pending snapshots one at a time until none is left, or one fails or conflicts. */
  const pump = (tabId: string, lane: Lane): Promise<void> => {
    if (lane.running) return lane.running;
    lane.running = (async () => {
      try {
        while (lane.pending !== undefined) {
          const snapshot = lane.pending;
          lane.pending = undefined;
          lane.status.set('saving');
          let answer: ConsoleSaveAnswer;
          try {
            answer = await writer.saveConsole({
              tabId,
              expectedRequestRevision: lane.base ?? 1,
              text: snapshot.text,
              database: snapshot.database
            });
          } catch (error) {
            lane.unsaved = lane.pending ?? snapshot;
            lane.pending = undefined;
            lane.failure.set(error instanceof Error ? error.message : String(error));
            lane.status.set('failed');
            return;
          }
          lane.failure.set(null);
          if (answer.status === 'conflict') {
            lane.unsaved = lane.pending ?? lane.waiting ?? snapshot;
            lane.pending = undefined;
            lane.waiting = undefined;
            if (lane.timer !== undefined) clearTimeout(lane.timer);
            lane.timer = undefined;
            const { status: _status, code: _code, ...stored } = answer;
            lane.conflict.set(stored);
            lane.status.set('conflict');
            return;
          }
          lane.base = answer.requestRevision;
          lane.saved = snapshot;
          lane.unsaved = undefined;
        }
        // A change typed while the save was in flight still waits for its timer.
        lane.status.set(lane.waiting === undefined ? 'idle' : 'saving');
      } finally {
        lane.running = null;
      }
    })();
    return lane.running;
  };

  /** Hand the waiting snapshot to the lane now: the debounce ended, or a flush asks. */
  const sendWaiting = (tabId: string, lane: Lane): void => {
    if (lane.timer !== undefined) clearTimeout(lane.timer);
    lane.timer = undefined;
    if (lane.waiting === undefined || lane.status.peek() === 'conflict') return;
    lane.pending = lane.waiting;
    lane.waiting = undefined;
    void pump(tabId, lane);
  };

  const flush = async (tabId: string): Promise<void> => {
    const lane = laneOf(tabId);
    if (
      lane.status.peek() === 'failed' &&
      lane.unsaved !== undefined &&
      lane.waiting === undefined
    ) {
      lane.waiting = lane.unsaved;
      lane.unsaved = undefined;
      lane.status.set('saving');
    }
    sendWaiting(tabId, lane);
    while (lane.running) await lane.running;
    const status = lane.status.peek();
    if (status === 'failed') throw new Error('The console could not be saved');
    if (status === 'conflict') {
      throw new Error('The console was saved from elsewhere while you edited it');
    }
  };

  return {
    submit(tabId, snapshot) {
      const lane = laneOf(tabId);
      const last = lane.waiting ?? lane.pending ?? lane.unsaved ?? lane.saved;
      if (same(last, snapshot)) return;
      if (lane.status.peek() === 'conflict') {
        // The lane stops at a conflict: the newest local snapshot is what the user may keep.
        lane.unsaved = snapshot;
        return;
      }
      const databaseChanged = last !== undefined && last.database !== snapshot.database;
      lane.waiting = snapshot;
      if (lane.status.peek() === 'idle' || lane.status.peek() === 'failed') {
        lane.status.set('saving');
      }
      if (lane.timer !== undefined) clearTimeout(lane.timer);
      if (databaseChanged) {
        sendWaiting(tabId, lane);
        return;
      }
      lane.timer = setTimeout(() => sendWaiting(tabId, lane), debounceMs);
    },
    flush,
    async flushAll() {
      await Promise.all([...lanes.keys()].map((tabId) => flush(tabId).catch(() => {})));
    },
    settled: (tabId) => holdsNothing(laneOf(tabId)),
    base: (tabId) => lanes.get(tabId)?.base,
    saved: (tabId) => lanes.get(tabId)?.saved,
    observe(tabId, revision, snapshot) {
      const lane = laneOf(tabId);
      if (!holdsNothing(lane)) return;
      if (lane.base !== undefined && revision < lane.base) return;
      lane.base = revision;
      lane.saved = snapshot;
    },
    accepts(tabId, revision) {
      const lane = lanes.get(tabId);
      if (!lane) return true;
      return holdsNothing(lane) && (lane.base === undefined || revision >= lane.base);
    },
    status: (tabId) => laneOf(tabId).status,
    conflict: (tabId) => laneOf(tabId).conflict,
    failure: (tabId) => laneOf(tabId).failure,
    resolveConflict(tabId, choice) {
      const lane = laneOf(tabId);
      const conflict = lane.conflict.peek();
      if (!conflict) return null;
      lane.conflict.set(null);
      lane.base = conflict.requestRevision;
      const { requestRevision: _revision, ...stored } = conflict;
      if (choice === 'theirs') {
        lane.unsaved = undefined;
        lane.saved = stored;
        lane.status.set('idle');
        return stored;
      }
      const local = lane.unsaved;
      lane.unsaved = undefined;
      lane.saved = stored;
      lane.status.set('idle');
      if (local !== undefined && !same(local, stored)) {
        lane.waiting = local;
        lane.status.set('saving');
        sendWaiting(tabId, lane);
      }
      return null;
    },
    release(tabId) {
      const lane = lanes.get(tabId);
      if (lane?.timer !== undefined) clearTimeout(lane.timer);
      lanes.delete(tabId);
    }
  };
}
