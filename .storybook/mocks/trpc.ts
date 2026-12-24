/**
 * The mock sidecar: a tRPC link that answers from a plain object, typed against the real router.
 * `MockWorld` derives from `inferRouterOutputs<AppRouter>`, so a fixture with a missing or extra
 * field fails `bun run typecheck:storybook`; untyped data would make a wrong-looking story look
 * like a layout bug.
 *
 * `NEVER_RESOLVE` keeps a query pending, `mockError(message)` rejects it, and a function value is
 * called with the input, for reads keyed by id; it may answer `mockError` too. Subscriptions stay
 * open and silent by default. A story that wants a push gives the path a function that takes an
 * `emit`.
 */

import type { AppRouter } from '@shared/appRouter';
import { TRPCClientError, type TRPCLink } from '@trpc/client';
import type { AnyRouter, inferRouterOutputs } from '@trpc/server';
import { observable } from '@trpc/server/observable';

// ── The typed path → output map ─────────────────────────────────────────

type RouterOutputs = inferRouterOutputs<AppRouter>;

/** `'workspace.getShell' | 'tab.get' | …` — every procedure, as a dotted path. */
type ProcedurePath = {
  [R in keyof RouterOutputs & string]: `${R}.${keyof RouterOutputs[R] & string}`;
}[keyof RouterOutputs & string];

/** What the procedure at `P` resolves to. */
type OutputAt<P extends ProcedurePath> = P extends `${infer R}.${infer M}`
  ? R extends keyof RouterOutputs
    ? M extends keyof RouterOutputs[R]
      ? RouterOutputs[R][M]
      : never
    : never
  : never;

/** Use as a value to keep a query pending forever — a story's loading state. */
export const NEVER_RESOLVE = Symbol('NEVER_RESOLVE');

const MOCK_ERROR = Symbol('MOCK_ERROR');
export type MockError = { [MOCK_ERROR]: true; message: string; appCode?: string };

/**
 * Use as a value to make a procedure reject — a story's failure state. `appCode` goes on the
 * error's `data`, where the sidecar's refusals carry it (`CATALOG_ACCESS_DENIED`).
 */
export function mockError(message: string, appCode?: string): MockError {
  return { [MOCK_ERROR]: true, message, ...(appCode ? { appCode } : {}) };
}

/** A client error as the link chain delivers a sidecar refusal: its `data` holds the app code. */
function errorOf(mock: MockError): Error {
  if (!mock.appCode) return new Error(mock.message);
  return TRPCClientError.from({
    error: { message: mock.message, code: -32603, data: { appCode: mock.appCode } }
  } as never);
}

function isMockError(value: unknown): value is MockError {
  return typeof value === 'object' && value !== null && MOCK_ERROR in value;
}

/** Pushes one message down an open subscription. */
export type Emit = (data: unknown) => void;

/**
 * A story's subscription driver: it is handed an `emit` and may return a teardown.
 *
 * The return is `(() => void) | undefined` rather than `void | (() => void)` — a union containing
 * `void` means "either nothing or something", which is what `noConfusingVoidType` objects to and
 * it is right. A driver that tears nothing down simply returns nothing, which IS `undefined`.
 */
export type SubscriptionDriver = (emit: Emit) => (() => void) | undefined;

/**
 * What a story may say about one procedure: the value, a function of its input, a subscription
 * driver, or one of the two sentinels.
 */
export type MockAnswer<P extends ProcedurePath> =
  | OutputAt<P>
  | ((input: never) => OutputAt<P>)
  | SubscriptionDriver
  | MockError
  | typeof NEVER_RESOLVE;

/**
 * Every answer the mock sidecar has. Partial: an unlisted procedure answers `null`, which is what
 * the great majority of mutations return anyway.
 */
export type MockWorld = { [P in ProcedurePath]?: MockAnswer<P> };

/**
 * `handlers` is read per operation rather than captured, so replacing the world between stories
 * takes effect without rebuilding the client.
 */
export function createMockLink(handlers: () => MockWorld): TRPCLink<AnyRouter> {
  return () =>
    ({ op }) =>
      observable((observer) => {
        const handler = (handlers() as Record<string, unknown>)[op.path] ?? null;

        if (op.type === 'subscription') {
          // A driver gets to push; anything else just holds the stream open and silent.
          if (typeof handler !== 'function') return;
          return (handler as SubscriptionDriver)((data) => {
            observer.next({ result: { type: 'data', data } });
          });
        }

        if (handler === NEVER_RESOLVE) return;
        if (isMockError(handler)) {
          // Async like every other answer: a synchronous throw here lands during subscribe
          // rather than as a delivered error, and olas's query never leaves `isLoading`.
          const timer = setTimeout(() => observer.error(errorOf(handler) as never), 0);
          return () => clearTimeout(timer);
        }

        const data = typeof handler === 'function' ? handler(op.input) : handler;
        // A function may keep one input's read pending, so one scene shows a Loading row.
        if (data === NEVER_RESOLVE) return;
        // A function may answer `mockError(...)` for some inputs only, so one procedure can fail
        // for one database and succeed for the next, which is what a sidebar story needs.
        if (isMockError(data)) {
          const timer = setTimeout(() => observer.error(errorOf(data) as never), 0);
          return () => clearTimeout(timer);
        }
        const timer = setTimeout(() => {
          observer.next({ result: { type: 'data', data } });
          observer.complete();
        }, 0);
        return () => clearTimeout(timer);
      });
}
