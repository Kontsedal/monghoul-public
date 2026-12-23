/**
 * The palette's Database type filter, pure, beside the connection filter
 * (`commandPalette.filters.ts`). A row's engine is its `providerId`, else its connection's (a
 * MongoDB row has none, so a MongoDB profile's row is `mongodb`); a row with no connection has no
 * engine and a type filter drops it. Commands never pass through here, so the filter never
 * retargets Run or Stop. Changing the type clears a chosen connection of another engine; a removed
 * chosen connection stays, shown unavailable.
 */
import type { ProfileSummary } from '@shared/providers/mongodb/mongoProfileInput';
import type { PaletteCandidate, PaletteType, TypeFilter } from './commandPalette.types';

export type { PaletteType, TypeFilter } from './commandPalette.types';

/** The engines the filter offers, in the order it lists them. */
export const PALETTE_TYPES: readonly PaletteType[] = [
  'mongodb',
  'postgresql',
  'sqlite',
  'redis',
  'clickhouse'
];

export const TYPE_LABELS: Record<PaletteType, string> = {
  mongodb: 'MongoDB',
  postgresql: 'PostgreSQL',
  sqlite: 'SQLite',
  redis: 'Redis',
  clickhouse: 'ClickHouse'
};

/** Each profile's engine, by its ID. */
export function enginesOf(profiles: readonly ProfileSummary[]): Map<string, string> {
  return new Map(profiles.map((profile) => [profile.id, profile.providerId]));
}

/** The engine of one row; undefined for a row with no connection. */
export function engineOfRow(
  row: PaletteCandidate,
  engines: ReadonlyMap<string, string>
): string | undefined {
  if (row.providerId) return row.providerId;
  if (!row.connectionId) return undefined;
  return engines.get(row.connectionId) ?? 'mongodb';
}

/** The rows of the chosen engine; every row with no filter. */
export function rowsOfType(
  rows: PaletteCandidate[],
  type: TypeFilter,
  engines: ReadonlyMap<string, string>
): PaletteCandidate[] {
  if (type === null) return rows;
  return rows.filter((row) => engineOfRow(row, engines) === type);
}

/**
 * The filter's choices: the engines that have a profile, and the chosen one when its last
 * profile was removed. Empty when there is one engine or none: a filter of one choice is noise.
 */
export function typeChoices(
  profiles: readonly ProfileSummary[],
  chosen: TypeFilter
): PaletteType[] {
  const present = new Set(profiles.map((profile) => profile.providerId));
  const choices = PALETTE_TYPES.filter((type) => present.has(type) || type === chosen);
  return choices.length > 1 || chosen !== null ? choices : [];
}

/**
 * The type after `current` in All types then the choices, wrapping; undefined when there is
 * nothing to choose (the filter is hidden).
 */
export function nextType(
  choices: readonly PaletteType[],
  current: TypeFilter
): TypeFilter | undefined {
  if (choices.length === 0) return undefined;
  const sequence: TypeFilter[] = [null, ...choices];
  return sequence[(sequence.indexOf(current) + 1) % sequence.length] ?? null;
}

/**
 * The connection filter after a type change: kept when it is of that engine, when the type is All
 * types, or when its profile is gone (it stays as unavailable); else cleared.
 */
export function reconcileConnection(
  type: TypeFilter,
  connectionId: string | null,
  engines: ReadonlyMap<string, string>
): string | null {
  if (type === null || connectionId === null) return connectionId;
  const engine = engines.get(connectionId);
  if (engine === undefined) return connectionId;
  return engine === type ? connectionId : null;
}
