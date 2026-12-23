/// <reference types="bun-types" />
import { existsSync } from 'node:fs';
import type { InstallChannel } from '@shared/installChannel';

/**
 * Whether a package manager owns this install and its updates, so the app's own updater must not
 * run: it would write a `linux-x86_64` AppImage over a read-only Flatpak that `flatpak update`
 * should move. Two signals: `/.flatpak-info`, which flatpak writes into every sandbox, and
 * `FLATPAK_ID`, which the sidecar inherits as a child of the Tauri shell. On the Flathub build both
 * are present inside the sandbox and absent on the host. `installChannel` names which channel owns
 * the install.
 */
export function isManagedInstall(): boolean {
  return installChannel() !== null;
}

/**
 * Which channel owns this install's updates, or `null` when the app updates itself.
 *
 * - `msstore`: the host sets `MONGHOUL_INSTALL_CHANNEL=msstore` when `GetCurrentPackageFullName`
 *   says it runs in a package (`src-tauri/src/msix.rs`).
 * - `macappstore`: the host was built with the `mas` feature (`src-tauri/src/mas.rs`), which also
 *   leaves out the updater plugin.
 * - `snap`: snapd refreshes the snap itself, and the updater would write an AppImage over it.
 */
export function installChannel(): InstallChannel | null {
  if (process.env['FLATPAK_ID'] || existsSync('/.flatpak-info')) return 'flatpak';
  if (isSnapRun()) return 'snap';
  const fromHost = process.env['MONGHOUL_INSTALL_CHANNEL'];
  if (fromHost === 'msstore' || fromHost === 'macappstore') return fromHost;
  return null;
}

/** Whether `path` is `dir` or lies under it. Both use `/`, the only separator on Linux. */
function isUnder(path: string, dir: string): boolean {
  const base = dir.replace(/\/+$/, '');
  return base !== '' && (path === base || path.startsWith(`${base}/`));
}

/**
 * Whether this process runs inside the Monghoul snap.
 *
 * `SNAP_NAME` alone is not enough. A terminal that is itself a snap leaks its `SNAP*` variables
 * into every program it starts, a .deb install included. So the sidecar binary must also lie under
 * `$SNAP`, the read-only mount of the snap's own files.
 */
function isSnapRun(
  env: Record<string, string | undefined> = process.env,
  execPath = process.execPath
): boolean {
  const snapDir = env['SNAP'];
  return env['SNAP_NAME'] === 'monghoul' && !!snapDir && isUnder(execPath, snapDir);
}

/**
 * Whether this is an unpackaged development run.
 *
 * The same test the logger uses to pick its dev transport: the dev script sets `NODE_ENV`, and
 * the Tauri CLI sets `TAURI_ENV_DEBUG` for a debug build. A release build sets neither.
 */
function isDevRun(env: Record<string, string | undefined> = process.env): boolean {
  return env['NODE_ENV'] === 'development' || env['TAURI_ENV_DEBUG'] === 'true';
}

/** Where a build came from, for telemetry. Wider than `InstallChannel`: it also names unmanaged installs. */
export type DistributionChannel =
  | 'flatpak'
  | 'msstore'
  | 'macappstore'
  | 'snap'
  | 'appimage'
  | 'deb'
  | 'linux-other'
  | 'direct'
  | 'dev';

/** What `distributionChannel` reads. A test sets these; the app uses the real process. */
export interface DistributionProbe {
  platform: NodeJS.Platform;
  execPath: string;
  env: Record<string, string | undefined>;
  exists: (path: string) => boolean;
}

/** The file dpkg writes for the `monghoul` package (Tauri names the deb after `productName`). */
const DEB_LIST_FILE = '/var/lib/dpkg/info/monghoul.list';

/**
 * How this copy of the app reached the user. The app computes it once at start and sends it with
 * every telemetry event.
 *
 * `direct` is the website installer on Windows or macOS. winget and Homebrew install the same
 * file, so they cannot be told apart from it. `linux-other` is any Linux install that is none of
 * the above, such as the .rpm or an AUR repackage.
 */
export function distributionChannel(probe?: Partial<DistributionProbe>): DistributionChannel {
  const p: DistributionProbe = {
    platform: process.platform,
    execPath: process.execPath,
    env: process.env,
    exists: existsSync,
    ...probe
  };
  if (isDevRun(p.env)) return 'dev';
  if (p.env['FLATPAK_ID'] || p.exists('/.flatpak-info')) return 'flatpak';
  const fromHost = p.env['MONGHOUL_INSTALL_CHANNEL'];
  if (fromHost === 'msstore' || fromHost === 'macappstore') return fromHost;
  if (p.platform !== 'linux') return 'direct';
  if (isSnapRun(p.env, p.execPath)) return 'snap';
  if (p.env['APPIMAGE']) {
    // The AppImage runtime sets `APPDIR` too. A leaked `APPIMAGE` from a parent AppImage must not
    // label a .deb run, so the sidecar binary has to lie under it.
    const appDir = p.env['APPDIR'];
    if (!appDir || isUnder(p.execPath, appDir)) return 'appimage';
  }
  return p.exists(DEB_LIST_FILE) ? 'deb' : 'linux-other';
}
