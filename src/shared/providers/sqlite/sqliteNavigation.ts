/**
 * The SQLite rows of the connection tree as IDs: the locator key, an
 * object row's `pr:` ID, a pin's `pp:` ID and the path Reveal opens. The
 * IDs are every SQL engine's (`../postgresql/postgresqlNavigation.ts`), so the sidebar saves and
 * restores them the same way, and the sidecar's `providerResourceId` gives the same `pr:` ID.
 *
 * The tree has one level under the profile: the objects in one flat list with a kind icon, one kind
 * after another, as ClickHouse's database and PostgreSQL's schema.
 */
import { sha256Hex } from '../../sha256';
import { type SqliteLocator, type SqliteObjectKind, sqliteLocatorKeyText } from './sqliteLocator';

/** The locator key, as the sidecar's `sqliteLocatorKey` computes it. */
export function sqliteLocatorKey(locator: SqliteLocator): string {
  return sha256Hex(sqliteLocatorKeyText(locator));
}

/** An object row's ID: `pr:` and the hash of the profile and the key. */
export function sqliteResourceRowId(connectionId: string, locator: SqliteLocator): string {
  return `pr:${sha256Hex(JSON.stringify([connectionId, sqliteLocatorKey(locator)]))}`;
}

/** A pin's ID, as the sidecar makes it: `pp:` and the hash of the profile and the key. */
export function sqlitePinId(connectionId: string, locator: SqliteLocator): string {
  return `pp:${sha256Hex(JSON.stringify([connectionId, sqliteLocatorKey(locator)]))}`;
}

/** The kinds under a profile, in the order the tree draws them, one kind after another. */
export const SQLITE_KIND_ORDER: readonly SqliteObjectKind[] = ['table', 'view', 'index', 'trigger'];

/** Where Reveal goes: the root opens, and the object's row has the focus. */
export function sqliteRevealPath(
  connectionId: string,
  locator: SqliteLocator
): { open: string[]; row: string } {
  return { open: [`connection:${connectionId}`], row: sqliteResourceRowId(connectionId, locator) };
}
