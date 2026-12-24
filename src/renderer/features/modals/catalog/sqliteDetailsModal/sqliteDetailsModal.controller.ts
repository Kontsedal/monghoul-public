/**
 * The details of one SQLite object: the SQL details window
 * (`../catalogDetails.controller.ts`) with SQLite's describe, its double-quoted name and its
 * Browse. The describe reads `sqlite_schema` and the PRAGMA table functions; it runs no query on
 * the object. A table and a view can be browsed: Browse opens `SELECT * FROM "name" LIMIT 100`.
 */
import { sqliteDetailsQuery } from '@renderer/data/queries/catalog/sqliteCatalog';
import type { SqliteObjectDescription } from '@shared/providers/sqlite/sqliteCatalog';
import type { SqliteLocator } from '@shared/providers/sqlite/sqliteLocator';
import { quoteSqliteName } from '@shared/providers/sqlite/sqliteQuote';
import {
  type CatalogDetailsProps,
  createCatalogDetailsController
} from '../catalogDetails.controller';

export type SqliteDetailsModalProps = CatalogDetailsProps<SqliteLocator>;

const KIND_WORD: Record<SqliteLocator['kind'], string> = {
  table: 'Table',
  view: 'View',
  index: 'Index',
  trigger: 'Trigger'
};

const AVAILABLE = { state: 'available' } as const;

export const sqliteDetailsModalController = createCatalogDetailsController<
  SqliteLocator,
  SqliteObjectDescription,
  typeof AVAILABLE
>({
  query: sqliteDetailsQuery,
  nameOf: (locator) => quoteSqliteName(locator.name),
  kindLabelOf: (locator) => KIND_WORD[locator.kind],
  // An index and a trigger have no rows to browse.
  browseOf: (described) =>
    described.kind === 'table' || described.kind === 'view' ? AVAILABLE : null,
  browseLocatorOf: (locator) => ({
    ...locator,
    kind: locator.kind === 'view' ? 'view' : 'table'
  })
});
