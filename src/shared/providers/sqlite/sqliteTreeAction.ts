/**
 * The write actions of a SQLite tree row: Drop of a table, a view, an index or a trigger, Clear All Rows of a
 * table (`DELETE FROM`, SQLite has no TRUNCATE), and Rename of a table. SQLite renames a table
 * only (`ALTER TABLE ... RENAME TO`). The sidecar builds the statement from the action, the locator
 * and the new name, as PostgreSQL's and ClickHouse's (`sqlTreeAction.ts`), so the renderer never
 * sends SQL. Pure.
 */
import { type SqlTreeActionId, SqlTreeActionRefusal } from '../sql/sqlTreeAction';
import type { SqliteLocator } from './sqliteLocator';
import { quoteSqliteName } from './sqliteQuote';

const DROP_KEYWORDS = {
  table: 'TABLE',
  view: 'VIEW',
  index: 'INDEX',
  trigger: 'TRIGGER'
} as const;

/** SQLite keeps the names that start with `sqlite_` for itself, in any case. */
const RESERVED = /^sqlite_/i;

/** Why `next` cannot be the new name of a table now named `current`, or null. */
export function sqliteRenameProblem(current: string, next: string): string | null {
  if (next.length === 0) return 'Enter a new name.';
  if (next === current) return 'The new name is the current name.';
  if (next.includes('\0')) return 'A name cannot hold a NUL character.';
  if (next.trim() !== next) return 'A name cannot start or end with a space.';
  if (RESERVED.test(next)) return 'A name cannot start with sqlite_: SQLite keeps those names.';
  return null;
}

/**
 * The SQLite statement of `action` on `locator`: `DELETE FROM main."t"`, `DROP <KIND> IF EXISTS
 * main."x"`, or `ALTER TABLE main."t" RENAME TO "n"`. A pair the tree does not offer is refused.
 */
export function sqliteActionStatement(
  action: SqlTreeActionId,
  locator: SqliteLocator,
  newName?: string
): string {
  if (RESERVED.test(locator.name)) {
    throw new SqlTreeActionRefusal(`${locator.name} is SQLite's own object.`);
  }
  // The main file's object, never a TEMP one of the same name.
  const name = `main.${quoteSqliteName(locator.name)}`;
  if (action === 'truncate') {
    if (locator.kind !== 'table') throw new SqlTreeActionRefusal('Clear All Rows is for a table.');
    return `DELETE FROM ${name}`;
  }
  if (action === 'drop') return `DROP ${DROP_KEYWORDS[locator.kind]} IF EXISTS ${name}`;
  if (locator.kind !== 'table') {
    throw new SqlTreeActionRefusal('SQLite renames a table only.');
  }
  const problem = sqliteRenameProblem(locator.name, newName ?? '');
  if (problem !== null) throw new SqlTreeActionRefusal(problem);
  return `ALTER TABLE ${name} RENAME TO ${quoteSqliteName(newName ?? '')}`;
}
