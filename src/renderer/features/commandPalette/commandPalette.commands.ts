/**
 * The palette's command rows, adapted from the command catalog in `keybindings/commands.ts`; there
 * is no second registry. The adapter:
 *
 * 1. Lists only what can run. A handler is registered by the surface that owns it (`result.copy`
 *    only while a table is mounted), so a command whose surface is gone would be a dead row.
 *    `deps.keybindings.registeredCommands()` is the snapshot, taken per open.
 * 2. Hides opening the palette, Escape, and the "go to tab N" family, which make no sense as rows.
 */

import { formatChord } from '@renderer/keybindings/chord';
import { COMMAND_MAP, resolveKeys } from '@renderer/keybindings/commands';
import type { CommandId, KeybindingOverrides } from '@renderer/keybindings/types';
import { isLogCommand, isScopedLogCommand, logCommandScope } from '@renderer/platform/logCommands';
import { currentTabId } from '@renderer/workspace/currentTab';
import {
  CLICKHOUSE_DISPLAY_NAME,
  POSTGRESQL_DISPLAY_NAME,
  REDIS_DISPLAY_NAME,
  SQLITE_DISPLAY_NAME
} from '@shared/providers/providerTypes';
import type { TabType } from '@shared/types';
import type { CommandCandidate } from './commandPalette.types';
import type { OpenTabRow } from './items/commandPalette.items';

/** The tab the window's commands act on, as the palette names it. */
export interface CommandTab {
  id: string;
  type: TabType;
  title: string;
  connectionId?: string;
}

/**
 * Commands that have a handler but should never be a palette row.
 *
 * - `app.toggleCommandPalette` — it is the thing you are already inside.
 * - `app.closeDialog` — Escape. The footer already says what Escape does.
 * - `tab.goToNumber` — one id covering nine chords; there is no single action to run.
 * - the palette's own keys: they act on the palette, which a run from its own row closes.
 * - `toast.runAction` — its handler is always there, and a row would run nothing when no toast
 *   has an action. The toast's own button is the pointer's route.
 */
const HIDDEN: ReadonlySet<CommandId> = new Set<CommandId>([
  'app.toggleCommandPalette',
  'app.closeDialog',
  'tab.goToNumber',
  'palette.category.next',
  'palette.category.previous',
  'palette.preview.toggle',
  'palette.row.copy',
  'palette.row.secondary',
  'palette.note.action',
  'palette.type.next',
  'toast.runAction'
]);

/** A profile as a log command names it: its name and its engine. */
export interface CommandConnection {
  name: string;
  providerId: string;
}

const ENGINE_NAMES: Record<string, string> = {
  mongodb: 'MongoDB',
  postgresql: POSTGRESQL_DISPLAY_NAME,
  clickhouse: CLICKHOUSE_DISPLAY_NAME,
  sqlite: SQLITE_DISPLAY_NAME,
  redis: REDIS_DISPLAY_NAME
};

/** The text a deleted profile's scoped log command shows; its Enter runs nothing. */
export const DELETED_CONNECTION_TEXT = 'This connection was deleted, so the command has no scope.';

/**
 * The scope fields of a log command row. A scoped one binds the active tab's
 * connection and names it with its engine; with no connection it is no row. A connection whose
 * profile is gone makes the row unavailable.
 */
function logScopeOf(
  id: CommandId,
  tab: CommandTab | null,
  connectionOf: (connectionId: string) => CommandConnection | null
): Partial<CommandCandidate> | null {
  if (!isLogCommand(id)) return {};
  if (!isScopedLogCommand(id)) return { scope: logCommandScope(id, null) };
  const connectionId = tab?.connectionId;
  if (!connectionId || !tab) return null;
  const profile = connectionOf(connectionId);
  const named = profile
    ? `${profile.name} (${ENGINE_NAMES[profile.providerId] ?? profile.providerId})`
    : 'a deleted connection';
  return {
    scope: logCommandScope(id, named),
    scopeConnectionId: connectionId,
    targetTabId: tab.id,
    ...(profile ? {} : { unavailableReason: DELETED_CONNECTION_TEXT })
  };
}

/**
 * Turn the registered command ids into palette rows.
 *
 * `overrides` is read so a rebound command shows the chord the user actually has, not the default
 * — the palette is the one place both halves of that are visible at once.
 *
 * A command that acts on the current tab (`tabTypes`) is a row only when that tab is of one of
 * its types, and the row names the tab. A handler resolves the tab when it runs, so a row over a
 * tab it does not fit would do nothing.
 */
export function buildCommandResults(
  registered: readonly CommandId[],
  overrides: KeybindingOverrides,
  tab: CommandTab | null,
  connectionOf: (connectionId: string) => CommandConnection | null = () => null
): CommandCandidate[] {
  const results: CommandCandidate[] = [];
  for (const id of registered) {
    if (HIDDEN.has(id)) continue;
    const command = COMMAND_MAP[id];
    if (!command) continue;
    const onTab = command.tabTypes !== undefined;
    if (onTab && !(tab && command.tabTypes?.includes(tab.type))) continue;
    const logScope = logScopeOf(id, tab, connectionOf);
    if (logScope === null) continue;
    results.push({
      id: `command:${id}`,
      kind: 'command',
      category: 'command',
      connectionId: '',
      connectionName: '',
      commandId: id,
      label: command.title,
      commandCategory: command.category,
      description: command.description,
      keys: resolveKeys(overrides, id).map((key) => formatChord(key)),
      ...(onTab && tab ? { targetTitle: tab.title, targetTabId: tab.id } : {}),
      ...logScope
    });
  }
  // The catalog's own order is by category, which is the order the Hotkeys modal prints and the
  // one a reader of `commands.ts` expects. `registered` is insertion-ordered by whichever surface
  // mounted first, which is meaningless — so sort back onto the catalog's order.
  const catalogOrder = Object.keys(COMMAND_MAP) as CommandId[];
  results.sort((a, b) => catalogOrder.indexOf(a.commandId) - catalogOrder.indexOf(b.commandId));
  return results;
}

/** The tab commands act on; a detached window's comes from the open tabs list. */
export function commandTabOf(
  shell: Parameters<typeof currentTabId>[0],
  openTabs: () => readonly OpenTabRow[],
  detachedTabId: string | null
): CommandTab | null {
  const id = currentTabId(shell, detachedTabId);
  if (!id) return null;
  const meta = shell?.tabMeta[id];
  if (meta) {
    return {
      id,
      type: meta.type,
      title: meta.title,
      ...(meta.connectionId ? { connectionId: meta.connectionId } : {})
    };
  }
  const row = openTabs().find((tab) => tab.id === id);
  if (!row) return null;
  const connectionId = (row.data as { connectionId?: string } | null)?.connectionId;
  return {
    id,
    type: row.type as TabType,
    title: row.title,
    ...(connectionId ? { connectionId } : {})
  };
}
