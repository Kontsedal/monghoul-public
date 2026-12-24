import { type DependencyList, useEffect, useRef } from 'react';

/**
 * A `useEffect` that fires only when its deps changed since the last run: never on mount, never on
 * a re-run for the same deps. A reset written for a transition must not fire on arrival, and moving
 * a tab to another panel remounts it (`.wiki/pitfalls/react-state-dies-on-a-panel-move.md`), so it
 * would undo state the controller carried across.
 *
 * Skipping the first run with a ref is wrong: React 19 StrictMode disconnects and reconnects the
 * tree, running the mount effect twice on one instance, and `<Activity>` reveals and Suspense
 * retries do the same. So the guard compares dep values with the last run. Use `useEffect` when the
 * mount run is wanted.
 */
export function useTransitionEffect(effect: () => void, deps: DependencyList): void {
  /** The deps as of the last run — `null` until the effect has run once. */
  const lastDepsRef = useRef<unknown[] | null>(null);
  // The callback is read through a ref so a fresh closure each render does not, by itself, count
  // as a transition — `deps` alone decides that, exactly as `useEffect`'s do.
  const effectRef = useRef(effect);
  effectRef.current = effect;

  useEffect(
    () => {
      const previous = lastDepsRef.current;
      // Copied, not aliased: a caller passing a stable array would otherwise be compared against
      // itself and never fire.
      lastDepsRef.current = [...deps];
      if (previous === null) return;
      if (
        previous.length === deps.length &&
        previous.every((value, index) => Object.is(value, deps[index]))
      ) {
        return;
      }
      effectRef.current();
    },
    // The caller's list, forwarded verbatim. Biome cannot verify a list it did not see as a
    // literal, and it is right not to try — completeness is the CALLER's obligation here, which
    // is why the rule stays on at every call site and only this forwarding line is exempt.
    // biome-ignore lint/correctness/useExhaustiveDependencies: forwarded — see above
    deps
  );
}
