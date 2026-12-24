/**
 * The write actions of a SQL tree row: Drop of a table, a view, a materialized view or a schema,
 * Clear All Rows (TRUNCATE) of a table, and Rename of the same four. The sidecar builds the
 * statement from the action, the locator and the new name on both calls of a write, so the
 * renderer never sends SQL. Pure.
 */

import type { ClickhouseLocator } from '../clickhouse/clickhouseLocator';
import { quoteIdentifier } from '../postgresql/postgresqlDescription';
import type { PostgresqlLocator } from '../postgresql/postgresqlLocator';
import type { SqliteLocator } from '../sqlite/sqliteLocator';

/**
 * The kind of a SQL tree row's object: PostgreSQL's, ClickHouse's dictionary, and
 * SQLite's index and trigger.
 */
export type SqlTreeKind =
  PostgresqlLocator['kind'] | ClickhouseLocator['kind'] | SqliteLocator['kind'];

/** The verb; the kind comes from the locator. */
export type SqlTreeActionId = 'truncate' | 'drop' | 'rename';

/**
 * A tree action or a design whose confirmation expired or does not match it. The renderer's retry
 * of a design reads it.
 */
export const ACTION_REVIEW_INVALID_TEXT =
  'The confirmation of this change is no longer valid. Choose the action again to confirm it.';

/** PostgreSQL keeps the first 63 bytes of a name (NAMEDATALEN - 1) and cuts the rest. */
export const SQL_NAME_MAX_BYTES = 63;

/** The answer of a tree action's run: its outcome and, when it failed, the server's text. */
export interface SqlTreeActionAnswer {
  operationId: string;
  status: 'success' | 'error' | 'cancelled' | 'unknown' | 'rejected';
  message?: string;
}

/** The schemas a tree action never touches. */
const SYSTEM_SCHEMA = /^(pg_catalog|information_schema|pg_toast|pg_temp.*|pg_toast_temp.*)$/;

/** Whether a schema is a system one, where the tree offers no action that writes. */
export function isSystemSchema(schema: string): boolean {
  return SYSTEM_SCHEMA.test(schema);
}

/** A pair the tree does not offer, or a system schema. */
export class SqlTreeActionRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SqlTreeActionRefusal';
  }
}

/** The object keyword of a Drop and a Rename: `DROP <keyword>`, `ALTER <keyword>`. */
const DROP_KEYWORDS: Partial<Record<PostgresqlLocator['kind'], string>> = {
  table: 'TABLE',
  view: 'VIEW',
  'materialized-view': 'MATERIALIZED VIEW',
  schema: 'SCHEMA'
};

/**
 * Why `next` cannot be the new name of a `kind` object now named `current`, or null.
 * The name is quoted, so any character is allowed; a name over 63 bytes would be cut by the
 * server to another name, and a schema name that starts with `pg_` is the server's.
 */
export function sqlRenameProblem(
  kind: PostgresqlLocator['kind'],
  current: string,
  next: string
): string | null {
  if (next.length === 0) return 'Enter a new name.';
  if (next === current) return 'The new name is the current name.';
  if (next.includes('\0')) return 'A name cannot hold a NUL character.';
  if (next.trim() !== next) return 'A name cannot start or end with a space.';
  if (new TextEncoder().encode(next).length > SQL_NAME_MAX_BYTES) {
    return `A name can have at most ${SQL_NAME_MAX_BYTES} bytes.`;
  }
  // The server keeps the lower-case prefix only: `PG_x` is an ordinary name.
  if (kind === 'schema' && next.startsWith('pg_')) {
    return 'A schema name cannot start with pg_: PostgreSQL keeps those names.';
  }
  return null;
}

/**
 * The PostgreSQL statement of `action` on `locator`: `TRUNCATE TABLE "s"."t"`, `DROP <KIND> IF
 * EXISTS` with the quoted name, or `ALTER <KIND> ... RENAME TO "<newName>"`. No CASCADE: a
 * dependency stops the drop with the server's text. No IF EXISTS on a rename: an
 * object that is gone fails with the server's text. A pair the tree does not offer, a system
 * schema and a bad new name are refused.
 */
export function postgresqlActionStatement(
  action: SqlTreeActionId,
  locator: PostgresqlLocator,
  newName?: string
): string {
  const schema = locator.kind === 'database' ? null : locator.schema;
  if (schema === null) throw new SqlTreeActionRefusal('A database has no tree action here.');
  if (SYSTEM_SCHEMA.test(schema)) {
    throw new SqlTreeActionRefusal(`The system schema ${schema} cannot be changed from the tree.`);
  }
  const name = 'name' in locator ? locator.name : null;
  if (action === 'truncate') {
    if (locator.kind !== 'table' || name === null) {
      throw new SqlTreeActionRefusal('Clear All Rows is for a table.');
    }
    return `TRUNCATE TABLE ${quoteIdentifier(schema)}.${quoteIdentifier(name)}`;
  }
  const keyword = DROP_KEYWORDS[locator.kind];
  if (keyword === undefined) {
    const verb = action === 'rename' ? 'Rename' : 'Drop';
    throw new SqlTreeActionRefusal(
      `${verb} is for a table, a view, a materialized view or a schema.`
    );
  }
  if (action === 'rename') {
    const problem = sqlRenameProblem(locator.kind, name ?? schema, newName ?? '');
    if (problem !== null) throw new SqlTreeActionRefusal(problem);
    if (locator.kind === 'schema' && SYSTEM_SCHEMA.test(newName ?? '')) {
      throw new SqlTreeActionRefusal(`${newName} is the name of a system schema.`);
    }
    const to = quoteIdentifier(newName ?? '');
    return locator.kind === 'schema'
      ? `ALTER SCHEMA ${quoteIdentifier(schema)} RENAME TO ${to}`
      : `ALTER ${keyword} ${quoteIdentifier(schema)}.${quoteIdentifier(name ?? '')} RENAME TO ${to}`;
  }
  return locator.kind === 'schema'
    ? `DROP SCHEMA IF EXISTS ${quoteIdentifier(schema)}`
    : `DROP ${keyword} IF EXISTS ${quoteIdentifier(schema)}.${quoteIdentifier(name ?? '')}`;
}

/** The nouns of a kind, in the menu and the confirm. */
const NOUNS: Partial<Record<SqlTreeKind, string>> = {
  table: 'Table',
  view: 'View',
  'materialized-view': 'Materialized View',
  schema: 'Schema',
  dictionary: 'Dictionary',
  database: 'Database',
  index: 'Index',
  trigger: 'Trigger'
};

/** The menu label of a Drop row: "Drop Table", "Drop View", ... */
export function dropLabel(kind: SqlTreeKind): string {
  return `Drop ${NOUNS[kind] ?? 'Object'}`;
}

/** The noun of a kind in a title: "Table", "Materialized View", ... */
export function sqlObjectNoun(kind: SqlTreeKind): string {
  return NOUNS[kind] ?? 'Object';
}

/**
 * MongoDB's confirm, with SQL nouns: Clear All Rows as Clear Collection, Drop of a
 * relation as Delete Collection, Drop Schema as Drop Database. A rename asks only on a
 * write-protected connection, as MongoDB's Rename Anyway.
 */
export function treeActionConfirmText(
  action: SqlTreeActionId,
  target: {
    kind: SqlTreeKind;
    /** `schema.name`, or the schema's name for a schema; ClickHouse's `database.name`. */
    shownName: string;
    database: string;
    connectionName: string;
    newName?: string;
  }
): { title: string; message: string; confirmLabel: string } {
  const noun = (NOUNS[target.kind] ?? 'Object').toLowerCase();
  const where = `database "${target.database}" on connection "${target.connectionName}"`;
  if (action === 'rename') {
    return {
      title: `Rename ${NOUNS[target.kind] ?? 'Object'}`,
      message: `Rename the ${noun} "${target.shownName}" to "${target.newName ?? ''}" in ${where}?`,
      confirmLabel: 'Rename Anyway'
    };
  }
  if (action === 'truncate') {
    return {
      title: 'Clear Table',
      message: `Are you sure you want to clear all rows from the table "${target.shownName}" in ${where}? This cannot be undone.`,
      confirmLabel: 'Clear All Rows'
    };
  }
  // A ClickHouse database: the precheck refused one that holds objects.
  if (target.kind === 'database') {
    return {
      title: 'Drop Database',
      message: `Are you sure you want to drop the database "${target.shownName}" from connection "${target.connectionName}"? Only an empty database is dropped. This cannot be undone.`,
      confirmLabel: 'Drop Database'
    };
  }
  if (target.kind === 'schema') {
    return {
      title: 'Drop Schema',
      // No CASCADE: the server drops an empty schema only, and says which objects stop it.
      message: `Are you sure you want to drop the schema "${target.shownName}" from ${where}? Only an empty schema is dropped: a schema that holds objects stays. This cannot be undone.`,
      confirmLabel: 'Drop Schema'
    };
  }
  return {
    title: `Delete ${NOUNS[target.kind] ?? 'Object'}`,
    message: `Are you sure you want to delete the ${noun} "${target.shownName}" from ${where}? This cannot be undone.`,
    confirmLabel: 'Delete'
  };
}

/** A tree action's statement and its target, as the engine's adapter builds them. */
export interface SqlTreeActionTarget {
  /** The exact statement, from the action and the locator. */
  text: string;
  database: string;
  /** The schema the statement names; null for a schema's own drop. */
  schema: string | null;
  /** `<action>:<locator key>`: what the review token binds besides the text. */
  subject: string;
  /** The locator's kind, for the confirm's nouns. */
  kind: SqlTreeKind;
  /** `schema.name`, or the schema's name; ClickHouse's `database.name`. */
  shownName: string;
}
