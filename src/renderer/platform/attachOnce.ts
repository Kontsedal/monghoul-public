/**
 * Construct once, then persist: for a feature whose view mounts and unmounts but whose controller
 * the tree should own for its parent's life. The view calls the accessor (`app.ensureX()`) from a
 * `useState` initialiser and attaches by identity.
 *
 * Lazy rather than an eager `ctx.child`, because some controllers need construction-time deps
 * (`sidebarController`'s `trpcMutation`s throw `Bridge not initialized` before `initBridge()`) or
 * do construction-time work (`serverHealthBannerController`'s 10s probe timer), which would burden
 * every test root. A feature never shown costs nothing.
 *
 * `peek()` answers `null` until something called the accessor, for callers that must not bring the
 * feature to life (`data/refreshCollection.ts`).
 */
import type { ControllerDef, Ctx } from '@kontsedal/olas-core';

/** The handle `ctx.attach` returns — a parent-controlled child lifecycle. */
export type ChildHandle<Api> = {
  api: Api;
  dispose: () => void;
  suspend: () => void;
  resume: () => void;
};

export interface AttachOnce<Api> {
  /** Construct-if-needed, then return the child's api. The view's attach point. */
  (): Api;
  /** The api if the child has been constructed, else `null`. Never constructs. */
  peek(): Api | null;
  /**
   * The live handle, or `null` if never constructed. For a parent that drives its
   * child's suspend/resume (the Sidebar's visibility driver); prefer `peek()` when
   * all you want is the api.
   */
  handle(): ChildHandle<Api> | null;
}

/**
 * Attach `def` as a child of `ctx`'s controller on first call, then return that same
 * instance forever. `onAttach` runs once, immediately after construction — the seam for
 * applying an initial state the parent already knows (the Sidebar suspends itself when it
 * is constructed while hidden).
 */
export function attachOnce<Api>(
  ctx: Ctx,
  // `void` rather than `undefined`: a `defineController((ctx) => …)` with no props
  // parameter infers `ControllerDef<void, Api>`, and `undefined` is not assignable to it
  // the other way round.
  def: ControllerDef<void, Api>,
  onAttach?: (handle: ChildHandle<Api>) => void
): AttachOnce<Api> {
  let handle: ChildHandle<Api> | null = null;

  const ensure = (): Api => {
    if (!handle) {
      handle = ctx.attach(def, undefined) as ChildHandle<Api>;
      onAttach?.(handle);
    }
    return handle.api;
  };

  ensure.peek = (): Api | null => handle?.api ?? null;
  ensure.handle = (): ChildHandle<Api> | null => handle;

  return ensure;
}
