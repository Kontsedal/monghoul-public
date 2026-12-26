/// <reference types="bun-types" />
import { existsSync } from 'node:fs';
import type { InstallChannel } from '@shared/installChannel';

/**
 * Which channel owns this install's updates, or `null` when the app updates itself.
 *
 * - `flatpak`: `flatpak update` moves the version, and the files are read-only. Two signals:
 *   `/.flatpak-info`, which flatpak writes into every sandbox, and `FLATPAK_ID`, which the sidecar
 *   inherits from the Tauri shell.
 * - `msstore`: the host sets `MONGHOUL_INSTALL_CHANNEL=msstore` when `GetCurrentPackageFullName`
 *   says it runs in a package (`src-tauri/src/msix.rs`).
 * - `macappstore`: the host was built with the `mas` feature (`src-tauri/src/mas.rs`), which also
 *   leaves out the updater plugin.
 * - `snap`: snapd refreshes the snap itself, and the updater would write an AppImage over it.
 * - `system`: any other Linux package, `linux-other` in `distributionChannel`. The updater replaces
 *   an AppImage, and a deb through `dpkg -i`. It cannot replace the rest: the AUR package holds the
 *   deb's program on a system with no dpkg, and `rpm -U` in rpm 6 refuses our unsigned rpm.
 */
export function installChannel(probe?: Partial<DistributionProbe>): InstallChannel | null {
  const p = withDefaults(probe);
  if (p.env['FLATPAK_ID'] || p.exists('/.flatpak-info')) return 'flatpak';
  if (isSnapRun(p.env, p.execPath)) return 'snap';
  const fromHost = p.env['MONGHOUL_INSTALL_CHANNEL'];
  if (fromHost === 'msstore' || fromHost === 'macappstore') return fromHost;
  return distributionChannel(p) === 'linux-other' ? 'system' : null;
}

/**
 * Whether this process runs inside the Monghoul AppImage. The AppImage runtime sets `APPDIR` beside
 * `APPIMAGE`. A leaked `APPIMAGE` from a parent AppImage must not label a .deb run, so the sidecar
 * binary has to lie under it.
 */
function isAppImageRun(p: DistributionProbe): boolean {
  if (!p.env['APPIMAGE']) return false;
  const appDir = p.env['APPDIR'];
  return !appDir || isUnder(p.execPath, appDir);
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
function isSnapRun(env: Record<string, string | undefined>, execPath: string): boolean {
  const snapDir = env['SNAP'];
  return env['SNAP_NAME'] === 'monghoul' && !!snapDir && isUnder(execPath, snapDir);
}

/**
 * Whether this is an unpackaged development run.
 *
 * The same test the logger uses to pick its dev transport: the dev script sets `NODE_ENV`, and
 * the Tauri CLI sets `TAURI_ENV_DEBUG` for a debug build. A release build sets neither.
 */
function isDevRun(env: Record<string, string | undefined>): boolean {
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

/** What the two channel functions read. A test sets these; the app uses the real process. */
export interface DistributionProbe {
  platform: NodeJS.Platform;
  execPath: string;
  env: Record<string, string | undefined>;
  exists: (path: string) => boolean;
}

function withDefaults(probe?: Partial<DistributionProbe>): DistributionProbe {
  return {
    platform: process.platform,
    execPath: process.execPath,
    env: process.env,
    exists: existsSync,
    ...probe
  };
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
  const p = withDefaults(probe);
  if (isDevRun(p.env)) return 'dev';
  if (p.env['FLATPAK_ID'] || p.exists('/.flatpak-info')) return 'flatpak';
  const fromHost = p.env['MONGHOUL_INSTALL_CHANNEL'];
  if (fromHost === 'msstore' || fromHost === 'macappstore') return fromHost;
  if (p.platform !== 'linux') return 'direct';
  if (isSnapRun(p.env, p.execPath)) return 'snap';
  if (isAppImageRun(p)) return 'appimage';
  return p.exists(DEB_LIST_FILE) ? 'deb' : 'linux-other';
}
