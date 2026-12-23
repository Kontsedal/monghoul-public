/**
 * The palette's connection filter. Pure functions of the rows,
 * kept out of the controller for its 800-line cap.
 *
 * The filter starts at All connections on every open. It narrows the rows and the pill counts
 * alike, because both read the same filtered list. Current connection is a choice the user makes;
 * the palette never applies it by itself. A removed connection stays chosen, shown as unavailable,
 * until the user changes it. The Database type filter is `commandPalette.typeFilter.ts`.
 */
import type { CommandTab } from './commandPalette.commands';
import type { CommandCandidate, ConnectionChoice, PaletteCandidate } from './commandPalette.types';

/** A profile as the connection filter lists it: any engine's summary, or a MongoDB record. */
export interface ConnectionProfile {
  id: string;
  name: string;
  color?: string | null;
  providerId?: string;
}

/** The rows of the chosen connection; every row with no filter. */
export function rowsOfConnection(
  rows: PaletteCandidate[],
  connectionId: string | null
): PaletteCandidate[] {
  if (connectionId === null) return rows;
  return rows.filter((row) => row.connectionId === connectionId);
}

/**
 * The command rows under a connection filter. A command that acts on the current tab is hidden
 * when that tab is on another connection: the filter never retargets it. A global command stays.
 */
export function commandsOfConnection(
  rows: CommandCandidate[],
  tab: CommandTab | null,
  connectionId: string | null
): CommandCandidate[] {
  if (connectionId === null) return rows;
  return rows.filter((row) => !row.targetTabId || tab?.connectionId === connectionId);
}

/**
 * The filter's choices: every profile of every engine, or of the chosen type, and the
 * chosen one when it was removed.
 */
export function connectionChoices(
  profiles: readonly ConnectionProfile[],
  chosen: string | null,
  type: string | null = null
): ConnectionChoice[] {
  const ofType =
    type === null ? profiles : profiles.filter((p) => (p.providerId ?? 'mongodb') === type);
  const choices: ConnectionChoice[] = ofType.map((profile) => ({
    id: profile.id,
    name: profile.name,
    ...(profile.color ? { color: profile.color } : {})
  }));
  if (chosen !== null && !choices.some((choice) => choice.id === chosen)) {
    choices.push({ id: chosen, name: 'Unavailable connection', unavailable: true });
  }
  return choices;
}
