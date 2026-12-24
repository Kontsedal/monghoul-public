/**
 * The view's contract, written out: an inferred controller type cannot survive an api that holds
 * signals, and stating it gives the bridge something to be checked against.
 */
export interface ServerHealthBannerController {
  /** True once three consecutive probes have failed; the banner renders only then. */
  isDead: boolean;
  /** True once the shell reported that the background service exited. It wins over `isDead`. */
  isStopped: boolean;
  /** True from the moment a restart is pressed — the webview is on its way out. */
  isReloading: boolean;
  /** Reloads this window, for the probe banner. */
  onReload: () => void;
  /** Restarts the whole app, for the stopped banner. */
  onRestart: () => void;
}
