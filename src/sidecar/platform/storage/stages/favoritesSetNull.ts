/**
 * Stage 3, `m01-favorites-set-null`: favorites survive a profile delete.
 *
 * v1 declares `favorite_queries.connection_id` with `ON DELETE CASCADE`, so deleting a connection
 * deletes its favorites. SQLite cannot change a foreign key in place, so the stage rebuilds the
 * table through `rebuildTable.ts` with `ON DELETE SET NULL`, and adds `provider_id`: `mongodb` for
 * a query favorite, NULL for a markdown one, which belongs to no provider.
 *
 * Every row, value, rowid and index survives. A `connection_id` that names no connection (a v1
 * store can hold one, because v1 wrote with foreign keys off at times) becomes NULL, and the ledger
 * row records the count. A query favorite that already had no connection (`favoriteQueries.add`
 * accepts one) stays a `mongodb` favorite with no connection.
 *
 * The target DDL is frozen here, not read from `schemaSql.ts`, so a later stage cannot change
 * what this one does. Before commit the stage decodes every favorite's identity.
 */
import type { Database } from 'bun:sqlite';
import { MONGODB_PROVIDER_ID } from '@shared/providers/providerTypes';
import { rebuildTable } from '../rebuildTable';
import type { MigrationStage } from './stage';

/** `favorite_queries` after this stage, as inside `CREATE TABLE favorite_queries (…)`. */
const FAVORITES_COLUMNS_SQL = `
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL DEFAULT 'query',
  name TEXT NOT NULL,
  connection_id TEXT,
  provider_id TEXT,
  db_name TEXT,
  code TEXT NOT NULL,
  description TEXT,
  last_used_at INTEGER,
  sort_order INTEGER NOT NULL DEFAULT 0,
  view_type TEXT,
  pinned_columns TEXT,
  read_preference TEXT,
  chart_config TEXT,
  table_config TEXT,
  tree_config TEXT,
  page_size INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (connection_id) REFERENCES connections(id) ON DELETE SET NULL
`;

const FAVORITES_INDEXES = [
  'CREATE INDEX IF NOT EXISTS idx_favorite_queries_connection ON favorite_queries(connection_id)',
  'CREATE INDEX IF NOT EXISTS idx_favorite_queries_last_used ON favorite_queries(last_used_at DESC)'
];

/** A connection_id that names a connection, or NULL. Reads the old table's row. */
const LIVE_CONNECTION_ID = `CASE WHEN "favorite_queries".connection_id IS NULL OR EXISTS (
  SELECT 1 FROM connections WHERE connections.id = "favorite_queries".connection_id
) THEN "favorite_queries".connection_id ELSE NULL END`;

const PROVIDER_FOR_TYPE = `CASE WHEN "favorite_queries".type = 'markdown' THEN NULL ELSE '${MONGODB_PROVIDER_ID}' END`;

function count(sqlite: Database, sql: string): number {
  return (sqlite.query(sql).get() as { n: number }).n;
}

/**
 * Throws unless every favorite decodes: a markdown favorite has no provider, every other one is
 * `mongodb`, and a connection_id names a connection. Returns the row count. The message names
 * counts only, because it reaches the user (stage.ts).
 */
export function assertFavoriteIdentities(sqlite: Database): number {
  const rows = count(sqlite, 'SELECT count(*) AS n FROM favorite_queries');
  const undecoded = count(
    sqlite,
    `SELECT count(*) AS n FROM favorite_queries f
     WHERE (f.type = 'markdown' AND f.provider_id IS NOT NULL)
        OR (f.type <> 'markdown' AND (f.provider_id IS NULL OR f.provider_id <> '${MONGODB_PROVIDER_ID}'))
        OR (f.connection_id IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM connections c WHERE c.id = f.connection_id))`
  );
  if (undecoded > 0) {
    throw new Error(`${undecoded} of ${rows} favorites did not decode after the rebuild`);
  }
  return rows;
}

export const favoritesSetNullStage: MigrationStage = {
  // Stored in every user database (`migration_ledger.stage_id`). Never change it.
  id: 'm01-favorites-set-null',
  rebuilds: () => ['favorite_queries'],
  drops: { columns: [], tables: [] },
  apply(sqlite) {
    const dangling = count(
      sqlite,
      `SELECT count(*) AS n FROM favorite_queries f
       WHERE f.connection_id IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM connections c WHERE c.id = f.connection_id)`
    );
    rebuildTable(sqlite, {
      table: 'favorite_queries',
      columnsSql: FAVORITES_COLUMNS_SQL,
      indexes: FAVORITES_INDEXES,
      expressions: { connection_id: LIVE_CONNECTION_ID, provider_id: PROVIDER_FOR_TYPE }
    });
    const favorites = assertFavoriteIdentities(sqlite);
    const markdown = count(
      sqlite,
      "SELECT count(*) AS n FROM favorite_queries WHERE type = 'markdown'"
    );
    return { favorites, markdown, danglingConnectionIds: dangling };
  }
};
