/**
 * The navigation registry: one registration per provider, built from
 * a list, so a test can register a provider this build does not ship (a key browser with entry
 * points and no catalog fields) and the host builds its members through the same path.
 * MongoDB registers its tree. A provider with no registration, or with mode `none`, gets no
 * member: its connections have no native navigation in this build.
 */
import { clickhouseNavigationController } from '@renderer/features/sidebar/providerTrees/clickhouse/sidebar.clickhouseNavigation';
import { mongoNavigationController } from '@renderer/features/sidebar/providerTrees/mongodb/sidebar.mongoNavigation';
import { postgresqlNavigationController } from '@renderer/features/sidebar/providerTrees/postgresql/sidebar.postgresqlNavigation';
import { redisNavigationController } from '@renderer/features/sidebar/providerTrees/redis/sidebar.redisNavigation';
import { sqliteNavigationController } from '@renderer/features/sidebar/providerTrees/sqlite/sidebar.sqliteNavigation';
import type {
  NavigationController,
  NavigationMemberProps,
  NavigationMode,
  ProviderNavigationRegistration
} from './providerNavigationTypes';

export interface NavigationRegistry {
  /** How the provider's connections navigate; `none` for a provider with no registration. */
  modeOf(providerId: string): NavigationMode;
  /** The `{ controller, props }` the host's factory builds, or `undefined` for no member. */
  member(
    providerId: string,
    props: NavigationMemberProps
  ): { controller: NavigationController; props: NavigationMemberProps } | undefined;
  /** Every registered provider ID, in registration order. */
  readonly providerIds: readonly string[];
}

/** A registry over `entries`. A duplicate provider ID throws. */
export function createNavigationRegistry(
  entries: readonly ProviderNavigationRegistration[]
): NavigationRegistry {
  const byProvider = new Map<string, ProviderNavigationRegistration>();
  for (const entry of entries) {
    if (byProvider.has(entry.providerId)) {
      throw new Error(`Navigation for ${entry.providerId} is registered twice`);
    }
    byProvider.set(entry.providerId, entry);
  }
  return {
    modeOf: (providerId) => byProvider.get(providerId)?.mode ?? 'none',
    member: (providerId, props) => {
      const entry = byProvider.get(providerId);
      if (!entry || entry.mode === 'none') return undefined;
      return { controller: entry.controller, props };
    },
    providerIds: [...byProvider.keys()]
  };
}

/**
 * The navigation this build ships: the trees of MongoDB, PostgreSQL, ClickHouse, SQLite and
 * Redis. A release build that does not register an engine has no profile of it, so its
 * registration builds nothing.
 */
export const SHIPPED_NAVIGATION = createNavigationRegistry([
  { providerId: 'mongodb', mode: 'tree', controller: mongoNavigationController },
  { providerId: 'postgresql', mode: 'tree', controller: postgresqlNavigationController },
  { providerId: 'clickhouse', mode: 'tree', controller: clickhouseNavigationController },
  { providerId: 'sqlite', mode: 'tree', controller: sqliteNavigationController },
  { providerId: 'redis', mode: 'tree', controller: redisNavigationController }
]);
