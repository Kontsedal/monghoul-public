/**
 * What Reveal in Sidebar shows for a SQL draft: the table a Browse draft came from, else the
 * database the draft runs in. A draft this build cannot read reveals nothing, and neither does a
 * SQLite draft with no table: SQLite has no database row.
 */
import type { SqlObjectTarget } from '@renderer/platform/events';
import { clickhouseDatabaseLocator } from '@shared/providers/clickhouse/clickhouseNavigation';
import type { ProviderQueryTab } from '@shared/providers/providerTab';

export function sqlRevealTarget(tab: ProviderQueryTab): SqlObjectTarget | null {
  if (tab.unavailable) return null;
  if (tab.originResource) {
    return { connectionId: tab.connectionId, locator: tab.originResource, label: tab.title };
  }
  const database = tab.request.database;
  if (!database || tab.providerId === 'sqlite') return null;
  return {
    connectionId: tab.connectionId,
    locator:
      tab.providerId === 'clickhouse'
        ? clickhouseDatabaseLocator(database)
        : { version: 1, providerId: 'postgresql', kind: 'database', database },
    label: database
  };
}
