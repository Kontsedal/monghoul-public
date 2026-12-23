/**
 * The palette's Redis rows: a profile, a
 * cached database of it as `db<N>`, and a pinned key. Every row comes from a list the app keeps
 * already: the profile summaries, the catalog cache of databases and the pin list. No row comes
 * from a scan, so a key that is not pinned never shows, and the palette has no refresh verb for a
 * Redis row. A pure function of those lists.
 */
import type { SqlPin } from '@renderer/data/queries/catalog/postgresqlCatalog';
import type { SqlCachedDatabase } from '@renderer/data/queries/catalog/sqlCachedObjects';
import type { ProfileSummary } from '@shared/providers/mongodb/mongoProfileInput';
import type { PaletteCandidate } from '../commandPalette.types';

export function buildRedisItems(
  profiles: readonly ProfileSummary[],
  databases: readonly SqlCachedDatabase[],
  pins: readonly SqlPin[]
): PaletteCandidate[] {
  const items: PaletteCandidate[] = [];
  for (const profile of profiles) {
    if (profile.providerId !== 'redis') continue;
    const row = {
      connectionId: profile.id,
      connectionName: profile.name,
      ...(profile.color ? { connectionColor: profile.color } : {}),
      providerId: 'redis' as const
    };
    items.push({
      ...row,
      id: `connection:${profile.id}`,
      kind: 'connection',
      category: 'connection',
      label: profile.name
    });
    // The cache holds other engines' databases too: only this profile's, by number.
    const own = databases
      .filter((database) => database.connectionId === profile.id)
      .map((database) => Number(database.name))
      .filter((index) => Number.isInteger(index))
      .sort((a, b) => a - b);
    for (const index of own) {
      items.push({
        ...row,
        id: `redisDatabase:${profile.id}:${index}`,
        kind: 'redisDatabase',
        category: 'database',
        label: `db${index}`,
        dbName: `db${index}`,
        database: index
      });
    }
    for (const pin of pins) {
      if (pin.providerId !== 'redis' || pin.connectionId !== profile.id) continue;
      if (pin.locator.providerId !== 'redis' || pin.locator.kind !== 'key') continue;
      const dbName = `db${pin.locator.database}`;
      items.push({
        ...row,
        id: `redisKey:${pin.id}`,
        kind: 'redisKey',
        category: 'collection',
        label: pin.displayName || dbName,
        dbName,
        isPinned: true,
        key: { database: pin.locator.database, base64: pin.locator.key.base64 }
      });
    }
  }
  return items;
}
