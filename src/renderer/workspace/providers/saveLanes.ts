/**
 * A window's save lanes, one per tab and kind. A lane sends one snapshot at a time and coalesces
 * the rest; `flush(tabId)` resolves when all saved and rejects on failure or conflict. The code
 * lane sends its base revision, so another window's text is never silently replaced. A SQL
 * request lane debounces 250 ms.
 */
import { type ReadSignal, signal } from '@kontsedal/olas-core';
import type { ProviderRequestSave } from '@shared/providers/providerTab';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import type { BuilderStage, SetCodeResult } from '@shared/types';

/** How long a draft's request waits after the last change before it is sent. */
export const REQUEST_SAVE_DEBOUNCE_MS = 250;

export type LaneStatus = 'idle' | 'saving' | 'failed' | 'conflict';

/** The stored text a code save met, and its revision. */
export interface CodeConflict {
  revision: number;
  code: string;
}

/** The stored request a draft's save met, and its revision. */
export interface RequestConflict {
  requestRevision: number;
  request: SqlRequest;
}

/** The sidecar writes the lanes send through. */
export interface LaneWriters {
  setCode(vars: { id: string; code: string; expectedRevision: number }): Promise<SetCodeResult>;
  setContent(vars: { id: string; content: string }): Promise<unknown>;
  setBuilderState(vars: {
    id: string;
    builderStages: BuilderStage[];
    builderCollectionName: string;
  }): Promise<unknown>;
  /** `providerTabs.updateRequest`. */
  setRequest(vars: {
    tabId: string;
    expectedRequestRevision: number;
    request: SqlRequest;
    connectionId?: string;
  }): Promise<ProviderRequestSave>;
}

export interface BuilderSnapshot {
  builderStages: BuilderStage[];
  builderCollectionName: string;
}

export interface SaveLanes {
  /** Queue the latest code of `tabId`. */
  submitCode(tabId: string, code: string): void;
  /** Queue the latest markdown content of `tabId`. */
  submitContent(tabId: string, content: string): void;
  /** Queue the latest builder state of `tabId`. */
  submitBuilder(tabId: string, state: BuilderSnapshot): void;
  /** A non-snapshot write that `flush` waits for. */
  track(tabId: string, work: Promise<unknown>): void;
  /** Forget a tab that left this window. */
  release(tabId: string): void;
  /** A failed lane retries first. */
  flush(tabId: string): Promise<void>;
  /** Flush every tab's lanes; never rejects. The window's close path drains it. */
  flushAll(): Promise<void>;
  /** Becomes the code lane's base only when nothing is unsaved. */
  observeCode(tabId: string, revision: number): void;
  /** Only with nothing unsaved and a record not older than the lane's base. */
  acceptsRecord(tabId: string, revision: number): boolean;
  /** The last markdown text submitted for `tabId` in this window, saved or not. */
  latestContent(tabId: string): string | undefined;
  codeStatus(tabId: string): ReadSignal<LaneStatus>;
  codeConflict(tabId: string): ReadSignal<CodeConflict | null>;
  /** Why the last code save failed; `null` once a later save succeeds. */
  codeFailure(tabId: string): ReadSignal<string | null>;
  /** Why the last markdown save failed; `null` once a later save succeeds. */
  contentFailure(tabId: string): ReadSignal<string | null>;
  /** Why the last builder save failed; `null` once a later save succeeds. */
  builderFailure(tabId: string): ReadSignal<string | null>;
  /** Tabs with a failed lane and the reason, for the strip's mark. */
  unsaved: ReadSignal<ReadonlyMap<string, string>>;
  /** Counts saved-to-unsaved transitions, so a view toasts once per episode. */
  unsavedEpisode(tabId: string): ReadSignal<number>;
  /** `mine` saves local text over the stored revision; `theirs` returns the stored text. */
  resolveConflict(tabId: string, choice: 'mine' | 'theirs'): string | null;
  /** Debounced 250 ms; with `connectionId`, a move sent at once and kept until saved. */
  submitRequest(tabId: string, request: SqlRequest, connectionId?: string): void;
  /** The connection of a move not saved yet, or `undefined`. */
  requestMove(tabId: string): string | undefined;
  /** `observeCode` for a draft's `requestRevision`. */
  observeRequest(tabId: string, revision: number, request?: SqlRequest): void;
  /** Its newest edit, else the last record taken; an approval binds it. */
  shownRequest(tabId: string): SqlRequest | undefined;
  /** As `acceptsRecord`, for a draft's request. */
  acceptsRequestRecord(tabId: string, revision: number): boolean;
  requestStatus(tabId: string): ReadSignal<LaneStatus>;
  /** `undefined` until the lane saw one; then the record's revision is the saved one. */
  requestBase(tabId: string): number | undefined;
  /** The request lane has nothing waiting, in flight or kept back: the saved request is local. */
  requestSettled(tabId: string): boolean;
  requestConflict(tabId: string): ReadSignal<RequestConflict | null>;
  /** Why the last request save failed; `null` once a later save succeeds. */
  requestFailure(tabId: string): ReadSignal<string | null>;
  /** `theirs` (default) takes the stored revision; `mine` saves the local request and move. */
  resolveRequestConflict(
    tabId: string,
    choice?: 'mine' | 'theirs'
  ): {
    stored: SqlRequest;
    local: SqlRequest | undefined;
    /** The move the conflict kept; `theirs` drops it from the lane. */
    move: string | undefined;
  } | null;
}

/** What one send answers: done, or a conflict that stops the lane. */
type SendOutcome<C = CodeConflict> = { kind: 'saved' } | { kind: 'conflict'; conflict: C };

interface Lane<T> {
  status: ReturnType<typeof signal<LaneStatus>>;
  /** Why the last save failed; `null` once a later save succeeds. */
  failure: ReturnType<typeof signal<string | null>>;
  /** The latest snapshot not yet sent; `undefined` when there is none. */
  pending: T | undefined;
  /** The snapshot that failed or met a conflict, kept so it is not lost. */
  unsaved: T | undefined;
  running: Promise<void> | null;
}

function createLane<T>(): Lane<T> {
  return {
    status: signal<LaneStatus>('idle'),
    failure: signal<string | null>(null),
    pending: undefined,
    unsaved: undefined,
    running: null
  };
}

/** Send the lane's snapshots one at a time until none is pending, or one fails or conflicts. */
function pump<T, C = CodeConflict>(
  lane: Lane<T>,
  send: (snapshot: T) => Promise<SendOutcome<C>>,
  onConflict: (conflict: C) => void,
  onFailure: (message: string | null) => void = () => {}
): Promise<void> {
  if (lane.running) return lane.running;
  lane.running = (async () => {
    try {
      while (lane.pending !== undefined) {
        const snapshot = lane.pending;
        lane.pending = undefined;
        lane.status.set('saving');
        let outcome: SendOutcome<C>;
        try {
          outcome = await send(snapshot);
        } catch (error) {
          lane.unsaved = lane.pending ?? snapshot;
          lane.pending = undefined;
          onFailure(error instanceof Error ? error.message : String(error));
          lane.status.set('failed');
          return;
        }
        onFailure(null);
        if (outcome.kind === 'conflict') {
          lane.unsaved = lane.pending ?? snapshot;
          lane.pending = undefined;
          onConflict(outcome.conflict);
          lane.status.set('conflict');
          return;
        }
        lane.unsaved = undefined;
      }
      lane.status.set('idle');
    } finally {
      lane.running = null;
    }
  })();
  return lane.running;
}

/** Wait for `lane` to drain; reject when it ends failed or in conflict. */
async function settle<T, C = CodeConflict>(
  lane: Lane<T>,
  send: (snapshot: T) => Promise<SendOutcome<C>>,
  onConflict: (conflict: C) => void,
  label: string,
  onFailure?: (message: string | null) => void
): Promise<void> {
  if (lane.status.peek() === 'failed' && lane.unsaved !== undefined && lane.pending === undefined) {
    lane.pending = lane.unsaved;
  }
  if (lane.status.peek() !== 'conflict' && lane.pending !== undefined) {
    void pump(lane, send, onConflict, onFailure);
  }
  while (lane.running) await lane.running;
  const status = lane.status.peek();
  if (status === 'failed') throw new Error(`The ${label} could not be saved`);
  if (status === 'conflict')
    throw new Error(`The ${label} was saved from elsewhere while you edited it`);
}

/** The lane has nothing in flight, nothing waiting, nothing kept back and no open choice. */
function holdsNothing(lane: Lane<unknown>): boolean {
  return (
    lane.running === null &&
    lane.pending === undefined &&
    lane.unsaved === undefined &&
    lane.status.peek() === 'idle'
  );
}

interface CodeLane extends Lane<string> {
  base: number;
  conflict: ReturnType<typeof signal<CodeConflict | null>>;
}

interface RequestLane extends Lane<SqlRequest> {
  base: number;
  /** The latest request not yet handed to the lane: it waits for the debounce. */
  waiting: SqlRequest | undefined;
  timer: ReturnType<typeof setTimeout> | undefined;
  conflict: ReturnType<typeof signal<RequestConflict | null>>;
  /** Why no save can succeed: the server knows no such tab or connection. */
  gone: string | null;
  /** A move to this connection, sent with each request until one is saved. */
  move: string | undefined;
  /** The request the window shows (`shownRequest`). */
  shown: SqlRequest | undefined;
}

/** The request lanes' part of `SaveLanes`, and what the calls over every kind of lane need. */
interface RequestLanes
  extends Pick<
    SaveLanes,
    | 'submitRequest'
    | 'requestMove'
    | 'observeRequest'
    | 'shownRequest'
    | 'acceptsRequestRecord'
    | 'requestStatus'
    | 'requestBase'
    | 'requestSettled'
    | 'requestConflict'
    | 'requestFailure'
    | 'resolveRequestConflict'
  > {
  /** Forget the tab's lane and its timer. */
  release(tabId: string): void;
  /** Send the waiting request now and wait for the lane; `undefined` for a tab with no lane. */
  settle(tabId: string): Promise<void> | undefined;
  tabIds(): Iterable<string>;
}

/** The lanes of the SQL drafts' requests: debounced, and able to carry a move to a connection. */
function createRequestLanes(writers: Pick<LaneWriters, 'setRequest'>): RequestLanes {
  const requests = new Map<string, RequestLane>();
  const requestLane = (tabId: string): RequestLane => {
    let lane = requests.get(tabId);
    if (!lane) {
      lane = {
        ...createLane<SqlRequest>(),
        base: 0,
        waiting: undefined,
        timer: undefined,
        conflict: signal<RequestConflict | null>(null),
        gone: null,
        move: undefined,
        shown: undefined
      };
      requests.set(tabId, lane);
    }
    return lane;
  };
  const sendRequest =
    (tabId: string) =>
    async (request: SqlRequest): Promise<SendOutcome<RequestConflict>> => {
      const lane = requestLane(tabId);
      const move = lane.move;
      let answer: ProviderRequestSave;
      try {
        answer = await writers.setRequest({
          tabId,
          expectedRequestRevision: lane.base,
          request,
          ...(move === undefined ? {} : { connectionId: move })
        });
      } catch (error) {
        const notFound = (error as { data?: { code?: string } } | null)?.data?.code === 'NOT_FOUND';
        // A move's connection is gone: the move goes, the request stays for the next send, and the
        // failure says why.
        if (notFound && move !== undefined) {
          if (lane.move === move) lane.move = undefined;
          throw error;
        }
        // The tab or its connection is gone: no save can succeed, so the lane drops the request
        // and a close can leave. The reason stays in `failure`.
        if (!notFound) throw error;
        lane.gone = error instanceof Error ? error.message : String(error);
        return { kind: 'saved' };
      }
      if (answer.status === 'conflict') {
        return {
          kind: 'conflict',
          conflict: { requestRevision: answer.requestRevision, request: answer.request }
        };
      }
      lane.base = answer.requestRevision;
      if (lane.move === move) lane.move = undefined;
      return { kind: 'saved' };
    };
  /** A conflict stops the lane; a change still debouncing becomes the kept request. */
  const onRequestConflict = (tabId: string) => (conflict: RequestConflict) => {
    const lane = requestLane(tabId);
    if (lane.timer !== undefined) clearTimeout(lane.timer);
    lane.timer = undefined;
    if (lane.waiting !== undefined) lane.unsaved = lane.waiting;
    lane.waiting = undefined;
    lane.conflict.set(conflict);
  };
  const onRequestFailure = (tabId: string) => (message: string | null) => {
    const lane = requestLane(tabId);
    lane.failure.set(message ?? lane.gone);
  };
  /** Hand the waiting request to the lane now: the debounce ended, or a flush asks. */
  const sendWaiting = (tabId: string, lane: RequestLane): void => {
    if (lane.timer !== undefined) clearTimeout(lane.timer);
    lane.timer = undefined;
    if (lane.waiting === undefined) return;
    lane.pending = lane.waiting;
    lane.waiting = undefined;
    void pump(lane, sendRequest(tabId), onRequestConflict(tabId), onRequestFailure(tabId)).then(
      () => {
        // A change typed while the save was in flight still waits for its timer: not saved yet.
        if (lane.waiting !== undefined && lane.status.peek() === 'idle') lane.status.set('saving');
      }
    );
  };
  const requestHoldsNothing = (lane: RequestLane) =>
    lane.waiting === undefined && holdsNothing(lane);

  return {
    release(tabId) {
      const draft = requests.get(tabId);
      if (draft?.timer !== undefined) clearTimeout(draft.timer);
      requests.delete(tabId);
    },
    settle(tabId) {
      const lane = requests.get(tabId);
      if (!lane) return undefined;
      sendWaiting(tabId, lane);
      return settle(
        lane,
        sendRequest(tabId),
        onRequestConflict(tabId),
        'query',
        onRequestFailure(tabId)
      );
    },
    tabIds: () => requests.keys(),
    submitRequest(tabId, request, connectionId) {
      const lane = requestLane(tabId);
      lane.shown = request;
      if (connectionId !== undefined) lane.move = connectionId;
      if (lane.status.peek() === 'conflict') {
        // The lane waits for the user's choice; the newest request is what a new tab takes.
        lane.unsaved = request;
        return;
      }
      lane.waiting = request;
      lane.status.set('saving');
      if (lane.timer !== undefined) clearTimeout(lane.timer);
      // A move does not wait: the toolbar already shows the new connection.
      if (connectionId !== undefined) sendWaiting(tabId, lane);
      else lane.timer = setTimeout(() => sendWaiting(tabId, lane), REQUEST_SAVE_DEBOUNCE_MS);
    },
    requestMove: (tabId) => requests.get(tabId)?.move,
    observeRequest(tabId, revision, request) {
      const lane = requestLane(tabId);
      if (request !== undefined) lane.shown = request;
      if (requestHoldsNothing(lane) && revision > lane.base) lane.base = revision;
    },
    shownRequest: (tabId) => requests.get(tabId)?.shown,
    acceptsRequestRecord(tabId, revision) {
      const lane = requests.get(tabId);
      if (!lane) return true;
      return requestHoldsNothing(lane) && revision >= lane.base;
    },
    requestStatus: (tabId) => requestLane(tabId).status,
    requestBase(tabId) {
      const base = requests.get(tabId)?.base ?? 0;
      return base > 0 ? base : undefined;
    },
    requestSettled(tabId) {
      const lane = requests.get(tabId);
      return lane === undefined || requestHoldsNothing(lane);
    },
    requestConflict: (tabId) => requestLane(tabId).conflict,
    requestFailure: (tabId) => requestLane(tabId).failure,
    resolveRequestConflict(tabId, choice = 'theirs') {
      const lane = requestLane(tabId);
      const conflict = lane.conflict.peek();
      if (!conflict) return null;
      const local = lane.unsaved;
      const move = lane.move;
      lane.base = conflict.requestRevision;
      lane.unsaved = undefined;
      lane.pending = undefined;
      lane.conflict.set(null);
      lane.status.set('idle');
      lane.shown = choice === 'mine' && local !== undefined ? local : conflict.request;
      if (choice === 'mine') {
        // The local request goes over the stored revision at once, with the move it kept.
        if (local !== undefined) {
          lane.waiting = local;
          lane.status.set('saving');
          sendWaiting(tabId, lane);
        }
      } else lane.move = undefined;
      return { stored: conflict.request, local, move };
    }
  };
}

export function createSaveLanes(writers: LaneWriters): SaveLanes {
  const {
    release: releaseRequest,
    settle: settleRequest,
    tabIds: requestTabIds,
    ...requestLanes
  } = createRequestLanes(writers);
  const code = new Map<string, CodeLane>();
  const content = new Map<string, Lane<string>>();
  const latestContent = new Map<string, string>();
  const builder = new Map<string, Lane<BuilderSnapshot>>();
  const tracked = new Map<string, Set<Promise<unknown>>>();
  const unsaved = signal<ReadonlyMap<string, string>>(new Map());
  const episodes = new Map<string, ReturnType<typeof signal<number>>>();
  const episodeOf = (tabId: string) => {
    let episode = episodes.get(tabId);
    if (!episode) {
      episode = signal(0);
      episodes.set(tabId, episode);
    }
    return episode;
  };
  /** Write the tab's entry of `unsaved` from its lanes, and count a new episode. */
  const refreshUnsaved = (tabId: string): void => {
    const reason =
      code.get(tabId)?.failure.peek() ??
      content.get(tabId)?.failure.peek() ??
      builder.get(tabId)?.failure.peek() ??
      null;
    const before = unsaved.peek();
    if (reason === null) {
      if (!before.has(tabId)) return;
      const next = new Map(before);
      next.delete(tabId);
      unsaved.set(next);
      return;
    }
    if (before.get(tabId) === reason) return;
    const next = new Map(before);
    next.set(tabId, reason);
    unsaved.set(next);
    if (!before.has(tabId)) episodeOf(tabId).set(episodeOf(tabId).peek() + 1);
  };
  /** Wait for the tracked writes of `tabId`, those added meanwhile too. */
  const settleTracked = async (tabId: string): Promise<void> => {
    const set = tracked.get(tabId);
    while (set && set.size > 0) await Promise.all([...set]);
  };

  const codeLane = (tabId: string): CodeLane => {
    let lane = code.get(tabId);
    if (!lane) {
      lane = {
        ...createLane<string>(),
        base: 0,
        conflict: signal<CodeConflict | null>(null)
      };
      code.set(tabId, lane);
    }
    return lane;
  };
  const laneOf = <T>(map: Map<string, Lane<T>>, tabId: string): Lane<T> => {
    let lane = map.get(tabId);
    if (!lane) {
      lane = createLane<T>();
      map.set(tabId, lane);
    }
    return lane;
  };

  const sendCode =
    (tabId: string) =>
    async (text: string): Promise<SendOutcome> => {
      const lane = codeLane(tabId);
      const answer = await writers.setCode({ id: tabId, code: text, expectedRevision: lane.base });
      if (answer?.status === 'conflict') {
        return { kind: 'conflict', conflict: { revision: answer.revision, code: answer.code } };
      }
      // `missing` (the tab is gone, or is not a query tab) has nothing to keep.
      if (answer?.status === 'saved') lane.base = answer.revision;
      return { kind: 'saved' };
    };
  const onCodeConflict = (tabId: string) => (conflict: CodeConflict) =>
    codeLane(tabId).conflict.set(conflict);
  const onCodeFailure = (tabId: string) => (message: string | null) => {
    codeLane(tabId).failure.set(message);
    refreshUnsaved(tabId);
  };
  const noConflict = () => {};
  /** The failure of a markdown or builder lane, kept on the lane. */
  const onLaneFailure =
    <T>(tabId: string, lane: Lane<T>) =>
    (message: string | null) => {
      lane.failure.set(message);
      refreshUnsaved(tabId);
    };
  const sendContent =
    (tabId: string) =>
    async (text: string): Promise<SendOutcome> => {
      await writers.setContent({ id: tabId, content: text });
      return { kind: 'saved' };
    };
  const sendBuilder =
    (tabId: string) =>
    async (state: BuilderSnapshot): Promise<SendOutcome> => {
      await writers.setBuilderState({ id: tabId, ...state });
      return { kind: 'saved' };
    };

  return {
    submitCode(tabId, text) {
      const lane = codeLane(tabId);
      if (lane.status.peek() === 'conflict') {
        // The lane waits for the user's choice; the newest text is what "Use mine" saves.
        lane.unsaved = text;
        return;
      }
      lane.pending = text;
      void pump(lane, sendCode(tabId), onCodeConflict(tabId), onCodeFailure(tabId));
    },
    submitContent(tabId, text) {
      latestContent.set(tabId, text);
      const lane = laneOf(content, tabId);
      lane.pending = text;
      void pump(lane, sendContent(tabId), noConflict, onLaneFailure(tabId, lane));
    },
    submitBuilder(tabId, state) {
      const lane = laneOf(builder, tabId);
      lane.pending = state;
      void pump(lane, sendBuilder(tabId), noConflict, onLaneFailure(tabId, lane));
    },
    release(tabId) {
      releaseRequest(tabId);
      code.delete(tabId);
      content.delete(tabId);
      latestContent.delete(tabId);
      builder.delete(tabId);
      tracked.delete(tabId);
      refreshUnsaved(tabId);
      episodes.delete(tabId);
    },
    track(tabId, work) {
      let set = tracked.get(tabId);
      if (!set) {
        set = new Set();
        tracked.set(tabId, set);
      }
      const settled = work.then(
        () => undefined,
        () => undefined
      );
      set.add(settled);
      void settled.then(() => set.delete(settled));
    },
    async flush(tabId) {
      const waits: Promise<void>[] = [settleTracked(tabId)];
      const c = code.get(tabId);
      if (c)
        waits.push(
          settle(c, sendCode(tabId), onCodeConflict(tabId), 'query', onCodeFailure(tabId))
        );
      const m = content.get(tabId);
      if (m) waits.push(settle(m, sendContent(tabId), noConflict, 'text', onLaneFailure(tabId, m)));
      const b = builder.get(tabId);
      if (b)
        waits.push(settle(b, sendBuilder(tabId), noConflict, 'pipeline', onLaneFailure(tabId, b)));
      const request = settleRequest(tabId);
      if (request) waits.push(request);
      await Promise.all(waits);
    },
    async flushAll() {
      const tabs = new Set([
        ...code.keys(),
        ...content.keys(),
        ...builder.keys(),
        ...requestTabIds()
      ]);
      await Promise.all([...tabs].map((tabId) => this.flush(tabId).catch(() => undefined)));
    },
    observeCode(tabId, revision) {
      const lane = codeLane(tabId);
      if (holdsNothing(lane) && revision > lane.base) lane.base = revision;
    },
    acceptsRecord(tabId, revision) {
      const lane = code.get(tabId);
      if (!lane) return true;
      return holdsNothing(lane) && revision >= lane.base;
    },
    latestContent: (tabId) => latestContent.get(tabId),
    codeStatus: (tabId) => codeLane(tabId).status,
    codeConflict: (tabId) => codeLane(tabId).conflict,
    codeFailure: (tabId) => codeLane(tabId).failure,
    contentFailure: (tabId) => laneOf(content, tabId).failure,
    builderFailure: (tabId) => laneOf(builder, tabId).failure,
    unsaved,
    unsavedEpisode: (tabId) => episodeOf(tabId),
    resolveConflict(tabId, choice) {
      const lane = codeLane(tabId);
      const conflict = lane.conflict.peek();
      if (!conflict) return null;
      lane.base = conflict.revision;
      lane.conflict.set(null);
      lane.status.set('idle');
      if (choice === 'theirs') {
        lane.unsaved = undefined;
        lane.pending = undefined;
        return conflict.code;
      }
      const mine = lane.unsaved;
      lane.unsaved = undefined;
      if (mine !== undefined) {
        lane.pending = mine;
        void pump(lane, sendCode(tabId), onCodeConflict(tabId), onCodeFailure(tabId));
      }
      return null;
    },
    ...requestLanes
  };
}
