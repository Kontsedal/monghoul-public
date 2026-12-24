/**
 * Stage 1, `v1-baseline`: brings a v1 store to the 1.14.1 shape.
 *
 * It does what a 1.14.1 launch does, and checks each step instead of swallowing its error: it
 * creates each missing 1.14.1 table and adds each missing column, rebuilds the tabs table when
 * its `CHECK` rejects a 1.14.1 tab type, drops the vestigial v1 data and stamps an absent
 * MCP scope. The target is frozen in `v1BaselineShape.ts`, not read from the head schema, so a
 * later stage never changes what this one does.
 *
 * It runs inside the runner's transaction, with foreign keys off when it rebuilds the tabs table
 * (`rebuilds`). A failure rolls back the whole stage. The ledger row records what it created,
 * added, rebuilt, stamped and dropped, as names and counts.
 *
 * No secret is read or written: no step touches a secret column's value, and every row keeps its
 * ID, so each envelope's AAD stays the same.
 */
import type { Database } from 'bun:sqlite';
import { rebuildTable } from '../rebuildTable';
import type { MigrationStage, StageDetails } from './stage';
import {
  V1_ADDED_COLUMNS,
  V1_DEFAULT_MCP_SCOPE_JSON,
  V1_INDEXES,
  V1_TAB_TYPES,
  V1_TABLES,
  V1_TABS_INDEXES
} from './v1BaselineShape';

const DROPPED_COLUMNS = [
  ['connections', 'execution_mode'],
  ['connections', 'folder_id'],
  ['favorite_queries', 'folder_id'],
  ['pinned_collections', 'folder_id']
] as const;
const DROPPED_TABLE = 'sidebar_folders';

// Names compare without case, as SQLite and inspection compare them: a hand-edited store
// with `Kv` or `Folder_Id` is the same shape as one with `kv` or `folder_id`.
function hasTable(sqlite: Database, name: string): boolean {
  return (
    sqlite
      .query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ? COLLATE NOCASE")
      .get(name) !== null
  );
}

/** The table's column names, in lower case. */
function columnsOf(sqlite: Database, table: string): Set<string> {
  return new Set(
    (sqlite.query(`PRAGMA table_info("${table}")`).all() as { name: string }[]).map((column) =>
      column.name.toLowerCase()
    )
  );
}

function count(sqlite: Database, sql: string): number {
  return (sqlite.query(sql).get() as { n: number }).n;
}

/** True when the stored tabs `CHECK` accepts every 1.14.1 tab type. */
function tabsAcceptEveryV1Type(sqlite: Database): boolean {
  const table = sqlite
    .query("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'tabs' COLLATE NOCASE")
    .get() as { sql: string } | null;
  return table === null || V1_TAB_TYPES.every((type) => table.sql.includes(`'${type}'`));
}

const tabsColumnsSql = V1_TABLES.find(([table]) => table === 'tabs')?.[1] as string;

export const v1BaselineStage: MigrationStage = {
  // Stored in every user database (`migration_ledger.stage_id`). Never change it.
  id: 'v1-baseline',
  rebuilds: (sqlite) => (tabsAcceptEveryV1Type(sqlite) ? [] : ['tabs']),
  drops: {
    columns: DROPPED_COLUMNS.map(([table, column]) => `${table}.${column}`),
    tables: [DROPPED_TABLE]
  },
  apply(sqlite) {
    const createdTables: string[] = [];
    for (const [table, columnsSql] of V1_TABLES) {
      if (hasTable(sqlite, table)) continue;
      sqlite.exec(`CREATE TABLE ${table} (${columnsSql})`);
      createdTables.push(table);
    }

    const addedColumns: string[] = [];
    for (const [table, column, definition] of V1_ADDED_COLUMNS) {
      if (columnsOf(sqlite, table).has(column)) continue;
      sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
      addedColumns.push(`${table}.${column}`);
    }

    // `scope` arrived in 1.8.2 with no default, and 1.11.0 stamped the old rows so that NULL can
    // mean "unreadable" (mcp/access/mcpSettingsRepository.ts denies everything on it).
    const stampedScopes = sqlite
      .query('UPDATE mcp_settings SET scope = ? WHERE scope IS NULL')
      .run(V1_DEFAULT_MCP_SCOPE_JSON).changes;

    const rebuiltTables: string[] = [];
    if (!tabsAcceptEveryV1Type(sqlite)) {
      rebuildTable(sqlite, { table: 'tabs', columnsSql: tabsColumnsSql, indexes: V1_TABS_INDEXES });
      rebuiltTables.push('tabs');
    }

    // Columns first, the table second: a parent table dropped first leaves the child columns
    // pointing at nothing, and later writes fail. The counts are of non-null values, and
    // no release from 1.4.0 had a reachable writer for them.
    const dropped: Record<string, number> = {};
    for (const [table, column] of DROPPED_COLUMNS) {
      if (!columnsOf(sqlite, table).has(column)) continue;
      dropped[`${table}.${column}`] = count(
        sqlite,
        `SELECT count(*) AS n FROM ${table} WHERE ${column} IS NOT NULL`
      );
      sqlite.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
    }
    if (hasTable(sqlite, DROPPED_TABLE)) {
      dropped[DROPPED_TABLE] = count(sqlite, `SELECT count(*) AS n FROM ${DROPPED_TABLE}`);
      sqlite.exec(`DROP TABLE ${DROPPED_TABLE}`);
    }

    for (const index of V1_INDEXES) sqlite.exec(index);

    const details: StageDetails = {};
    if (createdTables.length) details['createdTables'] = createdTables;
    if (addedColumns.length) details['addedColumns'] = addedColumns;
    if (stampedScopes) details['stampedMcpScopes'] = stampedScopes;
    if (rebuiltTables.length) details['rebuiltTables'] = rebuiltTables;
    if (Object.keys(dropped).length) details['dropped'] = dropped;
    return Object.keys(details).length ? details : undefined;
  }
};
