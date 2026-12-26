/**
 * The app's one update checker. The background check (five seconds after start, gated on the
 * auto-update toggle) and the App Menu's "Check for Updates" share this state, so they never run
 * two `check()` calls or offer a version the other installed.
 *
 * `availableUpdate` is durable: only another check changes it. `lastCheck` is the button's
 * transient state, which the drawer resets on a timer and on close. A module, not a controller: one
 * consumer is a root hook and the other a controller that lives only while the drawer is open. The
 * `UpdaterService` comes in as an argument for the same reason.
 */
import { type ReadSignal, signal } from '@kontsedal/olas-core';
import type { InstallChannel } from '@shared/installChannel';
import type { Update } from '@tauri-apps/plugin-updater';
import type { UpdaterService } from './services/platform';

/**
 * What the last check reported. Transient — the drawer clears it.
 *
 * `'managed'` is the one outcome that is not transient in the same way: a package manager owns
 * this install for as long as it runs, so the answer cannot change between checks.
 */
export type LastCheckOutcome = 'idle' | 'checking' | 'up-to-date' | 'error' | 'managed';

/** The update that is waiting, as much of it as anything renders. */
export interface AvailableUpdate {
  version: string;
  body: string | null;
  /** The updater cannot replace this install, so the offer opens the download page. */
  manual: boolean;
}

const availableUpdate = signal<AvailableUpdate | null>(null);
const lastCheck = signal<LastCheckOutcome>('idle');
const installing = signal(false);
const installError = signal<string | null>(null);
/** The channel behind a `'managed'` outcome, so the drawer can name it. */
const managedBy = signal<InstallChannel | null>(null);

/** The plugin's own `Update`. Held here because installing it is this module's job. */
let pending: Update | null = null;
/** The in-flight check, so a second caller joins it rather than starting another. */
let inFlight: Promise<void> | null = null;
/** The one read of the install channel, so the drawer knows it before any check. */
let channelRead: Promise<void> | null = null;

export const updaterState: {
  availableUpdate: ReadSignal<AvailableUpdate | null>;
  lastCheck: ReadSignal<LastCheckOutcome>;
  installing: ReadSignal<boolean>;
  installError: ReadSignal<string | null>;
  managedBy: ReadSignal<InstallChannel | null>;
} = { availableUpdate, lastCheck, installing, installError, managedBy };

/**
 * Ask the updater whether there is a new version. Concurrent callers share one call.
 *
 * A managed install (Flatpak, a store) never checks, guarded here where both callers meet: the
 * background check skips when auto-update is off, but the button always checks, and `latest.json`
 * has a `linux-x86_64` AppImage entry, so a Linux check does find an update. A `system` package
 * uses that: it checks, and offers the download page instead of an install.
 */
export function checkForUpdates(deps: { updater: UpdaterService }): Promise<void> {
  if (inFlight) return inFlight;
  // An install owns `pending` until it ends. A check now could swap the `Update` it installs for
  // another one, or clear the offer the banner shows while it runs.
  if (installing.peek()) return Promise.resolve();

  const run = (async () => {
    lastCheck.set('checking');
    try {
      const channel = await deps.updater.managedBy();
      managedBy.set(channel);
      if (channel && channel !== 'system') {
        pending = null;
        availableUpdate.set(null);
        lastCheck.set('managed');
        return;
      }
      const update = await deps.updater.check();
      // An install started while this check ran. Its `Update` stays, and so does the offer.
      if (installing.peek()) {
        lastCheck.set('idle');
        return;
      }
      // An install error is about the `Update` it failed on. A check that finds another version,
      // or none, makes it stale.
      if (update?.version !== pending?.version) installError.set(null);
      if (update) {
        pending = update;
        availableUpdate.set({
          version: update.version,
          body: update.body ?? null,
          manual: channel === 'system'
        });
        lastCheck.set('idle');
      } else {
        pending = null;
        availableUpdate.set(null);
        lastCheck.set('up-to-date');
      }
    } catch {
      // Silent by design at the call sites: an unconfigured updater, no network or a private repo
      // are all normal. The status is the whole report.
      lastCheck.set('error');
    }
  })();

  // Assign BEFORE clearing, not in the body's own `finally`. The body reaches an `await` on its
  // first statement, so nothing runs to completion synchronously and the ordering is not currently
  // load-bearing — but a `finally` inside a body that settles synchronously would clear `inFlight`
  // and then the assignment below would put the settled promise back, after which every later call
  // would join it and never check again.
  inFlight = run;
  void run.finally(() => {
    if (inFlight === run) inFlight = null;
  });

  return run;
}

/**
 * Download, install and relaunch. Resolves only if the relaunch does not happen, which in
 * practice means it failed. A manual offer opens the download page and stays on screen.
 */
export async function installPendingUpdate(deps: { updater: UpdaterService }): Promise<void> {
  if (!pending || installing.peek()) return;
  if (availableUpdate.peek()?.manual) {
    await deps.updater.openDownloadPage(pending.version);
    return;
  }
  installing.set(true);
  installError.set(null);
  try {
    await deps.updater.downloadAndInstall(pending);
    await deps.updater.relaunch();
  } catch (error) {
    // `installError` is the whole report. `lastCheck` stays as it is: the CHECK did not fail, and
    // an 'error' there would make the drawer say "Check failed" and offer a check, not a retry.
    const message = error instanceof Error ? error.message : String(error);
    installError.set(`Update failed: ${message}`);
  } finally {
    installing.set(false);
  }
}

/**
 * Read the install channel once and keep it in `managedBy`.
 *
 * A check fills `managedBy` too, but only when it runs. The App Menu reads the channel when it
 * opens, so a store build never shows its update row for a moment. A failed read is tried again
 * on the next call.
 */
export function loadInstallChannel(deps: { updater: UpdaterService }): Promise<void> {
  channelRead ??= (async () => {
    try {
      managedBy.set(await deps.updater.managedBy());
    } catch {
      channelRead = null;
    }
  })();
  return channelRead;
}

/** Clear the transient half. The durable half — the waiting update — is not the drawer's. */
export function resetLastCheck(): void {
  lastCheck.set('idle');
}

/** Test seam: the state is module-scoped, so it outlives a single test. */
export function __resetUpdaterForTest(): void {
  availableUpdate.set(null);
  lastCheck.set('idle');
  installing.set(false);
  installError.set(null);
  managedBy.set(null);
  pending = null;
  inFlight = null;
  channelRead = null;
}
