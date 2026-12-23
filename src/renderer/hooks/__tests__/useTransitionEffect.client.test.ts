import { useTransitionEffect } from '@renderer/hooks/useTransitionEffect';
import { renderHook } from '@testing-library/react';
import { StrictMode } from 'react';
import { describe, expect, it, vi } from 'vitest';

/**
 * The rule this hook exists to make mechanical: **a mount is not a transition.**
 *
 * A tab view's "reset on page change" effect also fires when the component mounts, and for a tab
 * view a mount is not only the first paint: moving the tab to another panel remounts it
 * (`.wiki/pitfalls/react-state-dies-on-a-panel-move.md`). Without the guard, the table view
 * clears a row selection the controller had just carried across the move.
 */
describe('useTransitionEffect', () => {
  it('does not run on mount', () => {
    const effect = vi.fn();
    renderHook(() => useTransitionEffect(effect, [1]));
    expect(effect).not.toHaveBeenCalled();
  });

  it('runs when a dep changes, and only then', () => {
    const effect = vi.fn();
    const { rerender } = renderHook(({ dep }) => useTransitionEffect(effect, [dep]), {
      initialProps: { dep: 1 }
    });
    expect(effect).not.toHaveBeenCalled();

    rerender({ dep: 2 });
    expect(effect).toHaveBeenCalledTimes(1);

    // A re-render with the SAME deps is not a transition…
    rerender({ dep: 2 });
    expect(effect).toHaveBeenCalledTimes(1);

    // …and the next real change is.
    rerender({ dep: 3 });
    expect(effect).toHaveBeenCalledTimes(2);
  });

  it('a REMOUNT is a mount, so it does not run either', () => {
    const effect = vi.fn();
    const first = renderHook(({ dep }) => useTransitionEffect(effect, [dep]), {
      initialProps: { dep: 1 }
    });
    first.rerender({ dep: 2 });
    expect(effect).toHaveBeenCalledTimes(1);
    first.unmount();

    // What a cross-panel move does: the same view, mounted again, with the same deps it had. It
    // must not fire — this is the assertion the table view's selection depended on.
    renderHook(() => useTransitionEffect(effect, [2]));
    expect(effect).toHaveBeenCalledTimes(1);
  });

  /**
   * **The StrictMode case.** React 19's StrictMode double-invokes passive effects by DISCONNECTING
   * and RECONNECTING the tree, so one component instance runs its mount effect twice. A guard that
   * skips only the FIRST invocation fires on the second. The app runs in StrictMode and React
   * Testing Library does not, so a test rendered without the wrapper stays green while the app
   * clears the selection on arrival in the new panel.
   */
  it('does not run under StrictMode, whose double-invoke re-runs the mount effect', () => {
    const effect = vi.fn();
    renderHook(() => useTransitionEffect(effect, [1]), { wrapper: StrictMode });
    expect(effect).not.toHaveBeenCalled();
  });

  it('under StrictMode, still runs exactly once per real change', () => {
    const effect = vi.fn();
    const { rerender } = renderHook(({ dep }) => useTransitionEffect(effect, [dep]), {
      initialProps: { dep: 1 },
      wrapper: StrictMode
    });
    expect(effect).not.toHaveBeenCalled();

    rerender({ dep: 2 });
    expect(effect).toHaveBeenCalledTimes(1);

    rerender({ dep: 2 });
    expect(effect).toHaveBeenCalledTimes(1);
  });

  it('a fresh callback identity is not a transition on its own', () => {
    let calls = 0;
    const { rerender } = renderHook(
      ({ dep }) =>
        // A new closure every render, which is the normal case at a call site.
        useTransitionEffect(() => {
          calls += 1;
        }, [dep]),
      { initialProps: { dep: 1 } }
    );

    rerender({ dep: 1 });
    rerender({ dep: 1 });
    expect(calls).toBe(0);

    rerender({ dep: 2 });
    expect(calls).toBe(1);
  });

  it('runs the LATEST callback, not the one from the render that set the deps', () => {
    const seen: string[] = [];
    const { rerender } = renderHook(
      ({ dep, label }) =>
        useTransitionEffect(() => {
          seen.push(label);
        }, [dep]),
      { initialProps: { dep: 1, label: 'first' } }
    );

    rerender({ dep: 2, label: 'second' });
    expect(seen).toEqual(['second']);
  });
});
