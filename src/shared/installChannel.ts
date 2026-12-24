/**
 * A channel that owns an install's updates, so the app's own updater stays off.
 *
 * The sidecar decides it in `src/sidecar/platform/installKind.ts`, and the renderer names it in the
 * App Menu's update row.
 */
export type InstallChannel = 'flatpak' | 'msstore' | 'macappstore' | 'snap';

/** The words after "Updates come from". */
export const INSTALL_CHANNEL_LABELS: Record<InstallChannel, string> = {
  flatpak: 'Flatpak',
  msstore: 'the Microsoft Store',
  macappstore: 'the Mac App Store',
  snap: 'the Snap Store'
};

/**
 * Whether a store delivers this install's updates. The App Menu then shows no update row and
 * Preferences no auto-update switch, because a store user has nothing to press there. Flatpak keeps
 * the row with its "Updates come from Flatpak" note.
 *
 * Snap counts as a store. snapd refreshes a snap in the background with no user action, as
 * a store does, so a row that checks for updates or a switch for automatic updates would do
 * nothing here.
 */
export function isStoreChannel(channel: InstallChannel | null): boolean {
  return channel === 'msstore' || channel === 'macappstore' || channel === 'snap';
}

/** Whether a value is one of the channels above, for a value that crossed a process boundary. */
export function isInstallChannel(value: unknown): value is InstallChannel {
  return typeof value === 'string' && Object.hasOwn(INSTALL_CHANNEL_LABELS, value);
}
