/**
 * The tRPC client the integration root gets as `deps.trpc`.
 *
 * Same links and the same `@shared/transformer` as `src/renderer/platform/client.ts`,
 * so requests are serialized exactly as the app serializes them — that is the
 * point of going over HTTP instead of calling the router in-process: a
 * transformer bug (Date, ObjectId, Long) is invisible to a caller-based test.
 *
 * The split link is here because the tree DOES subscribe: the sidecar's SSE stream lives
 * outside React, in `data/serverPush/serverPush.controller.ts`, which is
 * what makes a query's result, a connection's status and every tree refresh
 * observable from a headless root. The subscription goes through the app's own link, which
 * sends the token in the `Authorization` header as every other call does. The sidecar refuses a
 * token in the URL, so the suite proves the path the app runs.
 */
import type { TrpcClient } from '@renderer/platform/deps';
import { appLinks } from '@renderer/platform/trpcLinks';
import type { AppRouter } from '@shared/appRouter';
import { createTRPCProxyClient, TRPCClientError, type TRPCLink } from '@trpc/client';
import { observable, type Unsubscribable } from '@trpc/server/observable';

/**
 * The fault-injection seam (`BRANCHES.md` → **F**): make one procedure reject — or answer with
 * a value no server produces, or not answer *yet* (`holdNext`, the loading-window handle).
 *
 * Most error branches need no such thing — an unknown connection id or an unparseable query
 * creates the real condition, which is mechanism E and always preferable. This is for the
 * residue, and the residue is real: `tab.execute` rejecting is not the same as a query
 * returning an error result (an invalid query does the latter), so the toolbar's
 * `Failed to execute query` toast has no cheap real trigger at all.
 *
 * It stays a **link**, not a fake client: everything not explicitly failed goes over real HTTP
 * to the real sidecar with the real transformer. So a test that injects one fault still tests
 * the real client for every other call.
 */
/**
 * The handle `holdNext` returns — one parked call, and the two ways it can end.
 *
 * `settled` is the honest `await` after a decision: it resolves when the held call has
 * actually finished (released and answered by the sidecar, failed, or abandoned because the
 * caller unsubscribed), which a `release()` alone does not tell you.
 */
export interface TrpcHold {
  /** Send it: the REAL request leaves for the sidecar now, and the caller gets its answer. */
  release(): void;
  /** Reject it instead, exactly as `failNext` would have — nothing goes over the wire. */
  fail(error?: Error): void;
  /** Resolves once the held call has settled, whichever way. */
  settled: Promise<void>;
}

export interface TrpcFaults {
  /** Fail the NEXT call to `path` (e.g. `'tab.execute'`). Queued per path, FIFO. */
  failNext(path: string, error?: Error): void;
  /** Fail EVERY call to `path` until `clear()`. */
  failAlways(path: string, error?: Error): void;
  /**
   * Answer the NEXT call to `path` with `value` instead of asking the server. Queued FIFO,
   * so a sequence of substitutions drives a sequence of polls.
   *
   * **The last resort of last resorts, and it needs a reason in the test.** A substituted
   * response is not the sidecar's, so the case stops testing the contract for that call —
   * which is the whole point of this layer. It exists for one class only: a branch on a
   * value a real server will not produce on demand. The standing examples are the cluster
   * monitor's health thresholds (cache >90%, connections >80%, replica lag >30s, lock queue
   * >5) and the `wiredTiger === null` path, none of which a healthy standalone can be made to
   * report. Anything a fixture can arrange belongs in the fixture.
   */
  answerNext(path: string, value: unknown): void;
  /** Answer EVERY call to `path` with `value` until `clear()`. Same warning as above. */
  answerAlways(path: string, value: unknown): void;
  /**
   * Hold the NEXT call to `path` open: it is observed, and then nothing at all happens until
   * the test decides. Queued FIFO per path and one-shot, like `failNext`.
   *
   * **This is the seam's answer to a loading WINDOW**, which is otherwise unpinnable at this
   * layer. A root's olas cache outlives every case in a file (`BRANCHES.md` → trap 27), so a
   * query's cold-fetch
   * arm exists once per process and closes in single-digit milliseconds — no assertion can be
   * scheduled inside it, and `waitFor` polls at 20ms. Holding the call makes that window as
   * long as the test needs.
   *
   * Unlike `answerNext`, it does not cost the case its contract: the hold moves **when** the
   * call happens, never what it answers. The request has not gone out while the hold stands
   * (this link is ahead of the batch link, so a held op never reaches it), `release()` is what
   * sends it, and the caller then settles on the sidecar's own reply. `fail(err)` rejects it
   * with nothing on the wire, the way `failNext` does.
   *
   * A fault or a substitution armed for the same path answers first and leaves the hold armed
   * for the call after it — combine the two through the handle's own `fail()` instead.
   */
  holdNext(path: string): TrpcHold;
  /**
   * Drop every armed fault, substitution and hold — and RELEASE any call already parked, so a
   * hold a case forgot cannot wedge the next one.
   */
  clear(): void;
  /**
   * Every operation the link saw, in order. Useful in the other direction: proving a
   * validation branch returned BEFORE reaching the wire.
   */
  observed: { path: string; type: string; input?: unknown }[];
}

/**
 * A failed procedure as the sidecar sends it: what a thrown error that is not a `TRPCError`
 * looks like on the wire. `TRPCClientError.from` reads this shape as a server response and puts
 * `data` on the client error, as it does in the app. A plain `Error` handed to `failNext` keeps
 * its message and gets no `data`, so it drives a path the app never takes. `failNext` is typed
 * for an `Error`, so the cast is what lets the wire shape through.
 */
export function serverErrorResponse(message: string): Error {
  return {
    error: { code: -32603, message, data: { code: 'INTERNAL_SERVER_ERROR', httpStatus: 500 } }
  } as unknown as Error;
}

type HoldDecision = { kind: 'release' } | { kind: 'fail'; error: Error };

/**
 * The shared half of a `holdNext` — the handle writes `decision`, the link installs `deliver`,
 * and whichever of the two comes second is what actually moves the call. That indirection is
 * the whole trick: a test may release a hold before its call has even arrived (the call then
 * passes straight through), or long after (the parked call resumes).
 */
interface HoldRecord {
  decision: HoldDecision | null;
  deliver: ((decision: HoldDecision) => void) | null;
  /** Resolves the handle's `settled`. */
  finish: () => void;
}

interface FaultState {
  next: Map<string, Error[]>;
  always: Map<string, Error>;
  answerNext: Map<string, unknown[]>;
  answerAlways: Map<string, unknown>;
  holds: Map<string, HoldRecord[]>;
  /** The holds a call is currently parked on — what `clear()` has to let go. */
  parked: Set<HoldRecord>;
  observed: { path: string; type: string; input?: unknown }[];
}

/** One decision per hold, wherever it comes from — the handle, or `clear()`. */
function decideHold(record: HoldRecord, decision: HoldDecision): void {
  if (record.decision) return;
  record.decision = decision;
  record.deliver?.(decision);
}

export function createTrpcFaults(): TrpcFaults & { readonly state: FaultState } {
  const state: FaultState = {
    next: new Map(),
    always: new Map(),
    answerNext: new Map(),
    answerAlways: new Map(),
    holds: new Map(),
    parked: new Set(),
    observed: []
  };
  const defaultError = (path: string) => new Error(`injected fault: ${path}`);
  const enqueue = <T>(map: Map<string, T[]>, path: string, value: T) => {
    const queue = map.get(path) ?? [];
    queue.push(value);
    map.set(path, queue);
  };
  return {
    state,
    observed: state.observed,
    failNext: (path, error) => enqueue(state.next, path, error ?? defaultError(path)),
    failAlways: (path, error) => state.always.set(path, error ?? defaultError(path)),
    answerNext: (path, value) => enqueue(state.answerNext, path, value),
    answerAlways: (path, value) => state.answerAlways.set(path, value),
    holdNext: (path) => {
      let finish!: () => void;
      const settled = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const record: HoldRecord = { decision: null, deliver: null, finish };
      enqueue(state.holds, path, record);
      return {
        release: () => decideHold(record, { kind: 'release' }),
        fail: (error) => decideHold(record, { kind: 'fail', error: error ?? defaultError(path) }),
        settled
      };
    },
    clear: () => {
      state.next.clear();
      state.always.clear();
      state.answerNext.clear();
      state.answerAlways.clear();
      state.holds.clear();
      // A parked call is no longer in the arming queue, so clearing the queues does not reach
      // it — and a caller left pending for the rest of the file is the worst failure this seam
      // could produce. Let it go to the sidecar instead.
      for (const record of [...state.parked]) decideHold(record, { kind: 'release' });
    }
  };
}

/** The armed error for `path`, consuming a one-shot if there is one. */
function takeFault(state: FaultState, path: string): Error | undefined {
  const queue = state.next.get(path);
  if (queue && queue.length > 0) return queue.shift();
  return state.always.get(path);
}

/**
 * The armed substitution for `path`, consuming a one-shot if there is one. A queue that has
 * run dry falls through to `answerAlways`, and then to the real server — so a finite sequence
 * of substituted polls ends with the sidecar answering again, which is usually what a test
 * wants after driving the extreme it came for.
 */
function takeAnswer(state: FaultState, path: string): { value: unknown } | undefined {
  const queue = state.answerNext.get(path);
  if (queue && queue.length > 0) return { value: queue.shift() };
  if (state.answerAlways.has(path)) return { value: state.answerAlways.get(path) };
  return undefined;
}

/** The hold armed for `path`, consuming it — one-shot, FIFO, like `takeFault`. */
function takeHold(state: FaultState, path: string): HoldRecord | undefined {
  const queue = state.holds.get(path);
  if (queue && queue.length > 0) return queue.shift();
  return undefined;
}

/**
 * First in the chain, so a failed operation never reaches the batch link — which matters:
 * `httpBatchLink` would otherwise fold it into a request with its innocent neighbours.
 */
function faultLink(state: FaultState): TRPCLink<AppRouter> {
  return () =>
    ({ op, next }) =>
      observable((observer) => {
        state.observed.push({ path: op.path, type: op.type, input: op.input });
        const fault = takeFault(state, op.path);
        if (fault) {
          // `TRPCClientError.from` is what the real links produce, so the client-side error
          // handling under test (`trpcMutation`'s `errorPrefix`, every `.catch`) sees the
          // shape it sees in production.
          observer.error(TRPCClientError.from(fault));
          return;
        }
        const answer = takeAnswer(state, op.path);
        if (answer) {
          // The shape a terminating link emits for a resolved query. `complete()` matters:
          // an olas subscription treats an observable that never completes as still fetching.
          observer.next({ result: { type: 'data', data: answer.value } });
          observer.complete();
          return;
        }
        const hold = takeHold(state, op.path);
        if (!hold) {
          const subscription = next(op).subscribe(observer);
          return () => subscription.unsubscribe();
        }

        // Held: `next(op)` is not called, so the op does not reach the batch link and nothing
        // goes out. The caller's promise stays pending — which is the point — and the decision
        // below is what ends it.
        state.parked.add(hold);
        let subscription: Unsubscribable | undefined;
        let done = false;
        const settle = () => {
          if (done) return;
          done = true;
          state.parked.delete(hold);
          hold.finish();
        };
        hold.deliver = (decision) => {
          if (done) return;
          if (decision.kind === 'fail') {
            settle();
            observer.error(TRPCClientError.from(decision.error));
            return;
          }
          // The real request, now — so the value the caller finally sees is the sidecar's,
          // with the real transformer, exactly as if the hold had never existed.
          subscription = next(op).subscribe({
            next: (value) => observer.next(value),
            error: (error) => {
              settle();
              observer.error(error);
            },
            complete: () => {
              settle();
              observer.complete();
            }
          });
        };
        // Released before its call arrived: the decision is already on the record, so apply it
        // rather than parking a call nobody is waiting to let go.
        if (hold.decision) hold.deliver(hold.decision);

        return () => {
          // An unsubscribe here is a caller that gave up (an olas subscription detaching, an
          // aborted refetch). The hold is spent either way: a later `release()` must not fire
          // a request for an op with no listener.
          hold.deliver = null;
          settle();
          subscription?.unsubscribe();
        };
      });
}

export function createTestTrpcClient(
  url: string,
  token: string,
  faults?: { readonly state: FaultState }
): TrpcClient {
  return createTRPCProxyClient<AppRouter>({
    links: [
      ...(faults ? [faultLink(faults.state)] : []),
      // The app's own chain (`trpcLinks.ts`), so the harness tests what the app runs.
      ...appLinks({
        url,
        headers: () => ({ Authorization: `Bearer ${token}` })
      })
    ]
  }) as TrpcClient;
}
