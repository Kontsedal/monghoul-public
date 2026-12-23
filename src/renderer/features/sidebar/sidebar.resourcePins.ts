/**
 * The Pinned section's SQL rows: each PostgreSQL,
 * ClickHouse, SQLite or Redis pin with its display name, its profile's name and colour, and whether the cache says the object
 * is gone. A pin keeps its locator, so a dropped or renamed object shows `Resource unavailable`
 * and never a guessed name.
 */
import { type Ctx, computed, createQuery, type ReadSignal } from '@kontsedal/olas-core';
import { sqlPinsQuery } from '@renderer/data/queries/catalog/postgresqlCatalog';
import { providerProfilesListQuery } from '@renderer/data/queries/connections/providerProfiles';
import type { ClickhouseLocator } from '@shared/providers/clickhouse/clickhouseLocator';
import type { PostgresqlLocator } from '@shared/providers/postgresql/postgresqlLocator';
import type { RedisLocator } from '@shared/providers/redis/redisLocator';
import type { SqliteLocator } from '@shared/providers/sqlite/sqliteLocator';
import type { CatalogRowKind } from './rows/sidebar.rows';

/** One SQL pin as the Pinned section draws it. */
export type PinnedResource = PinnedResourceBase &
  (
    | { providerId: 'postgresql'; locator: PostgresqlLocator }
    | { providerId: 'clickhouse'; locator: ClickhouseLocator }
    | { providerId: 'sqlite'; locator: SqliteLocator }
    | { providerId: 'redis'; locator: RedisLocator }
  );

interface PinnedResourceBase {
  id: string;
  connectionId: string;
  connectionName: string;
  color?: string;
  displayName: string;
  kind: CatalogRowKind;
  /** A listing of the current revision saw the object gone. */
  unavailable: boolean;
}

export interface SidebarResourcePins {
  readonly resourcePins: ReadSignal<readonly PinnedResource[]>;
  /** Removes the pin and its node; the server's `providerPins:changed` re-reads the section. */
  unpinResource(pinId: string): Promise<void>;
}

export function createSidebarResourcePins(ctx: Ctx): SidebarResourcePins {
  const pins = createQuery(ctx, sqlPinsQuery, { key: () => [] });
  const summaries = createQuery(ctx, providerProfilesListQuery, { key: () => [] });
  const resourcePins = computed<readonly PinnedResource[]>(() => {
    const profiles = new Map((summaries.data.value ?? []).map((row) => [row.id, row]));
    return (pins.data.value ?? []).flatMap((pin): PinnedResource[] => {
      const profile = profiles.get(pin.connectionId);
      if (!profile) return [];
      const base = {
        id: pin.id,
        connectionId: pin.connectionId,
        connectionName: profile.name,
        ...(profile.color ? { color: profile.color } : {}),
        displayName: pin.displayName,
        kind: pin.locator.kind,
        unavailable: pin.state === 'unavailable'
      };
      // The pin's saved locator is its menu's target, typed by its engine.
      if (pin.providerId === 'clickhouse') {
        return [{ ...base, providerId: 'clickhouse' as const, locator: pin.locator }];
      }
      if (pin.providerId === 'sqlite') {
        return [{ ...base, providerId: 'sqlite' as const, locator: pin.locator }];
      }
      // A Redis pin's state is what the last read of its key found, else `unknown`: the cache
      // holds databases, never keys.
      if (pin.providerId === 'redis') {
        const kind = pin.locator.kind === 'key' ? 'key' : 'database';
        return [{ ...base, kind, providerId: 'redis' as const, locator: pin.locator }];
      }
      return [{ ...base, providerId: 'postgresql' as const, locator: pin.locator }];
    });
  });
  return {
    resourcePins,
    async unpinResource(pinId: string): Promise<void> {
      await ctx.deps.trpc.providerCatalog.unpin.mutate({ pinId });
    }
  };
}
