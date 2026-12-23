/**
 * Footer "Monghoul vX" trigger. The actual menu (About + Preferences +
 * interface debloater) lives in the app-menu drawer; this opens and closes it.
 *
 * A composable rather than a controller of its own — see `taskProgress()`. There is
 * not a signal in it: `__APP_VERSION__` is a compile-time define and `onToggle` is a
 * command, so the api it returns *is* already the view contract. It is
 * `deps.drawer.toggle`'s only consumer; the other two drawer triggers still open only.
 */
import type { Ctx } from '@kontsedal/olas-core';
import { copySupportInfo } from '@renderer/platform/supportInfo';
import type { AppInfoController } from './appInfo.types';

/** How many clicks, and how close together. Seven is the house-numbers gesture. */
const COPY_CLICKS = 7;
/** A click this soon after the one before continues a run. It is about a double-click's time. */
const RUN_GAP_MS = 500;

export function appInfo(ctx: Ctx): AppInfoController {
  // The `typeof` guard is load-bearing: the define is absent under vitest, and `AppMenuDrawer`'s
  // controller carries the same line for the same reason.
  const version = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : 'dev';

  // Plain locals, not signals: nothing renders from them. A run that never reaches seven leaves
  // no state behind worth reacting to.
  let run = 0;
  let last = 0;
  return {
    version,
    // Toggle rather than open. The drawer is docked with no backdrop, so nothing outside it
    // dismisses it: clicking the trigger again is the gesture a user reaches for first.
    onToggle: () => ctx.deps.drawer.toggle('app-menu'),

    /*
     * Seven quick clicks on the version copy the support block: the device id, which names the
     * install in a support conversation, with the version, platform, theme and log path. Not
     * `collectDiagnostics`, which carries logs and operations with collection names (the user's
     * data); `system.getSupportInfo` returns facts about the install only.
     *
     * A run is clicks at most `RUN_GAP_MS` apart, so an old stray double-click does not count. The
     * first click of a run toggles the drawer (the version is part of the settings button) and the
     * rest only count; toggling on every click would flap the drawer. The view stops the click from
     * reaching the button, and this decides.
     */
    onVersionClick: () => {
      const now = Date.now();
      const continuesRun = now - last <= RUN_GAP_MS;
      last = now;
      if (!continuesRun) {
        run = 1;
        ctx.deps.drawer.toggle('app-menu');
        return;
      }
      run += 1;
      if (run < COPY_CLICKS) return;
      run = 0;
      void copySupportInfo(ctx.deps);
    }
  };
}
