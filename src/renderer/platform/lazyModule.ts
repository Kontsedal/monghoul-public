/**
 * A logic module that loads on its first use, not at boot (`boot-critical-path.md`, "The plan and
 * the chart load on first use"). `lazyModule` wraps one dynamic `import()`: the module loads once,
 * and a later `loaded()` returns it at once. `loadWhen` gives a controller the module as a signal,
 * and starts the load while a condition holds.
 *
 * It is the shape of `loadRedisTabMembers` and of the Cluster Monitor's `loadAdapter`, kept in
 * one place for the result views that load this way: the SQL plan, the Explain view and the chart.
 */
import { type Ctx, type ReadSignal, signal } from '@kontsedal/olas-core';

export interface LazyModule<T> {
  /** The module once loaded, else null. */
  loaded(): T | null;
  /** Loads the module once. A failed load is not kept, so the next call tries again. */
  load(): Promise<T>;
}

export function lazyModule<T>(importer: () => Promise<T>): LazyModule<T> {
  let value: T | null = null;
  let loading: Promise<T> | null = null;
  return {
    loaded: () => value,
    load(): Promise<T> {
      if (value !== null) return Promise.resolve(value);
      if (loading) return loading;
      const load = importer()
        .then((module) => {
          value = module;
          return module;
        })
        .finally(() => {
          loading = null;
        });
      loading = load;
      return load;
    }
  };
}

export interface LoadWhenOptions {
  /** Load while this holds. Tracked: the load starts again when it changes after a failure. */
  when: () => boolean;
  /** A failed load. The module stays null, and the next change of `when` tries again. */
  onError?: (error: unknown) => void;
}

/**
 * The module as a signal of `ctx`'s controller: null until it loads. A module that loaded before
 * is there at construction, so the controller builds its members in the same turn.
 */
export function loadWhen<T>(
  ctx: Ctx,
  module: LazyModule<T>,
  options: LoadWhenOptions
): ReadSignal<T | null> {
  const value = signal<T | null>(module.loaded());
  ctx.effect(() => {
    if (!options.when() || value.peek() !== null) return;
    let live = true;
    module.load().then(
      (loaded) => {
        if (live) value.set(loaded);
      },
      (error: unknown) => {
        if (live) options.onError?.(error);
      }
    );
    return () => {
      live = false;
    };
  });
  return value;
}
