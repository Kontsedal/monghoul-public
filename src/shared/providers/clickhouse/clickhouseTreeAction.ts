/**
 * The write actions of a ClickHouse tree row:
 * Drop of a table, a view, a materialized view or a dictionary, Clear All Rows (TRUNCATE) of a
 * table, and Rename of the same four. The sidecar builds the statement from the action,
 * the locator and the new name, as PostgreSQL's (`sqlTreeAction.ts`), so the renderer never sends
 * SQL. Pure.
 *
 * A database has Drop and Rename. DROP DATABASE drops every table inside,
 * so the sidecar's precheck refuses a database that holds an object, and it refuses the
 * connection's own database for both. A system database is never changed from the tree.
 */
import { type SqlTreeActionId, SqlTreeActionRefusal } from '../sql/sqlTreeAction';
import { CH_SYSTEM_DATABASES } from './clickhouseLimits';
import type { ClickhouseLocator } from './clickhouseLocator';
import { quoteClickhouseIdentifier } from './clickhouseQuote';

/** Whether a database is ClickHouse's own, where the tree offers no action that writes. */
export function isClickhouseSystemDatabase(database: string): boolean {
  return (CH_SYSTEM_DATABASES as readonly string[]).includes(database);
}

/** The keyword of a Drop: a materialized view drops with DROP VIEW. */
const DROP_KEYWORDS = {
  table: 'TABLE',
  view: 'VIEW',
  'materialized-view': 'VIEW',
  dictionary: 'DICTIONARY'
} as const;

/**
 * Why `next` cannot be the new name of an object now named `current`, or null. The name
 * is quoted, so a dot, a slash and a backslash are allowed. The longest name depends on the
 * database's name, so the server checks the length and its text says the limit.
 */
export function clickhouseRenameProblem(current: string, next: string): string | null {
  if (next.length === 0) return 'Enter a new name.';
  if (next === current) return 'The new name is the current name.';
  if (next.includes('\0')) return 'A name cannot hold a NUL character.';
  if (next.trim() !== next) return 'A name cannot start or end with a space.';
  return null;
}

/**
 * A database's Drop or Rename: `DROP DATABASE IF EXISTS `db`` or `RENAME DATABASE `a` TO
 * `b``. A database has no Clear All Rows, and a system name is refused as the new name. The
 * precheck (`clickhouseDatabasePrecheck`) refuses a database that is not empty or is the
 * connection's own.
 */
function databaseStatement(action: SqlTreeActionId, database: string, newName?: string): string {
  const quoted = quoteClickhouseIdentifier(database);
  if (action === 'truncate') throw new SqlTreeActionRefusal('Clear All Rows is for a table.');
  if (action === 'drop') return `DROP DATABASE IF EXISTS ${quoted}`;
  const problem = clickhouseRenameProblem(database, newName ?? '');
  if (problem !== null) throw new SqlTreeActionRefusal(problem);
  if (isClickhouseSystemDatabase(newName ?? '')) {
    throw new SqlTreeActionRefusal(`${newName} is the name of a system database.`);
  }
  return `RENAME DATABASE ${quoted} TO ${quoteClickhouseIdentifier(newName ?? '')}`;
}

/** The connection's own database: a Drop or a Rename would leave the profile with no database. */
export function defaultDatabaseText(database: string): string {
  return `${database} is the connection's own database. Choose another database in the connection's settings first.`;
}

/** A database that holds objects: DROP DATABASE would drop every one. */
export function databaseNotEmptyText(database: string, objects: number): string {
  const noun = objects === 1 ? 'table, view or dictionary' : 'tables, views or dictionaries';
  return `Only an empty database can be dropped. ${database} holds ${objects} ${noun}.`;
}

/**
 * The ClickHouse statement of `action` on `locator`: `TRUNCATE TABLE `db`.`t``, `DROP <KIND> IF
 * EXISTS` with the quoted name, or `RENAME TABLE|DICTIONARY `db`.`a` TO `db`.`b``. A view and a
 * materialized view rename with RENAME TABLE, and the new name stays in the same database.
 * No IF EXISTS on a rename: an object that is gone fails with the server's text. No SYNC and no
 * ON CLUSTER. A pair the tree does not offer, a database, a system database and a bad new name
 * are refused.
 */
export function clickhouseActionStatement(
  action: SqlTreeActionId,
  locator: ClickhouseLocator,
  newName?: string
): string {
  if (isClickhouseSystemDatabase(locator.database)) {
    throw new SqlTreeActionRefusal(
      `The system database ${locator.database} cannot be changed from the tree.`
    );
  }
  if (locator.kind === 'database') return databaseStatement(action, locator.database, newName);
  const name = `${quoteClickhouseIdentifier(locator.database)}.${quoteClickhouseIdentifier(locator.name)}`;
  if (action === 'truncate') {
    if (locator.kind !== 'table') throw new SqlTreeActionRefusal('Clear All Rows is for a table.');
    return `TRUNCATE TABLE ${name}`;
  }
  if (action === 'drop') return `DROP ${DROP_KEYWORDS[locator.kind]} IF EXISTS ${name}`;
  const problem = clickhouseRenameProblem(locator.name, newName ?? '');
  if (problem !== null) throw new SqlTreeActionRefusal(problem);
  const keyword = locator.kind === 'dictionary' ? 'DICTIONARY' : 'TABLE';
  const to = `${quoteClickhouseIdentifier(locator.database)}.${quoteClickhouseIdentifier(newName ?? '')}`;
  return `RENAME ${keyword} ${name} TO ${to}`;
}
