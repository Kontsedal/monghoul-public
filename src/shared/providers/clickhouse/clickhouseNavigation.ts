/**
 * The ClickHouse rows of the connection tree as IDs: the
 * locator key, a database or object row's `pr:` ID, a group row's `nav:` ID and the path Reveal
 * opens. The IDs are PostgreSQL's (`../postgresql/postgresqlNavigation.ts`), so the sidebar saves
 * and restores them the same way, and the sidecar's `providerResourceId` gives the same `pr:` ID.
 */
import { sha256Hex } from '../../sha256';
import { type ClickhouseLocator, clickhouseLocatorKeyText } from './clickhouseLocator';

type DatabaseLocator = Extract<ClickhouseLocator, { kind: 'database' }>;

/** The locator key, as the sidecar's `clickhouseLocatorKey` computes it. */
export function clickhouseLocatorKey(locator: ClickhouseLocator): string {
  return sha256Hex(clickhouseLocatorKeyText(locator));
}

export function clickhouseDatabaseLocator(database: string): DatabaseLocator {
  return { version: 1, providerId: 'clickhouse', kind: 'database', database };
}

/** A database or object row's ID: `pr:` and the hash of the profile and the key. */
export function clickhouseResourceRowId(connectionId: string, locator: ClickhouseLocator): string {
  return `pr:${sha256Hex(JSON.stringify([connectionId, clickhouseLocatorKey(locator)]))}`;
}

/** A pin's ID, as the sidecar makes it: `pp:` and the hash of the profile and the key. */
export function clickhousePinId(connectionId: string, locator: ClickhouseLocator): string {
  return `pp:${sha256Hex(JSON.stringify([connectionId, clickhouseLocatorKey(locator)]))}`;
}

/** A group row's ID under the database `database` of the connection. */
export function clickhouseGroupRowId(
  connectionId: string,
  database: DatabaseLocator,
  groupId: string
): string {
  const parentKey = clickhouseLocatorKey(database);
  return `nav:${sha256Hex(JSON.stringify(['clickhouse', connectionId, parentKey, groupId]))}`;
}

/**
 * The rows that lead to a resource, root first (Reveal): the root and the database, whose children
 * are its objects; the last is the resource's own row.
 */
export function clickhouseRevealPath(
  connectionId: string,
  locator: ClickhouseLocator
): { open: string[]; row: string } {
  const root = `connection:${connectionId}`;
  const database = clickhouseDatabaseLocator(locator.database);
  const databaseRow = clickhouseResourceRowId(connectionId, database);
  if (locator.kind === 'database') return { open: [root], row: databaseRow };
  return { open: [root, databaseRow], row: clickhouseResourceRowId(connectionId, locator) };
}
