/**
 * The SQLite catalog locator: an
 * object of the profile's main file. There is no database or schema level, because the app shows the
 * main file only; an attached file would need a new version of the locator.
 */

export type SqliteObjectKind = 'table' | 'view' | 'index' | 'trigger';

export const SQLITE_OBJECT_KINDS: readonly SqliteObjectKind[] = [
  'index',
  'table',
  'trigger',
  'view'
];

export interface SqliteLocator {
  version: 1;
  providerId: 'sqlite';
  kind: SqliteObjectKind;
  name: string;
}

/** The locator's identity as text: equal locators give equal text, and no two others do. */
export function sqliteLocatorKeyText(locator: SqliteLocator): string {
  return JSON.stringify([1, 'sqlite', locator.kind, locator.name]);
}
