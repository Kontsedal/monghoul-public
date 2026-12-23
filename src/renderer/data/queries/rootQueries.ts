/**
 * Which olas root a query operation belongs to. Olas refuses a query's own helpers once two live
 * roots have touched the query. Every caller already holds its root's tRPC client, and each root
 * factory registers itself against its client, so `bindFor(trpc, query)` reaches the right root.
 *
 * One live root per client: registering a second while the first lives throws, because binding to
 * the wrong root would be silent. That includes a main and a detached root in one realm.
 *
 * A client no root registered (a unit test's fake) falls back to the query's own helpers. The
 * factories register after `createRoot` builds the controllers, so a `bindFor` during construction
 * would take that fallback; none does today.
 *
 * A handle outlives its root safely: after `root.dispose()`, `peek` answers `undefined`, writes do
 * nothing, invalidations resolve and `prefetch` rejects, so work settling after disposal does not
 * throw. A disposed root stays registered until another registers on its client.
 */
import {
  defineQuery,
  type Query,
  type QueryActions,
  type Root,
  type Snapshot
} from '@kontsedal/olas-core';
import type { TrpcClient } from '@renderer/platform/deps';

type QueryBinder = Pick<Root<unknown>, 'bindQuery'>;
type AnyActions = QueryActions<unknown[], unknown>;

const binders = new WeakMap<object, QueryBinder>();
const handles = new WeakMap<QueryBinder, Map<object, AnyActions>>();

/** Called by the root factories (`root.ts`) once per root, with that root's `deps.trpc`. */
export function registerRootQueries(trpc: TrpcClient, root: QueryBinder): void {
  const previous = binders.get(trpc);
  if (previous && previous !== root && isLive(previous)) {
    throw new Error(
      'registerRootQueries: this tRPC client already belongs to a live olas root. ' +
        'Give each root its own client, or dispose the first root before building the next.'
    );
  }
  binders.set(trpc, root);
}

/** A query no app code uses: binding it is how a registration asks whether a root is live. */
const LIVENESS_PROBE = defineQuery({
  id: 'rootQueries.liveness',
  key: () => [],
  fetcher: async () => null
});

function isLive(root: QueryBinder): boolean {
  try {
    root.bindQuery(LIVENESS_PROBE);
    return true;
  } catch (err) {
    if (isRootClosed(err)) return false;
    throw err;
  }
}

/** The query's operations on the root that `trpc` belongs to. One cached handle per root. */
export function bindFor<Args extends unknown[], T>(
  trpc: TrpcClient,
  query: Query<Args, T>
): QueryActions<Args, T> {
  const root = binders.get(trpc);
  if (!root) return query;
  let byQuery = handles.get(root);
  if (!byQuery) {
    byQuery = new Map();
    handles.set(root, byQuery);
  }
  let handle = byQuery.get(query);
  if (!handle) {
    handle = closeTolerant(() => root.bindQuery(query) as unknown as AnyActions);
    byQuery.set(query, handle);
  }
  return handle as unknown as QueryActions<Args, T>;
}

const ROOT_CLOSED = '[olas] Bound query operation called after root disposal';

function isRootClosed(err: unknown): boolean {
  return err instanceof Error && err.message.startsWith(ROOT_CLOSED);
}

const NO_SNAPSHOT: Snapshot = { rollback: () => {}, finalize: () => {} };

/** A handle bound on first use; it keeps the post-dispose contract after its root closes. */
function closeTolerant(bind: () => AnyActions): AnyActions {
  let bound: AnyActions | null = null;
  const run = <R>(op: (actions: AnyActions) => R, whenClosed: () => R): R => {
    try {
      bound ??= bind();
      return op(bound);
    } catch (err) {
      if (isRootClosed(err)) return whenClosed();
      throw err;
    }
  };
  const resolved = (): Promise<void> => Promise.resolve();
  const nothing = (): undefined => undefined;
  const settle = (promise: Promise<void>): Promise<void> =>
    promise.catch((err: unknown) => {
      if (!isRootClosed(err)) throw err;
    });
  return {
    invalidate: (...args) => run((a) => settle(a.invalidate(...args)), resolved),
    invalidateAll: () => run((a) => settle(a.invalidateAll()), resolved),
    setData: (...args) =>
      run(
        (a) => a.setData(...args),
        () => NO_SNAPSHOT
      ),
    write: (...args) => run((a) => a.write(...args), nothing),
    replace: (...args) => run((a) => a.replace(...args), nothing),
    peek: (...args) => run((a) => a.peek(...args), nothing),
    cancel: (...args) => run((a) => a.cancel(...args), nothing),
    cancelAll: () => run((a) => a.cancelAll(), nothing),
    prefetch: (...args) =>
      run(
        (a) => a.prefetch(...args),
        () => Promise.reject(new Error(`${ROOT_CLOSED}: prefetch`))
      )
  };
}
