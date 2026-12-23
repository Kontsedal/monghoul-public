/**
 * What Reveal in Sidebar shows for a Redis tab: the
 * database row the tab reads, `db0`. A tab this build cannot read, or one whose stored database is
 * not an index, reveals nothing.
 */
import type { SqlObjectTarget } from '@renderer/platform/events';
import type { RedisDatabaseLocator } from '@shared/providers/redis/redisLocator';
import { isRedisDatabaseIndex, type RedisTab } from '@shared/providers/redis/redisTab';

export function redisRevealTarget(
  tab: RedisTab
): (SqlObjectTarget & { locator: RedisDatabaseLocator }) | null {
  if (tab.unavailable || !isRedisDatabaseIndex(tab.database)) return null;
  const database = Number(tab.database);
  return {
    connectionId: tab.connectionId,
    locator: { version: 1, providerId: 'redis', kind: 'database', database },
    label: `db${database}`
  };
}
