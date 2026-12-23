/**
 * Where the keyboard focus goes back to after a window read of a SQL result. A read of
 * another window is a normal run, so the whole result unmounts under the Running panel and the
 * focused button of the window bar goes with it. The focus then falls to the page body.
 *
 * The intent has a short life. It is good only for a bar that mounts while its tab is the current
 * tab. A read that ends on a tab in the background drops it, so the user who shows that tab later
 * does not have the focus pulled to a button they did not use. `take` checks the tab again, for a
 * user who leaves between the end of the read and the bar's mount.
 *
 * The intent lives here, in the controller's state, and the view acts on it when the bar (or the
 * error panel's Retry) mounts again. `request` records which control the user used. `take` hands
 * the intent out once, and only after the run it belongs to has ended. A run that starts while an
 * intent from an earlier run still waits clears it, so a later Run never moves the focus.
 *
 * A sibling module of `providerQuery.grid.ts` (`.wiki/guides/client-architecture.md`).
 */
import { type Ctx, type ReadSignal, signal } from '@kontsedal/olas-core';

/** The window bar's controls that start a window read. */
export type WindowFocusTarget = 'previous' | 'next' | 'rowsPerFetch';

interface Wanted {
  target: WindowFocusTarget;
  /** The run this intent belongs to has started. */
  ran: boolean;
}

export function createWindowFocus(
  ctx: Ctx,
  phase: ReadSignal<string> | undefined,
  isCurrentTab?: ReadSignal<boolean>
) {
  const current = () => isCurrentTab?.peek() ?? true;
  const wanted = signal<Wanted | null>(null);
  let wasIdle = true;
  ctx.effect(() => {
    if (!phase) return;
    if (phase.value === 'idle') {
      // A read just ended: on a tab in the background the intent is over.
      if (!wasIdle && !current()) wanted.set(null);
      wasIdle = true;
      return;
    }
    // Only the start of a run counts, not a move from Running to Committing or Stopping.
    if (!wasIdle) return;
    wasIdle = false;
    const now = wanted.peek();
    if (now) wanted.set(now.ran ? null : { ...now, ran: true });
  });
  return {
    /** The user started a window read with this control. */
    request(target: WindowFocusTarget): void {
      wanted.set({ target, ran: false });
    },
    /** The read was refused or cancelled before it ran. */
    clear(): void {
      wanted.set(null);
    },
    /** The control to focus, once, after the read that asked for it has ended; else `null`. */
    take(): WindowFocusTarget | null {
      const now = wanted.peek();
      if (!now?.ran || phase?.peek() !== 'idle') return null;
      if (!current()) {
        wanted.set(null);
        return null;
      }
      wanted.set(null);
      return now.target;
    }
  };
}
