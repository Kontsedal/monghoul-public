/**
 * The palette's half of the log commands: the profile a scoped command
 * names, and the check before its Enter runs.
 *
 * A scoped command binds the active tab's connection when the palette opens. The row names the
 * connection and its engine, and the row of a deleted profile is unavailable. Enter checks the
 * profile again, because it can be deleted while the palette is open, and runs nothing then.
 */
import type { AppDeps } from '@renderer/platform/deps';
import { type LogCommandId, openLogsCommand } from '@renderer/platform/logCommands';
import { notePaletteAction } from '@renderer/utils/telemetryRollup';
import { type CommandConnection, DELETED_CONNECTION_TEXT } from './commandPalette.commands';
import type { CommandCandidate } from './commandPalette.types';

/** Just enough of a profile summary (`providerProfiles.list`). */
interface ProfileSummaryLike {
  id: string;
  name: string;
  providerId?: string | null;
}

export function profileOf(
  profiles: readonly ProfileSummaryLike[],
  connectionId: string
): CommandConnection | null {
  const profile = profiles.find((p) => p.id === connectionId);
  return profile ? { name: profile.name, providerId: profile.providerId ?? 'mongodb' } : null;
}

/** Whether the row may run: an unscoped command, or a scoped one whose profile still exists. */
export function logCommandHolds(
  result: Pick<CommandCandidate, 'scopeConnectionId' | 'unavailableReason'>,
  profiles: readonly ProfileSummaryLike[]
): boolean {
  if (result.scopeConnectionId === undefined) return true;
  if (result.unavailableReason !== undefined) return false;
  return profileOf(profiles, result.scopeConnectionId) !== null;
}

/**
 * Enter on a log command row: the Logs window with the scope the row bound when the palette
 * opened, which a chord's run cannot carry, and nothing else. No read of the target, no connect,
 * no retry. A deleted profile's command runs nothing and says why. Telemetry records the command
 * ID only.
 */
export function runLogCommand(
  deps: Pick<AppDeps, 'modals' | 'toast'>,
  result: Pick<CommandCandidate, 'scopeConnectionId' | 'unavailableReason'>,
  commandId: LogCommandId,
  profiles: readonly ProfileSummaryLike[]
): void {
  if (!logCommandHolds(result, profiles)) {
    deps.toast.info(DELETED_CONNECTION_TEXT);
    return;
  }
  // After the palette's own close, as a command's run is (`runPaletteCommand`), so its focus
  // return cannot land after the window's first focus.
  setTimeout(() => {
    const opened = openLogsCommand(
      (initialFilter) => deps.modals.openRegistry('logs', { initialFilter }),
      commandId,
      result.scopeConnectionId ?? null
    );
    if (opened) notePaletteAction(commandId);
  }, 0);
}
