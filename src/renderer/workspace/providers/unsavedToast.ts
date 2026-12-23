/**
 * The toast of a tab that stopped saving. A save lane keeps why its last save failed, and the strip
 * marks the tab Not saved meanwhile (`SaveLanes.unsaved`). The toast fires once per
 * `unsavedEpisode` (the first failure after a success); repeats, the other lane's failure and a
 * remount stay quiet. A view arms it when it may toast (the query tab and builder at construction,
 * a markdown tab at its first save), taking the current episode as seen.
 */
import type { Ctx } from '@kontsedal/olas-core';
import { signal } from '@kontsedal/olas-core';
import type { SaveLanes } from './saveLanes';

export interface UnsavedToastOptions {
  tabId: string;
  /** The sentence, for example "Could not save the query". The reason goes under it. */
  text: string;
  lanes: () => SaveLanes;
  /**
   * The episode is another view's to say: the query tab while its builder is open, so one failed
   * builder edit gives one toast and not two. Read in the effect, so it is tracked.
   */
  quiet?: () => boolean;
}

export function createUnsavedToast(ctx: Ctx, options: UnsavedToastOptions): { arm(): void } {
  const armed = signal(false);
  let seen = 0;
  ctx.effect(() => {
    if (!armed.value) return;
    const lanes = options.lanes();
    const episode = lanes.unsavedEpisode(options.tabId).value;
    const quiet = options.quiet?.() ?? false;
    if (episode <= seen) return;
    seen = episode;
    if (quiet) return;
    const reason = lanes.unsaved.peek().get(options.tabId);
    ctx.deps.toast.error(options.text, reason === undefined ? undefined : { detail: reason });
  });
  return {
    arm() {
      if (armed.peek()) return;
      seen = options.lanes().unsavedEpisode(options.tabId).peek();
      armed.set(true);
    }
  };
}
