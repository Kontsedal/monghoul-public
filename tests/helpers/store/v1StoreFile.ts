import { Database } from 'bun:sqlite';
import { renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { STAGES } from '@sidecar/platform/storage/migrationStages';
import { rebuildTable } from '@sidecar/platform/storage/rebuildTable';
import { V1_COLUMNS, V1_INDEXES } from '@sidecar/platform/storage/v1Formats';

/**
 * Gives back the NOT NULL that v1 declares on a column a later stage made nullable
 * (`connections.uri`): inspection stops a v1 file whose column differs from v1 in a table the
 * upgrade rebuilds. The table is rebuilt through the stages' own primitive, from its current DDL
 * with `NOT NULL` after the column's type. A row with NULL there is v2 data that no v1 store can
 * hold (an active or an activity log row), so it goes first.
 */
function restoreV1NotNull(sqlite: Database, table: string): void {
  const loose = (
    sqlite.query(`PRAGMA table_info("${table}")`).all() as { name: string; notnull: number }[]
  )
    .filter((column) => column.notnull === 0)
    .filter((column) =>
      V1_COLUMNS.some(([t, c, , notNull]) => t === table && c === column.name && notNull === 1)
    )
    .map((column) => column.name);
  if (loose.length === 0) return;
  const ddl = (
    sqlite.query("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as {
      sql: string;
    }
  ).sql;
  let columnsSql = ddl.slice(ddl.indexOf('(') + 1, ddl.lastIndexOf(')'));
  for (const column of loose) {
    const definition = new RegExp(`^(\\s*"?${column}"?\\s+[A-Z]+)`, 'm');
    if (!definition.test(columnsSql)) throw new Error(`No definition of ${table}.${column}`);
    columnsSql = columnsSql.replace(definition, '$1 NOT NULL');
  }
  sqlite.exec('PRAGMA foreign_keys = OFF');
  sqlite.transaction(() => {
    for (const column of loose) sqlite.exec(`DELETE FROM "${table}" WHERE "${column}" IS NULL`);
    rebuildTable(sqlite, { table, columnsSql, indexes: [] });
  })();
}

/**
 * Turns the v2 store a real boot left in `dataDir` into the v1 store file a 1.x install has, and
 * returns its path.
 *
 * A migration test boots the real `AppDatabase` to get a current schema, then puts the store back
 * into an older shape. That boot writes `monghoul-v2.db` with a ledger, and a store with a ledger
 * runs no v1 migration again. So the test removes what only v2 writes (the ledger, the served
 * marker, and the tables and columns of later stages) and renames the file to `monghoul.db`; the
 * next boot copies it into `monghoul-v2.db` and runs the `v1-baseline` stage on the copy, as a
 * first v2 launch does.
 */
export function asV1Store(dataDir: string): string {
  const v2 = join(dataDir, 'monghoul-v2.db');
  const v1 = join(dataDir, 'monghoul.db');
  const sqlite = new Database(v2);
  // Closed on a throw too, so a failed case leaves no open file behind.
  try {
    sqlite.exec('DROP TABLE IF EXISTS migration_ledger');
    sqlite.exec("DELETE FROM kv WHERE key = 'startup.served'");
    // The columns the stages after v1-baseline add: a v1 store has none of them. The list is the
    // store's columns that no v1 format has, so a later stage's column is dropped with no edit here.
    const v1Columns = new Set(
      V1_COLUMNS.map(([table, column]) => `${table}.${column}`.toLowerCase())
    );
    const v1Tables = new Set(V1_COLUMNS.map(([table]) => table.toLowerCase()));
    // The indexes no v1 format has (the list indexes of stage `p01-operation-logs-activity`):
    // a column one of them names cannot be dropped, and inspection stops a v1 file that holds one.
    const v1Indexes = new Set(V1_INDEXES.map(([, name]) => name.toLowerCase()));
    for (const { name } of sqlite
      .query("SELECT name FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL")
      .all() as { name: string }[]) {
      if (!v1Indexes.has(name.toLowerCase())) sqlite.exec(`DROP INDEX "${name}"`);
    }
    const tables = sqlite
      .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all() as { name: string }[];
    for (const { name: table } of tables) {
      if (v1Tables.has(table.toLowerCase())) restoreV1NotNull(sqlite, table);
      // A table only a v2 stage creates (stage 5's `mongodb_catalog_listings`): a v1
      // store has none, and inspection stops a v1 file that holds one.
      if (!v1Tables.has(table.toLowerCase())) {
        sqlite.exec(`DROP TABLE "${table}"`);
        continue;
      }
      for (const { name: column } of sqlite.query(`PRAGMA table_info("${table}")`).all() as {
        name: string;
      }[]) {
        if (!v1Columns.has(`${table}.${column}`.toLowerCase())) {
          sqlite.exec(`ALTER TABLE "${table}" DROP COLUMN "${column}"`);
        }
      }
    }
    // The v1 columns a stage after v1-baseline dropped (stage 10's `tabs.page_size`): every
    // 1.14.1 store has them, and inspection stops a v1 file that lacks one. The columns v1-baseline
    // drops are older ones that only some v1 stores have.
    for (const stage of STAGES.slice(1)) {
      for (const entry of stage.drops.columns) {
        const [table = '', column = ''] = entry.split('.');
        const v1 = V1_COLUMNS.find(([t, c]) => t === table && c === column);
        const has = (
          sqlite.query(`PRAGMA table_info("${table}")`).all() as { name: string }[]
        ).some((c) => c.name === column);
        if (v1 && !has) sqlite.exec(`ALTER TABLE "${table}" ADD COLUMN "${column}" ${v1[2]}`);
      }
    }
  } finally {
    sqlite.close();
  }
  rmSync(`${v2}-wal`, { force: true });
  rmSync(`${v2}-shm`, { force: true });
  renameSync(v2, v1);
  return v1;
}
