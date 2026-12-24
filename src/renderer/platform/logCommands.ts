/**
 * The four Ctrl+K log commands. Each opens the Operation Logs window with a closed filter and
 * nothing else (no read, connect or retry): `logs.open` (All), `logs.forConnection` (All, current
 * connection), `logs.attemptsForConnection` (Connections view, current connection),
 * `logs.failedAttempts` (Failed connections, every profile). The current connection is the active
 * tab's. The root registers the handlers (`useGlobalCommands`), so a detached window has none and
 * the palette does not list them there.
 */

import type { CommandId } from '@renderer/keybindings/types';
import type { LogsPresetFilter } from '@renderer/workspace/modals/modalProps';

export const LOG_COMMAND_IDS = [
  'logs.open',
  'logs.forConnection',
  'logs.attemptsForConnection',
  'logs.failedAttempts'
] as const satisfies readonly CommandId[];

export type LogCommandId = (typeof LOG_COMMAND_IDS)[number];

export function isLogCommand(id: string | undefined): id is LogCommandId {
  return (LOG_COMMAND_IDS as readonly string[]).includes(id ?? '');
}

/** The commands that act on the current connection, and need one. */
export function isScopedLogCommand(id: string | undefined): boolean {
  return id === 'logs.forConnection' || id === 'logs.attemptsForConnection';
}

/**
 * The closed filter a command opens the window with, or `null` when a scoped command has no
 * connection to act on.
 */
export function logCommandFilter(
  id: LogCommandId,
  connectionId: string | null
): LogsPresetFilter | null {
  switch (id) {
    case 'logs.open':
      return { viewId: 'all' };
    case 'logs.failedAttempts':
      return { viewId: 'failed-connections' };
    case 'logs.forConnection':
      return connectionId === null ? null : { viewId: 'all', connectionId };
    case 'logs.attemptsForConnection':
      return connectionId === null ? null : { viewId: 'connections', connectionId };
  }
}

/** The words of a command's scope, for the palette's preview. */
export function logCommandScope(id: LogCommandId, connection: string | null): string {
  switch (id) {
    case 'logs.open':
      return 'Every operation log';
    case 'logs.failedAttempts':
      return 'Failed connection attempts of every connection';
    case 'logs.forConnection':
      return `Operation logs of ${connection ?? 'the current connection'}`;
    case 'logs.attemptsForConnection':
      return `Connection attempts for ${connection ?? 'the current connection'}`;
  }
}

/**
 * Open the window. Answers whether it opened, so a chord with no connection to act on is
 * declined and the key goes on.
 */
export function openLogsCommand(
  openLogs: (initialFilter: LogsPresetFilter) => void,
  id: LogCommandId,
  connectionId: string | null
): boolean {
  const filter = logCommandFilter(id, connectionId);
  if (filter === null) return false;
  openLogs(filter);
  return true;
}
