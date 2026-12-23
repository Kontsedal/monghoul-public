/**
 * A child controller whose existence follows a predicate the parent already owns; the second attach
 * shape beside `attachOnce`. `attachOnce` is for a controller that outlives its view; this is for
 * one that should die with a view rendered under `{condition && <Panel/>}`. Point `when` at the
 * value the view's `&&` reads and the lifetimes match.
 *
 * It is a 0-or-1 `ctx.collection`, the primitive for children driven by a reactive source, not
 * `ctx.attach` from an effect: an unrelated write that leaves `when()` unchanged is a no-op.
 *
 * `props()` is read once, at construction: read the parent's signals with `.peek()` there. Flipping
 * `when()` builds or disposes the member in the same synchronous turn, but read `member` through
 * its signal rather than relying on that.
 */
import type { ControllerDef, Ctx, ReadSignal } from '@kontsedal/olas-core';
import { computed } from '@kontsedal/olas-core';

/** The single member's key. One stable identity per state, so the diff is a no-op. */
const PRESENT: readonly string[] = ['present'];
const ABSENT: readonly string[] = [];

export interface AttachWhenOptions<Props> {
  /** The predicate — point it at the value the view's `&&` reads. Tracked. */
  when: () => boolean;
  /** The construction seed, read once when the member is built. `peek` inside. */
  props: () => Props;
  /**
   * The member's identity while `when()` holds. A new key disposes the member and builds another
   * with fresh props. One stable key when absent.
   */
  key?: () => string;
}

/**
 * Attach `def` as a child of `ctx`'s controller for exactly as long as `when()` holds.
 * Returns the member's api as a signal: `null` while the predicate is false.
 */
export function attachWhen<Props, Api>(
  ctx: Ctx,
  def: ControllerDef<Props, Api>,
  options: AttachWhenOptions<Props>
): ReadSignal<Api | null> {
  const collection = ctx.collection({
    source: computed<readonly string[]>(() =>
      options.when() ? (options.key ? [options.key()] : PRESENT) : ABSENT
    ),
    keyOf: (key: string) => key,
    controller: def,
    propsOf: () => options.props()
  });

  return computed<Api | null>(() => collection.items.value[0]?.api ?? null);
}
